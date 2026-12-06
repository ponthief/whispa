// Putting a WALLET in the backup, and taking it back out on a new phone.
//
// WHAT THIS IS FOR, in the user's words (2026-11-08): "the whole use case for
// backup/restore is: user loses, replaces the phone, reinstalls the app. When
// he logs in to new phone, reinstalled app he can just restore from the backup
// instead of importing wallet or entering wallet recovery keys."
//
// So the file carries each wallet's SEED PHRASE, and a restore recreates
// the wallet from it rather than asking anybody to type twelve words. That is
// the thing the 2026-11-04 decision took out, and it is back on purpose with
// the reason that removed it now gone: the file was sealed WITH the phrase
// then, so a copy inside was redundant. It is sealed with the wallet's BIP-39
// PASSPHRASE now, which the phrase is not, so the copy is the point.
//
// KNOW WHAT THAT MAKES THE FILE. Anyone holding it and the passphrase can
// spend the coins. It is not a file of notes any more; it is the wallet. Both
// screens say so in red, the KDF cost doubled when this landed, and the key is
// a secret with a 12-character floor instead of an 8-character one.
//
// THE PASSPHRASE IS CHECKED, NOT TAKEN ON TRUST — "if wrong passphrase entered
// the wallet doesn't get backed up". Deriving an SP address from (seed, typed
// passphrase) and comparing it to the one the account holds is a complete test
// of the passphrase: BIP-39 feeds it into the seed, so a single wrong
// character gives a different address. A wallet that fails it is LEFT OUT and
// named, because the alternative — sealing a phrase under a secret that cannot
// open it — produces a file that looks perfectly fine and restores nothing.
//
// THE PHONE ONLY, and not by choice. `seedVault` holds the phrase on the
// phone; the browser's `keyvault.js` holds { scanSecret, spendKey,
// refundAddress, sweepAccount } and has never held the words, so the web can
// neither carry a phrase nor verify a passphrase by deriving an address. It
// seals with the passphrase too, so one file opens on either client, and its
// files simply have no `mnemonic` in them.
//
// EVERY DEPENDENCY IS INJECTED. This file must typecheck under both tsconfigs
// and be drivable by a check with no keystore, no network and no derivation.

/** A wallet as the file records it. `mnemonic` is present only on the phone. */
export type BackupWalletRef = {
  id: string;
  title: string;
  network: string;
  spAddress: string;
  /**
   * The wallet's BIRTH height (`silnt.wallets.last_height`), not its resume
   * point. A restored wallet is a new row with no coins, so it has to rescan
   * from where the wallet began — setting it to the old `last_scan_height`
   * would declare every block below it already read and lose the history the
   * restore exists to recover.
   */
  lastHeight?: number;
  /** The phrase, from a PHONE backup. */
  mnemonic?: string;
  /**
   * The derived keys, from a WEB backup — the browser has never held a
   * phrase, so this is what it can give. They make the wallet scan and spend
   * on the new device; what they cannot do is show a seed phrase
   * afterwards, and the browser never had one to put in.
   */
  keys?: Omit<SilentPaymentKeysLike, 'spAddress'>;
};

export type SilentPaymentKeysLike = {
  spAddress: string;
  scanSecret: string;
  spendKey: string;
  refundAddress: string;
  sweepAccount: string;
};

export type SeedDeps = {
  readSeed(walletId: string): Promise<string | null>;
  deriveSilentPayment(
    mnemonic: string,
    passphrase: string,
    network: string,
  ): SilentPaymentKeysLike;
};

/**
 * DOES THE TYPED PASSPHRASE CONTRADICT A PHRASE THIS DEVICE ALREADY HOLDS?
 * (2026-12-07, asked as *"when restoring from backup and invalid passphrase is
 * entered it takes a long time just to say invalid passphrase.. needs to be
 * faster and immediately throw error"*.)
 *
 * A wrong passphrase on a file is only found out after the file's key
 * derivation has run to the end, because that run IS the check; making it fail
 * sooner from the file alone would mean a cheap verifier that lets an attacker
 * skip the derivation. This asks the device instead: for every wallet whose
 * seed phrase is stored here, derive from (phrase, typed passphrase) and
 * compare with the wallet's own address, which is a complete test and costs a
 * fraction of a second.
 *
 * TRUE ONLY WHEN IT CAN BE SAID: at least one stored phrase was tried and none
 * of them gave its wallet's address. No stored phrase, an unreadable one or a
 * derivation that throws is "cannot tell" and returns false, so the file's own
 * check still runs. **Know what a true answer assumes:** that the file was
 * sealed with THIS wallet's passphrase. A backup of some other wallet, opened
 * on a device that holds a different wallet's phrase, would be refused here
 * with the right passphrase for the file.
 */
export async function passphraseDisagreesWithDevice(
  deps: SeedDeps,
  wallets: Array<{ id: string; network?: string; spAddress?: string }>,
  passphrase: string,
): Promise<boolean> {
  let tried = 0;
  for (const w of wallets || []) {
    if (!w?.id || !w.spAddress) continue;
    let phrase: string | null = null;
    try {
      phrase = await deps.readSeed(w.id);
    } catch {
      phrase = null;
    }
    if (!phrase) continue;
    try {
      const derived = deps.deriveSilentPayment(phrase, passphrase, w.network || 'mainnet');
      if (sameAddress(derived.spAddress, w.spAddress)) return false;
      tried++;
    } catch {
      // A stored phrase that will not derive says nothing about the typed
      // passphrase.
    }
  }
  return tried > 0;
}

export type LeftOut = {
  id: string;
  title: string;
  /** `passphrase` — it does not open this wallet. `no-seed` — not on this device. */
  reason: 'passphrase' | 'no-seed';
};

/**
 * Does this device already have everything it needs for a wallet?
 *
 * Both halves, because half a wallet is still a broken one: keys without the
 * phrase cannot show a seed phrase, and the phrase without keys cannot
 * scan or spend.
 *
 * NOT KNOWING MEANS NO. A caller that cannot answer, or a keystore that
 * throws, errs towards storing keys that may already be correct — which costs
 * a write — rather than towards leaving a wallet unusable, which is the whole
 * of the report this exists for.
 */
async function alreadyUsable(
  deps: RestoreDeps,
  walletId: string,
  fileHasPhrase: boolean,
): Promise<boolean> {
  if (!deps.hasKeys) return false;
  try {
    if (!(await deps.hasKeys(walletId))) return false;
    // A file with no phrase in it cannot supply a seed, so a device that has
    // the keys has had everything that file holds. Asking for a seed as well
    // would make every restore from a web backup try again, for ever, and
    // report a missing phrase that was never missing from the file's point of
    // view — which is exactly how "it says the recovery phrase is not there"
    // reached somebody who had only ever used the web app.
    if (!fileHasPhrase) return true;
    return deps.hasSeed ? await deps.hasSeed(walletId) : false;
  } catch {
    return false;
  }
}

/** SP addresses are bech32m; compare them the way the rest of the app does. */
function sameAddress(a?: string, b?: string): boolean {
  return !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();
}

/**
 * Which wallets this passphrase can back up, and which it cannot.
 *
 * Never throws for one bad wallet: a seed that cannot be read, or a derivation
 * that fails, leaves that wallet out and keeps the others. A backup of three
 * wallets out of four is worth having; an exception that loses all four is not.
 */
export async function collectWalletSeeds(
  deps: SeedDeps,
  passphrase: string,
  wallets: BackupWalletRef[],
): Promise<{ seeds: Record<string, string>; leftOut: LeftOut[] }> {
  const seeds: Record<string, string> = {};
  const leftOut: LeftOut[] = [];

  for (const w of wallets || []) {
    if (!w?.id) continue;
    const title = w.title || 'Wallet';
    let seed: string | null = null;
    try {
      seed = await deps.readSeed(w.id);
    } catch {
      seed = null;
    }
    // A wallet whose phrase this device does not hold. Common and not an
    // error: the wallet was added on another device, or its keys were never
    // recovered here. Named rather than silently absent, because "my wallet
    // did not come back" has to have an answer from the day it was saved.
    if (!seed) {
      leftOut.push({ id: w.id, title, reason: 'no-seed' });
      continue;
    }
    let derived: SilentPaymentKeysLike | null = null;
    try {
      derived = deps.deriveSilentPayment(seed, passphrase, w.network || 'mainnet');
    } catch {
      derived = null;
    }
    // THE CHECK. A wrong passphrase derives a different wallet, so this is
    // where "if wrong passphrase entered the wallet doesn't get backed up"
    // happens — before anything is written, not after.
    if (!derived || !sameAddress(derived.spAddress, w.spAddress)) {
      leftOut.push({ id: w.id, title, reason: 'passphrase' });
      continue;
    }
    seeds[w.id] = seed;
  }

  return { seeds, leftOut };
}

/**
 * What a WEB backup carries: the derived keys, and the SEED PHRASE when this
 * browser has one.
 *
 * THE TWO FILES ARE INTERCHANGEABLE NOW, which is the instruction that got
 * them here (2026-11-08): *"this needs to work regardless of the app:
 * backup/restore from either web or mobile app"*.
 *
 * They were not, and the asymmetry was invisible from the outside: a phone
 * file carried words, a web file carried keys, so restoring a web file on a
 * phone produced a wallet that scans and spends and cannot show a phrase.
 * That is correct for a wallet the browser never had words for — it never
 * had them to give — but since the browser started KEEPING the phrase
 * (keyvault's `seed:` records), it had them and still shipped keys only. The
 * collector simply never asked.
 *
 * So it asks, and a file now carries whichever the browser actually holds:
 *
 *  - `mnemonic` for a wallet created, imported, recovered or restored here
 *    since the browser began keeping the words. Restoring that file ANYWHERE
 *    gives a wallet that can show its phrase.
 *  - `keys` either way, which is what restores a wallet whose words this
 *    browser has never had. Dropping them for a wallet that has both would
 *    make an older wallet's file restore nothing.
 *
 * VERIFIED BEFORE EITHER GOES IN, and with the phrase the browser can finally
 * run the phone's own check: `deriveSilentPayment(phrase, passphrase)` must
 * give the address the account holds, which is a complete test of the typed
 * passphrase. Without a phrase it falls back to `spAddressFromKeys`, which
 * checks the keys add up but can say nothing about the passphrase. A wallet
 * that fails either is left out and named.
 */
export async function collectWalletKeys(
  deps: {
    getWalletKeys(walletId: string): Promise<Omit<SilentPaymentKeysLike, 'spAddress'> | null>;
    spAddressFromKeys(scanSecret: string, spendKey: string, network: string): string;
    /** The browser's stored phrase for this wallet, when it has one. */
    readSeed?(walletId: string): Promise<string | null>;
    /** Only needed to CHECK a phrase; absent, the keys check still runs. */
    deriveSilentPayment?(
      mnemonic: string,
      passphrase: string,
      network: string,
    ): SilentPaymentKeysLike;
  },
  wallets: BackupWalletRef[],
  passphrase = '',
): Promise<{
  keys: Record<string, Omit<SilentPaymentKeysLike, 'spAddress'>>;
  seeds: Record<string, string>;
  leftOut: LeftOut[];
  /**
   * In the file, but WITHOUT its seed phrase — so it restores a working wallet
   * that cannot show its words.
   *
   * This is reported because it was the invisible half of four rounds of "I
   * restored and there is still no seed phrase". Both ways of getting here are
   * silent at the point they happen: the vault may hold no phrase for this
   * wallet (`none` — a wallet made here before phrases were kept), or it holds
   * one that does not derive this wallet under the passphrase just typed
   * (`passphrase`). Either way the file is written, the download succeeds, and
   * nothing is wrong until somebody opens it on another device looking for
   * twelve words. The screen says which wallet and which case.
   */
  noSeed: Array<{ id: string; title: string; reason: 'none' | 'passphrase' }>;
}> {
  const keys: Record<string, Omit<SilentPaymentKeysLike, 'spAddress'>> = {};
  const seeds: Record<string, string> = {};
  const leftOut: LeftOut[] = [];
  const noSeed: Array<{ id: string; title: string; reason: 'none' | 'passphrase' }> = [];

  for (const w of wallets || []) {
    if (!w?.id) continue;
    const title = w.title || 'Wallet';
    let k: Omit<SilentPaymentKeysLike, 'spAddress'> | null = null;
    try {
      k = await deps.getWalletKeys(w.id);
    } catch {
      k = null;
    }
    // No keys in this browser — the usual reason is that they were never
    // recovered here, which is the same state the wallet card's "Recover
    // Keys" badge reports.
    if (!k?.scanSecret || !k?.spendKey) {
      leftOut.push({ id: w.id, title, reason: 'no-seed' });
      continue;
    }
    try {
      const derived = deps.spAddressFromKeys(k.scanSecret, k.spendKey, w.network || 'mainnet');
      if (!sameAddress(derived, w.spAddress)) {
        leftOut.push({ id: w.id, title, reason: 'passphrase' });
        continue;
      }
    } catch {
      leftOut.push({ id: w.id, title, reason: 'passphrase' });
      continue;
    }
    keys[w.id] = {
      scanSecret: k.scanSecret,
      spendKey: k.spendKey,
      refundAddress: k.refundAddress || '',
      sweepAccount: k.sweepAccount || '',
    };

    // AND THE WORDS, when this browser has them. Best-effort on the read: a
    // vault that cannot answer leaves a file carrying keys, which is what
    // every web file carried before and still restores a working wallet.
    let phrase: string | null = null;
    try {
      phrase = deps.readSeed ? await deps.readSeed(w.id) : null;
    } catch {
      phrase = null;
    }
    if (!phrase) {
      noSeed.push({ id: w.id, title, reason: 'none' });
      continue;
    }

    // The phone's check, now that the browser can run it. A phrase that does
    // not derive this wallet under the typed passphrase is NOT written —
    // sealing one that cannot open the wallet is how a file looks perfect and
    // restores a stranger. The keys above still go in, so the wallet is not
    // lost from the file over it.
    if (deps.deriveSilentPayment) {
      try {
        const fromSeed = deps.deriveSilentPayment(phrase, passphrase, w.network || 'mainnet');
        if (!sameAddress(fromSeed.spAddress, w.spAddress)) {
          noSeed.push({ id: w.id, title, reason: 'passphrase' });
          continue;
        }
      } catch {
        noSeed.push({ id: w.id, title, reason: 'passphrase' });
        continue;
      }
    }
    seeds[w.id] = phrase;
  }

  return { keys, seeds, leftOut, noSeed };
}

/**
 * How many wallets a payload can actually restore.
 *
 * WHY THE SCREENS NEED THIS: both counted only the LABEL sections before
 * deciding whether there was anything to save, so a wallet with no labels on
 * it — a fresh install, which is exactly who needs a backup most — was told
 * "Nothing to back up yet" and could not write a file at all. The wallet was
 * the whole point of the file by then.
 *
 * A wallet record with neither a phrase nor keys is not counted: it restores
 * nothing, and counting it would let an empty file claim to hold something.
 */
export function countRestorableWallets(payload: any): number {
  const list = payload?.wallets;
  if (!Array.isArray(list)) return 0;
  return list.filter((w: any) => w?.mnemonic || (w?.keys?.scanSecret && w?.keys?.spendKey)).length;
}

export type RestoreDeps = {
  /**
   * The SP address a pair of private keys adds up to. Needed to verify the
   * `keys` a WEB backup carries, where there is no phrase to re-derive from —
   * and it is the same test from the other side: do these belong to the
   * wallet the file says they do.
   */
  spAddressFromKeys?(scanSecret: string, spendKey: string, network: string): string;
  deriveSilentPayment(
    mnemonic: string,
    passphrase: string,
    network: string,
  ): SilentPaymentKeysLike;
  /**
   * Whether THIS DEVICE already holds the keys for a wallet, and the phrase.
   *
   * THE WHOLE REPORT OF 2026-11-08 TURNS ON THIS: "restore on mobile didn't
   * work, it still said that wallet keys need recovery." Reinstalling the app
   * does not delete anything server-side, so on a new phone every wallet is
   * already ON THE ACCOUNT — and a restore that only asked that question
   * skipped all of them and stored nothing. The account was never the thing
   * missing; the KEYS were.
   *
   * Optional, so a caller that cannot answer (or a check) still works: absent
   * means "assume nothing is here", which errs towards storing keys that are
   * already stored rather than towards leaving a wallet unusable.
   */
  hasKeys?(walletId: string): Promise<boolean>;
  hasSeed?(walletId: string): Promise<boolean>;
  createWallet(data: {
    title: string;
    sp_address: string;
    network?: string;
    last_height?: number;
  }): Promise<{ wallet_id: string }>;
  /**
   * The network THIS BUILD is locked to, when the caller knows it.
   *
   * Both clients are network-locked and `getSilntWallets` filters on it, so a
   * wallet created for another network would be made, stored against, and
   * then never listed — a ghost with keys on the device and no row on screen.
   * Naming it as not restored is the honest answer; absent means no check,
   * which is what a test harness wants.
   */
  network?: string;
  // BOTH RETURN A BOOLEAN on the phone, and `false` means the write did not
  // happen — the keystore refused, or the device has no secure storage. A
  // caller that ignored it would leave a wallet created on the server with no
  // keys and no phrase on the device: it appears in the list, shows a
  // "Recover Keys" badge, cannot scan, and reads as a successful restore.
  storeWalletKeys(
    walletId: string,
    keys: Omit<SilentPaymentKeysLike, 'spAddress'>,
  ): Promise<boolean | void>;
  saveSeed(walletId: string, mnemonic: string): Promise<boolean | void>;
  /** Called with each new wallet id, so a catch-up prompt re-evaluates it. */
  onCreated?(walletId: string): void;
  /**
   * Before each wallet, so the screen can say what is happening — and it is
   * AWAITED, which is the half that makes it work.
   *
   * Reported 2026-11-09: *"in phone, when opening a backup file, nothing
   * happens for some time, there is no progress and then suddenly it
   * restores."* The KDF reports all the way to 100% and then this runs, and
   * everything in here is either a network call or `deriveSilentPayment` —
   * which is PBKDF2 over 2048 rounds plus an EC multiply, synchronous, per
   * wallet. A `setState` in front of synchronous work never paints, so the
   * screen sat on the KDF's last message until the whole restore was done.
   *
   * Awaiting lets the caller yield (a `setTimeout(0)` is enough) so its
   * message is on screen before the thread is taken again.
   */
  onProgress?(done: number, total: number, title: string): void | Promise<void>;
};

export type WalletRestoreReport = {
  /** Wallets created on this device. */
  created: { id: string; title: string }[];
  /**
   * Already on the account AND already usable here — nothing to do.
   *
   * Note what this does NOT include any more: a wallet on the account whose
   * keys are missing from this device. That is the reinstall case, it is the
   * common one, and it is `adopted` below.
   */
  skipped: number;
  /**
   * On the account already, and this device did not have its keys. They were
   * derived from the file's phrase and stored, which is what turns off
   * "Recover Keys" and lets the device scan and spend.
   */
  adopted: { id: string; title: string }[];
  /** In the file with no phrase — a web-written backup. */
  noPhrase: number;
  /** The phrase and passphrase did not derive the address the file records. */
  mismatched: { title: string }[];
  /** Creation or storage failed; the file still has them. */
  failed: { title: string; message: string }[];
};

/**
 * Recreate the wallets a file carries.
 *
 * ADDRESS FIRST, ALWAYS — never the id in the file, which is a
 * `urlsafe_short_hash()` that does not survive a wallet being deleted and
 * added back. Without that, restoring twice makes a second copy of every
 * wallet, each with its own id, balance and history.
 *
 * BUT "ALREADY ON THE ACCOUNT" IS NOT "ALREADY WORKING HERE", and conflating
 * the two is what was reported on 2026-11-08: "restore on mobile didn't work,
 * it still said that wallet keys need recovery". Reinstalling the app deletes
 * nothing server-side, so on a new phone every wallet is on the account
 * already — and a restore that stopped there skipped every one of them and
 * stored nothing, which is the exact case the feature exists for. A wallet
 * that is on the account but has no keys on THIS DEVICE is adopted: keys and
 * phrase stored against the id the account already has.
 *
 * AND THE DERIVATION IS VERIFIED BEFORE ANYTHING IS CREATED. The phrase and
 * the passphrase must together give the address the file recorded. They
 * normally do — the file could only have been sealed by a passphrase that
 * passed the same test — but a hand-edited file, or one from a build that did
 * not check, would otherwise create a wallet at an address nobody can reach,
 * which looks exactly like a successful restore until somebody waits for a
 * payment that never arrives.
 */
export async function restoreWallets(
  deps: RestoreDeps,
  passphrase: string,
  fileWallets: BackupWalletRef[],
  live: { id?: string; spAddress?: string }[],
): Promise<WalletRestoreReport> {
  const report: WalletRestoreReport = {
    created: [],
    skipped: 0,
    adopted: [],
    noPhrase: 0,
    mismatched: [],
    failed: [],
  };

  const all = fileWallets || [];
  let seen = 0;
  for (const w of all) {
    if (!w || !w.spAddress) continue;
    const title = w.title || 'Wallet';
    // Said BEFORE the work, and awaited so it can be painted first.
    seen++;
    if (deps.onProgress) {
      try {
        await deps.onProgress(seen, all.length, title);
      } catch {
        // A screen that cannot render its own progress must not fail a restore.
      }
    }

    // The wallet as the ACCOUNT holds it now, if it is there at all. A
    // reinstall keeps every server-side row, so this is the normal case and
    // the id here is the one the device has to store keys against.
    const existing = (live || []).find((l) => sameAddress(l.spAddress, w.spAddress));

    // NOTHING TO DO AT ALL — asked FIRST, before any derivation. A wallet
    // that is on the account and already usable on this device is the common
    // case on the phone that made the backup, and deriving its keys only to
    // throw them away would also report a phrase/address disagreement for a
    // wallet that works perfectly well.
    //
    // What "usable" means depends on what the FILE can offer: a web backup
    // carries keys and no phrase, so a device holding those keys has had
    // everything that file could ever give it.
    if (existing?.id && (await alreadyUsable(deps, existing.id, !!w.mnemonic))) {
      report.skipped++;
      continue;
    }

    // ── A WEB BACKUP: KEYS, NO PHRASE ────────────────────────────────────
    //
    // Reported 2026-11-08: "saved backup in web app and restored in mobile
    // and still asks for recovery key… after restore it was saying that the
    // recovery phrase is not there — there is no recovery phrase, just the
    // passphrase!!"
    //
    // The browser generates a phrase at wallet creation, shows it once and
    // never keeps it, so a web file could not carry one — and this treated
    // that as nothing to restore, when the browser was holding exactly what
    // the phone needed. Keys make the wallet scan and spend; only "show my
    // seed phrase" is missing, and the browser never had it either.
    if (!w.mnemonic && w.keys?.scanSecret && w.keys?.spendKey) {
      const stored = await adoptOrCreate(deps, w, existing, w.keys, null, report);
      if (stored === 'mismatch') report.mismatched.push({ title });
      continue;
    }

    // NO PHRASE IN THE FILE FOR A WALLET THAT NEEDS ONE.
    //
    // Counted as `noPhrase` whether or not the account still has the wallet,
    // and that distinction is what made the message lie: it used to count an
    // on-the-account wallet as `skipped`, which the screen reports as "already
    // set up, nothing needed restoring" — said to somebody whose device has no
    // keys, holding a file that could never have provided them. A wallet that
    // genuinely needed nothing has already returned above, at `alreadyUsable`.
    //
    // This is the likeliest shape of the third "restore didn't work" report: a
    // file written by the web app, or by a build from before phrases were
    // carried, or one whose wallet was left out at save time.
    if (!w.mnemonic) {
      report.noPhrase++;
      continue;
    }

    let keys: SilentPaymentKeysLike;
    try {
      keys = deps.deriveSilentPayment(w.mnemonic, passphrase, w.network || 'mainnet');
    } catch (e: any) {
      report.failed.push({ title, message: e?.message || 'Key derivation failed.' });
      continue;
    }
    if (!sameAddress(keys.spAddress, w.spAddress)) {
      report.mismatched.push({ title });
      continue;
    }

    const stored = await adoptOrCreate(deps, w, existing, keys, w.mnemonic, report);
    if (stored === 'mismatch') report.mismatched.push({ title });
  }

  return report;
}

/**
 * Put one wallet's key material on this device: adopt the row the account
 * already has, or create the wallet and then store against it.
 *
 * ONE PLACE FOR BOTH ROUTES, because the only difference between a phone
 * backup and a web one is where the keys came from and whether a phrase came
 * with them. Everything after that — match by address, verify, never
 * duplicate, treat `false` from the keystore as a failure — is the same, and
 * was duplicated across two blocks until the web route needed it too.
 *
 * `phrase` is null for a web backup. The seed is then not written at all,
 * rather than written empty: an empty seed is a wallet that claims to be able
 * to show a seed phrase and then shows nothing.
 */
async function adoptOrCreate(
  deps: RestoreDeps,
  w: BackupWalletRef,
  existing: { id?: string; spAddress?: string } | undefined,
  keys: Omit<SilentPaymentKeysLike, 'spAddress'>,
  phrase: string | null,
  report: WalletRestoreReport,
): Promise<'done' | 'mismatch' | 'failed'> {
  const title = w.title || 'Wallet';

  // THE KEYS MUST ADD UP TO THE ADDRESS THE FILE CLAIMS. For a phrase this
  // was already proved by the derivation; for a web file it is the only check
  // available, and without it a hand-edited file would put working-looking
  // keys on a wallet they do not open — a restore that reports success and
  // leaves somebody waiting for a payment that can never arrive.
  if (deps.spAddressFromKeys) {
    try {
      const derived = deps.spAddressFromKeys(
        keys.scanSecret, keys.spendKey, w.network || 'mainnet');
      if (!sameAddress(derived, w.spAddress)) return 'mismatch';
    } catch {
      return 'mismatch';
    }
  }

  // ── ALREADY ON THE ACCOUNT ─────────────────────────────────────────────
  // Create nothing — that would duplicate the wallet — but give this device
  // what it is missing.
  if (existing?.id) {
    try {
      await store(deps, existing.id, keys, phrase);
      deps.onCreated?.(existing.id);
      report.adopted.push({ id: existing.id, title });
      return 'done';
    } catch (e: any) {
      report.failed.push({ title, message: e?.message || 'Could not store its keys.' });
      return 'failed';
    }
  }

  // A WALLET FOR ANOTHER NETWORK IS NOT RESTORED, it is reported. Creating it
  // would succeed and then vanish: both clients are network-locked and list
  // their own network only, so the row never appears while its keys sit in
  // this device's keystore.
  if (deps.network && w.network && w.network !== deps.network) {
    report.failed.push({
      title,
      message: `it is a ${w.network} wallet and this app is ${deps.network}`,
    });
    return 'failed';
  }

  try {
    const data: {
      title: string;
      sp_address: string;
      network?: string;
      last_height?: number;
    } = {
      title,
      sp_address: w.spAddress,
    };
    // THE NETWORK, WHICH THIS NEVER SENT until 2026-11-09 — and the server
    // defaults `CreateWallet.network` to "mainnet", so every restore that
    // created a wallet created a MAINNET one.
    //
    // Reported as "born at height doesn't get saved correctly to backup file"
    // and "label on SP utxo does not get restored", which are both this. On a
    // signet build the create is refused twice over: `get_backend_config`
    // reads the MAINNET oracle's `min_scan_height`, which is far above a
    // signet birth height, so the clamp raises *"Wallet birth height must be
    // at least N. You entered …"* — the error that report is quoting — and
    // behind it the prefix check refuses a `tsp1…` address "for mainnet".
    // The wallet is then not on the account at all, so every SP coin label
    // has no live wallet to be written to and comes back unplaced: one root
    // cause, both reports.
    //
    // The file knows the answer and always has. The phone's api injected its
    // own NETWORK_LOCK and so hid this from that client entirely; the web's
    // passed the body through untouched, which is the usual one-sided
    // asymmetry — and the fix belongs HERE, because the file's wallet is for
    // the network the file says, not for whichever build is restoring it.
    if (w.network) data.network = w.network;
    // Only when the file has one. A missing birth height is better left to
    // the server's own default than guessed at here: a number invented on
    // this side could sit ABOVE the wallet's first payment, and the resume
    // point only ever moves forward, so nothing would go back for it.
    if (typeof w.lastHeight === 'number' && w.lastHeight >= 0) {
      data.last_height = w.lastHeight;
    }
    const res = await deps.createWallet(data);
    const id = res?.wallet_id;
    if (!id) throw new Error('The server did not return a wallet id.');
    await store(deps, id, keys, phrase);
    deps.onCreated?.(id);
    report.created.push({ id, title });
    return 'done';
  } catch (e: any) {
    report.failed.push({ title, message: e?.message || 'Could not create the wallet.' });
    return 'failed';
  }
}

/**
 * Keys before the seed, and `false` from either is a failure.
 *
 * The keys are what the device scans and spends with, and a wallet that
 * exists without them shows a "Recover Keys" badge rather than working.
 * Ignoring the booleans leaves exactly that, reported as a successful
 * restore.
 */
async function store(
  deps: RestoreDeps,
  walletId: string,
  keys: Omit<SilentPaymentKeysLike, 'spAddress'>,
  phrase: string | null,
): Promise<void> {
  const okKeys = await deps.storeWalletKeys(walletId, {
    scanSecret: keys.scanSecret,
    spendKey: keys.spendKey,
    refundAddress: keys.refundAddress,
    sweepAccount: keys.sweepAccount,
  });
  if (okKeys === false) {
    throw new Error('Its keys could not be stored on this device.');
  }
  if (phrase) {
    const okSeed = await deps.saveSeed(walletId, phrase);
    if (okSeed === false) {
      throw new Error('Its seed phrase could not be stored.');
    }
  }
}
