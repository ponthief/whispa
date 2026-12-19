# Working in this repo

## Never rewrite published history

`git filter-repo`, rebase, amend or force-push against a branch that has been
pushed — most of all `master` — invalidates every clone that already has it.
The person pulling is told nothing useful: they were up to date, they pull, and
git tries to merge two histories whose only common ancestor is months back.
Every file conflicts, even when the tips are byte-for-byte identical.

That happened here on 2026-09-16. A `filter-repo` run stripped ~142 MB of
committed APKs and the force-push gave all 217 commits new SHAs.
`cc27393` and `e3bb831` are the same commit — same message, same timestamp,
same tree `27df3d4` — with different hashes. A pull afterwards merged 158 old
commits against 220 new ones. Nothing was lost, and it was still a mess to
clean up.

**The rule:** do not rewrite pushed history. If the user explicitly asks for it
anyway, that is their call — but the *same reply* that reports the force-push
must carry the re-sync recipe below, because every existing clone is broken the
moment it lands. Saying it later is too late; they will hit it first.

Re-sync recipe, for whoever has a stale clone:

```bash
git fetch origin
git status                  # commit or stash anything uncommitted first

# Local commits whose patch is NOT already on the new master.
# Patch-id matching sees through the rewrite, so re-landed work is not listed.
git log --oneline --cherry-pick --right-only origin/master...HEAD

# Nothing of yours listed (merge commits and any the rewrite touched will be):
git checkout -B master origin/master

# Something of yours listed: save it, then re-point and replay.
git format-patch origin/master...HEAD -o /tmp/mine
git checkout -B master origin/master
git am /tmp/mine/*.patch
```

Never `git pull` a rewritten branch. `pull` merges; the fix is to *replace* the
branch.

## Standing instructions from the user

- **Do not remove or disable anything without asking first.** This covers CI
  workflows, tests, features and files alike.
- **`.github/workflows/build-ios.yml` must not be deleted.** It was once, on a
  misreading of "no need for ios" (which meant "don't extend the new mainnet
  work to iOS"). If iOS CI is ever genuinely unwanted, disable the triggers and
  say so in the file. **That happened on 2026-11-08** (*"we should stop
  building for ios in ci, as not available for iphone"*) — the `push:` trigger
  is commented out, `workflow_dispatch` stays so the project can still be
  compiled on demand, and the file explains both. Nothing now checks that a
  change under `ios/` or to a native dependency still builds, so expect the
  first run after this to need fixing.
- **Never skip, disable or quarantine a test** to get CI green.
- Private keys are never stored SERVER-SIDE: not the BIP-84 key, not the
  passphrase. The device keystore holds the phrase, and since 2026-11-08 so
  does the backup file — see "The backup IS a wallet backup", which is the
  user's own decision and the reason that qualifier is now written out.
- Push notifications must not mention amounts — they pass through Google.
- Web mainnet stays closed to the outside; onboarding is mobile-app only.

## Layout

One `src/` serves both apps. `src/screens/*.tsx` is React Native (Android and
`ios/`), `src/views/*.vue` is the web app, and `src/services/`, `src/stores/`
and `src/api/` are shared. A change to shared code needs checking on both
sides, and a rule enforced in one client usually belongs in the other too.

The backend is the separate `siLNt` repo (an LNbits extension). It is the
authority for anything about money — the clients mirror its rules for a faster
error, they do not define them. When a validation rule changes, change it there
first, then mirror it.

## Checks before pushing

```bash
npx tsc --noEmit            # React Native side
npm run lint                # stale hook closures (see below)
npm run build:signet        # web app
npm run check:signing       # both on-device signers vs the Python
npm run check:nonce         # where a signature's nonce comes from: random aux for Schnorr, RFC 6979 for ECDSA
npm run check:update        # what the update path offers, vs a real release
npm run check:contacts      # a stale saved address is visible and fixable
npm run check:send          # SegWit resolves a BitMail, Send keeps a draft, a Tango request shows anywhere
npm run check:payout        # the Tango change payout says what it takes
npm run check:vue           # a .vue file importing what it calls, and its CSS classes existing
npm run check:admin         # the payout ledger reports earnings and debts apart
npm run check:memo          # the Send memo: 200 characters, one line, device-only, in Activity and the backup
npm run check:limits        # free text has a length limit on both clients, and siLNt's numbers equal theirs
npm run check:keywire       # signing sends no key: the wire, the callers and the call sites, both clients
npm run check:sendwatch     # the send watcher polls only what this account sent
npm run check:spuri         # a BitMail record's SP key is its address's HRP: sp= mainnet, tsp= signet
npm run check:activity      # Recipients only on a send; a confirmed row is not Pending
npm run check:matcher       # the matcher card: token write-only, one mode choice, honest states
npm run check:bitcoin       # the Bitcoin sign is drawn from one set of paths, never typed, and BitMail starts with it
npm run check:lock          # unlocking asks every time
npm run check:slider        # the Send amount slider sets an amount, and only an amount
npm run check:plain         # a fresh plain address stays inside the gap limit
npm run check:qr            # every QR is dark-on-light, with a real quiet zone
npm run check:scan          # a rescan reaches back at least as far as it says
npm run check:catchup       # the catch-up banner cannot rescan what was just scanned
npm run check:colors        # the two colours written in both theme.ts and colors.xml
npm run check:terms         # one terms version, in two repos, behind one tick box
npm run check:apksign       # which key signs a release, answered in one place
npm run check:fdroid        # no proprietary scanner, and push can be left out
npm run check:stealth       # one launcher icon always enabled, and a disguise says it stops alerts
npm run check:device        # a server that cannot answer is not a device that was refused
npm run check:twofa         # a code once per sign-in, and the two refusals told apart
npm run check:seed          # the web keeps the words beside the keys, and shows them only to the account
npm run check:backup        # the backup carries no keys, and refuses what it cannot open
npm run check:offers        # the Tango board: server clock for the countdown, nothing copied from the server, timers cleared
npm run check:pwa           # installable on mainnet only, and no service worker anywhere
cd ../siLNt && python3 -m pytest tests/ -q
```

## Signing sends no key, and nothing used to say so

Asked for 2026-11-21 (*"check that when we sign the tnx in the web app we are
not sending spend keys to the server.. also for mobile"*). **Neither client
sends one.** Both build and sign on the device: a send posts outpoints to
`/tx/prepare` (or addresses to `/plain/prepare`), signs locally, and posts the
signed hex to `/tx/broadcast` (`/plain/broadcast`). Tango posts public scripts
and signatures; PayJoin posts outpoints and a signed PSBT; wallet create posts
`{ title, sp_address, last_height }`.

What the audit found is that **nothing pinned it**. Both api modules still carry
three functions that serialise a private key — `buildTx` (`spend_key`),
`buildPlainSpend` (the BIP-84 chain's keys) and `recoverWalletKeys` (an
encrypted mnemonic and the passphrase) — and the backend still accepts all
three for builds that predate on-device signing. Only the last had a guard
(`check:seed`). A first caller added to either of the others would have sent a
spend key with every other check green, because a signed transaction still comes
out the far end.

`check:keywire` is that guard, three ways. It **loads the real api modules**
against a capturing `fetch` and calls every function a send, a wallet create or a
broadcast goes through with sentinel secrets planted where a careless caller
could pass them (a coin object carrying `priv_key_tweak`, a `meta` carrying a
key); its **controls** call the legacy functions the same way and require the
sentinel to appear, so a blind capture cannot pass. It **refuses any caller** of
the three outside the api modules, and **any other api function whose request
body names a key**. And it reads the **object literals the views hand** to the
Tango, PayJoin, send and create calls, which the wire test cannot reach. All
four mutations it was written against (a caller, a new leaking function, a key at
a call site, `prepareTx` no longer reducing coins to outpoints) fail it.

**What does reach the server, by design**, and is not a finding: the **scan key**
(`scan_secret`) in scan, preview and background-scan calls — it detects payments
and cannot spend them, and `ALLOWED_SCAN` in the check names exactly which
functions may send it; and each coin's **`priv_key_tweak`**, which the server
stores in `silnt.utxos` — it is `t_k`, and the output's private key is
`b_spend + t_k`, so it spends nothing without the spend key. Background scan
stores the scan key server-side only after the user turns it on.

**Removed the same day, on the user's instruction (*"yes, remove them"*):** the
three functions in both api modules, and the three backend endpoints they called
— `POST /tx/build`, `POST /plain/spend`, `POST /wallet/{id}/recover-keys` — with
their request models. That makes "the server never sees a spend key" true of the
server and not only of our two clients: a script holding an admin key can no
longer hand it one, it would be a 404. The cost is the one that was named: an
installed build that predates on-device signing can no longer send, and must
update. siLNt `tests/test_no_key_endpoints.py` holds the server half (the routes
and models stay gone, and no handler reads `data.spend_key` or `data.keys`);
`check:keywire` now holds the client half as **absence** rather than "nothing
calls it", and still drives the live paths against a capturing fetch.

The signing **helpers stay** — `build_transaction`, `build_plain_transaction`,
`plain_address_for_key`. `helpers/_*_signing_fixtures.py` runs them to generate
the vectors `check:signing` holds both clients to; they are the reference
implementation, not the endpoint.

**The create path went too (2026-11-21, *"yes, remove the create path too"*).**
`POST /wallet` used to derive on the server when a client sent no `sp_address`: it
took a `mnemonic` (or generated one) and a `passphrase`, and answered with
`scan_secret`, `spend_key` and the `mnemonic`. It now needs an address and
answers 400 without one, returns `{ wallet_id, sp_address, last_height, network }`
and nothing else, and `CreateWallet` **refuses** a body carrying a non-empty
`mnemonic` or `passphrase` with a 422 that says to update the app — refuses
rather than ignores, because ignoring would still have carried the secret here.
`PUT /wallet/{id}` takes the same model and the same refusal. The phone's
`createSilntWallet` lost its `mnemonic` and `passphrase` parameters and
`CreatedWallet` its key fields; the web's is a pass-through, and `check:keywire`
pins both. An empty `passphrase` still passes, so a build that always sends the
field does not break. siLNt `tests/test_no_key_endpoints.py` runs the model for
real and reads the handler.

**What is still server-derived, and is not a user wallet:** the admin's
*Generate payout address* for the **instance's own** Tango change address
(`/admin/tango/change-address`, shown in `AdminView.vue`). The operator gets a
mnemonic for the instance's address and the server discards the spend key. That
is the instance's key, shown once to its operator, not somebody's wallet.

## WhiSPa is not a Lightning wallet

There is no LN balance, no bolt11 to receive, no invoice to pay, and no
`LIGHTNING_ENABLED` flag. That surface existed, gated off, and was removed on
2026-09-30 rather than finished: a Silent Payments wallet that also keeps a
custodial Lightning balance is two products, and the second one is somebody
else's.

Lightning has exactly one place here, and it is not a wallet. A Tango round
leaves a change output, which is the strongest remaining linkability problem
in the protocol — its value is fixed by the round's arithmetic, so spending it
later identifies which of the two identical shares were yours. A user may give
a **Lightning address** for that change to be sent to instead, minus a service
fee; the output itself goes to the instance's SP address. Their money leaves
over somebody else's network to an account this app never touches.

So: `helpers/tangopayout.py`, `helpers/lnaddress.py` and the Tango payout path
are Lightning. Anything that would give a user a balance here is not.

`check:payout` holds that one setting to five things, each of which has a way
of going wrong quietly. It must say **when** — the change goes out once the
round's transaction confirms, not when the address is saved, and that gap is
what makes a payout look lost while it is only pending — rendered before the
input, not after it. The
**threshold comes from the server**, because a number written into a client is
one the backend can change underneath it, and the user reading the stale one
is the one it applies to; no fee figure appears in either client at all (the
fee paragraph was dropped on 2026-10-01 — it was arithmetic in front of a
one-line decision). It is **mainnet only, by the server's say-so**
(`offered`), never a client-side network check: a Lightning address is a
mainnet endpoint and signet change is worthless, so routing it would have the
instance paying real sats for faucet coins.

**Off mainnet the change stays on chain**, in its owner's own wallet, and that
needs no code of its own — `payout_offered` false makes `tango_payout_ready`
false, makes `_tango_routes_change` false, and the client derives its own
change script and keeps the coin. It is what every round did before this
feature existed.

**It stays mainnet-only** (2026-10-15, on the user's instruction). Two
attempts to widen it are recorded in siLNt `helpers/tangopayout.py` because
both looked reasonable and both are refused. An **NWC** connection to a wallet
somebody else runs (Coinos) could be asked which chain it is on — removed,
because this instance pays from a local Lightning node through LNbits and from
nowhere else. Reading the chain **off the invoice** — BOLT 11 names it — kept
its check (`helpers/bolt11net.py`, immediately before the payment, prefixes
matched longest-first because `lnbcrt` starts with `lnbc`), but as a last line
in front of the money rather than a licence to offer the setting off mainnet:
it should never fire, and it is what makes the rule a property of the code
rather than of one constant. A third attempt needs an answer to "what pays the
invoice", not a narrower refusal.

The last two are the same bug from both ends. **Turning it off keeps the
address** — it used to `DELETE` the row, which made the setting a one-way
door: the only way back on was remembering what had been typed, in front of an
empty field that did not say whether anything had ever been saved. `enabled`
is now what a round reads, the address outlives the decision, and forgetting
it is a separate button. The other end matters more: **a payout already owed
must ignore the switch.** By the time `enqueue_tango_payouts` runs the round
has routed, the change output has paid this instance and the value is owed;
reading `enabled` there would strand somebody's money because they turned a
future-rounds setting off. Two tests assert that direction, by lines of code
rather than by prose, because the comments at both sites mention `enabled` to
say exactly this.

There is a third way into the same stranding, found on 2026-10-05 and shut
before it happened: `enqueue_tango_payouts` finds the change output's vout
**by `a_change_spk`**, and skips a side whose script is missing. So anything
that clears that column on a broadcast round — `purge_tango_side` was about
to, removing a wallet — loses a payout for a round that has already routed.
The value is owed whatever the user has since done with their wallet.

And it lives on the **Tango screen, and only there**. It was in Settings as
well for one commit, on the reasoning that an account setting belongs with the
account settings; two screens answering the same question, with nothing to say
which one you had last used, was worse than one screen you have to go to. The
card (`TangoPayoutCard`) and the panel (`TangoPayoutPanel.vue`) stay as
components anyway, because that experiment is what a second copy of the markup
turns into.

The copy is short on purpose and the order is load-bearing: why (the change is
the linkable part, send it to yourself over Lightning), then when it is sent,
then when the answer is *taken*, then the minimum, then "Save your Lightning
address below" directly above the field. Five lines, each held to one sentence
by a test.

The third one earned its place on 2026-10-03. Each side's answer is
snapshotted at the moment that side JOINS — the proposer's at propose, the
other's at accept — because the output set is what both signatures commit to,
and re-reading a live setting between them would leave the two holding valid
signatures for different transactions. Round `7e180d9e…` paid one side's 716
sats of change over Lightning and left the other's on chain, correctly: that
side had turned the setting on after making the offer. Nothing anywhere said
so. The round card now renders `changeDestination` — "Your change is sent to
your Lightning address" or "stays in your wallet" — **from the round's own
flag, never from the setting**, because those two disagree in exactly the case
worth reporting; a round predating the flag gets a blank rather than a guess.
`check:signing` still bans `a_payout`/`b_payout` from everything in the
clients except that one display read, and separately bans it from the signing
path, because what to derive, withhold and sign must keep coming from the
device's own record.

There is no longer a line saying the change output pays the instance rather
than the user. It was there, at two sentences and then one, and was cut on
2026-10-01 at the user's explicit instruction after being raised twice. What
that costs: if the Lightning leg fails permanently the coin is the instance's
and the user holds a claim, not a coin — so the honest disclosure of that is
the payout ledger, the retry, and the failure notification, not the setting.
Do not re-add prose about it without asking.

Swaps are unaffected — Boltz creates its invoice against an LNbits wallet the
account already has, through `getLnbitsWallets`, and never used the payment
API that went.

`lint` does NOT cover `.vue` — it is `--ext .ts,.tsx`, and
`eslint-plugin-vue` is not installed — and `vite build` compiles an SFC
without resolving the identifiers in it. So a `<script setup>` calling
`computed()` without importing it builds clean and dies at runtime with
"computed is not defined". That shipped to the admin portal's System Settings
page on 2026-10-01: the build passed and the page was dead on arrival.
`check:vue` is the narrow replacement — it knows the names that come from
'vue' and checks a file calling one imports it. Not a general
undefined-variable check, which would need real scope analysis to avoid
crying wolf.

It catches one more thing for the same reason, added 2026-10-06 after it
shipped: **an immediate watcher reading a binding declared below it**.
`watch(x, cb, { immediate: true })` and `watchEffect(cb)` run their callback
synchronously during setup, so placed above a `const` they touch they read it
in its temporal dead zone — and the page dies on load with *"Cannot access 'g'
before initialization"*, `g` being whatever the minifier called it, which
tells the reader nothing. Narrow on purpose: only those two forms, only
top-level `const`/`let` in the same block, and only a reference literally
below its declaration in source order. That is the whole of the bug and needs
no scope analysis.

It also checks that every `text-`, `badge-`, `alert-` and `btn-` class a
`.vue` file uses is defined in `src/style.css`, for the same reason: nothing
else did. `text-amber` was used ten times across four views and never
defined, so every one of those warnings rendered in the body colour —
alongside `text-center`, `text-error`, `text-yellow` and `btn-warn`. An
undefined class name is not a build error, not a lint error, and not visibly
wrong unless you know what it was meant to look like. All five are defined
now.

**Two more CSS failures of exactly that shape**, both shipped on 2026-10-29 in
one commit and both found by the user rather than by any check:

**A `<button>` does not inherit the page's text colour.** It defaults to the
UA's `buttontext`, which computes to `rgb(0, 0, 0)` — black on a `#0e1318`
card. The wallet card's new balance tabs set a font size and weight and no
`color`, so both figures rendered, correctly, and could not be read. Any
`<button>` carrying content rather than a label needs `color: var(--text)`
stated.

**`.card` is `overflow: hidden`** (`src/style.css:76`, for its rounded
corners), so an absolutely positioned child hanging below its anchor is
clipped at the card edge and simply is not there. The ⚙ menu was built that
way and showed one item: Edit fitted, Background and Delete were cut off with
no error, no scrollbar and nothing in the DOM to suggest a problem. The menu
sits in normal flow now and cannot be clipped at any card height. Both were
confirmed in Chromium against a cut-down repro of the real rules — the
quickest way to settle a "why is this invisible" question, and it needs no
login.

`check:admin` covers the Tango payout ledger, which is an earnings report and
a liability report in one page. It refuses three ways that could mislead:
counting fees on payouts that never went out (the instance is holding the
whole change, not earning part of it); showing what is owed as if it were a
balance; and showing the user's *current* Lightning address rather than the
one the payout was actually sent to, which is the entire reason the address is
stored on the payout row.

`check:lock` is about one weakness and one fix for it that does not work.

react-native-keychain 8.2.0 generates the app lock's keystore key with a
**five-second authentication validity window**: after any device
authentication — including unlocking the phone — the key is readable again
with no prompt. `services/appLock.ts` rests on "a successful read means the
user authenticated", so inside that window the read succeeds having asked
nobody anything and the lock screen can open on a tap. It is open at exactly
the moment that screen is shown, which is how pressing **Try again** let a
user straight in (2026-10-02).

**Do not close it by patching the key spec.** That was tried the same day —
`setUserAuthenticationParameters(0, …)` on R+, `…ValidityDurationSeconds(-1)`
below — and it locked every user out of their wallet.
`DecryptionResultHandlerInteractiveBiometric` raises its prompt with **no
`CryptoObject`**, so a biometric success authorises nothing, the retried
decrypt throws `UserNotAuthenticatedException` again, and the prompt loops
forever. The window is the library's only mechanism for authorising the key.
Every device that unlocked once on that build rewrote its sentinel into a key
nothing could read. `check:lock` refuses that patch, and the `postinstall`
hook that applied it, coming back.

Closing it properly needs a keychain whose prompt carries a `CryptoObject`.
Until then it is a five-second weakness in the biometric path; the in-app PIN
is a separate mechanism and is unaffected.

What does work, and what `check:lock` keeps: a read is a pass only if it came
back from the auth-binding storage **and** decrypted to our sentinel
(`storageEnforcesAuth`), because the OS silently downgrades to a storage that
needs no authentication when biometry is unavailable at write time.

`sentinelKeyIsBroken` finds the marker the broken build left and
`rebuildSentinel` replaces the key, on mount — a repair behind an unlock can
never run, because the key is what is unreadable. Rebuilding is not a way past
the lock: writing a sentinel needs no authentication, but the key it writes
still has to be READ to unlock, which still raises a prompt.

The app lock is the ONLY thing in the wallet written with an `accessControl`,
so all of this reaches nothing else — `check:lock` asserts that too, because a
second one would start demanding a prompt per use, which for a wallet key
would mean one per signature.

## Where a signature's nonce comes from

Asked 2026-11-28 (*"when whispa signs tnx a nonce is generated.. can we check
that it is done properly?"*). **It is done properly; nothing was changed in the
signers.** Two signers, two rules:

- **Taproot (Silent Payments, Tango, PayJoin): BIP-340 Schnorr** through
  `@noble/curves` 1.9.7 `schnorr.sign(msg, key)` with **no aux argument**, so the
  library draws 32 fresh bytes per signature from `randomBytes` and forms the
  nonce as `hash(key XOR hash(aux) || P || m)` as the BIP says. It also verifies
  its own signature before returning (`Invalid signature produced`), which is the
  fault-injection guard the BIP recommends. The signatures differ run to run; that
  is expected, and it is why `check:signing:sp` verifies a signature rather than
  comparing bytes to the Python.
- **SegWit (BIP-84 P2WPKH): ECDSA, RFC 6979**, deterministic (same key and message
  give the same signature), low-S, then Bitcoin Core's **low-R grinding** with a
  32-byte little-endian *counter* as the RFC's additional data, up to 200 tries.
  That matches embit's `sign(grind=True)` byte for byte, which `check:signing:plain`
  holds (it compares `tx_hex`). Randomness would be harmless there; a constant
  "extra" would be the bug.

**The generator fails closed.** `randomBytes` throws `crypto.getRandomValues must
be defined` rather than falling back; the phone gets `getRandomValues` from
`react-native-get-random-values`, imported first in `index.js`. Its one insecure
case (Chrome remote debugging in a dev build) is the one `spKeys.secureRandomUnavailable`
already refuses for seed generation; a signing attempt there would throw or, at
worst, use a weak aux on a dev build, and a weak aux still leaves the
message-and-key-bound nonce unique per message. No signing file uses `Math.random`.

`check:nonce` pins it: no `schnorr.sign` call passes aux bytes, `extraEntropy` comes
only from the grinding counter, grinding is bounded, the polyfill stays the first
import, and none of the four signing files touches `Math.random`. The control that
matters (a constant aux passed to `schnorr.sign`) was run and fails it.

**Not verified:** on a device. The RN RNG is read from the library's source and the
polyfill's wiring, not exercised on Hermes.

## The Tango board is adverts, not locks

Asked for 2026-11-25 (*"a Tango feature where users will be able to post their
Tango offers. Separate tab on Tango page where there will be username, amount
and coinsplit"*), after the three costs were set out first — security, loss of
anonymity, and locking the maker's coins. Decided: **option 2** (the offer holds
no coins), **fixed denominations**, **connections only by default**, **offers
expire after 21 hours** with a **live countdown on the page**.

**An offer is an advert, not a round.** It names a denomination and a coin split
and holds NO coins. A taker answers it with the ordinary `POST /tango/rounds`
carrying an `offer_id`, so the maker's coins lock only when the maker **accepts**
— not by being on the board, and not by a stranger proposing. The other shape
(the maker posts with coins, so they are locked for the offer's whole life) was
set aside for exactly that. siLNt `helpers/tangooffers.py` is the authority and
is pure; `GET /tango/offers` hands the clients the amounts, the coin splits, the
visibilities and the lifetime, so **nothing is copied into either app**
(`check:offers` fails on a lifetime or an array of amounts in a client).

- **The one hole in the connection rule.** Propose still requires an accepted
  connection for every round without an `offer_id`. With one, the server checks
  the proposal against the live offer instead: open, same network, the maker
  named, not your own, visible to you, same amount and split. Every refusal that
  could tell a stranger something about the maker reads the same — *"That offer
  is gone."* — so an offer that exists but is not for you cannot be told from one
  that does not exist.
- **Denominations are multiples of 6**, 60k to 6M (60k, 120k, 300k, 600k, 1.2M, 3M,
  6M; the first list started at 12k and 30k and the user judged those too small to
  be worth a mix — the floor is one entry in `DENOMINATIONS`).
  Every output of a Tango is the same size, so an amount has to divide by the
  coin split, and the board offers 1, 2 and 3: the obvious 1-2-5 ladder never
  divides by 3. The planning test found it; `tests/test_tango_offers.py` plans
  every amount at every split.
- **Visibility is per offer and defaults to connections.** "Anyone" shows one
  line of warning: whoever you mix with sees which outputs are yours. That is the
  honest cost of matching strangers — a Tango hides the mapping from chain
  observers and **never from the counterparty**, so one attacker with several
  accounts taking every open offer learns the mapping for all of them. Nothing in
  the protocol can fix that; the board only makes it a choice.
- **Offers are deleted, not marked**, when they are taken, withdrawn or expire,
  and with the last wallet on that network or the account. Who wanted to mix
  what, and when, is metadata this wallet does not keep. The sweeper deletes
  expired ones; the list filters on the clock too, so a late sweep shows nothing.
- **The bounds** that stand in for locking worries: 3 open offers per user, 3
  waiting proposals per offer, 3 waiting board proposals per taker, a rate limit
  on posting and on the list, and a **fee-rate cap on board proposals** (twice the
  fastest recommended tier, floor 5 sat/vB) because the proposer sets the rate and
  the maker pays half. The maker's coins are checked at post and at proposal, so
  the board does not fill with offers nobody could honour — a sanity check, not a
  guarantee.
- **Accepting closes the offer** and cancels the other proposals against it
  (`offer taken`); **withdrawing** cancels the waiting ones (`offer withdrawn`),
  because each holds its proposer's coins. **Expiry does not cancel** what was
  already proposed: those keep the round's own 24 hours, so a proposal made in an
  offer's last minute can still be answered. `tangoTurns.cancelledLine` words both.
- **The countdown is measured on the server's clock.** The list carries `now`; a
  client keeps `server_now + time since the fetch on its own clock`, so a device
  with a wrong clock still shows the right time (`services/tangoOffers.ts`,
  `secondsLeft`, run by `check:offers` with a clock a year out). It ticks each
  second only while the Offers tab is open and refetches when a row runs out.

### Abuse: what stops a board of fake offers (2026-11-25)

Asked as *"how do we tackle spam: user creating hundreds of fake offers?"*. One
account cannot — 3 open at once, 10 posts an hour, a duplicate refused, real
coins needed at post and at proposal. The real threats were three, and the worst
is the **taker's**: in this design the proposer's coins lock at propose and the
maker's do not, so a maker who posts and goes quiet holds other people's coins.

- **A board proposal has 2 hours to be answered** (`ANSWER_WINDOW_SECONDS`), not
  the round's 24. **Accepting no longer restores the full day** (2026-11-29, see
  "A taker who backs out" below): each later step has its own two hours. The
  2-hour answer window was told to the taker on the form and no longer is.
- **Strikes.** A board proposal that expires still `PROPOSED` is a strike against
  the maker (read before the sweeper changes its status, or none would ever
  count). 3 in 24 hours takes their offers down and pauses posting until the
  oldest has aged out (`suspended_for`, counted down on the server's clock).
  Declining is an answer and never a strike. Strikes older than the window are
  deleted by the sweep.
- **One wallet, one cap, across accounts.** The same seed imported into several
  accounts passes the funding check in each, so offers are also counted on the
  wallet's SP address (`tango_offers.sp_address`). Done at the board and not as a
  uniqueness rule on wallet creation, which would be an oracle for which
  addresses are registered.
- **The operator:** a per-network switch (`tango_board_enabled`, saved with the
  Tango settings; off lists nothing, refuses posting and answering, touches no
  round already proposed), and on the admin Tango page every open offer with
  *Take down* and *Ban from board*, and the banned with *Let back on*. Banning
  also takes down what they have up; an accepted round is two people's and is left.
  A ban and strikes are removed with the account.

**Deliberately not built:** blocking one taker (a maker's only answer to a taker
they dislike is to decline, which is free); gating "Anyone" offers on account age
or a first completed Tango (held until there is evidence of abuse — it would make
the feature worse for new users first); and per-IP limits (the limits are on the
account and the wallet, and a header-forgeable IP is the wrong thing to lean on,
as the signup limiter's note says). Revisit the last two if the board is abused.

**Copy the user removed or set on the Offers screen:** *"Your coins are not held
while an offer is up."* is gone from both clients (*"not needed"*) and
`check:offers` asserts it absent; the **visibility choice is the same chip as the
amounts**, the chosen one outlined and tinted (a solid orange button for one
option and a grey one for the other read as "this is the action" rather than "this
is selected"); **Post offer is centred**; and there is a **Refresh** button, which
the Partners tab already had.

### An offer's state is shown, not just "available" (2026-11-27)

Reported as *"when offer is taken, in the screen it still shows that offer is
available and that maker can withdraw it, on web"*. An offer stays up until its
maker **accepts** a proposal, so between a taker pressing Take and the maker
answering it is neither plainly available nor gone — and the screen said only
"available" and "Withdraw". The server now says more, and both clients show it:

- **The maker's own offer carries `waiting`** (how many proposals are waiting) and
  shows *"1 proposal waiting"* with an **Answer** button to Rounds. **Withdraw asks
  first** when anything is waiting, because it cancels what is waiting and frees
  that taker's coins.
- **Everyone else's view carries only `busy` and `proposed_by_me`**, never a count:
  who is asking a maker is not for strangers. A proposer sees *"You proposed.
  Waiting for them."* in place of Take; an offer with all 3 places taken reads
  *Busy*. One person cannot hold two places on one offer (the first is still
  waiting, and a full offer would otherwise say it was full when one place is theirs).
- **After the maker accepts, the offer is deleted** (it always was), and the board
  now notices: it reloads when a round's id or status changes, and it **polls every
  10 seconds** while the Offers tab is open — it was 30. A change made on another
  device (the taker proposing, the maker accepting on a phone) reaches a page only
  through a poll, so the period is how long an offer can be wrong on screen.
  `check:offers` pins the poll period, the reload, the states and the confirm.

**Not verified on a device:** the phone screen was type-checked, linted and
pinned by `check:offers`, and the web page was driven in Chromium against a
stubbed backend (post, withdraw, take, the locked form, the proposal body, the
timers ticking) — but there is no React Native renderer here, so the phone's
layout has not been seen. **Deploy siLNt first**: a client against a server that
predates the board says offers are not available, which is true.

### Tango round copy, cut to the act (2026-11-28)

Asked as *"these are all the texts from tango screens... too long!!!.. cut all
of it"*. Gone from both clients: the match panel's *"Your change would be N.
Change plus a share adds up to what that side put in, which is often enough for
someone to tell the two outputs apart"* (now **"Change to receive is N sats."**);
the round row's *"Your side had change. An observer can often work out which
output is whose"* (`changeLine` is deleted; only the clean-round line remains,
inline); the **next-step prose** in `turnLine` (*"…approves, then you complete
it"*, *"Complete broadcasts the transaction. That is the last step, and it
cannot be undone."* — now *Choose your coins to match the offer.* / *Approve
it.* / *Complete it.*); *"Your change stays in your wallet."* on a round row
(`changeDestination` returns null for an on-chain round); and *"Both shares are
the same size, so nothing on chain says which is yours"* from the Sent toast.
`check:signing:display` asserts each absent.

**Know what that costs:** the Lightning-routed line (*"Your change is sent to
your Lightning address"*) stays, so the one disagreement worth reporting (a
setting switched on after joining) still shows; but a round whose change
stayed on chain now says nothing, so the two cases are no longer symmetric. The
irreversibility of Complete is carried by the button's name and its confirm
modal only. The *Waiting for X to approve it* lines were kept that day and cut
the next (see below). The payout setting's own *"stays in your wallet"* copy
(`TangoPayoutPanel`/`Card`, pinned by `check:payout`) is untouched.

**Second pass, the same day** (*"text in step 4 of 5 is too long!!!"*, and a list):
`turnLine` is **empty when it is not your turn** — the status beside it
("You approved it") already says whose move it is, so *Waiting for X to complete
the Tango round.* is gone, and so are the other two waiting lines; a row prints
the status and, only on your turn, one short instruction. Also gone: the *"You can
cancel this round under Rounds…"* line in the propose confirm and in the toast
(**"Offer sent."**), the **Sent** toast's txid (**"Sent. Check History for the
status."**), the banner's change commentary (**"Offer matched."**), the *Not this
one* button on an answered offer (leaving the CJ tab drops the offer instead, so
the form is never stuck on one), and *Anyone here can propose to you…* on the
Offers form (now **"Any WhiSPa wallet user."**, so the one line that told a poster
whoever they mix with sees which outputs are theirs is gone from that screen).
While a Match panel is open the other rounds' **Match** buttons are disabled;
switching silently dropped the first selection and re-enabled its button, which is
what was reported as a bug. `check:signing:display` asserts each of these absent.

**Matching a round cancels the proposals its coins can no longer fund**
(siLNt `_cancel_unfundable_proposals`, called at the end of `/accept`): another
PROPOSED round waiting on the same user is cancelled with the reason
`out of coins` when it can no longer be matched with what is left, and its
proposer is notified. Left alone, a proposer's coins stay locked for the round's
whole window while nobody can answer it. **The test is the round's own `plan()`,
not the board's margin** (`_tango_can_still_match`: the user's free coins
largest-first, a growing handful at a time, against the real first side). The
first version used the board's `can_fund` (amount plus 2,000 sats) and did NOT
cancel a second round the user could not match, reported 2026-11-28, because
"amount plus a margin" is not "amount plus this side's half of the fee" at a real
fee rate (`test_the_boards_margin_is_not_enough_to_match_a_round`). It cancels
only when no handful of free coins works, and never raises, since the accept has
already succeeded. The wording is `cancelledLine`'s, from either side.

**Reported and not reproduced:** *"if 2 users have 2 offers going, the latest one
had Match… Refresh didn't help but F5 did."* The server list, the role per round
and the watcher were read and nothing there explains a state only a reload
clears; the page-level state a reload resets (`matchFor`, the offer form) was
tightened above. If it recurs, note which round showed Match and for whom.

**Take and Post are disabled by what the user can afford, and "Anyone" reads
"Public"** (2026-11-28: *"user who has only 12K sats is able to Take public offer for
60K… should still see it, but Take button should be disabled… 12K sats user should
have Post button disabled"*). `GET /tango/offers` carries `affordable` on every
offer that is not yours and `affordable_denominations` for the board, from ONE sum
of the user's free coins through the board's own `can_fund`; the clients draw them
(`board.canTake`, `board.canPost`) and add nothing up, and an older server that
sends neither reads as yes (it still refuses at propose and post). The offer stays
listed. A Post that cannot be afforded says **"Not enough coins."**, because a
disabled button with no word is a dead control; Take says nothing, as asked. The
new-offer form starts on the first amount the user can afford. The wire value
stays `anyone`; only the label changed (`visibilityLabel`). Also cut: *"They have 2
hours to answer."* (it sat beside "19h left", two clocks for one offer), the
*Answering the offer of* label (the field says **Partner** and the name) and the
offer's own countdown beside it. **Know what that costs:** the 2-hour answer
window is now told to nobody who takes an offer. `check:offers` asserts each cut
absent.

**Take re-checks the offer with the server before it opens the form**
(2026-11-28: *"when offer is withdrawn, but other user hasn't refreshed and clicks
Take, it takes him to select coins.. it should check that offer is still valid"*).
The board is polled every 10 seconds, so a withdrawn, taken or filled offer stays
on screen for up to that long and Take opened the form on it; the user found out
only at Send offer, after choosing coins. `takeOffer` now fetches the board first
and `stillTakeable` (shared) opens the form only for an offer that is in the fresh
list, not busy, not already proposed to, and still affordable; otherwise it says
**"That offer is no longer available."** and the list is replaced with what the
server just said. A board that cannot be fetched fails closed with its own error.
It is a check, not a lock: the offer can still go between this and Send offer, and
the server's refusal there (*"That offer is gone."*) stays the authority. It costs
one board read per Take against a limit of 60 a minute.

### Who has the move, and offers the maker can no longer fund (2026-11-29)

Asked as a list. **Copy:** the connection request's *"They have to accept before
either of you can propose a Tango…"* is gone on both clients; *Add someone by
their WhiSPa username…* is **"Enter the WhiSPa wallet username of person you want
to Tango with."**; the approve toast *"Approved. Waiting on the other side."* is
**"Approved. Tango move is now on <name>."** (`approvedLine`); and the web banner
*"1 Tango waiting on you — it expires if nobody acts."* is **"Tango move from
<name> is on you."** (`waitingOnYouLine`, from `tangoPendingNames` in the watcher).
The banner counts **people, not rounds** (an offer with two proposals against it
is two names; the same name twice is one), joins them "a, b and c", and carries no
number. **Know what that costs:** the banner no longer says the round expires. The
phone has no persistent banner, only the nav badge and the push text, which were
not changed. `check:signing:display` pins each of these, absence and presence.

**An offer its maker can no longer fund comes down** (siLNt
`_take_down_unfundable_offers`, called after `/accept` and after `/propose`, the two
places a user's coins go into a round). Reported as an offer that "cannot be taken"
staying on the board after its maker's coins went into another Tango. It uses the
board's `can_fund` against the maker's free coins (the same sum `affordable` uses),
closes each offer that fails through `_close_tango_offer` with reason
`out of coins`, and never raises. **This reading of the report is an inference**: the
report did not say whether the unavailable offer was the maker's (coins locked) or
the taker's (`Take` disabled by *their* affordability, which is by design and still
listed). If the second was meant, nothing here changes it.

**Posting without coins says "No available coins for new offer."**, and that check
now runs **before** the duplicate check. It used to run after, so a maker whose
stale offer was still up was told *"You already have that offer up."*, the wrong
question. The client's own *"Not enough coins."* on a disabled Post is unchanged.

### A taker who backs out after the maker matched (2026-11-29)

Asked as *"if the public offer is made, the taker has funds locked and only maker
can cancel it… or add a penalty fee"*, and **neither was built as asked**, for
reasons worth keeping. Locking the taker in does not deter ghosting (a ghoster
never cancels, they just stop), takes the honest exit away, and lets a maker who
stops at the last step hold the taker's coins with only the maker able to end it;
a cancellation fee cannot be collected because a cancelled round has no
transaction and the server holds no money (it would need an escrow bond, which is
custody, or a prepaid Lightning invoice, and Lightning has one place here).
**Decided instead, and confirmed ("yes build 1-3"):**

1. **Each step after the match has two hours** on a board round
   (`STEP_WINDOW_SECONDS`, siLNt `helpers/tangooffers.py`), not the round's day:
   the taker's approval from the match, and the maker's completion from the
   approval (a fresh window, so what is left of the first is not all the maker
   has). An ordinary round keeps its day. A ghost now locks the maker's coins for
   two hours at most. **Know what that costs:** a maker who is away for more than
   two hours between the taker's approval and completing loses the round, and a
   slow taker has two hours from the match.
2. **Taker strikes** (`tango_taker_strikes`, m049, its own table so the maker's and
   taker's are never counted as each other's). A strike is a board round the maker
   had matched (`ACCEPTED`) that the taker then **cancelled** or **let run out**.
   Cancelling before the match is free, and so is cancelling after the taker has
   approved, which is the way out of a maker who stopped answering. Three in 24
   hours (the maker's limit and window, `suspended_for`) pauses taking: a board
   proposal is refused with *"Taking offers is paused. You can take again in …"*
   and `GET /tango/offers` carries `take_suspended_for`. Proposals to connections
   are never affected. **Known limit:** a taker who cancels at `ACCEPTED` because
   the maker's matched coin was spent meanwhile is struck for it; nothing here can
   tell that from walking away. Not done: a strike for a maker who stalls at the
   last step (the two hours bound it).
3. **A one-line warning where somebody takes an offer** (*"Backing out after they
   match counts against you."*, `BACKING_OUT_WARNING`), with no number in it: the
   limits are the server's. A paused user sees the line and a disabled Take, and
   Take re-checks the pause with the fresh list before opening the form.

`check:offers` pins the clients (the pause on the server's clock, Take disabled,
the warning, no limit copied in); siLNt `tests/test_tango_offers.py` pins the
windows, who is struck, the pause at propose and the table. Deploy siLNt first: it
runs migration m049.

### Proposals, a shortfall that says what it is, and a coin in a Tango cannot be frozen (2026-11-30)

**Vocabulary (asked: *"change Offers in Tango to Proposals on buttons and text..
button Post should say Propose"*).** A maker's board entry is a **proposal**; the tab
is *Proposals*, the cards are *New proposal / Your proposals / Open proposals*, the
button is **Propose**, and the toasts, confirms, errors, admin board card and the
server's refusals and pushes all say proposal. The round flow follows (*Send Tango
proposal*, *Proposal sent.*, *Proposal matched.*, *sent the proposal*). **What a taker
sends back is now a "response"**, so the two never share a word: a maker's card says
*1 response waiting* where it said *1 proposal waiting*, and *"Posting is paused
because responses to your proposals went unanswered"*. **Not renamed, on purpose:**
the wire values (`reject_reason` `offer taken` / `offer withdrawn`), the routes,
`offer_id` and every identifier, because they are state in rows and files that
already exist. The server's "No available coins for new offer." that was dictated
word for word the day before is now "…for new proposal.", which follows the later
instruction. `check:offers` asserts the old words absent from both clients.

**A shortfall says required against selected, and offers no smaller amount**
(*"there can't be smaller amount.. just want text what is required vs. selected"*,
said twice). `plan()` (both twins) said *"…agree a smaller amount"*; a proposal has
one amount. Your own side short reads **"Required N sats, selected M."**; only the
other side short reads **"Required N sats, they selected M."** **The reader's own
side is checked FIRST**, which is the second report: both sides pay the same fee
share, so a proposer and a matcher who each put in 36,000 for a 35,750 round are
both short by the same 28 sats, and checking the proposer first told the matcher
*"Required 36028 from them, they put in 36000"* about someone else while their own
selection was just as short. An earlier version added *"Fewer coins lower the fee"*;
it was true (the fee grows with every input, so a matcher who brought two coins
raised the proposer's share past the 250 sats of room their one coin had) and it was
called nonsense, so **there is no advice in the message**. **Know what that costs:**
a matcher who adds coins to cover their own side raises the fee, and can then be
told the *other* side is short with nothing saying that one larger coin would have
worked. `check:signing:tango` runs the both-short shape and pins the order.

**A coin a live Tango holds cannot be frozen** (*"when user selects coins and makes an
offer, he can freeze the coins"*). `PUT /utxos/{txid}/{vout}/frozen` refused nothing,
so a proposer could freeze the coins their own proposal had reserved and take them out
of the spendable set the round's checks read. It answers 409 *"Coins cannot be
Frozen while in Tango."* for a reserved coin when freezing; unfreezing is
never refused. **The refusal clears itself after four seconds** on both Coins screens
(`flashError`; every other error there still stays until something clears it),
where it used to sit until a reload (2026-11-30). **Server-side refusal only:** neither Coins screen hides the button for a reserved
coin (they do not know the reserved set, see "Spendable means unfrozen"), so the user
meets the refusal rather than a disabled control. *Freeze all dust* on the phone stops
at the first refusal if a dust coin is in a Tango.

**A matcher is limited by how many coins it brings, never by how much** (2026-11-30:
*"user has selected 122665 sats of coins and tango is for 35750 sats.. he still is
unable to match it!!.. Required 36201, they selected 36000.."*). Both sides pay half
of ONE fee and the fee grows with every input, so a proposer funded by a single
36,000 coin has 250 sats over a 35,750 round and its half of the fee passes that the
moment the matcher brings a second coin or two. The matcher's total is irrelevant;
the message "Required 36201 ... they selected 36000" was true about the proposer and
read as a statement about the matcher's 122,665. `maxMatcherCoins` (TS) /
`max_matcher_coins` (Python) is the most coins the proposer's own coins carry, and a
matcher over it is told **"You must only select N coins."** (1: *"…1 coin."*; 0: *"This Tango
cannot be matched."*) by both clients' match preview and by
`/accept`, which falls back to the shortfall only when the matcher is within the limit.
The line over the coin list, which used to be a dim *"They put in 2 coins. Choose yours…"*
that nobody read, is now one bold sentence, **"Select N coins that total X sats to
Tango."** (it said "up to" until 2026-12-01) (*"Select 1 coin that totals…"*; no count when the round does not cap it), where X
is the amount plus the matcher's half of the fee **for the number of coins selected so
far** (`matcherNeed`, 1 until something is picked) because the fee moves with the count.
It is a plain statement of the constraint, with no advice (*Fewer coins lower the fee*
was rejected), and it is computed from the first check in `plan()` (the dearest shape)
because dropping a change can only lower the fee. **And a proposal now has to leave
room for `MATCHER_COIN_ROOM` (3) matcher coins** (`proposal_shortfall`, in `/propose`
and both proposal previews, the answer being "Required N sats, selected M."): without
it a thin proposal is accepted and can be matched only by someone bringing one coin
(or, at 2 sat/vB, by nobody: the 36,000-for-35,750 proposal has limit 0 there). That
is a policy number and the server's; both clients import it. **Know what that costs:**
a proposer whose coins barely cover the amount is now refused where it used to be
accepted, and **an existing proposal like that is not repaired**: it must be cancelled
and proposed again with more coins. `check:signing:tango` pins the limit against
`plan()` itself, the lines, the room and that both clients use them;
`tests/test_tango.py` pins the Python twin.

**Round-screen copy, 2026-12-01** (asked as a list). The tab *CJ* is **Initiate** on both
clients (and "not offered under Initiate" in the removed-partner note); the visibility
choice *Connections only* is **Partners** (wire value `connections` unchanged, *Public*
stays); the instruction over the match coin list is **orange and not bold**, and names the
count (*"Select 2 coins that total X sats to Tango."*, no count when the round does not cap
it) where it had said "up to"; *"<name> sent the proposal"* is gone (the row already says
*with <name>*, so `statusLabel` is empty at PROPOSED and the web joins its meta line from
what is there, `roundMeta`); *"Choose your coins to match the proposal."* is gone
(`turnLine` is empty at PROPOSED for both sides; the Match button and the coin list are the
prompt); and *"No change either side — nothing to work out…"* is **"Perfect Tango moves -
no change for either partner."** `check:signing:display` pins each.

**A proposal that comes down because its maker started a Tango is told** (same list: *"auto-cancel
of the Proposal now happens correctly when user starts CJ with the partner. maybe issue a
warning that proposal is being withdrawn?"*). `_take_down_unfundable_offers` already ran after
`/propose` and `/accept`; both now return `withdrawn_proposals` (how many of the caller's own
board proposals it closed) and both clients append **"Your proposal was withdrawn."** to the
*Proposal sent.* / *Proposal matched.* toast (`withdrawnLine`). **Know what that is:** a notice
after the fact, not a warning before it. A warning beforehand would need the clients to work
out whether the coins about to be committed still fund the user's own proposals, which is
the board's `can_fund` over the free coins, computed in a second place; it was not built.
Say so if a confirm in front of Send/Match is what was meant.

### Holding up a step is a strike, three are a seven-day ban, and Send/Match warn first (2026-12-01)

Asked as *"user who holds up a tango step either maker or taker should have 3 strikes
and then be banned for 7 days.. clear warning should be given about that"*, and *"add a
confirm before Send/Match warning the proposal will be withdrawn"*. **This supersedes the
strike numbers in the two sections above** (3 in 24 hours, a pause until the oldest aged
out, a taker pause kept apart from the maker's).

- **Whose move it was.** On a board round the step is a strike for whoever let it run out:
  the maker's unanswered proposal (PROPOSED), the taker's approval (ACCEPTED, or the taker
  cancelling after the match), and now **the maker's completion (A_SIGNED)**, which was the
  "not done" in the 2026-11-29 note. Ordinary rounds between connections carry no strikes:
  the board is where strangers meet, and a partner you chose is not on a clock. Declining,
  cancelling before the match and cancelling after the taker approved are still free.
- **One ledger, one ban.** The maker's and taker's tables are two records and the same
  strikes (`_board_ban` reads both). `STRIKE_LIMIT` (3) of them inside `STRIKE_WINDOW_SECONDS`
  (30 days: how long a strike counts) ban the user from the board, to post **and** to take,
  for `BAN_SECONDS` (7 days) **from the latest strike** (`suspended_for`). Two consequences,
  both deliberate: a strike that lands during a ban (a round that was already running)
  pushes it out; and a user who comes back after seven days still has their strikes, so one
  more is another ban. Their open proposals are taken down when the ban starts
  (`_after_strike`). The admin's *Ban from board* is a different, permanent switch.
- **Told at each strike**, by push without a count or an amount ("Holding up a Tango step is a
  strike. Enough of them ban you from the board."), and at the ban.
- **The warning is the server's numbers.** `GET /tango/offers` carries `strike_limit`,
  `ban_seconds` and `step_seconds`; `board.strikeWarning` words them (*"Each step has 2 hours.
  Letting one run out, or backing out after they match, is a strike. 3 strikes ban you from
  the board for 7 days."*) and shows it, in orange, on the Take form, the New-proposal form,
  the match panel and the propose confirm of a board round, and under any board round on the
  user's own turn. An older server with no numbers gets the old number-free line. The ban line
  is one sentence for posting and taking (*"You are banned from the board for holding up
  Tango steps. You can come back in 6d 23h 58m."*), the wire fields `suspended_for` and
  `take_suspended_for` keep their names and both carry the ban.
- **The confirm.** `POST /tango/proposals-at-risk` takes the outpoints about to go into a
  round and answers how many of the caller's own board proposals would come down, with the same
  `can_fund` over the same free coins `_take_down_unfundable_offers` uses afterwards, so the
  warning and the act cannot disagree. Send adds *"Sending this will withdraw your proposal."*
  to the propose confirm; Match asks *"Matching this will withdraw your proposal. Continue?"*
  only when the answer is above zero (it had no confirm). **A failed read counts as none**: the
  server still does it and the toast afterwards (*"Your proposal was withdrawn."*) still says so.
  Deploy siLNt first: an older server has no such route and the clients fall back to no confirm.

`tests/test_tango_offers.py` pins the arithmetic, the ledger, the sweep's three strikes and the
endpoint; `check:offers` pins the warning, the numbers coming from the server and the confirm.

### One strike is a one-day ban, one line says so, and proposals cannot outrun the coins (2026-12-01, later)

Asked as *"text about 3 strikes is really bad.. it should be simpler: Complete your Tango
steps within 2 hours or risk being banned from new Tango for a day. let's drop 3 strikes. show
it only before tango taken"* and *"user with 120k sats was able to make 2 proposals: 60k and
120k.. should not be allowed"*. **This supersedes the strike numbers in the section above.**

- **The rule changed with the copy**, because a line saying "a day" over a seven-day ban would be
  false. `STRIKE_LIMIT` is **1** and `BAN_SECONDS` is **a day** (siLNt `helpers/tangooffers.py`):
  a held-up step is a ban for a day from that strike, a strike that lands during a ban pushes it
  out, and after the day the user is back (the strike is remembered for the 30-day window and
  deleted by the sweep, and the next held-up step is another day). The counting code is the same
  and the limit is still one number, so putting a count back is one edit. **Know what that costs:**
  there is no longer a warning strike; the first time somebody lets a step run out they are
  banned. The strike push says only that a step ran out of time.
- **One sentence, in the server's numbers, shown AFTER an offer is taken** (2026-12-01, the same
  day: *"text about the ban should not be on Initiate page!! only after user has taken it the ban
  message should kick in"*, which corrects *"show it only before tango taken"*, read as the Take
  form): `strikeWarning` is *"Complete your Tango steps within 2 hours or risk being banned from
  new Tango for a day."* from `step_seconds` and `ban_seconds` (an older server gets the same
  sentence without the figures, `STEP_WARNING_PLAIN`). It is **not** on the Initiate form, Take or
  ordinary, nor on the New-proposal form, the match panel or a confirm. It is in the **"Proposal
  sent." toast** a taker gets after answering an offer, and under a **board round on the user's
  own turn** in Rounds. The strike count and `strike_limit` are no longer read by either client.
  `check:offers` pins the sentence, that it counts no strikes, where it is, and that it is not on
  the Take form.
- **Proposals are counted together.** A proposal holds no coins, but the same coins cannot back
  60k and 120k when the wallet has 120k. Posting refuses with *"Not enough coins for another
  proposal."* unless the free coins cover this proposal **and the ones already up** plus the one
  margin (`can_fund_all`); the listing's `affordable_denominations` is what is left after the
  proposals already up, so the client's Post is disabled for what the coins cannot also cover;
  and `unfundable_offers` (oldest kept first, the same coins never counted twice) is what both
  *taking proposals down* after a Send or Match and the *proposals-at-risk* confirm now use.
  With one proposal up it is exactly the old per-offer rule. **Not changed:** the `affordable`
  flag on **other people's** offers (Take) is still per offer against the taker's free coins,
  and proposals that were already up are not repaired until the next Send, Match or ban sweep
  takes the newer ones down.

**Pressing Initiate while answering an offer returns to the ordinary form** (2026-12-01: *"when
you press Take it takes you to Initiate but user can only make new proposal to user who proposed
him"*). Take opens the Initiate form locked to the offer's maker, amount and split, and the only
things that released it were leaving the tab or sending, so pressing **Initiate** again did
nothing and the user was stuck on that one partner. It now drops the offer on both clients (the
removed *Not this one* button is not back; the tab is the way out). **This is an inference from a
one-line report**: if the complaint was that the locked partner is wrong, or that a taker should
be able to propose to someone else *with* the offer's terms, that is a different change.

**Answering an offer says "response", not "proposal"** (2026-12-01: *"he is not Sending
proposal, it's been already proposed by Maker.."*). The Initiate form a Take opens is the taker
replying, so on both clients, only while an offer is being answered (`offerId` on the web,
`offer` on the phone): the button is **Send response**, the confirm is **Confirm your
response**, the toast is **Response sent.** and the card header reads **Respond to proposal**
(web). The ordinary partner form keeps *Send Tango proposal* / *Proposal sent.*, because
there the user is the one proposing. `check:offers` pins both. Wire values, routes and
identifiers are unchanged, as before.

**The ban line is static on Rounds, and Match confirms what it is** (2026-12-01: *"Matching this
will withdraw your prop... that is nonsense!!! just show information about the proposal... banned
message should be static in the Rounds page stating: Each side has 2 hours to complete Tango steps
or face a 1 day ban... remove it from the banner"*). **This supersedes the placement in "one strike
is a one-day ban"**: `strikeWarning` now reads *"Each side has 2 hours to complete Tango steps or
face a 1 day ban."* (the server's `step_seconds` and `ban_seconds`; an older server gets a
number-free sentence) and is ONE line at the top of the Rounds tab on both clients. It is gone from
the *Response sent.* / *Proposal sent.* toast and from the rows under a round on your turn.
**Answering a proposal** (Match on a round you were sent) now confirms with a plain summary: *You are
answering the Tango proposal from X*, each side's amount, your coin count and total, your fee and
change. It no longer calls `proposalsAtRisk`. **Know what that costs:** a user whose own board
proposals the match will take down is told only afterwards (*"Your proposal was withdrawn."*), which
is the notice-after-the-fact the earlier note said a warning would improve on; the *Sending this will
withdraw your proposal* line on the Send confirm is unchanged, since only Match was objected to. The
one-coin rule for a taker is **left as it is**, on the user's word.

**The phone's Tango forms use dropdowns, and two empty states are one line** (2026-12-01: *"proposals
screen in mobile app is too cluttered.. can we use dropdown for selections like amounts, coins
etc.?.. text No partners yet... just simple: Add Tango Partners first.. also text for lightning
change is too long.. just say Currently unavailable.. same in the initiate screen too cluttered"*).
`Dropdown` (`screens/settings/ui.tsx`) is one row, label and chosen value, that opens a sheet of
options; an option's `hint` shows only in the sheet. The **New proposal** form picks *Amount each*,
*Coins out* and *Who can see it* from dropdowns, and **Initiate** picks *Partner* and *Coins out*
(the Low/Medium/High anonymity lines became hints inside the sheet, so they are told at the moment
of choosing and not under the form). **Not changed:** the coin list on Initiate and on a match
panel stays a list of ticks, because it is a multi-select and a dropdown is a single choice; the
web already used a `<select>` for the partner and keeps its chips on the proposal form. No
partners reads **"Add Tango Partners first."** on both clients, and the Lightning change card says
only **"Currently unavailable."** when the server cannot pay it (`ready` false), on both; the longer
*"…not available on this server yet. Your change stays in your wallet."* is gone. **This reads "text
for lightning change" as that unavailable state, which is an inference**: if the five-line ready
card was the one meant, say so. **Not seen on a device.**

**A strike ban is from strangers, the Rounds line is one line, and the web Initiate form is calmer**
(2026-12-02: *"web app Initiate screen is also cluttered.. amount each sats is too close to text
fields.. text Each side has 2 hours.. in mobile goes across 2 lines.. just 1 line.. user is banned
from Proposal, but when private proposal made he should not be banned unless he takes the offer"*).
**The ban:** a strike ban no longer stops a proposal made only to the user's partners
(`visibility = connections`), and it no longer takes those down when it starts
(`delete_public_tango_offers_for_user_network`); it still refuses a public proposal and taking
**any** offer, and the operator's switch and permanent *Ban from board* still refuse everything.
`GET /tango/offers` reports `can_post: true` for a suspension and keeps `suspended_for`, so the
clients word the ban only while the chosen visibility is *Public*. **This is a reading of an
ambiguous sentence**: it takes "private proposal" as a Partners-only one and "takes the offer" as
the ban's remaining effect. If it meant that a maker whose Partners-only proposal goes unanswered
should not be *struck* at all, that is a separate change (strikes on board rounds are still counted
for private proposals). **The line:** `strikeWarning` now reads *"Each side has 2 hours per Tango
step or a 1 day ban."* (49 characters; *"Each side has 2 hours to complete Tango steps or face a 1 day
ban."* wrapped on a phone), and the phone draws it with `numberOfLines={1}` and
`adjustsFontSizeToFit` as a backstop; **not seen on a device**. **The form:** *Coins out* and
*Fee rate* are `<select>`s (the anonymity wording sits in the option, the fee tier's rate and time
in its option), and every field of the Initiate card has `1.4rem` below it. The unused `.fee-tier`
rules are still in the file. `check:offers` pins each.

**Partner proposals carry no strike, and the round rows say less** (2026-12-02: *"Partners-only
proposals should not get strikes either... text Approve it on Approve step needs to go. button Approve
is enough.. also, username matched is unnecessary.. Each side has limited time... text in Rounds is too
threatening for partner proposals.. also text username approved it.. Complete it... needs removing"*).
**Strikes:** a held-up step is a strike only on a round that answered a **public** board proposal.
`tango_rounds.offer_public` (siLNt m050) is written at propose from the offer's own visibility,
because by the time a round runs out its offer is long deleted; `_board_strikes(rnd)` is the one
test the sweep and the cancel path both use, and **a round whose value is unknown (it predates the
column) strikes nobody**. The short windows (2 hours per step) still apply to partner-only rounds:
they protect the coins that are locked, they just cost nobody a ban. **The line:** *"Each side has 2
hours per Tango step or a 1 day ban."* is on the Rounds tab only while a public board round is
going (`board.hasPublicBoardRound`), on both clients; a person whose rounds are all with partners
sees none. **The rows:** `turnLine` is now empty at every status except Done (*"Approve it."* and
*"Complete it."* are gone; the buttons are the prompt), and `statusLabel` is empty at ACCEPTED and
A_SIGNED (*"X matched it"* and *"X approved it"* are gone). **Know what that costs:** at those two
steps a row says only *Step N of 5*, who it is with and the time left, so the state is carried by
the step number and which button is there. `check:offers` and `check:signing:display` pin each.

**A proposal to partners needs a partner, and four words changed (2026-12-09:** *"if user is making tango
proposal for partners but has no partners added he should not be making the proposal.. drop text Who can see it
and replace it with Tango with.. coins out text is lame.. use coinjoining instead or similar.. disable Partners
button if no partners and hover over text: Add Partners first.. on Partners page replace word connection with
partner/s.. drop Username there"*). **The rule:** with no partner the **Partners** choice is disabled and the
proposal goes out as **Public** (web `postVis`, phone `postVis`: the visibility actually sent, never the stored
choice), and siLNt `api_tango_offer_post` refuses a partners-only proposal when the user has no accepted connection
on that network (**400 "Add Partners first."**, asked before the limiter and the board's refusals), so a client that
does not know is still refused. The web says it as a `.tip` hover on the chip; **the phone has no hover, so the
disabled option carries the same sentence as its hint inside the Dropdown sheet** (`Dropdown` options gained
`disabled`). **Words:** the visibility field is **Tango with**, and the coin-count field on both Initiate and New
proposal is **Coinjoin into** (*Coins out* and *Number of coins to come out* are gone; "Coinjoin into" is my pick for
"coinjoining or similar", say if another wording was meant). **The Partners page** says partner, not connection:
*Add a partner*, *Your partners*, *wants to be your partner*, the pill **partner**, *Select from your partners…*,
the remove confirm and toasts (*Partner added.* / *Partner removed.*), and on the phone *Add a partner*, *Partner
requests*, *Your partners*. The web's **Username** label is gone (the placeholder and the sentence above the field
still say username). **The empty list reads "None yet." on the web and "Nobody yet." on the phone**, not "No
partners yet.", because `check:offers` already holds that phrase out (the Initiate picker says *Add Tango Partners
first.*, on the user's earlier word). **Know what that costs, and what was left alone:** a proposal to partners that
was already up when somebody removes their last partner stays up (nothing takes it down); the web decides "has a
partner" from the payers list (accepted and on this network) and the server from accepted connections, so a partner
who left the network leaves the chip disabled while the server would still accept; the **banner and toast that say
"Tango connection request" / "wants to connect"** (`App.vue`, `stores/tangowatch.js`), the route `?tab=connections`,
the PayJoin page's own *Connections* wording and the phone's *their username* placeholder were **not touched**, since
the request named the Partners page. `check:offers` pins each. Driven in Chromium against the built signet app with a
stubbed backend: no partner gives a disabled Partners chip with the hover and a post body of `anyone`; with a partner
the chip is on by default and the body is `connections`. **Phone not seen on a device**; the siLNt pytest file cannot
be collected in this container (the pyo3 panic), so the new test's assertions were run by hand against the source.

The Send **Confirm Broadcast** modal's rows had no gap, so a long address ran
into its *Recipient* label; `.tx-detail-row` in `SendView.vue` now has one, the
label cannot shrink and the value is right-aligned.

## The mainnet web app is installable, and nothing else about it is a PWA (2026-12-02)

Asked as *"is there a benefit of having the PWA app instead of web app.. how hard would be to convert
it?"* and then *"build the installable manifest only, but I would like it for Mainnet only, not
Signet"*. **What exists:** `vite.config.js`'s `pwaManifestPlugin`, applied **only when the build mode
is `mainnet`**, emits `manifest.webmanifest` (standalone, scope `/`), three icons under `/pwa/`
(192, 512 and a maskable 512) and the `<link rel="manifest">`, theme-colour and iOS standalone tags in
`index.html`. The icons are generated by `brand/make-icons.py` (`python3.12 brand/make-icons.py
--pwa-only` writes just them; the system `python3` here has a broken Pillow) into **`brand/pwa/`, not
`public/`**, because `public/` is copied into every build, signet and the admin portal included.
**What does not exist, on purpose:** a service worker. Nothing is cached offline and nothing can serve
a stale copy of wallet code; that was the one real risk of the idea (an older bundle running a
wallet), and the first thing anyone adding offline support has to answer. `check:pwa` **builds**
mainnet, signet and an admin build into scratch directories and asserts the manifest, its icons and
tags exist in the first and **none of it** in the other two, that no `sw.js`/workbox file is emitted
and nothing calls `serviceWorker.register`; it fails against a build that applies the plugin to
every mode.

**What an install does and does not give**, so nobody promises more: a home-screen icon and a
standalone window, which on an iPhone is the nearest thing to an app, and (from memory, not checked)
Safari's seven-day clearing of a site's storage not applying to a home-screen web app, which matters
because the browser vault holds keys. An installed iOS web app has **its own storage**, separate from
Safari's, so a wallet unlocked in the browser is not there after installing and is restored from a
backup file. **Not built:** web push (needs a subscription table and sender in siLNt, and iOS only
delivers it to an installed app; texts must still carry no amounts) and any offline mode. **Caddy, corrected 2026-12-03:** the
first version put the three `header` lines in the `whispawallet.com` block. **That host is the marketing site**
(`/var/www/whispawallet`, the siLNt `*.html` pages) and no mainnet web app was served anywhere, so the download
page's "web app" button landed on `index.html` (*"doesn't work!!! throws user to index.html not pwa"*). The app
now has its own host, **`app.whispawallet.com`**, with a block modelled on signet's and the PWA headers in it
(`CADDY-notes.md`, "lives on its own host"). It is built with **`npm run build:mainnet:web`**
(`VITE_LNBITS_URL=` blank, same-origin): the plain mainnet build bakes in `lnbits.whispawallet.com`, whose CORS
answers only `https://localhost`, so a page on another origin would be refused on every call. Blank also keeps the
built CSP at `connect-src 'self'`, so signet's header CSP is copied as it is. **Know what that costs:** this is a
publicly reachable mainnet web wallet, which the project had not had; account creation there is whatever
`register-start` and Turnstile's `enforce` allow. **Nothing is live until** the DNS record, the Caddy block and a
deploy of the blank build exist, and none of them can be done from here; the host name `app.` is my choice, not
the user's. Untested against a running Caddy. **Not seen on a device.**

**No swaps on the mainnet web app, and an install popup (2026-12-03: *"remove Swap feature for mainnet build in pwa..
i want to just install Pwa not land user on app.whispawallet.com.. there should be a pop up asking user to install
it"*).** `SWAP_ENABLED` (App.vue) and the `swap` route guard are **regtest only** now: the Swap tab, the swap
poller and the route are gone from the mainnet web build, whose only job is the installable app. Hidden by build,
not deleted: `SwapView.vue`, the api calls and the regtest path are untouched, and the phone is a separate client.
The server's swap routes were already off (see "The Boltz swap routes are off"). **A popup asks to install**
(`components/InstallPrompt.vue`, mounted in `App.vue`, mainnet only, never inside the installed app): on Chromium it
uses `beforeinstallprompt` and an **Install** button that opens the browser's own dialog; on iOS there is no such
API, so it says *Tap Share, then Add to Home Screen*; other browsers get nothing. *Not now* is remembered for two
weeks (`thrilla_install_dismissed`, in `BACKUP_EXCLUDED`). **A page on whispawallet.com cannot install the app on
app.whispawallet.com**, because a browser installs a web app only from the origin that serves it, so the download
page's button links to `https://app.whispawallet.com/?install`, which shows the popup even after a dismissal; the user
does land on the app for a moment, and nothing can change that. Driven in Chromium against the built mainnet app with
a synthetic `beforeinstallprompt` (popup, Install calls `prompt()`, dismissal remembered, `?install` overrides it,
signet shows none, iOS user agent shows the instructions); **not seen on a real phone**, where the event only fires
once the browser's own install criteria are met. `check:pwa` pins the swap gate and the popup's rules.

**Missing keys is one button, not a sentence (2026-12-03: *"in Tango screen on Pwa, remove text: This browser does
not hold wallet keys.... same in Bitmail.. just point to recovery keys as in wallet screen"*).** The Tango screen's
two notes (Initiate and Proposals) and BitMail's request-form note are now a single **🔑 Recover Keys** button to
`/wallets?recover=<id>`, which opens the recovery popup for that wallet, as the Wallet screen's own button does. **Know
what that costs:** nothing on those screens now says *why* Tango or a BitMail request is unavailable; the button is the
whole message. Not touched: the errors Tango throws if an action is attempted anyway (*"This browser does not hold this
wallet's keys."*), the Send/Scan/Coins/Activity banners, and BitMail's handler error, none of which were named.

**The install popup is a small bar, and the page leads with it (2026-12-03: *"pop up for installing pwa on desktop is horrible!!..
just a simple prompt as most of other apps do it.. no need to explain"*, with *"make installing pwa link more prominent on
download.html"* and *"remove [the Google result text]"*).** `InstallPrompt.vue` is now a one-line bar at the bottom of the
screen (icon, *Install WhiSPa*, **Install**, ✕), with no overlay and no sentence; on iOS the same bar says *Share → Add to
Home Screen*. Behaviour is unchanged (mainnet only, never when installed, two weeks after *Not now*, `?install` forces it);
`check:pwa` now pins that it is a bar and not a `modal-overlay`. **Know what that costs:** the bar does not say what installing
gives. siLNt `download.html` leads with a full-width **Install the web app** strip above the APK cards (the web card
is gone from the grid; the signet web link moved under the button; `styles.css?v=13`). The home page's title and
`og:title` read **"WhiSPa Wallet — Self-custodial Bitcoin wallet"** where they said *"Bitcoin that doesn't announce itself"*,
which is what Google showed for the site; search engines keep a cached title for days or weeks, so the old one will
linger. Rendered at 1100px and 390px in Chromium; the bar was driven against the built mainnet app.

**Search (2026-12-03: *"make it Self custodial SilentPayments wallet… how to increase searchability on google?"*).** The home
title and `og:title` read **"WhiSPa Wallet — Self-custodial Bitcoin Silent Payments wallet"** (Bitcoin added on "you forgot to mention Bitcoin in title"). siLNt also gained `robots.txt`, `sitemap.xml`
(the six pages), a canonical link on each page and `SoftwareApplication` structured data on the home page, and the
`app.whispawallet.com` Caddy block carries `X-Robots-Tag: noindex, nofollow` so the wallet's login page is not what Google shows.
**None of this ranks anything by itself**: it makes the site crawlable and unambiguous. Ranking needs the site registered in Google
Search Console (sitemap submitted, a request to index the home page), time, and links from elsewhere; the name "whispa" also
competes with unrelated results. The sitemap, canonical URLs and structured data were checked for well-formedness only, not
against Google's tools. Untested against a running Caddy.

**Meta descriptions carry the search terms (2026-12-03: *"add keywords to meta description for search"*).** Each siLNt page's
`description` now names Bitcoin, Silent Payments (BIP-352), BitMail (BIP-353), Tango, no KYC and Android/web where they apply, in
about 150 to 175 characters, as sentences and not a keyword list. **What that buys:** Google shows the description as the snippet and
may rewrite it, and it does not use it to rank; there is no `keywords` meta tag because Google ignores it. A few run past the
roughly 160 characters Google shows on desktop and will be cut there. The home, download and features `og:description` match;
the others keep their own shorter social text.

**The app's Caddy block was wrong, found by checking the deployed host (2026-12-03: *"have deployed.. can you check?"*, then *"not sure
about 2 and 3"*).** Two faults in the block the notes gave, both reproduced by running Caddy 2.8.4 against a built copy: the page at
`/` and every SPA route carried no `Cache-Control` (the rule matched only `/index.html`, and it runs before `try_files` rewrites the
path), and a **missing** `/assets/x.js` returned **200 with the HTML page** instead of 404, because `try_files` runs before `handle`
whatever the written order. The first lets a browser keep a stale page naming scripts that no longer exist; the second turns that
into a confusing "wrong MIME type" error. The block in `CADDY-notes.md` now nests sibling `handle`s (assets, pwa, manifest, the
page) with `try_files` only in the last, and caches a hashed asset for a year only when the file exists (`@found file`), so a 404 is
not cached. Verified against the same files: `/` and `/wallets` no-store, a real asset immutable, a missing one 404 with no cache
header. **Not checked live:** the corrected block is not deployed; signet's block was written with the same pattern and likely has
both faults (not looked at). Also seen on the live host: Cloudflare injects its Web Analytics beacon and the CSP blocks it, a
console error and nothing else. Live checks that passed: manifest and icon served, same-origin API proxy answers, no swaps and the
install code in the bundle, marketing pages and `robots.txt`/`sitemap.xml` current, the CSP and frame headers present.

**Missing keys is a hover hint, not a link (2026-12-04, the web app: *"remove recover keys in Bitmail and Tango. just have a warning over
Submit button when hover.. very short: Must recover keys first"*, and a list).** This **reverses the Recover Keys buttons added the day
before** on Tango and BitMail. Now: Tango's *Send Tango proposal / Send response*, *Propose*, *Take*, *Match* and *Approve/Complete*, and
BitMail's *Submit Request*, say **"Must recover keys first."** on hover when the keys are missing (`.tip`, a wrapper in `style.css`:
a disabled `<button>` does not reliably show a tooltip, so the hint sits on the span and the disabled button lets the pointer through;
checked in Chromium with `elementFromPoint`, not seen in a real tooltip). **Propose** drops the visible *"Not enough coins."* line
(*"misleading if there are no keys"*) and says **"Insufficient funds."** on hover, only once keys are present. The banner on **Send,
Receive Payments and Coins** is now one line, **"Keys must be recovered first."**, with its Recover Keys button; the
*"spend and scan keys"* wording is gone from the web (a regular user does not know what they are). **Transactions' banner is gone
entirely**: that page is read-only and needs no keys. **Know what that costs:** a hover is invisible on a touch screen, so on a phone
(and an installed PWA on one) the Tango and BitMail buttons are dead with no explanation; the Wallet screen's own Recover Keys button
is then the only route. Not changed: the phone app, and the handler errors that name Recover Keys if an action is attempted anyway.
**Two Factor Authentication** is the card and dialog title on Account (admin nav keeps *Two-Factor*), and the switch's label reads
**Turn On / Turn Off** for the direction the next press takes, with *Turn On / Turn Off* capitalised on the dialog buttons too (that
reading of *"change to Turn On/Off"* is an inference). **BitMail is for Silent Payments:** the BitMail page's intro and the wallet
card's SegWit tab (when BitMail is enabled) both say **"BitMail pays your Silent Payments address, not SegWit."**

**SegWit says nothing without the keys, and Coins freezes nothing without them (2026-12-04, the web app: *"text on segwit: This wallet predates
Segwit address.. recover keys will also recover segwit.. should drop the text as there are no wallets without segwit.. no need for Recover keys
message on Coins page.. just do not allow freeze/unfreeze.. are segwit coins shown on Coins page when keys are not recovered?"*).**
`PlainAddressPanel.vue` renders **nothing** while the SegWit key is absent: the *"This wallet predates SegWit addresses… Set up"* block is
gone from the template. It had been shown on any wallet whose keys were not on the device, where it told the reader something false. **Know
what that costs:** that block was also the only way to give a wallet that HAS its scan and spend keys but no SegWit key (an older wallet)
its SegWit key without the seed-phrase recovery, and with Recover Keys hidden once the other keys exist, such a wallet now has no route to
SegWit at all. The user's position is that no such wallet exists; `runSetup` and its state are still in the script, unreachable, and are the
thing to restore if one turns up. The Coins page lost its keys banner, and **Freeze/Unfreeze are disabled** without the keys, with the same
hover hint (*"Must recover keys first."*), though the server flag needs no key; that is a product choice, not a technical limit. **Answer to
the question:** SegWit coins are **not** shown on Coins without the keys. They are found by a chain walk from the SegWit key held in the
local vault (`loadSegwit`, `keys.sweepAccount`), so with no key there is no walk, and the page shows only the server's Silent Payments coins:
the **Spendable/total figures then leave SegWit out**, and nothing on the page says so.

## BitMail is published only through the approval queue (2026-12-01)

An admin was pinged *"New BitMail request"*, found no request row and no log line of it, and found
the record **already in Cloudflare**, with the app's own comment on it (*"BIP-353 Silent Payment
address — managed by WhiSPa"*) and `BIP-353 record created:` in the log. The record had been
published without the queue: `POST /wallet/{id}/bip353/setup` took any signed-in user's username and
wrote the TXT record itself, with no admin, no request row, no reserved-name or taken-name check, no
cap, and an *update* of any record that already existed (Cloudflare's create here is create-or-update,
so it could repoint somebody else's BitMail). No current button calls it (the web's old *Set up
BitMail* modal is still in `WalletsView.vue` and is unreachable), so a cached older web bundle or a
direct API call is how it was reached; **which one was not established.**

It is **the operator's alone now** (`require_admin`), refuses a name that is reserved, taken or
already published **before** it writes, and leaves an **approved request row** so Admin lists it and
the lifetime cap, the burned slot and the tamper sweep see it. Users ask through `/bip353/request`.
The request, the approval, a direct publish, a BitMail attached by a wallet update and every deletion
of request rows now log (`BitMail request … created`, `… approved by …`, `published directly by admin`,
`attached to wallet … (no request row)`, `Deleted N BitMail request row(s)`), because success on the
request route logged nothing and its absence was read as "never requested".

**Enforced where the record is written, not only in the routes** (2026-12-01, asked as
*"make sure that setting bitmail in dns is not possible unless there is a record in the db and
that it's not already set. only Admin should be able to set it"*). `create_bip353_record`
(siLNt `helpers/bip353_cloudflare.py`) is the only function that writes one and it takes a
required `request_id`: it refuses unless that row is pending or approved, its `final_username`
is the name being written and its `sp_address` the address, and it refuses an existing record
unless `allow_update` is passed, which only the admin's re-publish of an already-issued BitMail
does. So the three callers (approval, the operator's direct publish, re-publish) each had to
change: approval fixes `final_username` on the pending row first (`set_bip353_final_username`),
the direct route creates its row first and cancels it if the write fails, and
`tests/test_bitmail_publish_gate.py` runs the helper against stubs and pins that there are
exactly three callers. **Know what that costs:** an approval whose Cloudflare write fails leaves
its row pending with the name already set (retry is the same button), and a record someone
creates in Cloudflare by hand is still outside all of this: nothing here can stop the DNS
dashboard, only the tamper sweep notices.

Not changed, and worth knowing: `PUT /wallet/{id}` still lets an owner attach an **existing** BitMail
that resolves to that wallet's own SP address (it writes no request row, and now logs a warning), and a
wallet delete removes all of that wallet's request rows, approved ones included.

## The Boltz swap routes are off (2026-12-01)

An account with a valid wallet used the swap routes against the instance's Lightning node
(*"he has created valid whispa wallet, but then tried to abuse it using silnt_swap"*). Those
routes (`/api/v1/swap/*`, siLNt `boltz_swap.py` and `boltz_refund_api.py`) took only LNbits'
`require_admin_key`, which every wallet holder has, and not the trusted-device or two-factor
gate the rest of the extension sits behind; and swap-in minted the invoice on whichever
`wallet_id` the body named, with no check that it was the caller's. **Asked: make sure it is
disabled and all the endpoints are unreachable.**

They are **not mounted** unless `SILNT_SWAPS_ENABLED` is set (`helpers/swaps_switch.py`;
`__init__.py` includes the two routers only under `if swaps_enabled():`), and each router also
carries `require_swaps_enabled` as a router-level dependency that runs before authentication
and answers the same 404 as a route that never existed. The swap-in ownership check was added
(`data.wallet_id` must be the presented key's wallet). `tests/test_swaps_disabled.py` pins all of
it; `tests/test_background_tasks.py`'s pin that the refund routes stay mounted was changed on
purpose to "kept, but only behind the switch".

**Know what that costs:** a swap that timed out can no longer be refunded by hand while the
switch is off (the code and routes are kept, one env var and a restart bring them back). The
refund loop was already unstarted. **Before turning it on again**, put these routes behind
`require_trusted_device` and an ownership check on every one of them, not only swap-in.
**The clients are unchanged**: anything in either app that offers a swap (swap funding on Send)
will now get a 404 and show an error rather than being hidden.

## The matcher is switched and watched from the admin page

Added 2026-11-15, asked for as *"run whispa-matcher as the system service… and
add it next to Fulcrum/Blindbit so that Admin can configure it and monitor the
status"*. The service itself is its own repo; this is the other end of it.

`AdminView.vue` has a **Rust matcher (scanning)** card on the Infra page, between
Fulcrum and the Connections form: status (up, version, latency, mode, networks, **whether the
service accepts the token**), running totals (answered / fell back /
**mismatched** / last problem) and the settings. Mode is ONE select — Off,
Shadow, Active — because a switch plus a mode can be left on over the wrong one,
and Active is the setting where the service, not Python, decides what is stored.

Things the card must keep doing, each of which looks fine when broken:

- **The page is the authority once it has saved** and `SILNT_RUST_MATCHER_*` is
  then not read, *off* included; "Use environment settings" gives the decision
  back. The backend is the owner of that rule (siLNt `helpers/rust_matcher.py`).
- **The token is write-only**: a password field, emptied after every load and
  save, a `token_set` flag in place of the value. `check:matcher` refuses a copy
  from the server into the field.
- **A down or refused matcher says scans carry on.** The service can only ever
  ADD an answer source; a red card that reads as missing payments is false.
  Red only when it is switched on — off is not an outage.
- The status poll is cleared on unmount with the other two.

The helper under the select says to run Shadow until a signet scan shows zero
mismatches before switching to Active, and that sentence is why Shadow is the
default; do not cut it as redundant.

### System Settings is six pages, not one

Asked for 2026-11-15 (*"System Settings is rather long.. can you build nested
pages from there: Infra, Configs, Tango, Bitmail, Notifications, Cloudflare"*).
`AdminView.vue` is still ONE component with one `config`, and a route param
(`/:section?`, closed on the six names) chooses what shows, under a tab strip.
Why not six views: every section reads and writes the same `config` and one
`saveConfig` saves all of it, so separate views would only mean passing state
around. Why a param on the same route record: moving between sections reuses the
page, so the health timers do not restart and nothing remounts.

- **Infra** — BlindBit, Fulcrum and the matcher status, and the Connections
  form (BlindBit, Mempool, Explorer, Boltz, Fulcrum). **Configs** — scanning and
  privacy defaults, and the API reference. **Tango** — the change-to-Lightning
  settings and the payout ledger. **BitMail** — the DNS setup (hidden when
  BitMail is off). **Notifications** — ntfy. **Cloudflare** — the sign-up
  Turnstile check.
- **Each form has its own Save button, and every one saves the whole `config`.**
  An unsaved edit on a page you left stays in the form; it is not lost, and it is
  not saved until a Save is pressed on any page.
- The route pattern must stay closed: an open `:section` would swallow
  `/requests` and `/accounts`.
- `/` is Infra, so an old bookmark keeps working.

## Activity: Recipients belong to a send, and Pending is a cache

Reported 2026-11-21 against signet `8ace2165…`: the **receiver's** detail listed
a Recipient — BitMail label, taproot address, **982** — where **5,482** had
arrived, and a row kept "⌛ Pending" after its detail said Confirmed.

`get_wallet_transaction_detail` returns every output that is not one of this
wallet's SP coins. For the sender that is the payment; for the **receiver** it is
the *sender's change* (the 982), and the web then stuck this browser's BitMail
label on the first output. Both clients show Recipients only for a send now
(`tx.kind === 'send'` on the web, the `incoming` prop on the phone). The server
is unchanged: the list is still true of the transaction, it is the label
"Recipients" that was wrong for half of the readers.

The pending badge was stale because `confirmed` on a server row is computed when
the list is read and the web's Activity read it once. It now re-reads quietly
(without collapsing the open row) when a watched send leaves `pendingSends` and
when a scan of the wallet finishes, and a row the chain detail has said is
confirmed is not shown as pending whatever the row says. The phone already
reloads on `confirmedTick`. `check:activity` pins all of it.

## A BitMail record's key is its address's HRP: `sp=` on mainnet, `tsp=` on signet

Reported 2026-11-21: Sparrow, on signet, could not pay a WhiSPa BitMail. BIP-321
(the BIP-21 successor BIP-353 points at) says a bech32 payment instruction uses
its address format's Human Readable Part as the parameter key — a testnet SegWit
address goes in `tb=`, never `bc=` — so a `tsp1…` address belongs in `tsp=`.
WhiSPa wrote `sp=` for every network, which is why it resolved in WhiSPa and
nowhere else.

siLNt `helpers/bip321.py` writes the right key and reads **both**; the clients
read through `services/spUri.ts`. Reading both is deliberate: every signet record
issued before this carries `bitcoin:?sp=tsp1…` and must keep resolving. The
endpoint `POST /api/v1/bip353/admin/republish` rewrites issued records that
differ from the spec only in the key, and leaves one pointing elsewhere alone. It
was run once on signet (2026-11-21) from a button that was then removed at the
user's instruction; the endpoint stays, with no UI. New records are written
correctly, so it is only needed if records are ever written another way.

`GET /bip353/resolve` keeps `result` in the legacy `bitcoin:?sp=<address>` shape
(`client_resolve_shape`), with `uri` and `sp_address` beside it, because a build
that predates `tsp=` reads `bitcoin:?tsp=…` as a different address and would call
a correct record tampering. Do not "simplify" that back to the raw record.

The old parser was `str.replace('sp=', '')`, and it does not merely miss `tsp=`:
it turns `bitcoin:?tsp=tsp1…` into `bitcoin:?ttsp1…`. `check:spuri` and
`tests/test_bip321.py` ban parsing the URI that way. That Sparrow reads `tsp=` is
taken from the report and from BIP-321 — Sparrow's source was not read.

## BitMail resolution verifies DNSSEC itself, up to the root

Asked 2026-11-22, after Cake Wallet's BIP-353 handling was written up
(`uncensoredtech.substack.com/p/pwnedcakecash`): *"can you check that we are not
doing the same as cake wallet regarding bip353"*. **Not the same bug, and still a
BIP-353 violation.** Cake took the address from Google's DoH answer and verified a
proof it never compared with it. Here the address and the verdict had always come
from ONE response — but the verdict was the resolver's **AD flag**, from
1.1.1.1 / 8.8.8.8 / 9.9.9.9 over plain UDP/TCP, which anyone on the path can set.
BIP-353 says a client "MUST fully validate DNSSEC signatures leading to the DNS
root" and "MUST NOT trust a remote resolver to validate DNSSEC records on their
behalf". Nothing here verified a signature.

**It does now.** siLNt `helpers/dnssec_chain.py` (a pure module — no socket, the
fetch is injected) takes the TXT record, follows CNAME/DNAME, checks every RRSIG
against its zone's DNSKEY, proves that DNSKEY set from the DS in the parent, and
stops at the root DNSKEY set, which must match an anchor written into the file
(IANA `root-anchors.xml`: 20326 and 38696; 19036 retired 2019). The chain is
walked by the RRSIG **signer names**, not by guessing zone cuts. The resolvers are
transport only, asked with CD set so they return the data whether or not they
could validate it; their AD flag is not read anywhere, and a test pins that.

What it refuses, each a way a forged answer gets in:

- **An answer the name does not lead to.** The records used are found by following
  the name that was ASKED, so a validly signed record for another name is not
  taken for this one — the Cake finding *"a valid proof for any other signed name
  passes"*. Tested against the BIP's own proof.
- **SHA-1 signatures and RSA keys under 1024 bits** (BIP MUST NOT). SHA-1 *DS*
  digests are accepted — the BIP says a resolver MAY, and a domain with only a
  SHA-1 DS would otherwise be unpayable.
- **A wildcard-expanded answer.** Accepting one needs an NSEC/NSEC3 proof that no
  closer name exists; that is **not implemented**, so such answers are refused
  rather than trusted on the signature. This is the one thing the BIP allows that
  we do not: a BitMail published by wildcard cannot be paid (the BIP's own
  `cname_wild` vector is refused for this reason). Implementing the NSEC3 proof is
  the way to lift it.
- A signature outside its validity window, a zone with no DS in its parent, an
  unsigned record, an unsigned CNAME (the CNAME a resolver synthesises from a
  DNAME is unsigned by construction and is ignored; the substitution is computed
  from the signed DNAME).

`bip353_resolve` also applies the BIP's record rules, which it did not: ignore TXT
records not starting with `bitcoin:` (any case), **refuse more than one that does**
(taking the first lets whoever can add a record choose), and join the
character-strings of ONE record, never across records. The payer sees two
different refusals — *"isn't signed with DNSSEC"* and *"failed DNSSEC
verification, so it may have been altered"* — and the second is never softened
into a typo. A `bitcoin:?sp=…&sp=…` URI was already refused as ambiguous
(`sp_from_uri`), so Cake's "a query parameter overrides the address" does not apply.

**Tests** (`tests/test_dnssec_chain.py`, 40) run on the BIP's five real vectors
(siLNt `fixtures/bip353-proofs.json`, signed by the real root, valid only inside
their own windows), on attacks against them, and on zones the test signs itself.
That is the only thing that proves the anchors are right. Nine mutations of the
validator (no signature check, any key trusted, wrong-name binding, wildcards,
SHA-1, no time window, weak RSA, missing DS, unsigned records) each fail a test; a
the first suite let a mutation of the record-level time check survive, because
every signature in the fixtures shared one window and the zone-key check caught the
expiry first, so a test where only the TXT signature is out of its window was
added; and one fixture test swapped a zone that has no key and passed vacuously —
**every manipulation test now asserts it changed something**. They need a working
`cryptography`; where it is broken (this container's system Python panics) they
fail with the same pyo3 error as the six existing collection errors.

**Not done, and not verified.** This sandbox's DNS is intercepted, so it was **not
run against real DNS** — only against signed fixtures and the BIP's real proofs.
Check one live lookup of a BitMail on your own domain after deploying; a failure
logs `DNSSEC validation FAILED` with the reason. Also: **negative answers
(NXDOMAIN / no record) are unauthenticated**, so they can deny a payment but never
redirect one; **the clients still trust siLNt's answer** (resolution is server-side,
not on the device); the server's plain-DNS queries show the name to the path and
the resolver (BIP-353 discusses this); a leading `₿` is not stripped; the other
`bip353_resolve` callers (wallet BitMail check, tamper sweep, admin) are still
synchronous inside async handlers — only the send-time and resolve-endpoint paths
were moved off the event loop; and the cache holds validated DNSKEY sets only, up
to an hour.

**The anchors are a maintenance item.** When ICANN rolls the root KSK, a new
anchor must be added to `ROOT_ANCHORS` *before* the old one stops signing, or
every BitMail refuses. Both current ones are there; take any new one from
`https://data.iana.org/root-anchors/root-anchors.xml`.

## The memo on Send is a note to yourself

Asked for 2026-11-21 (*"add a Memo field to the tnx.. on Send screen.. limit to
200 chars.. show up in the activity tab.. check if we can backup/restore it"*).
Both clients: a Memo field under the amount, the memo on the Activity row (one
line) and all of it in the transaction detail, and a `txMemos` section in the
backup file.

**It is NOT sent to the recipient.** It is not in the transaction (an OP_RETURN
would be on chain for good) and not in any message, so the recipient never sees
it. The field used to say "Only you see this" and no longer does (2026-11-21, on
the user's instruction); it is still true, and `check:memo` asserts the phrase
absent so it does not grow back. A memo the other side could read would be a
different feature with a different privacy cost.

**It is device-only, beside the transaction labels and for the same reason** —
a server-side map of txid to what the payment was for is the metadata this wallet
exists to keep to itself. Web `stores/txmemos.js` (localStorage
`thrilla_tx_memos_v1`), phone `services/txMemos.ts` (keystore service
`com.thrilla.txmemos`, mirrored by `stores/txMemoStore.ts`). The duress wipe
erases the phone's with the labels. `services/memo.ts` is the one rule both
import: **200 characters, not bytes** (an emoji is one, and a cut never splits
one), one line, trimmed, empty means none.

**It rides in the backup as `txMemos`**, keyed by txid like `txLabels`, so no
wallet-id remap. A restore merges and the **file wins** where both hold the same
txid. What comes out of a FILE is clamped on both clients, because a hand-edited
file must not park an unbounded or non-text value in storage. A build that
predates the memo reports the section as skipped rather than dropping it
silently. `check:backup`'s two exact-list pins (the section names, and the
phone collector's imports) were extended deliberately; `check:memo` runs the
rule, the web store and the web backup round trip, and pins the phone's half
source-side (its collector reaches the keychain, so it cannot be imported).

It is set at broadcast, for both the Silent Payments and the SegWit send, kept
with each Send tab and the half-built draft, and cleared with the form. It is
not offered while a swap is being funded, where the payment is Boltz's.

**Only a send shows one** (2026-11-21: *"I just sent tnx with memo and it shows
up on receivers end in Activity"*). Not a leak on the wire — nothing posts a memo
— but both stores are keyed by txid alone and know no account or side, so a
receiver signed in on the **same browser or phone** as the sender read the
sender's note. Web `memoOf(tx)` and the phone's row and detail now gate on a send
(`kind === 'send'`, `direction === 'out'`, `!incoming`); `check:memo` pins each.
A send to your own wallet reads as incoming and so shows no memo — the cost of
having no way to tell it from a receive on the same device.

**Deliberately not done:** editing a memo after the send (the label editor on the
phone could take it), a Tango memo, and showing it on the receiver's side — the
receiver has nothing to show, by design.

## Smaller copy and flow decisions, 2026-11-21

**Background scanning's consent is two sentences** (*"too long.. drop most of
it.. just say that scanning takes place while the app is closed and that if any
payments found would be shown"*): *"Scanning takes place while the app is closed.
Any payments found will be shown."*, in the web `confirm` and the phone `Alert`.
It was a paragraph saying the scan key is uploaded, that the server can then see
the payment history, and that it can never spend. **Know what that costs:** the
only place the product said the server learns the history is gone from the
dialog. The ask-before-enabling step is unchanged and the switch's help line
under it on the phone still says it is server-side and detection only. `check:scan`
pins the short text on both and refuses the old clauses coming back.

**The line under the phone's background-scanning switch is gone too** (*"cut the
help line under the switch too"*): *"Scanning takes place server side using your
scan key — detection only, it can never spend your funds."* The switch has a
title and nothing else now; `check:scan` asserts the `help` prop absent. The web
has no line there — its button has a hover tooltip saying the same thing, left as
it was.

**A BitMail contact on the wrong chain is refused at SAVE** (2026-11-21: *"I saved
a bitmail contact from mainnet in the signet mobile app.. should warn or not
allow?"*). Not allowed, because a contact on the wrong chain is a send that cannot
succeed saved under a name that says it can, and "refused rather than warned" is
this repo's rule for wrong-chain recipients. The gap was that a name carries no
chain, so `recipient_chain_mismatch` returns `None` for any `name@domain` and
only a SEND resolved it (`resolve_recipient`), so the mistake surfaced the day
somebody paid. siLNt `bitmail_chain_mismatch` resolves it once, on create and on
repoint, and returns the **same sentence** an address gets. **A lookup that
cannot answer does not refuse** — DNS down, a name not published yet, a DNSSEC
failure — so a contact is never turned away for the resolver's trouble, and a
contact saved in that window is still caught at send. Both clients mirror it
from the address they already resolve while the recipient is typed
(`resolvedSp`), so the warning also arrives before Build instead of at it.
Contacts saved before this are not swept: a wrong-chain one stays until it is
sent to or edited, and the send still refuses it.

**The phone's *★ Save contact* saves** (*"clicking Save contact after entering it
on Send screen doesn't save it: you have to enter label and click Save"*). It was
a toggle that opened a label field and a second *Save* button. It is the web's
shape now: an optional label field and the button that says what it does, shown
only for an address not already saved, falling back to the address as the label.
`check:send` pins it.

**An SP address needs a name of its own (2026-12-14:** *"when clicked Sweep to Segwit and selected contact that
is no longer in whispa it populates with the SP address.. contact then got removed from list but stayed on
screen and was saved again with a long sp address, which in Manage pop up is all mangled up.. should not allow
saving long sp without nickname for an address"*). **This reverses "falling back to the address as the label"
for an SP address.** The removed contact's address stayed in the recipient field, so the *Save contact* row came
back, and with no name typed the address was saved as its own label: a hundred unbroken characters in the Manage
list. Now an address with no name is refused (**"Give this address a name."**) and the button is disabled until
one is typed, on the web and the phone; the field reads *Name (e.g. Alice)* for an address and keeps *Label
(optional…)* for a BitMail, which is short enough to stand in for its own name and still does. **siLNt is the
authority** (`contact_label_problem` in `crud.py`, called by `create_sp_contact` and `update_sp_contact_label`):
an SP contact's name is required and at most 40 characters (what both fields already capped), which is also
what keeps an address, over a hundred, from passing as a name; a rename to nothing is refused the same way. The
Manage list's name also wraps now (`.sc-name`), because contacts **saved before this keep their address as the
name** and are not repaired: they show wrapped rather than mangled, and *Remove* and saving again with a name
is the fix. **Not changed, and worth knowing:** *Sweep to SegWit* stays in force after the recipient is replaced
from the contact picker, so its explanatory line can sit over somebody else's address; the report's first half
(picking a contact after a sweep) was read as ordinary behaviour, not a bug. `check:send` pins both clients; the
siLNt pytest file cannot be collected in this container (the pyo3 panic), so its new tests' assertions were run
by hand against the source. Driven in Chromium against the built signet app with a stubbed backend: no name
disables Save with the address in the field, a name enables it and posts `{label, value}`, a BitMail needs none,
and a 110-character label wraps inside the Manage row with no horizontal scroll. **Phone not seen on a device.**

## Stealth mode hides an icon, not an app

Added 2026-10-31. The home screen can show a **Calculator** or **Notes** icon
instead of the wallet, chosen under Settings → Security → Home screen.

Android gives an app one icon per enabled `activity-alias` carrying
MAIN/LAUNCHER, so the manifest declares three onto `MainActivity` —
`.Launcher`, `.LauncherCalculator`, `.LauncherNotes` — and
`stealth/StealthModule.kt` flips which is enabled with
`setComponentEnabledSetting`. **`MainActivity` carries no launcher filter of
its own any more**, and that is the line that makes the feature real rather
than decorative: a filter there cannot be disabled, so the wallet's own icon
would sit on the home screen whatever the user chose.

**The failure to design against is ZERO enabled aliases.** That is an app with
no icon on any launcher and no way to start it — for a wallet, somebody's money
behind a door with no handle, recoverable only by reinstalling and restoring
the seed phrase, which plenty of people do not have to hand. So `setAlias`
**enables the target before disabling the others**: between the two calls there
are briefly two icons, which is cosmetic and self-correcting, where the other
order leaves a window with none and a process killed inside it never reaches
the enable call. An unrecognised name is **rejected**, never quietly resolved
to `default` — that would turn stealth off for a caller that asked for a
disguise. `check:stealth` pins both, the one-enabled-alias rule, and that every
`setComponentEnabledSetting` passes `DONT_KILL_APP` (without it Android may
stop the process the moment the toggle is used, which reads as a crash caused
by turning on a security feature).

The alias `android:name`s are **frozen**. A launcher stores the component
behind a pinned or home-screen icon, so renaming one leaves whoever pinned it
with an icon that opens nothing. Icons and labels can change freely.

**The component name is (applicationId, namespace-qualified class)**, and
getting that wrong is how this shipped broken on 2026-10-31. `namespace` is
`com.thrilla_btc.thrilla`; `applicationId` is `com.whispawallet.app`, plus
`.signet` on the signet flavor. `getPackageName()` returns the applicationId,
so a class built from it names `com.whispawallet.app.Launcher`, which does not
exist — `setComponentEnabledSetting` throws *Unknown component*, every call
fails, and the user gets "Could not change the icon" with nothing to say why.
app/build.gradle already documented this exact divergence for
`build_config_package` and react-native-config's `BuildConfig` lookup, and this
walked into it anyway. `StealthModule.aliasPackage` holds the namespace and
`check:stealth` pins it against build.gradle's, because nothing else notices
the two drifting until somebody tries to turn stealth on.

**Mainnet and signet have the same launcher artwork**, which the feature made
worth fixing: one `res` directory serves both flavors, so only the label
differed (`WhiSPa` / `WhiSPa Signet`) and launchers truncate that. Signet now
has its own `android/app/src/signet/res/mipmap-*/` — the same icon with an
amber disc, chosen over lettering because at mdpi (48px) any text is mud.

**Badging `ic_launcher.png` alone does nothing on any modern phone**, which is
how this shipped invisible the first time. `mipmap-anydpi-v26/ic_launcher.xml`
declares an ADAPTIVE icon — `@mipmap/ic_launcher_foreground` over
`@color/ic_launcher_background` — and from API 26 the launcher draws that and
ignores the legacy PNG entirely. The override was generated, built, installed
and identical to mainnet. A flavor overriding the icon must override
**`ic_launcher_foreground`** at every density, and `check:stealth` fails a
flavor that overrides one without the other, or that ships a foreground
byte-identical to main's.

The background colour was the obvious alternative and is nearly useless here:
the foreground artwork fills the safe zone, so the background shows as a thin
rim at most. The badge goes **on the foreground**, and its placement is
arithmetic rather than taste — an adaptive foreground is 108dp with only the
central 72dp guaranteed, so a circular mask keeps radius 0.333 of the image
from centre. The first attempt sat with its outer edge at 0.361 and would have
been sliced off on a round-icon launcher; it is at 0.325 now.

The decoy icons are deliberately NOT badged: a disguise that advertises which
build it is would be a poor disguise, so two installs both wearing Calculator
look identical on purpose.

**The current icon is read from the PackageManager, never from app storage.**
The enabled state is what the launcher obeys and it outlives this app's data,
so a cached copy can disagree with what is actually on the home screen — and
the screen offering to change it has to show what is true.

**What it does not hide**: the app name in Settings → Apps and in the storage
and battery lists; the recent-apps card; and the header of every push
notification. All of those read the *application* label, which an alias cannot
touch.

The Settings copy **used to say all of that** and no longer does (2026-11-08,
on the user's instruction: *"under home screen drop the complete text, just
say: Show app icon as one of the above"*). It was a help line restating the
chips and a four-sentence note listing the three places the name survives,
sitting in front of a control whose three labelled chips are the whole
decision. The section is one line now.

Know the trade, because the paragraph was not written for nothing: somebody
can now turn on a disguise believing it is more complete than it is. What
makes that survivable is that the thing most worth knowing is not an
explanation at all and **stays** — see the next paragraph. `check:stealth` no
longer requires those sentences; it requires the help line to stay SHORT,
because the failure to guard against now is it growing back one true clause at
a time.

**And it caught itself out on the way**: both copy rules went on passing after
the copy was deleted, because the comment explaining the deletion quoted the
sentences they matched. `SecurityPage.tsx` is comment-stripped before any
assertion now — the trap this check already documents for `DONT_KILL_APP`,
walked into a second time from the other direction.

**So turning a disguise on turns alerts off** — a payment arriving under
a calculator icon would otherwise still say WhiSPa on the lock screen, which is
the one place it matters most. That is gated on `isDisguised()` rather than on
one alias name, so a third decoy added later cannot ship with alerts on.
Turning them back on is left to the user: somebody who removed the disguise has
not necessarily decided they want their lock screen naming this app again.

And anyone who *taps* the decoy gets the wallet. The disguise is against a
glance, not against a search; the app lock and the duress PIN are what stand
behind it. A working calculator with a secret entry code was considered and not
built — it is a second UI surface to keep working and a new way to be locked
out, and coercion is what the duress PIN already answers.

Android only. `stealthAvailable()` asks `NativeModules.StealthModule` rather
than a build flag, for the reason `push.ts` gives about its own module, and the
section does not render without it — a switch storing a preference nothing can
honour is the worse failure.

## The backup IS a wallet backup

**What it is for** (2026-11-08, the user stating the use case): *"the whole
use case for backup/restore is: user loses, replaces the phone, reinstalls the
app. When he logs in to new phone, reinstalled app he can just restore from the
backup instead of importing wallet or entering wallet recovery keys."*

So a **phone** backup carries each wallet's seed phrase, and a restore
recreates the wallets from it. Everything below about labels still holds; this
is the thing on top of it.

**KNOW WHAT THAT MAKES THE FILE.** Anyone holding it and the passphrase can
spend the coins. It is not a file of notes any more. That was put to the user
with the trade spelled out and chosen deliberately, and three things changed
with it: the key is the wallet's own passphrase rather than a password this
file invented, the floor rose from 8 to 12 by that change alone
(`PASSPHRASE_MIN_LENGTH`), and the KDF cost doubled.

**The passphrase is CHECKED, not taken on trust** — *"if wrong passphrase
entered the wallet doesn't get backed up"*, and since 2026-11-09 a passphrase
that opens NOTHING refuses the save outright, on both clients (*"if user enter
invalid passphrase, we would warn him that it's wrong and won't save the
backup?"*). The phone already did; the web did not, and the asymmetry was the
kind that hides — its keys do not depend on the passphrase, so a mistyped one
still wrote a perfectly good file, sealed under a secret that opens none of
those wallets, carrying keys and no words, with the mismatch mentioned after
the download had already happened.

**The test is "opened nothing it COULD have opened", never "opened
everything"**, and the case it must not refuse is a browser holding no
phrases: nothing can be concluded about what was typed, so the keys-only file
still saves — that is the older wallet's backup and always was.

**AN ACCOUNT HAS ONE WALLET**, which is worth stating because the first
version of this note justified the rule with a second one and was corrected:
*"what second wallet!!?? we only allow single wallet per account!!"* The server
caps it — `max_wallets_per_user` defaults to **1 per network** (siLNt
`models.py`), `api_create_wallet` refuses the rest with *"Wallet limit
reached"*, and `WalletsView` hides ＋ New Wallet at the cap. Each client build
is network-locked, so one build sees one network and one wallet.

With one wallet the rule reads simply as *"that passphrase did not open your
wallet"*. It is still written per wallet because the cap is an INSTANCE
setting (0 = unlimited) rather than a law, and a loop that degrades sensibly
costs nothing; `check:backup` pins that degradation rather than claiming the
product has two. `check:backup` also pins that the refusal sits BEFORE
`encryptBackup` on both — a warning after the download is not a refusal. Deriving an SP address from (seed,
typed passphrase) and comparing it to the one the account holds is a complete
test, since BIP-39 feeds the passphrase into the seed: one wrong character
gives a different wallet. A wallet that fails is **left out and named on
screen**, because sealing a phrase under a secret that cannot open it produces
a file that looks perfectly fine and restores nothing.

**Both clients carry a wallet, by different routes**, and getting that wrong
cost a fourth report: *"saved backup in web app and restored in mobile and
still asks for recovery key… in mobile, after restore it was saying that the
recovery phrase is not there — there is no recovery phrase, just the
passphrase!!"*

Correct on every count, and the file had what the phone needed the whole time.
The browser DOES generate a phrase at wallet creation — `WalletsView` calls
`generateMnemonic()`, derives from it, shows it once and never stores it. What
`keyvault.js` keeps is `{ scanSecret, spendKey, refundAddress, sweepAccount }`.
So a web backup cannot carry a phrase, and for one build it therefore carried
**no wallet at all**, while the browser was holding exactly what
`storeWalletKeys` takes.

**THE TWO FILES ARE INTERCHANGEABLE NOW** (2026-11-08, on the user's
instruction: *"this needs to work regardless of the app: backup/restore from
either web or mobile app"*). They were not, and the asymmetry was invisible
from the outside: restoring a web file on a phone produced a wallet that scans
and spends and cannot show its phrase. That was honest while the browser had
no words — but since it started KEEPING them (`keyvault`'s `seed:` records),
it had them and still shipped keys only. The collector never asked.

- A **phone** file carries `wallets[n].mnemonic`.
- A **web** file carries `wallets[n].mnemonic` too, for every wallet this
  browser holds the words for, **and `wallets[n].keys` beside it**. Both,
  deliberately: the keys are what restore a wallet whose words this browser
  has never had, and dropping them would stop an older wallet's file
  restoring at all. A record carrying both restores from the phrase —
  `restoreWallets` reaches the keys-only branch only when there is no
  `mnemonic`.

So a file from either app, restored into either app, gives a wallet that can
show its seed phrase — provided the file HAS one. A file written before this,
or made for a wallet whose words were never kept, has none to give, and both
screens say that rather than naming a client.

**And the browser can check the passphrase now**, which it could not before
and said so. With a phrase in hand it runs the phone's own test —
`deriveSilentPayment(phrase, passphrase)` must give the address the account
holds — and a phrase that fails is **not written**, while the keys still are,
so a wallet is never lost from the file over a mistyped secret. For a wallet
with no stored phrase the only check is `spAddressFromKeys`, which says
nothing about the passphrase. The copy states which case a wallet is in, since
"checked" and "cannot be checked" are both true here depending on the wallet
and claiming either alone is a lie about half of them.

`spAddressFromKeys` (in `spKeys.ts`) is what makes the web half honest: the
same bech32m encoding `deriveSilentPayment` ends with, from the other
direction, so it needs no seed and no passphrase. The browser still **cannot
check the passphrase** and says so; what it can check is that the keys it is
sealing add up to that wallet's own SP address, which is the test that decides
whether the file can restore anything. A wallet whose keys are missing or do
not match is left out and named, exactly as the phone leaves out one its
passphrase does not open — and a save that left one out keeps the modal open
to say which.

**`alreadyUsable` asks for a seed only when the FILE has a phrase.** Demanding
one for a file that could never carry one makes every later restore try again
and report a missing phrase that was never missing from the file's point of
view — which is how *"it says the recovery phrase is not there"* reached
somebody who had only ever used the web app.

**And Security calls it the SEED PHRASE, and says only what is true of this
device** (2026-11-08, reported against a wallet whose keys had just been
restored from a web file: *"shows that recovery phrase cannot be shown in
Security. That is not right. Do not call it recovery — that is seed phrase and
we have just restored it? No. If store just spend/scan keys and not seed
phrase, just say that seed phrase was not entered on the phone"*).

Two separate things wrong, and the second is the one that matters. The message
read *"Not on this phone. It is shown once when a wallet is created, and is not
kept here afterwards"* — which is a **story about where the words went**, and
it is false for this wallet. A web backup carries derived keys and never a
phrase, because `keyvault.js` has never held one; the restore did exactly what
it should and there were no words anywhere in it. Telling somebody their phrase
"is not kept here" sends them hunting for a copy that was never made, which is
the belief that loses coins pointed the other way round.

What the screen can actually see is one fact, true on every path into this
state: the phrase was never typed in on this device, and the keys that scan and
spend are. So it says that and stops — *"Not entered on this phone, so there is
nothing to show. This wallet's scan and spend keys are stored here, so it still
scans and sends."* `SeedRevealModal` says the same where it used to tell the
same story.

**And then it says what would BRING the words**, because the flat denial left
the next question unanswered: *"in mobile it says: not stored on this phone,
but it's restored from a file wallet!!"*. Both halves are true at once and
neither is obvious — a backup saved from **this app** carries the words; one
saved from the **web app** carries keys only, because the browser has never
held them. Restoring the second kind is exactly what produces a wallet that
works and cannot show a phrase, which is the state that report is written
from.

**The section lists EVERY wallet on this network**, each row naming its own
state, rather than the one `pickSilntWallet` happens to return — and that was
written against a case this product does not have. An account holds ONE
wallet (see "an account has one wallet" above), so with one wallet the list
renders exactly as a single row would and the title is hidden; it answers a
two-wallet reader who cannot exist unless an operator raises the cap. Dead
generality rather than a fix: harmless, identical on screen, and not what
solved the report it was written for — the FIELD was. Worth collapsing if
anyone is in here anyway; not worth a commit of its own.

**The web can show the words now, and until 2026-11-08 it could not** — asked
for straight after the Security message above: *"if the seed phrase is not on
the phone, then it should be in web app? there is no reveal seed phrase in web
app — add it under the wallet settings — to reveal it, user must enter the
account password"*.

**The premise was wrong and the request was right.** It was in neither place.
`WalletsView` generates a phrase, derives from it, shows it once and keeps the
KEYS; `keyvault.js` has never held words. So nothing had gone missing from
that wallet — there was never a second copy — and the browser could not answer
the question for any wallet, not just a restored one.

It can now, for a wallet **created, imported, recovered or restored from this
browser since that day**. One made before it has no phrase stored and never
will. Such a wallet still scans, still spends and still backs up — the keys
are what do that — and the one thing it cannot do is move to another wallet
app. **A phone backup restored here brings its phrase with it**, which is the
one way back for an older web wallet that also exists on a phone.

**The menu item is NOT gated on there being one**, and that is a reversal of
the same day. It was hidden unless `hasSeed` — on the reasoning that an item
opening a dialog which ends in "nothing here" is the dead control the Restore
button was reported for. Reported straight back: *"I am still unable to see
the Seed phrase reveal in either web or mobile"*.

Hiding it answers nobody. Somebody hunting for their words finds no trace of
the feature and cannot tell which of three things is true — this build does
not have it, this wallet is the wrong one, or something ate the phrase. The
dead-control rule is about a control with **no explanation**; when there is
nothing stored, that empty state is the whole job of opening it at all.

**And with nothing stored it offers a FIELD, not an explanation** (2026-11-09).
That empty state spent a day saying where the words were not — nothing was
lost, they were shown once at creation, restoring a backup brings them when the
file has them. Every sentence true, and the answer to none of it: *"I am still
unable to restore from web into the phone and see the seed phrase!!! … nobody
fucking cares … they just want to be able to see the seed phrase which must be
stored locally in either browser or mobile!!! never on the server!!!"*

The reason four rounds of fixes could not help is worth stating plainly,
because it is not a bug anywhere: **a wallet made in the browser before it kept
phrases has no copy of them anywhere in the system.** Not in the vault, not in
any file either client could write. The backup was not at fault and neither was
the restore; there was nothing to carry. The only copy in existence is the
paper the user wrote at creation, so the single useful thing either client can
do is **take it** — `SeedRevealModal.vue`'s empty state and the phone's
`SeedEntryModal.tsx`, off the Security row that used to explain.

Recover Keys has had this exact form all along and renders **only while the
keys are missing**, so the wallets this applies to — working ones — could not
reach it. That is the whole of the gap.

It is **checked, not taken on trust**, by both: derive from (words,
passphrase) and require that wallet's own `sp_address` back, which one wrong
word or a wrong passphrase fails. Local throughout — the derivation is in the
client and the write is to the vault or the keystore. `check:seed` pins the
field, the check and the storage call on both.

**And a save that cannot put the words in says so**, where it can still be
fixed rather than on another device that has nothing to show.
`collectWalletKeys` used to drop a phrase at two silent `continue`s — the
vault holds none (`none`), or the one it holds does not derive the wallet under
the passphrase just typed (`passphrase`) — and both wrote a perfectly good file
whose restore produces a wallet with no words. It returns `noSeed` now, the two
cases apart because they need different answers from the reader, and the web
save screen stays open to name them.

That state is decided **on open, per wallet**, by an `immediate` watcher — and
the immediate matters: the modal can mount already open, and a watcher without
it fires only on a CHANGE, so the empty state never rendered and the password
form showed instead for a wallet with no words. Driving the real modal in
Chromium is what caught it; `check:vue`, `tsc` and every behavioural control
were green over it.

**The phrase is a separate vault record** (`seed:<id>` beside `wkey:<id>`), and
the three reasons are each a bug if it moves: a phrase inside the keys blob
would ride into `wallets[n].keys` in a backup file, where `assertNoSecrets`
refuses key material at any path but `wallets[n].mnemonic` — the file would
stop saving, on a path nobody was changing; `hasVaultSeed` answers the wallet
card with no decrypt, where asking the keys blob would decrypt a spend key to
lay out a menu; and forgetting a phrase must not take the keys with it.
Deleting the WALLET takes both.

Know what storing it adds, which is portability rather than exposure: the
vault already holds the spend key and the BIP-84 account xprv, which together
spend everything those words reach. Anyone who can read the vault could
already take the coins; what they gain is a phrase that opens the wallet in
somebody else's software. That is the same trade the phone made, and it is why
the reveal sits behind something.

**The gate is the WALLET PASSPHRASE** (2026-11-09, on the user's instruction:
*"to reveal seed phrase user should enter passphrase, not account password"*).

It was the account password for one day, checked by a POST to the auth
endpoint on the reasoning that nothing local could check anything — the
vault's wrapping key comes from the API keys, not from a password, so
comparing it here would have been theatre. That reasoning stopped applying the
moment the vault held the phrase. The passphrase **can** be checked locally,
completely: BIP-39 feeds it into the seed, so `deriveSilentPayment(stored
phrase, typed passphrase)` gives this wallet's own `sp_address` back or it
does not, and one wrong character gives a different wallet.

Three things that buys, in order of how much they matter. It asks for the
secret that belongs to the **thing being revealed** rather than the account
around it. It is a real check rather than a comparison against something a
server will answer for. And it makes the reveal work with **no network at
all** — the words were unreachable exactly when the instance was down, which
is one of the moments somebody goes looking for them.

Be clear about what the gate is NOT: encryption. The passphrase is stored
nowhere and is not the vault's key, so this stops a person at the keyboard and
nothing else — code running in the page can read the vault without asking
anybody anything, which is equally true of the spend key sitting beside the
phrase. See the note at the top of `keyvault.js`.

**Forgetting keys, and deleting a wallet, forget the words too** (2026-11-12,
asked as *"does forget keys on this device also remove the seed phrase… also
check that deleting wallet also removes them"*). The answer was half yes. On
the phone `removeWalletKeys` has always called `forgetSeed`, and so does the
duress wipe. On the web `vaultDelete` takes both `wkey:` and `seed:` records,
so **Delete keys** did remove the words from IndexedDB — but left the in-memory
seed index listing them, so the wallet card offered a reveal for a phrase that
was gone until the page was reloaded. And **deleting a wallet in the browser
never touched the vault at all**: the server row went and the spend key and
phrase stayed, for a wallet the user believed they had taken off the machine.
`WalletsView.confirmDelete` now calls `auth.removeWalletKeys` AFTER the server
agrees (a refused delete must leave the keys), `vaultDelete` updates both
indexes, and Account's forget button also shows for a browser holding only a
phrase. `check:seed` pins each, phone and web.

**And the passphrase is stored NOWHERE, which had no control until now**
(2026-11-09: *"wallet passphrase should never be stored anywhere!!"*). It is
the one factor that is not on the device, which is what keeps a stolen vault
or a stolen keystore short of a working recovery — and it is now typed in more
places than it used to be (the backup's key, this gate, the seed-entry form),
each one a chance to keep it "just for this session". `check:seed` scans `src/`
for a write whose value is a passphrase-named binding, matched on the WRITE
rather than on the word, because the word itself is all over the copy.

It must not go over the wire either. `recoverWalletKeys` posted an encrypted
mnemonic **and** the passphrase so the server could derive — the pre-on-device
path. It and its endpoint were removed 2026-11-21 (see "Signing sends no key"),
and `check:seed` now pins that no client has it, and that the web's create
payload is `{ title, network, sp_address }` with no secret in it — a payload the
server would now refuse if it had.

The phone's reveal is **unchanged** and still asks for the app PIN (or
biometrics): that is a device gate, not an account password, and the duress
PIN's refusal to reveal lives inside it. Changing it is a removal, so it is a
question rather than a consequence.

**`check:backup` runs the whole chain now**, which nothing did while those four
rounds went by: collect a web file for a wallet whose words the vault holds,
seal it, open it, hand it to the phone's `restoreWallets` and assert the phone
can then show that phrase. Every piece had its own control and the chain
between them had none.

`check:seed` EXERCISES the vault against an in-memory IndexedDB, because every
failure here round-trips: a phrase written into the keys blob still reveals, a
seed record sharing the keys' prefix still reads back, and a forget that
deletes the wrong record still returns without an error. It also checks the
stored bytes do not contain the words — "it round-trips" is exactly the test
that passes with a phrase stored in the clear.

**And then it is SEED PHRASE everywhere** (2026-11-08, asked for directly:
*"yes, rename recovery phrase to seed phrase everywhere"*). It started as that
one screen; one surface renamed is an inconsistency, and the sweep is the
deliberate pass that answers it. Both clients, every string: wallet creation
and import, the send and scan screens, the delete and sign-out confirmations,
the SegWit card, the backup screens, the terms page in both repos, the Face ID
usage string in `Info.plist`, the F-Droid and Zapstore descriptions, and the
checks that pin any of that wording.

Three things it deliberately did NOT touch, each for its own reason:

- **`keySource: 'recovery-phrase'`** in a backup header. That is a value in a
  file somebody already holds, not a label — renaming it makes every backup
  written between 2026-11-04 and 2026-11-08 unreadable, which is the one
  outcome this feature may never produce. The LABEL derived from it says *seed
  phrase*; the wire value stays.
- **Quoted reports**, here and in the source comments. *"there is no recovery
  phrase, just the passphrase!!"* and *"12 words recovery phrase is not what
  you should be asking for"* are what was written; editing somebody's words to
  match today's vocabulary makes the record useless for working out what they
  were looking at.
- **`CHANGELOG.md`** and the F-Droid MR reply, which are records of what
  shipped and what was said at the time.

**And the sweep missed every place the two words WRAPPED A LINE**, found the
next day while answering a question about something else. Three of those were
user-facing — the phone's "showing your recovery phrase needs something to
check it against", and two on the **terms page**, which `check:terms` had
nothing to say about because it matches the phrase loosely. A rename done by
matching a string on one line misses exactly the cases a formatter made, and
nothing in the build, the lint or any check knew the word had changed.

`check:seed` holds it now: comments are **stripped first**, and no
`recovery phrase` may survive anywhere in `src/` — wrapped or not. That rule
only works BECAUSE the quoted reports live in comments, which is where they
have to stay; what is left after stripping is copy.

"Recover Keys" is unrelated and unchanged — that button is about the scan and
spend keys this device is missing, which is a different thing from the words.

`services/walletBackup.ts` is both halves, with every dependency injected —
keystore, derivation and api — so it typechecks under both tsconfigs and a
check can drive it with no device. Four things in it are each a restore that
would look like it worked:

- **A wallet already on the account is matched by SP ADDRESS**, never by the
  id in the file. Without that, restoring twice makes a second copy of every
  wallet, each with its own id and history.
- **But "on the account" is not "working here", and conflating them broke the
  main case.** Reported 2026-11-08: *"restore on mobile didn't work, it still
  said that wallet keys need recovery."* Reinstalling the app deletes nothing
  server-side, so on a new phone **every** wallet is already on the account —
  and a restore that stopped at "already there" skipped all of them and stored
  nothing. The account was never what was missing; the KEYS were. A wallet on
  the account whose keys are absent from this device is now **adopted**: keys
  and phrase derived from the file's phrase and stored against the id the
  account already holds, with no second wallet created. `hasKeys` and `hasSeed`
  are asked per wallet and **not knowing means no**, because writing keys that
  were already correct costs a write and the other way round costs the feature.
  That question is asked FIRST, before any derivation — a wallet that is
  already usable needs no keys derived, and deriving them would also report a
  phrase/address disagreement for a wallet that works.
- **The derivation is verified again before anything is created.** A
  hand-edited file would otherwise create a wallet at an address nobody can
  reach, which is indistinguishable from success until a payment never
  arrives.
- **The BIRTH height travels, not the resume point.** A restored wallet is a
  new row with no coins; setting `last_height` from the old `last_scan_height`
  would declare every block below it already read, and the resume point only
  moves forward, so the history would be gone for good.
- **And the WEB never put one in the file until 2026-11-09**, reported as
  *"backup file does not store the born at height block for the wallet"*.
  Both collectors had preserved `lastHeight` all along; the web's
  `walletRefs` built its records without it, so there was nothing to
  preserve. The phone's has carried it from the start — the same one-sided
  asymmetry as the `keys` bug, and the check here was one-sided in the same
  way: it asserted the phone's collector MAP carried the field and was green
  over a web file that never had one.

  **It is not a missing field, it is a silently empty wallet.**
  `api_create_wallet` defaults `last_height` to the **oracle tip** when the
  payload omits it, so a web backup restored anywhere created a wallet born
  today. Every coin received before the restore sits below that birth height,
  the catch-up prompt takes `max(last_scan_height, last_height)`, finds
  nothing behind the tip and offers no scan — a restore that looks perfectly
  successful with the history gone. `check:backup` now pins where the value
  is READ from on both clients, not where it is copied to.

  **Then the scan is offered**, which is the other half of that report. Both
  catch-up mechanisms already compute from `max(last_scan_height,
  last_height)`, so a restored wallet with no progress prompts from its birth
  height — but both hold their evaluation in state that outlives the screen,
  so a restore has to reset it or the banner keeps its stale answer. The
  phone passed `onCreated: resetCatchUp` already; the web passes
  `resetLoginScanFor` now. A file with no height still restores, and still
  lands at the tip: that is the old behaviour, unchanged, for files written
  before this.
- **`false` from the keystore is a failure.** `storeWalletKeys` and `saveSeed`
  return booleans, and ignoring them leaves a wallet on the server with no keys
  on the device: it appears in the list, shows "Recover Keys", cannot scan, and
  reads as a restore that worked.
- **THE NETWORK TRAVELS TOO, and it never did until 2026-11-09.** Reported as
  two things — *"label on SP utxo does not get restored"* and *"born at height
  doesn't get saved correctly to backup file"* — which are one bug, and
  neither of them is about the file. The file was right both times.

  `restoreWallets` built its create payload as `{ title, sp_address,
  last_height }` with **no network**, and the server's `CreateWallet.network`
  **defaults to `"mainnet"`**. So a payload without one did not fail; it asked
  for a mainnet wallet. On a signet build the create is then refused twice
  over: `api_wallet_create` reads `get_backend_config(data.network)`, so the
  birth height is clamped against the MAINNET oracle's `min_scan_height` —
  far above any signet height — and raises *"Wallet birth height must be at
  least N. You entered 123456."*, which is the sentence that report is
  quoting. Behind it, `expected_prefix` refuses a `tsp1…` address "for
  mainnet". Either way the wallet is **not created**, so it is not on the
  account, so `applyServerLabels` has no live wallet to write to and every SP
  coin label comes back unplaced. One root cause, two reports, one step apart.

  **The phone could not see it**, which is why it went unnoticed: its
  `createSilntWallet` injects `network: Config.NETWORK_LOCK` before spreading
  the caller's data, so that client supplied one all along. The web's passed
  the body straight through — the usual one-sided asymmetry, in the same
  shape as the `keys` and `lastHeight` bugs above.

  The fix is in the SHARED restore, because the wallet belongs to the network
  the **file** names, not to whichever build is restoring it; the web's api
  gained the phone's default as well, so no caller can omit it again. And a
  wallet whose network does not match this build is now **named as not
  restored** rather than created: both clients list their own network only, so
  it would otherwise be made, have its keys written to the keystore, and never
  appear — a ghost wallet, which is the same class of silent success this
  whole section exists to refuse.

**The birth height is a number on the wire and text on the server, and
pydantic v2 will not convert one to the other** (2026-11-14: *"on web trying to
import a wallet and got error: last_height, msg: Input should be valid
string"*). `CreateWallet.last_height` in siLNt `models.py` was declared `str`
because the server-derive path (removed 2026-11-21) used `str(height)` as the
mnemonic's key; both clients, and `restoreWallets`, send a JSON number. Pydantic v1
coerced it silently, so nothing ever noticed the mismatch, and the LNbits
upgrade to v2 turned every import and restore - web and phone - into a 422.
The model now takes a number or plain digits through a `before` validator and
refuses everything else (a bool, a negative, a float, text) as a validation
error. **Nothing client-side changed**, on purpose: the server is the
authority on its own types. The same upgrade is the likeliest source of any
other *"Input should be valid string"* report - look for a `str` field a client
fills with a number.

**A backup file is a way to HAVE a wallet, and was offered only to somebody who
already had one** (2026-11-14: *"restoring wallet via backup file should be
available when user has no wallet and wants to create it either via import or
backup file"*). Recover Keys renders only for a wallet whose keys are missing
and the card's menu needs a card, so a new browser or a freshly installed phone
with an empty account - the very case the backup exists for - could not reach
Restore at all. The restore itself never needed a wallet to exist (`live` is
simply empty and `restoreWallets` creates). What was missing was a door:

- **Web**: the empty Wallet page has a *Restore from backup file* button beside
  *New Wallet*, and the New Wallet dialog has *From backup file* beside Generate
  and Import. It is not a third mode of that form - a backup brings its own
  title, phrase and birth height - so it closes the form and opens the Backup &
  Restore dialog. `BackupModal` emits `restored` when a wallet was created or
  given keys, and `WalletsView` reloads its list on it; **without that the page
  behind kept saying "No wallet yet" over a wallet that had just been made.**
- **Phone**: the empty Wallet screen opens `RecoverKeysModal` with
  `wallet = null`. In that state the sheet is only the file route - the
  seed-phrase form checks a phrase against a wallet's address, and with no
  wallet the answer for a phrase is Import in the New Wallet sheet.

**Wallets are restored BEFORE labels**, and `live` is re-read in between, so
the labels land on the wallets this restore just made instead of being remapped
to nothing.

**EVERY WALLET IN THE FILE IS ACCOUNTED FOR ON SCREEN**, and that is the third
*"still asks for wallet keys recovery"*. The first two were bugs in what the
restore DID; this one was what it SAID. Two halves:

- `noPhrase` — a file carrying wallet records with **no seed phrase in
  them** — was counted and then never mentioned, so a backup from the web app,
  or from a build before phrases were carried, or one whose wallet was left out
  at save time, restored nothing and reported `Restored.`
- Worse, a wallet in that state **that was still on the account** was counted
  as `skipped`, which reads as *"already set up on this device, nothing needed
  restoring"* — said to somebody whose device has no keys, holding a file that
  could never have supplied them. `skipped` now means only what `alreadyUsable`
  returned true for; anything else with no phrase is `noPhrase`.

A silent no-op is indistinguishable from a broken feature, and nothing on the
screen let the user tell which file they were holding. It now names the case
and where the fix is: *"…has no seed phrase in it, so it could not be
restored… Save a new backup from this app."* A file with no `wallets` section
at all says so too.

Worth remembering when the next report comes in: **the message is the first
diagnostic.** Three rounds of this were spent guessing between "the build is
old", "the file is old" and "the code is wrong", and the screen could have said
which from the start.

**And `assertNoSecrets` permits exactly two paths**, both under one wallet:
`wallets[n].mnemonic` and `wallets[n].keys.{scanSecret,spendKey,sweepAccount,
refundAddress}` — matched on the PATH rather than the key name. Relaxing the
name test instead would have let a phrase through at
`sections.txLabels.mnemonic` on the way back in, where the payload is whatever
a file says it is. Everything else — a phrase one level deeper inside a
wallet, a key not under `keys`, an xprv, a **passphrase** anywhere at all
(it is this file's key, and a key inside the thing it opens is no key) — is
still refused in both directions.

**The one that nearly shipped silently, TWICE**: each collector rebuilds its
wallet records from named fields, and both of them dropped the field that is
the whole point. `backupData.ts` collected every phrase, verified it, and
**discarded it one line later**; a day after that was fixed,
`backupdata.js` was found doing the identical thing to the web's `keys` —
collected from the vault, checked against the wallet's own SP address, then
rebuilt into an object with four named fields and gone. Both files looked
perfectly normal and restored no wallets at all, which is the fourth *"still
cannot restore"* and the one that reported *"it said that file contains no
keys!! how is that possible when the keys must be in the browser!!"*.

The second one is the more useful lesson: the check written for the first was
**one-sided**. It asserted the phone's map carried `mnemonic` and `lastHeight`
and said nothing about the web's, so the same bug in the other client was
green. `check:backup` now exercises **both** collectors end to end — seal a
file from each and assert the wallet record that comes out carries what that
client has to carry — and still asserts that neither can go and FETCH key
material: the separation that survives every change here is that the SCREEN
reads and verifies it and hands it in.

**A wallet is something to back up on its own.** `countItems` counted label
sections, so a device with wallets and no labels — a fresh install, which is
precisely who needs this — was told **"Nothing to back up yet."** and could
not write a file, with the wallet it would have restored sitting on screen
behind the modal. `countRestorableWallets` is what both screens add in, and it
counts a record that could actually restore something (a phrase, or a scan
key and a spend key) rather than any wallet reference, since the reference
list has always carried every wallet on the account for the id remapping.

**The web restore now puts the wallets back too.** It read `sections` and
nothing else, so even once the file carried keys the browser applied labels
and left the wallet keyless — the same report from the other end.
`BackupModal.vue` calls `restoreWallets` before the labels, as the phone does,
through an adapter: the web's `storeWalletKeys` takes positional arguments,
and `saveSeed`/`hasSeed` answer true because a browser stores no phrase and a
restore must not report one missing that the file was never going to carry.

**Restore is offered from Recover Keys as well**, on the user's instruction
(*"should move restore under recover keys as user should be able to fully
restore wallet from there, leave backup where it is"*) — `WalletsView.vue`'s
recover modal and `RecoverKeysModal.tsx` both open a file, inspect it, ask for
the passphrase and restore. That is where somebody looks when the badge says
their keys are missing, which is the state a replaced phone is in. It is
offered from the Backup & Restore screen too rather than moved out of it:
Recover Keys renders ONLY while keys are missing, so a restore that lived
there alone would be unreachable on a working wallet — which is the case for
restoring labels onto one.

**And on the phone a chosen file TAKES OVER that sheet**, which is a fix
rather than a layout preference. Reported the moment it shipped: *"recovered
from web to mobile via Recover screen, but it didn't prompt me for a
passphrase — there was no field where to enter it. Clicked Open file and then
got warned to enter passphrase, but below where the seed phrase text is."*
The file's secret shared the wallet-passphrase field at the bottom of the
sheet, so **the Open button sat above the field it needed**, with a 12-word
input in between — and the only way to find the field was to press Open, fail,
and read the error naming it. A restore that works on the second press, after
an error, is a restore nobody would have found.

Two things fix it and `check:backup` pins both, because either alone leaves
the bug in: the file's secret is **its own state** (`filePass`), and the field
is rendered **before the button that consumes it**. With a file in hand the
phrase form is not on screen at all — the two routes out of this screen are
alternatives, and one field standing for two different secrets is the same
shape as the backup screen's own *"restored without being prompted for a
password"*. One tap goes back to the phrase, named, because hiding a form is
only safe while something says how to return to it.

The web has none of this: its Recover Keys modal hands over to `BackupModal`,
which already asks for the file first and the secret second. The phone keeps
it inline because there is nowhere to hand it to — the Settings page is not
somewhere a modal can send somebody mid-recovery.

**And an open reports its progress.** The KDF runs for seconds and the restore
screens said nothing until it finished, reported as *"there is no progress
when opening file, user not aware that it's restoring"*. Both ends now render
the throttled percentage and then the stage, which is the same argument
`throttleKdfProgress` already makes about the save side: a job with no visible
progress is indistinguishable from a hang, and the KDF is the slowest thing
either client does.

**And the stretch AFTER the KDF was still silent**, reported 2026-11-09:
*"in phone, when opening a backup file, nothing happens for some time, there
is no progress and then suddenly it restores."* The percentage reached 100 and
stopped there for the whole restore — one `deriveSilentPayment` per wallet
(PBKDF2 over 2048 rounds plus an EC multiply, **synchronous**), the wallet
creations, the keystore writes and the labels over the network, all behind the
KDF's last message.

`restoreWallets` takes an `onProgress(done, total, title)` now, called before
each wallet. **It is awaited, and that is the half that matters**: a
`setState` in front of synchronous work never paints, so a message set and
then followed by a derivation arrives after the thing it was meant to explain.
Awaiting lets both clients yield one macrotask — `paint()` on the phone,
`setTimeout(r, 0)` in the modal — before the thread is taken again. Driven
with a deliberately blocking derivation, the lines land at 1ms, 122ms and
243ms of a 363ms restore; with the yield removed, **none of them reaches the
screen at all** until it is over, which is the report exactly. A callback that
throws is swallowed — the progress line belongs to the screen and the restore
belongs to the user.

**What it was before**: added 2026-11-03, cut back on 2026-11-04 after the user
put the objection that made it necessary — *"if user deletes app or wallet, the
utxos and tnxs are removed from the backend. restoring them in the app won't
restore them on the server."* That objection is still correct about the server
and is answered below; what changed is that the file now also carries the one
thing the server never had.

**The device-only data** is the rest of what it holds: transaction labels,
SegWit address labels, and (on the web) the BitMail pins.

**It holds no contacts, and both screens said it did until 2026-11-08.** Asked
directly: *"don't we store Tango connections on the server, so user removing
them from tango should not be able to restore them via file?"* — yes, and the
word was wrong twice over. A connection is a row in `silnt.payjoin_contacts`
naming **both** user ids; it lives on the server and cannot be re-created from
one side, because the other has to accept. So a file could not bring one back
even if it carried it, and the screen was promising exactly that to the person
most likely to be looking for a way back — somebody who has just deleted one.
The same goes for `payjoin_contact_labels` and `sp_contacts`. Both screens now
say **"Backs up your labels."**, and `check:backup` refuses the word on either.

What "contacts" was reaching for was `bitmailPins`, which is not an address
book: it is trust-on-first-use evidence, the SP address the user's own BitMail
should resolve to. Which makes it the one section **a restore may not
overwrite** (`NEVER_OVERWRITTEN`). `bitmailpins.js` refuses to replace a pin
with a different value, because a silent replacement is how a repointed DNS
record would be masked — and "the file wins" would otherwise walk around that
refusal with a file. A pin the file disagrees with is kept and counted as a
`conflict`; a pin this device does not have is still restored, which is the
useful half, since a new browser inherits the trust anchor. Neither screen
lists the ways that happens any more; see "Where it lives" below for why both
now say one line and name no device. `services/backup.ts` does the crypto;
each client supplies its
own collector because the two store this differently — the web in
`localStorage` under `thrilla_*_v1`, the phone in the platform keychain under
named services.

**What it does NOT do, and this is what the objection established.** There is
no transactions table: `silnt.utxos` is the only coin store and the history is
a view over it. Of its columns, `amount`, `priv_key_tweak`, `pub_key`,
`utxo_state`, `timestamp` and `spent_in_txid` are a cache of the chain, which
`insert_utxos_for_wallet` rewrites on every scan. So the coins and the history
**do come back** after a delete — import the phrase, rescan, the chain is the
authority. Only three columns are original user data: `label`, `frozen` and
`freeze_reason`, plus the address labels behind
`PUT /wallet/{id}/addresses/{addressId}/label`.

**The two label sets are in the backup now** (2026-11-08), which closes most of
that gap. It was reported from the outside: *"just restored a file where label
for segwit address tnx got restored, but not for SP tnx label — if we are only
backing up labels, it's not really a wallet backup, is it?"* Exactly right, and
the split was invisible: a SegWit label is device-only and was in the file; an
SP coin's label is `silnt.utxos.label` and was not. A backup that restores half
of somebody's labels, by a rule nobody can see, is worse than one that says it
restores none.

`services/serverLabels.ts` reads and writes them through the same endpoints the
UI uses, so the server stays the authority and every ownership check still runs
there. The **api is injected** rather than imported: the two clients have their
own api modules with the same function names, the file has to typecheck under
both tsconfigs, and a check can drive it with a fake and no network. Sections
are keyed **per wallet** and remapped through `remapWalletIds` for the usual
reason, by **txid** within a wallet for a coin (what the endpoint takes, and a
fact about the chain) and by **address** for a labelled address.

Three things it has to get right, each of which otherwise produces a restore
that looks like it worked:

- **A label whose coin is not scanned yet is `pending`, not failed.** The
  endpoint 404s when the wallet holds no coin from that txid, which is the
  normal state between adding a wallet back and finishing a rescan — the coins
  come from the chain. It is **kept and retried** now rather than reported; see
  "the labels a restore could not place" below. The same goes for a labelled
  address, which a scan does not recreate at all because the user made it.
- **An address row's id is the SERVER's**, so the one in the file is stale by
  definition after a wallet is re-added. The match is on the address.
- **A label already equal to the file's is not written.** This talks to a
  server, so a no-op PUT is a round trip spent saying nothing.

`frozen` and `freeze_reason` are deliberately still out. A label is a note and a
freeze flag decides what can be SPENT, so restoring a stale one either unfreezes
a coin somebody froze after the backup or freezes one they released — a backup
file quietly changing the spendable balance is a different kind of risk and
wants its own decision.

**Labelled SP addresses are web-only**, so the phone writes no `addressLabels`
section and ignores one it finds. Both clients name the server sections as
KNOWN, or a section that WAS restored would be reported as left in the file.

### The labels a restore could not place are kept, not announced

Reported 2026-11-09: *"labels for SP outputs are not being backed up.. can they
be?"*, then *"i meant tnx in the Recent tnx or in Activity on web app"*.

**They were in the file.** The collector above has carried them since
2026-11-08 and `check:backup` exercised it. What failed is the other end, and
the reason is the one sentence this whole section rests on: a coin label is
`silnt.utxos.label`, so it needs **a coin of this wallet's to attach to**, and
the coins come from the chain. A wallet that has just been restored has none
until a scan finishes. So every SP label came back `pending` while the
device-only SegWit ones landed at once — which from outside is a backup that
restored half the labels, by a rule nobody can see. That is the *same
complaint* the server-side half was written to answer, arriving from the other
direction.

What the screens did about it was **say so**: *"N labels need their coins
scanned first — scan, then restore again."* True, and useless. A second
restore is a step nobody takes, so a label waiting on one never arrives, and a
label that never arrives is the same thing to its owner as a label that was
never saved. **An instruction in a message is not a mechanism.**

`services/pendingLabels.ts` is the mechanism. `applyServerLabels` now returns
`unplaced` — the entries it did not write, not just a count of them — the
restore stores those, and a flush retries them when a scan completes. Six
things about it are each a bug if they go:

- **Keyed by the id in the FILE, with the wallet references beside them.**
  That is the pair `remapWalletIds` takes. A wallet that is not on the account
  at the moment of the restore has no live id to be keyed under, and its
  sp_address is what finds it later; keying it under the remapped id would
  file it under one nothing will ever match.
- **A FAILED write is owed too, not only a pending one.** The label is owed
  either way, and a 500 or a dropped connection must not be the thing that
  loses it.
- **An already-correct label is placed, not owed.** `kept` leaves the queue,
  or it never empties and every scan retries it for ever.
- **An empty queue makes no network call at all** — one storage read and it
  returns. That is what makes it safe on a path that runs after every scan,
  and it is asserted rather than assumed.
- **A flush that places nothing does not rewrite storage.** The usual case
  while a wallet is still scanning is that nothing lands, and that must not
  cost a keystore write per scan.
- **It is bounded** (`MAX_QUEUED`). A hand-edited file must not park an
  unbounded map on the device to be retried for ever.

**Two triggers per client, and the second is not redundant.** The scan
completion edge is the moment the coins appear — `App.vue`'s completion
watcher on the web, the active→inactive edge in `stores/scanProgress.ts` on
the phone. But that edge only fires for a scan *this client watched*: the scan
that places the labels may have run on the other client, or while the app was
closed, or been the server's own background scanner. So both also flush once
when they load.

**The queue is NOT in a backup** (`thrilla_pending_labels_v1`, named in
`BACKUP_EXCLUDED`). It is a work list for one device; its labels are already
in whatever file they came from, and the moment they land they are on the
server, where a backup collects them properly. Restoring the queue itself
somewhere else would re-apply a label the user has since changed — the file
winning twice, long after it was opened.

**And the duress wipe takes it**, with `txLabels` and `segwitLabels`. It holds
the same "who I paid" map, waiting; wiping the labels that landed and leaving
the ones that did not would hand a coerced unlock the half still on the device.

Both restore messages lost the "scan, then restore again" clause, and
`check:backup` asserts it **absent** on both — the usual rule for copy that was
cut here, because there is now nothing for the user to do and so nothing for
the message to say.

A note for whoever reads the next report of this: **the web cannot label a
transaction at all.** `TransactionsView.vue` has no input in it; the 🏷 badges
are the server's coin labels, set on the Coins page or in the phone's
transaction detail. That is a real gap and is deliberately still open.

And the bug this nearly shipped with is the reason to run things: the web
modal's new counter was called `pending`, which **shadowed the ref holding the
chosen file**. The restore itself worked and then `pending.value = null` threw
*"Cannot create property 'value' on number '0'"*, leaving the file and the
password sitting in the modal — the save-without-a-password bug, back. `tsc`
catches that shape on the phone and cannot in a `.vue` file, `check:vue` does
not look for it, and no behavioural check would have seen it. Driving the real
modal in Chromium did.

**The file carries key material at exactly one path**: `wallets[n].mnemonic`,
on a phone backup. Not the passphrase — that is the key, and a key inside the
thing it opens is no key at all — and not an xprv, spend key or scan key
anywhere. `assertNoSecrets` walks the payload on the way out **and** on the way
back in, refusing any key whose NAME looks like key material at any other
depth, and permitting that one by PATH.

The rule was blanket from 2026-11-04 to 2026-11-08, and the argument that
closed it is the argument that reopened it. A phrase inside was redundant while
the file was sealed WITH the phrase — whoever opens it typed the phrase to do
so. It is sealed with the PASSPHRASE now, which the phrase is not, so the copy
is the entire point.

It remains a tripwire on the payload's **shape**, not a scan of its values: a
seed under the key `notes` would pass, which is exactly why each client
ASSEMBLES its payload from a named list rather than sweeping its storage. The
web list is `BACKUP_KEYS`; the phone's surface is bounded by what its collector
imports, which `check:backup` pins to three modules.

**And the exclusions are a TOTAL partition now** (2026-11-08). Asked *"what
else is in the backup that shouldn't be?"*, the answer was nothing — the file
holds `txLabels`, `segwitLabels`, and on the web `swapTxids` and `bitmailPins`,
none of which the server owns. But the audit found that
`thrilla_wallet_keys_v1` and `thrilla_wkey_*`, the LEGACY CryptoJS key stores
still sitting in a long-lived browser, were **absent from `BACKUP_EXCLUDED`** —
the one category that list exists for. Nothing collected them, because the list
above is explicit, and nothing recorded that as a decision either.
`assertNoSecrets` would not have caught them: `FORBIDDEN_KEY` matches
`mnemonic`, `xprv`, `privkey` and the like, and `wkey_…` is none of those.

So `BACKUP_EXCLUDED` now names **every** `thrilla_*` key the app stores, with a
reason, and `check:backup` scans `src/` for the literals and fails on one that
is neither collected nor excluded — a new key cannot be added without somebody
deciding. An entry ending in `_` is a prefix. The scan strips comments first,
because `backupdata.js`'s own prose names `thrilla_notes` as an example and the
check counted it as a real key on its first run: the trap `check:stealth` hit
with `DONT_KILL_APP` and this file hit with `Math.random()`.

Two entries are worth reading for their reasons rather than their names.
`thrilla_device_id` identifies this browser to the trusted-device check, so
restoring one elsewhere would hand a second machine the first one's trust. And
`thrilla_login_attempts` / `thrilla_login_lockout` are the only entries a user
would BENEFIT from restoring, which is exactly why they must not be: a backup
that could clear them is an offline way around the lockout.

**The file is encrypted with the wallet's BIP-39 passphrase** (2026-11-08, on
the user's instruction: *"user must enter passphrase, which encrypts the file,
so no separate password, just the passphrase with which wallet was created"*).

That is the **fourth** key this file has had — a separate password, the
passphrase, the seed phrase, a password again, and now the passphrase —
and the churn is worth reading as one argument rather than four. Each key was
chosen for what the file held at the time, and the file changed. While it held
labels, a password of its own was right and the phrase was out of proportion
(*"12 words recovery phrase is not what you should be asking for, it should be
a single word which encrypts"*). Once it could bring a wallet back, the secret
that already guards that wallet is the right key for it: it adds no new thing
to lose, it **can be checked** where a password could not, and it comes with a
floor of 12 that a wallet already enforces.

The name `wallet-passphrase` is the one the 2026-11-03 scheme used, on purpose:
both are the passphrase used verbatim, so there is one decrypt path and nothing
to tell apart. What differs is the payload, which says what it holds.

**What the typed-secret checks are now.** A password had none: the confirm box
went on 2026-11-08 (*"drop confirm password field, one field is sufficient"*)
and nothing replaced it but the field being unmasked. A passphrase has a real
one on the phone — it is derived and compared against each wallet, and a wallet
it does not open is left out and named. The web cannot do that and says so.
`validateBackupPassword` still runs in the handler ahead of `encryptBackup` and
judges length alone.

**Neither screen asks for the seed phrase**, and that still holds: the
phrase is read from the keystore, never typed. Every extra place those twelve
words are typed is another place they can be seen, logged or phished — which is
an argument about the KEYBOARD, not about the file, and it survives the file
carrying a phrase intact.

**It is used VERBATIM** — no trimming, no case folding. Both clients send the
raw string, so cross-client compatibility needs no normalisation to agree on,
which is the half of the phrase scheme worth being glad to lose. Folding would
quietly make `Otter` and `otter` one key: a weaker password than the user
chose, and impossible to explain when it bites. `check:backup`'s test password
is mixed-case on purpose — with a lower-case one, folding on the encrypt side
alone passes every behavioural test and only a source regex catches it, which
is how the first version of that control went green.

**Every earlier scheme stays readable**, and `keySource` in the authenticated
header is what tells them apart. A `recovery-phrase` file (2026-11-04 to
2026-11-08) is normalised — twelve words typed with different capitals or
spacing have to give one key — and a `wallet-passphrase` file (2026-11-03 to
2026-11-04) is verbatim. `normalizeBackupKey` survives for the first of those
and for nothing else. Turning somebody's existing backup into a file nothing
can read is the one outcome this feature may never produce, which is the same
reason argon2id stays readable.

**The restore path asks once and applies no length rule.** The floor is
enforced on write; refusing an older file for failing today's policy would
strand it.

### A saved contact showed as `U2FsdGVk…`, and the backup was not why

Reported 2026-11-12 from the phone's Send screen, with the suspicion that
*"they are in the encrypted format… probably due to way they are stored in the
backup file, as I restored from it"*. **The backup holds no contacts** (see
"It holds no contacts" above) — they are rows in `silnt.sp_contacts`, which the
server encrypts at rest and the clients only ever read back through
`GET /contacts`. A restore has no way to write one, so the restore was not the
route; the server returned ciphertext as the address.

`U2FsdGVk` is base64 of `Salted__`, the header `AESCipher` writes, and
`_decrypt_sp_contact_row` ended in `except Exception: pass  # legacy/plaintext
tolerance`. Any decrypt failure — the instance's `auth_secret_key` differing
from the one the row was written under is the likeliest — therefore handed the
stored ciphertext to the client as if it were the address, where it could be
shown, picked as a recipient, and re-saved (which encrypts the ciphertext a
second time).

Plaintext is still tolerated, but by **looking at the value** instead of
swallowing the error: no recipient starts with the cipher's header. A value
that does is decrypted, and peeled again if the result is more ciphertext; one
that cannot be opened comes back EMPTY with `unreadable: true` and a warning in
the instance log naming the contact id. Both clients show "cannot be read",
withhold **Use**, and leave **Change address** — which repoints the row and is
the way back. **If it recurs, the log line is the first diagnostic**, and the
thing to compare is the instance's `auth_secret_key` before and after whatever
changed.

**It was the key** (2026-11-12, from the instance log: *"could not decrypt
contact… ValueError"*). LNbits takes `auth_secret_key` from the
`AUTH_SECRET_KEY` environment variable and, when that is empty, from
`<data folder>/.lnbits_auth_key_v1`, generated once. Setting the variable after
rows were written, removing it, or recreating the data folder changes which of
the two answers, and every row written under the other stops decrypting — with
nothing saying so. `_pj_decrypt` serves **everything** this extension encrypts
at rest (contacts, the background-scan secret, PayJoin descriptors, Lightning
addresses), so the contacts were only where it showed first.

`_pj_decrypt` now tries the current key and then every other place a key could
have come from (`_payjoin_enc_key_candidates`: the other settings names, the
key file as written and trimmed, the environment variables), accepting a result
only if it is printable text, because about one wrong key in 256 passes the
padding check and yields garbage. When an older key opens a row it says so once
per source in the log, naming both **fingerprints** (`_key_fingerprint`: eight
hex of a domain-separated hash — never the key). If no candidate opens it the
row is `unreadable` as above.

What it cannot do is recover a key that is gone: a row written under a secret
that exists nowhere any more is lost, and the remedy for a contact is Change
address. **Before touching `AUTH_SECRET_KEY` on a live instance, copy
`.lnbits_auth_key_v1` aside** — it is the key everything here was written under
unless the variable was set from the start.

**A rotated secret is the likelier reading, and it is unrecoverable by
design** (2026-11-12: *"PayJoin descriptors have the same error… likely key
rotation introduced with the lnbits upgrade due to the security incident"*).
LNbits 1.7.0's guidance after the 8 November attacks includes rotating "other
secrets stored in settings"; if `auth_secret_key` was one of them, the old
value was discarded on purpose, and **no code here can read what was written
under it**. What can be done: look for the old key where it might survive (a
pre-upgrade snapshot of the data folder, an old `.env`, the container's
environment history) and name it in **`SILNT_LEGACY_AUTH_KEYS`**
(comma-separated), which `_payjoin_enc_key_candidates` tries; the log says when
an older key opened a row.

**What a rotation breaks in this extension, audited 2026-11-12**, because
contacts were only where it showed first:

- **Contacts, PayJoin descriptors and xpubs, the background-scan secret, Tango
  payout Lightning addresses** — all `_pj_encrypt`. Contacts show "cannot be
  read" and are repointed with Change address; a descriptor is re-imported
  (its error says so); background scan returns no secret and is silently off
  until re-enabled; **an owed Tango payout whose `ln_address` cannot be read
  has nowhere to go** — check the payout ledger for stuck rows.
- **Boltz refund keys** (`swap_crypto.py`, LNbits `encrypt_internal_message`,
  keyed on the same secret). **The highest-stakes item here**: a refund key
  for a swap whose funds are still locked cannot be rebuilt, and the refund is
  that key. Check for swaps in a failed or timed-out state first.
- **The emailed device-confirmation link and registration-code HMACs**
  (`helpers/device_auth.py::_hmac_sign`, `hash_registration_code`) — keyed on
  it, so a link or code issued before a rotation stops working and the user
  asks for another. **A trusted device itself is NOT affected**: the cookie is a
  device id looked up in the database, never verified against the secret, so
  already-trusted browsers carry on through a rotation. (This note said they had
  to be re-confirmed, and called that "the symptom that says the secret
  changed" — wrong on both counts, corrected 2026-11-12 when the user saw
  trusted devices survive. Their surviving says nothing either way about
  whether the secret changed.)
- **Not affected**: TOTP secrets (stored as-is, so two-factor survives),
  2FA sessions and emailed codes (hashed), and wallet keys, which are never
  server-side.

The structural fix, **not made here and wanting a decision**, is a key of this
extension's own (`SILNT_ENC_KEY` or a file beside LNbits' that nothing else
rotates) with a version prefix on what it writes, so the next rotation of
LNbits' secret cannot take this data with it. It needs a migration pass for the
rows that are still readable, which is why it is a question rather than a
consequence.

**The extension has a key of its own now** (2026-11-12, asked as *"how do we
setup auth key that we can control?"*, with descriptors, contacts and swaps
written off). New rows are encrypted under a key LNbits cannot rotate and are
prefixed `v2:`, so a reader knows which key without trying them all:

1. **`SILNT_ENC_KEY`** in the LNbits environment, at least 32 characters
   (`openssl rand -hex 32`), kept wherever the deployment keeps secrets **and
   copied somewhere offline**; or
2. when that is unset, **`<data folder>/.silnt_enc_key_v1`**, generated once at
   mode 0600 (`O_EXCL`, so two workers cannot each make one).

If neither can be had — a data folder that cannot be written, a too-short
variable — `_pj_encrypt` falls back to the old scheme and logs an error saying
so, rather than refusing to save somebody's data: a loud degradation, never a
silent one. A `v2:` row is read with the extension's key only; asking LNbits'
keys would be asking the wrong ones.

**Rows written before this are moved across by `reencrypt_legacy_rows`**, 30
seconds after start and hourly (it is idempotent): scan secret, Tango
addresses, payout addresses, contacts, PayJoin descriptors. Four rules, each a
way to lose data — a row is rewritten **only if it decrypts**; the new value is
**read back and compared** before anything is written; the UPDATE is
**conditional on the column still holding what was read**; plaintext legacy
rows and doubly-encrypted ones are left alone. An unreadable row is counted in
the log and left untouched, because it may yet open if someone finds the old
key and names it in `SILNT_LEGACY_AUTH_KEYS`.

**What it does not do.** Rows already lost stay lost. Boltz refund keys
(`swap_crypto.py`) are still under LNbits' secret — swaps are off while Boltz
is down, so that is deliberate rather than overlooked, and it is the first
thing to move before they come back. **The emailed device-confirmation link and
registration-code HMACs** still key on `auth_secret_key`; a rotation there kills
only the links and codes in flight. **Do not rotate `SILNT_ENC_KEY`**: there is no
fallback to an older one of its own, so changing it makes every `v2:` row
unreadable by the same mechanism it exists to end — a rotation needs a
migration written for it first. If the key file is lost the log says so on the
next start, once.

`tests/test_sp_contacts.py` runs the real key and migration code against a fake
cipher and a fake database: a row survives LNbits' secret changing, the env key
wins over the file, a short one degrades loudly, a `v2:` row is never tried
against LNbits' keys, and the migration writes one readable row and leaves the
unreadable, plaintext, doubly-encrypted and already-migrated ones alone.

**`SILNT_ENC_KEY` in `.env` was never seen, and a second key appeared**
(2026-11-14: *"I have set silnt_enc_key in .env, but none of the
.lnbits_auth files has that value. There is .silnt_enc_key_v1 there but not
matching"*). Two separate things, and the first is a misreading worth stating:
the env key is **never written to any file**. The key file is only generated
when no usable env key is found, so its existence means some start did not find
one.

That start was the real bug. LNbits reads `.env` through its settings model,
which keeps the fields it declares and does **not** export the rest to the
process environment, so `os.environ.get("SILNT_ENC_KEY")` was empty for a key
that was sitting in `.env`. `_silnt_env_key` now reads the variable and then
`.env` in the working directory (the same file LNbits reads), a real variable
winning, and `_note_active_key` writes one log line saying which key is active
and its fingerprint — look for `[crypto] extension key:` rather than the data
folder.

The hazard behind it is what mattered. Every row written while the variable was
invisible is `v2:` **and under the file key**, and once the env key took over
those rows would have stopped decrypting — the loss this key exists to end,
produced by it. So:

- **A `v2:` row is read with the active key, then the extension's other key**
  (`_silnt_key_alternates`: the file key and the env key, whichever is not
  active). Still never LNbits' secrets, and a result is accepted only if it is
  text, because about one wrong key in 256 passes the padding check.
- **`reencrypt_legacy_rows` moves those rows under the active key** — a second
  pass over `v2:` rows that open only through the other key, with the same three
  rules (decrypts, read back and compared, conditional UPDATE). It reports
  `rekeyed`.
- **When two keys exist the log says so, naming both by fingerprint**, and says
  to keep both until a pass has nothing left to move.

**Do not delete `.silnt_enc_key_v1` the moment the env key works.** Delete it
only after a pass has run with no `moved N row(s)` line, and after copying it
aside regardless — a row that opens only through it is a row nothing else can
read. With neither key able to open a `v2:` row it is counted as unreadable and
left exactly as it is.

`tests/test_sp_contacts.py` covers each of these against the real key code and
a fake cipher and database: a key set only in `.env` is the active one; a real
variable beats it; the parser handles quotes, `export`, comments and a last
assignment; a row under the generated file key still opens after the env key
takes over; a row under neither still raises; the migration moves exactly the
file-key row and a second pass finds nothing. Reverting any one of the three
fixes fails its own tests.

**THE SECOND EXTENSION KEY WAS DROPPED (2026-11-28, on the user's word that
every record is now under the active one: *"drop the 2nd encryption key as all
the records now encrypted with the latest one"*).** The block above describes
what existed from 2026-11-14 to then and is kept as the record. Gone from
siLNt `crud.py`: `_silnt_key_alternates` and `_silnt_file_key`, the fallback in
`_pj_decrypt` that tried the other key on a `v2:` row, the second pass of
`reencrypt_legacy_rows` (the re-key, `rekeyed`/`v2_left` and its two log lines).
A `v2:` row is now read with the active key and nothing else; one that does not
open is unreadable. **Know what that costs:** this was done on the operator's
statement and not on a check of the database. The pass's last log line
(*"all N v2 row(s) now open under the active extension key"*) was the evidence it
asked for, and any row that line did not count is now lost. The key **file**
itself is untouched (the code never deleted it), and `_silnt_enc_key` still
falls back to generating one when no env key is set. Not touched: the LNbits
secret candidates and `SILNT_LEGACY_AUTH_KEYS`, which serve the older rows
without the `v2:` prefix. `tests/test_sp_contacts.py` lost the tests of the
fallback and the re-key and gained ones that a row under the old file key is now
refused, that the source has none of it, and that the migration leaves `v2:`
rows alone.

### Send, BitMail and Tango requests: four web reports (2026-11-13)

**A BitMail from the SegWit side failed with "invalid bech32"** while the same
one worked from Silent Payments. The SP side hands the typed text to
`/tx/prepare`, which resolves a BitMail; the SegWit side calls `/plain/prepare`
and `buildSignedPlainTx`, which take an **address**, and was passing
`name@domain` straight through. A BitMail here resolves to a Silent Payments
address, and the SegWit builder already pays one (`spOutputScript` over P2WPKH
inputs), so the fix is to resolve first and hand both calls the result. The
phone had the identical bug and has the identical fix. What Activity shows is
still the typed BitMail; whether it is a self-send is decided on what it
resolved to, because a BitMail that resolves to this wallet is a self-send the
typed text hides.

**A half-built Send was lost on leaving the page.** `stores/senddraft.js` is
the browser's half of what the phone's `draftStore.ts` does, with the same
rules: **in memory only** (which coins and who to pay is not for a profile
directory), keyed by wallet, cleared on broadcast, on Send Another and on
logout. It keeps the fields and the coin SELECTION (as keys, so a coin spent
meanwhile cannot come back selected) and **not the built transaction**, which
is signed against a coin set that may have moved. Two ordering traps, both
found by driving it: the chain picker's own watcher wipes amount and selection
when it flips, so a restore sets a flag that makes it skip; and nothing is
saved until the restore has run, or the form's first empty state overwrites the
draft it is about to read. A prefilled link or swap funding wins over a draft.

**A Tango connection request was announced only by a badge inside the Tango
page.** The watcher now counts incoming requests too (`tangoRequests`), toasts a
new one, adds to the nav badge, and App shows a banner linking straight to
Partners (`/tango?tab=connections`) from any other page — the same three ways a
waiting *round* is already told.

**The BitMail "resolve an address" card is the last on its page**, with its
result card; requesting and managing your own address is what the page is for.

`check:send` is the source-side tripwire for all four. Each was reproduced in
Chromium first — real built app, stubbed backend, real router — and the SegWit
one fails against the old code with the exact request body
(`"destination":"name@example.com"` reaching `/plain/prepare`).

**Then the draft was not enough, and the Send page became tabs** (2026-11-13,
same day: *"switching to sp from segwit tnx build loses everything. can we build
tnx in a different tab.. user might want to broadcast multiple tnxs at once..
should track which utxos are taken by tnx1 so it doesn't display in tnx2"*).
The draft kept the FIELDS; flipping the chain picker still wiped a built
transaction, and one form can only hold one transaction.

`SendView.vue` is still ONE form. Its refs are the **active** tab's working
state and every other tab is a snapshot of the same fields (`snap`), swapped in
by `switchTab`/`applySnap`, so the build, fee-estimate and review code does not
know tabs exist. Four things in it are each a bug if they go:

- **A coin is held by the tab that picked it, and the hold is DERIVED**
  (`reservedSp`/`reservedSegwit`, from the other tabs' snapshots), never stored.
  The lists, the slider's total (`spendableTotal`) and `selectedUtxos` all read
  `availableUtxos`/`availableSegwit`, so a coin tab 1 has picked is not listed,
  not counted and not selectable in tab 2; closing tab 1 releases it by tab 1 no
  longer existing. **A tab that has been broadcast keeps its hold** — its coins
  are spent, but the SegWit chain index can lag the mempool and offering one
  again is a double-spend waiting for the network to say so.
- **`applySnap` puts INPUTS on the form, waits a tick, then puts the RESULTS
  on.** The form is full of watchers that clear things when an input moves
  (the built tx on recipient/amount/fee/coins, the BitMail verdict on the
  recipient, the Tango tick on the pairing, the chain picker's own wipe). Set
  the built transaction first and a tab comes back with its fields and none of
  the transaction it had built. The negative control for this passes every
  other check and fails exactly that one.
- **The chain picker keeps a tab that has something in it** and opens a new one
  with the other chain (`pickSource`); only an empty tab flips in place. That is
  the literal fix for the report.
- **No switching while a build or broadcast runs** (`tabsLocked`): the result
  lands on whatever the form holds when it finishes, which would be another
  tab's.

A second SegWit build steps its **change address** past any another tab already
uses (`nextReceiveAddress(..., ahead)`): both pointing at the first unused
address is valid and is exactly the reuse "use each address once" is about. It
stays inside the gap limit, so a later walk still finds it.

The draft is a **list of tabs** now (`stores/senddraft.js`) with the one in
front, fields and selections only, and a broadcast tab is not saved — its coins
are spent and it would bring the same payment back. Swap funding stays a single
transaction: the destination and amount are Boltz's and not a choice. Up to six
tabs.

**Toggling a SegWit coin after a build now drops the build**, which it did not:
the invalidation watcher listed `selectedUtxos` and not `selectedSegwit`, so the
built transaction stayed on screen for coins no longer selected.

**Web only.** The phone's `SendScreen.tsx` still has one form and its chain
picker still wipes it; the usual rule ("a rule enforced in one client usually
belongs in the other") is deliberately not followed yet.

Driven in Chromium against the real build with a stubbed backend (a built
SegWit tx survives switching away and back; coin A held by tab 1 is absent from
a new SP tab and the slider's "All" drops to what is left; a sent tab keeps its
hold; closing a tab releases it; two SegWit builds pay change to different
addresses). Each of the first, the picker rule, the tick ordering and the change
stepping fails its own control when mutated. `check:send` pins the same
properties source-side.

### The web's Settings page is Account, and the dust threshold is not on it

Renamed 2026-11-08, on the user's instruction: *"we should probably rename it
with Account as they are more account settings, except Privacy Dust Threshold
which should be under Wallet"*. What is left on `ConfigView.vue` is the
account itself — trusted devices, password, invites, local key recovery,
closing it — and the nav says **Account**.

The dust threshold was the one thing there about coins. It is now
`components/DustThresholdModal.vue`, off the wallet card's ⚙ menu beside
Backup, and **the phone already had it under Settings → Wallet**
(`screens/settings/WalletPage.tsx`), so this is the usual rule applied rather
than a new idea. It is **account-wide, not per-wallet** — the preference is
stored on the user — which is the same thing the backup modal's copy has to
say about itself, and the same reason the menu is where both live: the Wallets
page is the page about coins, and the menu keeps a secondary control off the
row holding Receive and Send.

It **re-reads the preference on every open** rather than caching it. The
threshold can be changed from the phone, and a value held from the last time
the modal was opened would be a stale number on the one screen whose job is
saying what is in force.

### The web's Account page, and the page with no way off it

**Trusted Devices is a ROUTE, and it had no link back** — reported 2026-11-09:
*"in web app, clicking on Trusted devices, there is no way to go back to
Account"*. It is reached from one button on Account and from nowhere else, so
the browser's own Back was the only way out of it. `DevicesView.vue` now
carries a **← Account** link, the same shape `ScanView` uses for **← Wallet**.

It is **guarded on the route existing**, which is not defensive clutter: the
admin portal renders this same component (`adminRoutes` has its own `/devices`
so an admin can manage their own devices), and the admin build compiles the
user routes out entirely. A `:to="{ name: 'config' }"` that cannot resolve
throws where it renders, so an ungated link would have traded one missing way
back for a dead page. `router.hasRoute('config')` decides, and both builds
were driven in Chromium to check: the link is there in one and absent, with no
error, in the other.

**And the copy on that page is the user's own** (2026-11-09), replacing
explanations with the decision in front of the reader:

- The page subtitle (*"Your sign-in, devices and invites"*) is gone; the
  heading says Account.
- **Invite**: *"Ask friend to join WhiSPa!"*
- **Password** stops at *"…a secure link to set a new one."* — the clause
  about which way is safest was advice nobody asked for in front of a button.
- **Local Wallet Keys**: *"Delete keys to disable spending and scanning for
  payment for the wallet in this session. Removing them will require
  reimporting seed + passphrase."* Two paragraphs before — what the keys are
  and that they never reach the server, then when to wipe them — became what
  the button does and what it costs.
- **Close Account**: *"Full account closure permanently removes both your
  wallet and account. Make sure you have seed phrase and passphrase, if you
  wish to recreate WhiSPa wallet at a later date."* It keeps both halves that
  matter, and note which secret it now names: the phrase **and** the
  passphrase, which is the pair the rest of this file keeps insisting on.
- **Coins** loses its subtitle, and **BitMail**'s *"What is BitMail?"* keeps
  its first sentence — the DNS mechanics went, which were an answer to a
  question the heading does not ask.

### Where it lives, and the one line both screens say

**On the web it is a modal off the wallet card's ⚙ menu** (2026-11-08, on the
user's instruction), `components/BackupModal.vue`. It was a card on the
Settings page; nothing is left there, because two screens offering one thing
with nothing to say which you last used is the failure that menu exists to
undo. It is **account-wide, not per-wallet** — labels and pinned contacts
cover every wallet, so whichever card's menu opens it, one file is one backup.
The menu is where people look; the copy is what states the scope.

**The password does not survive the modal.** Reported as *"I was able to
restore from file w/o being prompted for password"*. The crypto was never
bypassed — an empty password throws before a key is derived — but the field
sat on the Settings page holding whatever had been typed to SAVE a backup, so
pressing Restore straight afterwards opened the file having asked nothing. A
field that persists across two different operations is a field nobody is
prompted by. It is cleared on open and on close.

**NEITHER SCREEN DESCRIBES THE FILE'S CONTENTS ANY MORE** (2026-11-09, on the
user's instruction: *"text Backs up your wallets needs to go"*), and the web's
*"A wallet whose seed phrase is stored here is checked against your
passphrase…"* help went with it.

That line has been rewritten four times — *labels and contacts*, *labels*,
*wallets and labels* — and each rewrite was somebody restoring what the last
one cut, so `check:backup` now asserts it **absent** rather than simply not
asserting it. Two things it was carrying have to be held elsewhere. It was the
last line saying what is IN the file, so **the red sentence is now the only
one about the file on either screen** and must keep naming the wallet
passphrase as the key. And nothing promises *contacts* now because nothing
promises anything — the only way that claim returns is somebody writing a new
line here. The passphrase check it described is unchanged and pinned where it
belongs: `collectWalletKeys` refuses a phrase the typed passphrase does not
open, and the save names the wallet.

What that line said before, for the record:

**One line, the same line, on both: *"Backs up your labels and contacts."***
(*"text must be really simple: backup labels, contacts"*.) Each screen used to
name its own device — "what only this phone knows", "what only this browser
knows" — which is a distinction the reader does not need and which the web
could not state without saying *browser* on a product that is also a phone
app. `check:backup` refuses either word on either screen, and the phone's
status messages lost "on this phone" with them.

**THERE IS NO RED WARNING ANY MORE, on either screen** (2026-11-09, on the
user's instruction: *"remove red text: Encrypted..."*). `check:backup` asserts
it **absent**, with the styling rule that used to pin it gone too, because
this is the end of a sequence — four clauses, cut to one on 2026-11-08, cut to
none a day later — and every previous cut grew back a true clause at a time.

Know exactly what is left, because with the contents line already gone these
screens now say **nothing at all about the file**: not that it is sealed with
the wallet passphrase, not that anyone holding both can spend, not that it is
worth storing safely. What names the key is the **field's own label**, which is
why that must keep saying *Wallet passphrase* — pinned on both. The behaviour
is untouched: the file is still sealed with the passphrase, a wallet it does
not open is still left out, and the save still names it.

What the warning said before, for the record:

**The red warning was ONE SENTENCE on both**, and the same one: *"Encrypted
with wallet passphrase. Store safely."* (2026-11-08, on the user's
instruction: *"text in red is too long"*, with that line given as the
replacement.)

It had grown to three clauses on the phone and four in the browser — what the
file holds, that anyone with it and the passphrase can spend, that the
passphrase is stored nowhere and nobody can recover it, and on the web that
the page cannot check it. Each went in on its own merits and each was true,
which is how a warning gets long: nothing in it was ever wrong enough to cut.
A warning nobody finishes reading warns nobody.

What the one line keeps is the pair that decides what somebody DOES with the
file — the key is the wallet's own passphrase, not a password this screen
invented, and the file is worth storing safely. What states the file's
contents is the line above it, **"Backs up your wallets and labels."**, which
is why that one must not be shortened in its turn: between the two, *this file
plus that passphrase is the wallet* is still on screen. The web's *"This page
cannot check the passphrase before saving"* moved under the field as dim help,
because it is a fact about that screen's limits rather than a warning about
the file.

`check:backup` reads the **whole** red box and requires it to be exactly that
sentence, on both. Asserting the sentence is merely present would say nothing
about what grows back around it, which is precisely how it got long.

And the phone's passphrase help lost *"A wallet it does not open is left out
of the file."* (*"makes no sense… just drop it"*) — it described the save
path's refusal, in front of a field that is also used to open files, where it
read as a riddle. The behaviour is unchanged and still reported *after* a
save, by name, which is where it means something.

**Neither screen says where the coins live.** *"Your coins are not in this
file… they live on the Bitcoin network"* went from the web on the user's
instruction and from the phone as a consequence: it was the last line naming
the seed phrase, and leaving it would undo the point of no longer asking
for one.

**Neither button is ever disabled for missing input**, and that is a fix
rather than a preference. Reported as *"you dropped Restore!! I've backed up
and now I can't restore"* — the Restore button was there, `:disabled` until a
password was typed, so it sat greyed out the moment the modal opened. **A dead
control with no explanation is indistinguishable from one that is not there.**
Both buttons are live now; the handlers say what is missing, and `startRestore`
refuses before opening a file picker whose result it would only reject.

**The passphrase field belongs to SAVE, and the layout has to say so**
(2026-11-15: *"on Backup Restore pop up in web, it appears that user has to
enter passphrase and then click Restore.. that field is really for Save backup
button"*). It was one field above one row holding both buttons, which reads as
"type this, then press either" - and a restore takes no passphrase up front: the
file is picked first and then asks for its OWN secret, in the same box. So Save
sits directly under the field and Restore is a separate thing below a rule; with a
file waiting the box is about that file and Save is not offered. The phone had the
same shape (stacked, so a little less ambiguous) and got the same split: a *Save a
backup* group holding the field, and a *Restore* group of its own, with one status
line under both so a restore error is not read as being about saving. Nothing in
tsc, lint or a behavioural test sees a layout, so `check:backup` pins that the two
buttons are in different containers on both clients.

**SAVING is not masked; OPENING a file is.** The first half is 2026-11-08, on
the user's instruction: it is a per-file secret with no checksum, typed once,
not an account credential — seeing it is the only way to tell you are typing
what you typed before, and a typo seals a file nobody can ever open with
nothing finding out until a restore.

The second half is 2026-11-09, also on the user's instruction (*"passphrase
needs to be masked when opening backup file as it gets visible for too
long"*), and the two differ because the FEEDBACK does. An open either works or
says so within seconds; a mistyped save is silent for weeks. There is no
reason for the secret that opens a file to sit on screen for the whole of a
restore, and a restore is the slowest thing either client does.

What masking costs is the argument that put it the other way round — a refused
open is often a perfectly good file and bad typing, and a masked field cannot
say which — so **an eye gives it back on demand** rather than the choice being
made for the user. `check:backup` pins the CONDITION rather than the presence
of a mask, on both clients and on the phone's Recover Keys sheet: a hard-coded
mask would take the save path's only check away, and dropping the condition
puts the secret back on screen. It also pins that the eye is reset wherever
the password is cleared, since a revealed secret must not still be showing for
the next file.

**Both of those are on BOTH clients.** The report came from the web and the
phone carried the same two bindings — `disabled={!!busy || !password ||
password !== confirm}` behind the same two fields, and `secureTextEntry` on
them. `SecretInput` is `LineInput` now, unmasked, and the phone's handlers say
what is missing exactly as the modal's do. `check:backup` pins each on both,
and scopes the mask assertion to that one component, because an app PIN
elsewhere is still a thing to mask.

**Saving closes the modal; restoring does not.** The browser's own download
is the confirmation, so a message left in a dialog the user then has to
dismiss is a step for no information — but a *failed* save leaves it open,
because that message is the only thing that says what went wrong, and
`check:backup` asserts both directions (a close at the end of `doSave` would
satisfy a naive check while throwing the error away).

**The restore says `Restored successfully.` and nothing else** (2026-11-09:
*"drop the text about restoring — just say Restored successfully, no bitmail
pinned etc"*). That cut the wallet counts, the "already set up on this device"
no-op, the "this file holds no wallets" note, and `skipped` — which is the
line that named `bitmailPins` and is the one the report points at. A section
the other client owns is a fact about the FILE, not about whether the restore
worked, and it was being read as the latter.

Three things outlived it, each because it is not a description of a success.
A wallet that **failed** is still named. A **label whose coin is not scanned
yet** still says so, because it is the one thing the user has to come back and
do. And a restored wallet still gets *"Scan to find your coins."* — a wallet
that came back has no coins until a scan runs, and a zero balance with nothing
on screen reads as money gone. `check:backup` counts what is interpolated into
that message rather than matching its phrases, because it has now been cut
twice and grown back both times, a true clause at a time.

What it used to say, and why: *"restore text is too long
and meaningless — just say whether restored or not"*, then *"do not say
Nothing new, Restored is fine"*. It reported added, kept, re-matched wallets
and leftovers in one four-clause sentence: every number true, none of them the
question being asked. The added/nothing-new branch went for the same reason —
the file IS restored whether or not anything changed, since a merge that added
nothing still means every label in it is now here. "Nothing new" answered a
different question (how much was already here) and read like a refusal. A
section this client cannot store is still named, briefly, for the reason it
always was.

**Both halves are named wherever the feature is entered**: the wallet card's
menu item, the modal's heading, the phone's Settings row and its page title all
say **Backup & Restore**. Restore is the half somebody goes looking for under
pressure, and an entry point that only offers to save one reads as though there
is nowhere to put a file back.

**If a restore refuses, check what sealed the file.** A backup written between
2026-11-04 and 2026-11-08 needs the SEED PHRASE in that box, not a
password; `decryptBackup` branches on the header's `keySource` and the error
names the case rather than saying the file is broken.

**The restore takes the FILE first and asks for the password second**
(2026-11-08, on the user's instruction: *"when restoring user selects the file
and if the file is encrypted it should ask for a password"*). Pressing Restore
opens the picker and demands nothing: until a file has been chosen there is
nothing to ask about, and a screen that has not seen the file **cannot say
which secret that file wants** — which is the whole of it, because a backup
written between 2026-11-04 and 2026-11-08 wants the seed phrase.

`inspectBackupFile` is what makes that possible: a read of the authenticated
header fields with no secret in hand, reporting whether the file is readable,
whether it is encrypted, and what to ask for. It is **a read, not a
verification** — nothing in it is trustworthy until the AEAD opens, and a
forged header costs one failed decrypt and nothing else. Its header checks are
`decryptBackup`'s own (`readEnvelope`, shared), so a file the screen offered to
open cannot then be refused by the thing that opens it. A file this build
cannot read is refused **before** a password is asked for, because making
somebody type a secret for a file that was never going to open is the same
mistake from the other end.

**The password field is emptied between operations, at both ends.** Choosing
a file clears it, every time. Opening it with
whatever happened to be typed is exactly the bug that was reported in the first
place — *"I was able to restore from file w/o being prompted for password"* —
and it comes straight back the moment one session saves a backup and then
restores one. The password that seals a new backup is not evidence about an old
file. For the same reason the button row belongs to the chosen file while one
is waiting: Open and Cancel, no Save, which would otherwise seal a NEW backup
under the password being typed to open an old one.

A finished restore clears it too, which is a reported bug rather than
symmetry for its own sake: *"after restoring, I clicked save backup w/o
password and pop up disappeared"* — the field still held what had been typed
to OPEN the file, so Save sealed a new backup with it and closed, having asked
nothing. One field serving two operations has to be emptied between them.

**A failed open keeps the file**, so a wrong password is retyped against what
is already in hand; a successful one drops it.

`check:backup` asserts the password rule runs **in the handler**, before
`encryptBackup`, rather than anywhere in the file. The confirm-guard version of
that check matched the comparison anywhere — which the template's own `v-if`
and `:disabled` bindings satisfied — so deleting the guard inside the save
function left it green. A disabled button is a hint; the handler is the only
thing `encryptBackup` sits behind.

**Three message tones, not two.** Once the screen started asking for things,
`ok`/`error` was not enough: *"This backup is encrypted, enter its password"*
rendered in the green of a finished job reads as though something already
succeeded. Prompts and progress are neutral; green is for outcomes.

**A restore re-keys by sp_address, never by the id in the file.** This is the
bug the objection surfaced. It was written believing a wallet id changes when
a wallet is deleted and the same seed added back; **that premise was wrong for
current code** (see "A wallet id comes from its address"), where the same seed
gives the same id. The rule stands without it: `segwitLabels` is keyed
`walletId -> address -> label`, and a restore that trusted the file's id would,
whenever it differs from the live one, file a whole wallet's labels under an id
nothing references: no error, no missing file, just labels that never appear
again. The address is what the same seed always derives, whatever the server
called the row. So the payload carries
`wallets[n] = { id, title, network, spAddress }` and `remapWalletIds` matches
the two sides on the address, which the same seed and passphrase always
derive. `txLabels` needs none of this — a txid is a fact about the chain.

A backed-up wallet with **no live match is left under its original id** rather
than dropped: the common case is restoring before the wallet is added back, and
an app reinstall (as opposed to a wallet delete) preserves the id anyway, so
the labels attach by themselves.

**The two clients are interchangeable, and that took more than matching
names.** The web's `collectBackup` accepted a wallet list and dropped it on the
floor, so no web backup ever carried one; and its `applyBackup` merged
`segwitLabels` ONE level deep, so a wallet the backup also knew about counted
as "already here" and every address labelled since was silently discarded. The
phone had always merged per address. Both are fixed, `check:backup` exercises
the nested merge rather than reading for it, and a section the other client has
nowhere to put — the web's `swapTxids` and `bitmailPins` — is **reported by
name**, never dropped silently and never an error.

**A restore MERGES, and the FILE wins.** Replacing outright would delete every
label written since the backup was taken, silently and permanently — so an
entry that exists only on the device is left alone. But where both sides hold
the same key, the file's value goes in.

The existing value used to win, on the reasoning that it was the more recent of
the two and the one the user could see. That was wrong, and reported on
2026-11-08 as *"Restore is not restoring — made changes to labels and restored
w/o saving first, but latest values still on screen"*: under that rule a
restore could never undo an edit, which is the one thing somebody restores a
backup to do. Nothing on screen said so either, because it reported "Restored"
over a file none of which had been applied.

What the old rule protected survives the change, because this still merges: a
label written since the backup, for a key the file does not have, is untouched.
What is lost is an edit made since to a key the file DOES have, which is the
definition of restoring it. `added` counts entries actually written and `kept`
the ones already identical — compared, not merely present, or restoring the
same file twice would report changes the second time.

Neither client wraps `<router-view>` in `<keep-alive>` and both label stores
read `localStorage` on every call, so a view entered after a restore shows the
restored values without a reload. That is worth knowing before anyone adds
caching to either.

**scrypt N=2^14, r=8, p=1** — the scrypt paper's own "interactive" parameters,
16 MiB.

It shipped as **Argon2id m=19456, t=2** and that was wrong, reported the same
day as an export that *"never finishes, keeps spinning"*. It had not hung:
Argon2 was still running. Argon2 is built on BLAKE2b, which is 64-bit
arithmetic, and Hermes has no JIT and emulates every 64-bit operation with
pairs of 32-bit ones. scrypt is PBKDF2-SHA256 and Salsa20/8, 32-bit throughout,
and measures **10x faster while using less memory** — 16 MiB against 19.
Argon2id is the better primitive on paper and this is a knowing trade: a key
derivation nobody will wait for is one people turn off.

**The lesson is which machine the benchmark ran on.** Argon2id was chosen on a
V8 benchmark in a container with no Hermes in it. A KDF's cost is the entire
point of a KDF, so measuring it on the wrong engine measured nothing. If these
parameters change again, the number that decides it comes off a phone.

**The KDF is async and reports progress**, and that is not cosmetic either. It
runs for seconds on a phone and synchronously it froze the JS thread — which is
exactly what the report described, the native spinner still turning because
only JavaScript had stopped. `asyncTick` yields every 20ms and both screens
count up.

**AND THE KDF'S OWN YIELD IS A MICROTASK, which is why none of that paints.**
Found 2026-11-09 while measuring the fix for *"pressing Open backup file after
passphrase entered shows as if nothing is happening!!"*. `@noble/hashes`'
`asyncLoop` returns control with `await nextTick()`, and `nextTick` is
`async () => {}` — an empty async function resolves on the **microtask**
queue, which drains before any macrotask. Its own comment claims the promise
"will be fulfilled only on next scheduler queue processing step"; that is not
what an empty async function does.

So `asyncTick: 20` never returns to the event loop, and **no render can commit
for the whole derivation** — not the percentage, not a spinner, not the
message set on the line before it. Measured against a real file: a macrotask
queued at the start of the open had not run by the end of it, and a
self-requeueing "renderer" got one slot in 151ms.

That is the real explanation for both progress reports — this one, and
2026-11-08's *"stuck at 20%, but then completed"*. `throttleKdfProgress` was
treating a symptom.

**What actually fixes it is yielding BEFORE the work**, which is all a client
can do without reimplementing scrypt: `services/paint.ts`, awaited after the
message is set and before `decryptBackup` or `encryptBackup` — both of which
parse, assemble and base64 for a while before the KDF even starts. With it the
message is on screen at 0ms; without it, never. All five sites use the one
helper and `check:backup` pins each, because the fix is an ORDER and nothing
in tsc, lint, `check:vue` or any behavioural test can see a missing yield.

The first message is therefore **worded, not a bare percentage** — "Opening
backup file…" — because a number that cannot move reads as stuck, which is
what the earlier report called it.

Patching the dependency is NOT the answer: a `postinstall` patch against a
crypto library is what `check:lock` exists to refuse, and the honest cost here
is a progress number that does not animate, not a wallet nobody can open.

**But the REPORTS are throttled, and the yielding is not.** At 20ms ticks the
raw callback fires about fifty times a second, each one a `setState` on a
screen whose JS thread is busy with the KDF. React Native coalesces them, the
number stops moving, and it reads as a hang — reported 2026-11-08 as *"opening
a backup file took a while, stuck at 20%, but then completed"*. It had not
stalled; it had no idle moment to paint in. `throttleKdfProgress` holds it to
one report per 200ms and only on a whole-percent change, with 0 and 1 always
passing so the screen knows it started and finished. The yielding itself stays
at 20ms: a lumpy number is a nuisance, a frozen thread is the original bug.

That report is also the **phone measurement** this section keeps asking for.
N=2^15 is perceptibly slow on a real device, where N=2^14 was not. It stays at
2^15 because the file can now carry a wallet — but if it is ever raised again,
that is the number to beat, and halving it back is a one-line change that
strands nothing.

**argon2id stays READABLE for ever.** A file names its own KDF in its header,
so every backup written before the switch still opens — including the one that
had already been made when this was found. Turning somebody's existing backup
into a file nothing can read is the one outcome a backup feature may never
produce, and `check:backup` builds an argon2id file and opens it to prove it.
The parameters live in each file, so raising them later strands nothing; they
are pinned in the source only for what this build WRITES, and `check:backup`
refuses a reduction because weakening the KDF is invisible — the file still
round-trips.

**XChaCha20-Poly1305, with the header as associated data.** The X variant for
its 24-byte nonce, which is what makes a random nonce per file safe when one
key is reused across exports; a repeated nonce under one key is a total break.
The header is authenticated so the stated KDF cost cannot be edited — without
that a doctored file and a mistyped password would be indistinguishable. A
wrong password and a tampered file give **one message**, because Poly1305 fails
identically either way and naming which would be a guess printed as fact. (The
legacy-file wording above branches on the *header*, which is authenticated and
read before any of this, not on how the failure went.)

**On the phone the file goes through the Storage Access Framework**
(`backup/BackupFileModule.kt`): `ACTION_CREATE_DOCUMENT` to save,
`ACTION_OPEN_DOCUMENT` to restore. No storage permission is asked for and the
app writes nowhere the user cannot reach — the system picker is in front of
them and this process gets a one-off URI for exactly the file they chose. On a
wallet, "needs access to all your files" is a permission worth never asking
for. Hand-written rather than an npm native dependency, like ApkInstaller and
ZxingScanner, because it is two intents and two streams and a dependency is
something F-Droid has to build.

The module **moves a UTF-8 string and knows nothing else** — the encryption
has already happened in JavaScript before it is called, and `check:backup`
refuses it gaining any crypto. Opening filters on `*/*` rather than
`application/json`: a backup that has been through Drive, a chat app or mail
comes back as octet-stream or text/plain routinely, and filtering on the
declared type hides the user's own file from them with nothing saying why. The
content is validated in JavaScript, which is the only place that can really
answer. Reads are capped so that picking a video by mistake fails at once
instead of pulling it through the bridge. A cancelled picker **resolves**
rather than rejecting, because backing out is not an error and must not read as
one, and `pending` is cleared BEFORE the promise is settled so a duplicated
activity result cannot settle one that has moved on — the rule
`ZxingScannerModule` already documents.

`check:backup` EXERCISES all of this rather than reading it, because every
failure here produces a file that looks perfectly fine: a weakened KDF still
round-trips, a payload carrying a mnemonic still restores, a forgeable header
still opens with the right key, and labels filed under a dead wallet id are
indistinguishable from a backup that held nothing. Its own first run failed on
a comment mentioning `Math.random()` — the same trap `check:stealth` hit with
`DONT_KILL_APP` — so it strips comments before any source assertion. And its
"two exports differ" test originally passed with a hard-coded nonce, because
the random salt alone changes the ciphertext; salt and nonce are compared
separately now.

The phone's collector cannot be imported by a check — its label services reach
for the platform keychain — so that half is pinned source-side while the web's
is exercised end to end. The rules they pin are the same ones.

Loading a service with sibling imports from a check needs
`scripts/ts-resolve.mjs` (`--import`), because `src/` uses extensionless
relative imports that Metro and Vite resolve and Node does not. It also maps
the web's `@/…` alias onto `src/`, which Vite resolves through its own config —
without that, a store importing `@/services/backup` is unreachable from a
check, and the alternative is writing one file in the tree differently from its
neighbours to suit the harness. The same constraint bans TypeScript that
erasure cannot remove — `BackupError` declares and assigns its `code` rather
than using a `constructor(public code)` parameter property, which
`--experimental-strip-types` refuses outright.

## The signup form had a bot check that was decorative

The arithmetic question on `/register` — `a + b = ?` — was checked in
`RegisterView.vue` and **nowhere else**. The server never saw an answer and
never asked for one, so anything that skipped the page skipped the check.
`start_registration` is the one public endpoint that creates state for somebody
with no account: it bcrypt-hashes a password, writes a pending row, sends mail,
and answers *"Username or email already in use"* — a membership oracle for any
address worth trying.

**Cloudflare Turnstile is the real one** (2026-10-21), verified server-side in
`helpers/turnstile.py`. Four things about it are load-bearing:

**The check runs FIRST**, before the field validation and the uniqueness
lookups. Placed after them it would protect the bcrypt call and leave the
oracle open, which is the interesting half.

**The SECRET is what enables it**, never the site key — `turnstile_enabled()`
reads only the secret, and `/auth/signup-config` withholds the site key until
one exists. A site key alone renders a widget whose answer nothing verifies:
the form *looks* protected. That is the one combination the admin PUT refuses
outright rather than quietly ignoring.

**It fails CLOSED.** A configured secret plus an unreachable Cloudflare refuses
the registration. Fail-open is a gate whose key is published — knock the
verifier over, or merely sit on a slow path, and the protection is gone exactly
when somebody is pushing on it. The honest cost: no signups while
`challenges.cloudflare.com` is down, or until the operator clears the secret.
An instance that never set a secret is unaffected and runs as it always did,
the same call `payout_address_pin` makes about its environment variable.

**It does not lock the phone out.** `RegisterScreen.tsx` posts at the same
endpoint and renders no widget, because Turnstile is a browser control. So
`enforce` defaults to `"browser"` — a missing token is fatal only for a request
carrying an `Origin` header. That header is set by the client and is therefore
spoofable, which is the shape of the control rather than a hole to plug: this
raises the cost of pointing a script at the public *form*, and is not an
authentication boundary. What bounds abuse for every client is that no account
exists until an emailed link or code comes back. `enforce: "always"` is offered
and the admin page says in as many words that it closes mobile onboarding —
which on mainnet is the only way in.

The arithmetic question **stays** as the fallback for an instance with no keys,
and the two are never rendered together: two challenges on one form reads as a
site that does not trust its own defences. `challengeAnswered` is one
expression over both, so a third kind later cannot leave a path where neither
is required.

A Turnstile token is **single use** — Cloudflare refuses the second
presentation with `timeout-or-duplicate`. So every failure resets the widget.
Without that, a registration refused for a taken username fails the *next*
press for a spent token, and the message names something the user cannot see.

### The terms, and the number that makes agreeing to them mean anything

`/terms` is a route, not a modal: somebody reading before agreeing needs to
open it in another tab and come back to a form that still holds what they
typed. It carries a **version**, `helpers/terms.py` publishes the same one, and
a registration naming any other version is refused. An account is then tied to
the text that was on screen when it was made, instead of to whatever the terms
say later.

That holds only while the two files agree, and they are in different repos in
different languages. `check:terms` pins them, and also pins what the page may
not quietly lose in a rewrite: the **MIT licence** (the software's actual
distribution terms, whose warranty disclaimer is the one in force), the
**seed phrase** named as the only way back *together with* the sentence
saying nobody here can restore it — a phrase mentioned without that consequence
is a backup instruction, not a warning — and Signet coins called worthless.

Be clear about what the tick box is: an assertion by the client, logged at
registration. Not a signature. A caller posting straight at the API sends
whatever it likes, exactly as it can skip the box. The number is for
record-keeping, not enforcement.

One gap is still open deliberately and recorded rather than papered over: the
**mobile app has no terms screen**, so a client with no `Origin` header may
omit the version; that is a follow-up, not a decision that app users agree to
nothing.

### The rate limiter, and the account creation that was not ours

`register-start` had **no rate limiter** until 2026-11-04. It got one
(`helpers/register_rate_limiter.py`) after ten LNbits accounts appeared on a
live instance with no email address and some with random-character usernames.

**Those did not come through this endpoint**, and establishing that first is
the reason the fix went where it did. `silnt.pending_registrations` has
`email` as its PRIMARY KEY and `confirm_registration` always sets one on the
`Account`, so this path cannot produce an email-less account; and every siLNt
endpoint hangs off `require_trusted_device` → `require_invoice_key`, so an
account with no wallet has no key and cannot reach the extension at all. They
came through **LNbits core's own signup**, which is a second public door
beside this one and which the extension cannot gate. The working path logs
`Email-verified account created: …`, so grepping for an account id is what
tells the two apart.

The awkward part is specific: `start_registration` 403s unless
`AuthMethods.username_and_password` is allowed, and core's own register
endpoint is gated on the **same** flag — so closing core's door by auth method
closes ours too. What separates them is LNbits' "allow new accounts" setting,
which gates core's auth *view* while WhiSPa calls `create_account` directly as
a `lnbits.core.crud` import. Verify that on the running version before
changing it: mainnet onboarding is mobile-app only, so breaking signup there
costs more than junk accounts do.

The limiter is three limits, each for a different attack, following
`scan_rate_limiter.py` and `invite_rate_limiter.py` — in-memory, so the
counters reset on restart, which during an incident clears the attacker's
along with everyone else's.

**Per IP per hour** bounds one source. **Per email address** is a cooldown, so
a rotating-IP caller cannot mail-bomb one inbox — the vector
`invite_rate_limiter` already guards, and the mail is the part of this
endpoint that reaches outside, sent to an address the caller chooses through
the shared SMTP server. **Global per hour** is the backstop and the only one
that cannot be forged: `get_client_ip` trusts `X-Forwarded-For` when present
(correctly — behind Caddy, `request.client.host` is Caddy, and a per-IP limit
built on that would be a per-*instance* limit that locks out every user while
stopping nobody), and that header is client-settable, so if LNbits is ever
reachable without the proxy a fresh value per request defeats the per-IP limit
completely. A limiter one header defeats is the maths question all over again.

Know what the global limit costs, because it is a real trade: it is a way to
**close signups**. Burn the hourly budget and nobody registers until the
window slides, which on mainnet is an outage. It is set far above any honest
rate for that reason. If the instance outgrows it, raise it; do not remove it.

**It is checked FIRST** — before Turnstile, before the field validation,
before the uniqueness lookups. Turnstile is a call to somebody else's service
and the uniqueness lookup is the membership oracle; a local counter is cheaper
than both and is what a flood should hit. Placed after them it would protect
the cheap part and leave the expensive and the interesting parts open, which
is the same argument `turnstile.py` makes about its own position.

**One refusal message for all three**, with which-limit in the log instead.
The per-email limit keys on an address the caller does not own, so a
distinguishable 429 would answer "did somebody start registering this address
in the last minute?" — a small oracle on an endpoint whose whole story is
about not answering those.

And the per-address cooldown is stamped **after the send**, not at the top: a
verification email nobody received must not refuse the retry that would
deliver one.

Note what this does *not* do. Turnstile still bounds only the browser case —
`enforce` defaults to `"browser"` and a script omits the `Origin` header — and
that stays deliberate, because `RegisterScreen.tsx` renders no widget. The
limiter is what bounds the rest.

### A server that is down is not an untrusted device

Reported 2026-11-08: *"lnbits instance is down — when opening mobile app it
prompts for confirmation code for the device check"*.

It did, and the device was fine. Both clients folded **every** `device-check`
failure into `untrusted`, and untrusted lands on the enrollment flow — a
screen whose only action is to have the server **email a six-digit code**. So
when the server is what failed, the user is told their device is not trusted,
which is false, and offered the one action that cannot possibly work, from the
machine that is down. On the phone this is the LAUNCH path: a stored session,
restore, and a code prompt.

`services/deviceCheckOutcome.ts` is the one rule, imported by both clients
rather than written twice. **No HTTP status at all** is a network failure —
the request never reached anything that knows what this device is. **5xx** is
the server answering "I am broken" rather than answering the question.
Everything else is a verdict and is treated as one: a **403** from
`require_trusted_device` means exactly what it says and must keep landing on
enrollment, or the gate is gone rather than fixed.

**`unreachable` grants nothing.** It is not `trusted`: the wallet does not
render behind it, and every siLNt endpoint is gated server-side whatever a
client believes. What changes is the screen — `ServerUnreachableScreen` says
the server cannot be reached, says nothing is wrong with this device, and
offers **Try again** (`recheckDevice`) rather than an email that cannot be
sent. The condition is temporary, so there has to be a way out of it that is
not signing out — and signing out needs the same server to sign back in, which
the screen also says.

The **401 path is untouched** and must stay that way: dead stored keys are not
a device state, and `restore` clears the session rather than bringing the app
up signed in with credentials every request will refuse.

`check:device` EXERCISES the rule — it is a pure function with no RN or DOM in
it — and pins the two gates that consume it source-side, because a correct
rule wired to the wrong comparison is the bug straight back: `deviceStatus !==
'trusted'` sends an unreachable server to enrollment exactly as the old catch
did. It also pins the ORDER in both clients (both gates above `<Shell />`; the
web's unreachable branch returning before the push to the pending screen) and
that a real refusal still routes there. Three of its controls fail against the
shipped code.

### Confirming a device sends one email

Reported 2026-11-07: *"confirming a device sends an email that new sign in
attempt, but there is no email with the code"*.

`/auth/device-request-confirm` was sending **two** emails back to back to the
same address — the six-digit code, then *"New device sign-in to your wallet —
someone may have your password"*. The second is an answer to a question the
user had just answered the other way: they pressed the button that says this
device is theirs.

It was misplaced rather than misconceived, and the source said so before
anyone looked at the mail. The block carried its own comment — *"This endpoint
is CHECK-ONLY: it never sends a confirmation email … The confirmation email is
sent only when the user explicitly asks, via /auth/device-request-confirm"* —
which describes `device-check` while sitting inside request-confirm; and
`should_send_login_alert`'s docstring says its dedupe exists to *"prevent
spamming the user when an untrusted device repeatedly hits device-check"*. Both
entered in one commit (`475e086`, whose subject is about PayJoin contacts), so
it had been in the wrong handler since the day it was written.

The alert now lives in `device-check`, which is the only endpoint that
actually observes an untrusted sign-in. Three things make it safe on a polled
endpoint: the 12-hour dedupe on `(user, sha256(ua|ip))`, which is what it was
written for — `PendingDeviceView` polls this on mount and `LoginView` calls it
on every sign-in; a guard on the account **already having** a confirmed device,
since a new account's first sign-in is by definition from an unconfirmed one
and warning somebody about their own new account is the noise that teaches
people to ignore the real alert; and a `try/except`, because the caller asked
"is this device trusted" and that question still has an answer when the mailer
is down. `device-check` stays check-only in every other respect — no code, no
device state.

**The ordering also proved something about the missing mail.** The alert was
sent *after* the code, and a failed code send raises 500 before reaching it.
So receiving the alert means the code's send call returned ok — it was accepted
by the mailer and then not delivered. Two messages to one address in one
request is the likeliest reason, and that is now gone; if it recurs, it is a
delivery problem and `Device code email failed` in the instance log is where
it shows.

`tests/test_device_confirm_one_email.py` pins one email from confirm, the
alert's new home with all three guards, and that no handler claims to be
check-only while sending a code — the comment contradiction is what found
this, and it is what review reads instead of the code. Seven of its ten
assertions fail against the old handler. Its own first run failed on the
comment explaining the fix, because that comment quotes the alert's subject
line, so it strips comments (by `tokenize`, since a `#` inside an email body
is not one) before asserting on source — the trap `check:stealth` hit with
`DONT_KILL_APP` and `check:backup` with `Math.random()`.

### Two-factor, and what it can actually defend

Added 2026-11-10, asked for as *"for web app, I would like to add 2fa. can we
add it so that user has to enter 6 digit code from a code generation in the app
or via email?"* — both factors, and on the user's answer a code **on every
sign-in** with **email always available as a fallback**.

**IT DOES NOT GATE THE ACCOUNT'S SIGN-IN, and it cannot.** Signing in is
LNbits core's `POST /api/v1/auth`, the same second public door this file
already records for signup: the extension does not own it and cannot stand in
front of it. So a password alone still reaches the ACCOUNT. What 2FA gates is
the **wallet** — `require_trusted_device` is the single dependency every siLNt
endpoint hangs off, and for a user who has it on there is nothing behind it
until a code is presented. Say that plainly to anyone who asks what it buys;
it is a real control over the surface a stolen password is actually spent on,
and it is not an account-level boundary.

**And it is scoped to the WEB APP**, by `requires_twofa(request)` reading
`X-Silnt-Web`, which the browser client sets in its own fetch wrapper on every
request it makes. The phone does not set it and is out of scope, because it has
no 2FA screen — **do not widen that until the phone implements the flow**, or
the result is somebody's own phone locked out of their coins. The scope is a
client-settable header, so this is not a boundary against a script holding the
account's API key; the trusted-device gate has had exactly that property all
along and the project accepted it.

**IT READ `Origin` FOR ONE DAY AND THAT BROKE EVERYTHING** (2026-11-10: *"have
setup new 2fa. clicking wallet or any other page shows blank screen. logged out
with 2fa on and not prompted for code. turning it off doesn't work… errors:
twofa-required"*). Three symptoms, one wrong signal.

`Origin` was copied from `turnstile.py`, where it is correct: that guards ONE
POST endpoint, and a browser sends `Origin` on every POST. This guards EVERY
request — and **a browser does not send `Origin` on a same-origin GET**, which
behind Caddy is almost all of them. Measured in Chromium rather than assumed:

```
GET  /api/get   → origin: null
POST /api/post  → origin: http://127.0.0.1:8770
```

So the gate answered *not required* for every read and *required* for every
write, and each symptom falls straight out of that. The sign-in status read is
a GET, so a fresh sign-in was told its session was verified and never
prompted. The first POST — the Turn off button — was refused. And the handler
that re-checks before routing asked with a GET, was told "verified", declined
to show the gate, and left a page of failed requests with nothing on it: the
blank screen.

The lesson generalises past this feature: **a per-request gate cannot be keyed
on a header the browser only sends for some methods.** `check:twofa` pins the
header on the shared request path rather than per call site, and
`test_twofa_policy.py` pins that a GET is in scope exactly as a POST is.

**The 6-digit email code already existed** and this reuses its shape rather
than inventing a second one: hashed on the way in, ten-minute TTL, five-attempt
cap, constant-time compare (`device_codes` → `twofa_codes`). A second
implementation of a code table is a second set of bugs.

**TOTP is forty lines of stdlib** (`helpers/totp.py`), not a dependency: an
extension that ships with LNbits inherits everything it adds, and `pyotp` is
not installed. What makes that safe is that RFC 6238 publishes its own test
vectors — `tests/test_totp.py` runs all of them, so an implementation that is
merely self-consistent (it verifies what it generates) cannot pass. That exact
failure would scan cleanly into an authenticator app and never match.

SHA-1, 6 digits, a 30-second step, ±1 window, and **none of them
configurable**: every app ignores or rejects anything else, so offering a
choice produces a secret that scans and then never verifies.

**The replay guard is the non-obvious half** (RFC 6238 §5.2). A ±1 window
makes a code good for up to 90 seconds, so one read over a shoulder, left on
screen, or sitting in a proxy log is good for a *second* use. `verify()`
returns **the counter it matched** rather than a bool for exactly this, and
`twofa.last_counter` holds it; `note_twofa_counter` only ever moves forward,
or two racing requests one step apart would leave the earlier value stored and
re-open the later code.

**Three tables, because they have three lifetimes** (`m045_two_factor`). The
setting and secret; the sessions that have passed the factor; the emailed
codes. `enabled` is separate from `totp_secret` existing — a secret nothing
has proved the app holds must never become a login requirement, which is how
somebody is locked out by a QR they never finished scanning.

**A SESSION record, not a device one**, and that distinction is the whole
feature. The trusted-device cookie already answers "is this browser known",
and a second factor a known browser never presents again is not a second
factor. So: a server session cookie with **no max_age** (it dies with the
browser), a row with a 12-hour TTL, and **sign-out revokes it** — without that
last part the cookie survives a sign-out in the same window and the next
sign-in walks straight in. On the client the token sits in **sessionStorage,
never localStorage**, for the same reason; `check:twofa` pins both halves.

**THE REFUSAL HAS ITS OWN PREFIX, and that is not cosmetic.** Both clients
fold a 403 from `require_trusted_device` into `untrusted`
(`services/deviceCheckOutcome.ts`), and untrusted lands on device enrollment —
whose only action is to email a **device** code. A bare 403 would therefore
answer *"enter your two-factor code"* with *"we have emailed you a device
confirmation"*, on a browser that is already trusted. `twofa-required:` is the
prefix, and the web raises a separate event off it to a separate screen.

**Which dependency each endpoint takes is the design.** `verify`,
`email/send`, the status read and `session/revoke` hang off
`require_invoice_key`, because they are the way OUT of the locked state — put
any of them behind `require_trusted_device` and 2FA is a wallet nobody can
open, since clearing the lock would need the lock cleared. Setup, confirm and
disable hang off `require_trusted_device`, because setting the factor up or
taking it off is exactly what somebody holding only the password would do.
Disable **additionally** demands a current code: the dependency already
requires a verified session, but a session lasts twelve hours and a browser
walked away from is precisely when turning the factor off must cost a code
rather than a click.

**Enabling leaves the session verified**, or switching 2FA on would lock the
user out of the screen they switched it on from.

**The screen is ONE TOGGLE** (2026-11-10: *"drop text A code is asked.. and Two
factor is on.. can you just have a toggle for on/off for 2fa?"*). The heading
names the feature and the switch says whether it is on, so every sentence
restating either of those stood in front of the only decision on the screen —
including the success lines, since the toggle moving is the confirmation. What
survives is a QR and a code when turning ON (nothing else can prove the app
holds the secret) and a code when turning OFF, and errors.

**The switch shows what IS, not what was clicked.** `@click.prevent` stops the
box flipping and `:checked` follows the server, because a toggle that moves
before the server agrees lies the moment a code is wrong.

**AND IT IS A SWITCH, NOT A CHECKBOX** (2026-11-12: *"I asked you to have a
on/off toggle, not a checkbox that looks poor"*). The first answer to "a
toggle" was a native checkbox inside the dialog, and a checkbox is not a
toggle to anybody who asked for one. The control is a `role="switch"` button
on the Account card (`.switch` in `style.css`: track, knob, orange when on),
bound to the server's answer; pressing it opens the dialog **straight on the
step it would take** — setup, a code from the existing app, or a code to turn
off — and the dialog has no second control of its own. `check:twofa` refuses a
`type="checkbox"` in either file.

**Local Keys & Seed Phrase**: the Account card was titled and worded for keys
only after the same day's change made Forget also remove the words
(`removeWalletKeys` → `vaultDelete` takes both records). Title, paragraph,
button and empty line all name the seed phrase now.

**The secret is returned once and never read back out.** There is no endpoint
that hands an existing one over — an API that could is a way to copy
somebody's authenticator. Losing the QR before confirming costs nothing.

**TURNING IT OFF KEEPS THE AUTHENTICATOR** (2026-11-10: *"turning 2fa off and
then on prompts to install it again in the authenticator app, as the previous
app's code is invalid"*). `disable_twofa` deleted the whole row, secret
included, on the reasoning that leaving it makes "off" mean "dormant". The rule
was tidy and the user paid for it on every round trip: re-scan a QR, and leave
a dead entry on the phone beside the new one. `enabled` is what a request reads
now and the secret outlives the decision — the same shape the Tango payout
address has, for the same reason: **a setting whose only way back on is redoing
the setup is a one-way door.** Turning it back on still costs a code from that
app, which is what proves the user still holds it; somebody who has lost it
asks for a new secret explicitly ("Use a different app"), which is now the only
route to one.

**"USE A DIFFERENT APP" USED TO KILL THE APP THAT WORKED, AND THE SCREEN HAD NO
WAY BACK** (2026-11-15: *"if user had 2fa but switched it off when he comes back
and clicks use another app, he is unable to go to the screen where he can enter
code from existing app"*). Two layers, and the visible one was the smaller.
`TwoFactorModal`'s setup screen had Turn on and a Cancel that closed the whole
dialog; nothing led back to the existing-app screen. Underneath, `start_twofa_totp`
overwrote `totp_secret` and reset `totp_confirmed` the instant the button was
pressed, so by then the existing app's codes were already dead and there was
nothing to go back TO - a back button alone would have led to a screen that could
no longer succeed.

The replacement is held in its own column (`pending_secret`, m046) and takes the
place of `totp_secret` only when a code from it is accepted. Until then the old
app works exactly as before, so looking at the option and backing out costs
nothing, which is what the screen always assumed. The confirm call says which app
a code is from (`replace`) rather than letting the server guess: with both secrets
present, accepting either would answer a question the screen did not ask. A
confirm against the old app also drops an abandoned replacement, so a stale QR
cannot be confirmed later. First-time setup has no app to go back to and no
button saying so, and a secret that is IN FORCE is still never replaceable.

`tests/test_twofa_replacement_app.py` runs the real crud functions against a real
SQLite (the failure is a round trip - an overwritten secret still "exists"), and
fails three ways against the old overwrite. **Deploy siLNt first**: a new client
against the old server works (the old one ignores `replace` and has already
swapped the secret), but an old cached client against the new server sends its
replacement code to the old secret and is refused.

**THE ADMIN PORTAL CAN TURN IT ON** (same day: *"also add 2fa to the Admin
site"*). It was enforced there already - `require_trusted_device_admin` checks the
factor on every admin-key route and the `/two-factor` gate is in both builds - but
the only switch was on the user app's Account page, which the admin build compiles
out. An admin could not protect the most powerful account on the instance without
first signing in to the user app. The switch is `TwoFactorCard.vue` now, rendered
by both `ConfigView` and the admin's new `/security` page (nav: Two-Factor), one
copy of the markup rather than two. It acts on the caller's own account only.

Two admin health reads, `api/v1/admin/blindbit/health` and `.../fulcrum/health`,
used the bare `require_admin_key` and so walked around both the device gate and
the second factor; they use `require_trusted_device_admin` now. **Not changed and
worth knowing:** `api_tx_confirmation` also takes `require_admin_key` and is a
wallet-scoped user read, so it still skips both gates.

**A FINISHED CHANGE CLOSES THE DIALOG** (2026-11-15: *"after 2fa is switched on
or off, there appears a pop-up which can be just closed.. remove it"*). The "no
success line" rule left a hole: on success every flag in `TwoFactorModal` is
cleared, so none of its branches matched and the card rendered with an empty body
and an X. Turning it on and turning it off both emit `close` after `changed` now.
Errors still keep it open, because nothing else reports those. `check:twofa` pins
both directions.

**AND A CRASHED VIEW ON A BARE ROUTE SHOWED NOTHING AT ALL.** `onErrorCaptured`
in `App.vue` swallows a child's failure and returns false, so the view renders
empty — and the banner that reports it was inside the app-shell branch only. A
failure on a `public` or `pending` route (the 2FA gate, the device gate, login)
therefore produced a completely blank page with no message, which is the one
failure a user cannot report usefully: three rounds of *"blank screen"* were
spent guessing at a cause the screen could have named. It renders on bare
routes now.

**And a persistent disagreement no longer strands anybody.** One
`twofa-required` refusal against a session the status read calls verified is
the race the rule above exists for; several in a row mean the gate and the
status endpoint disagree, and the user is in front of a page whose every
request failed. The gate is recoverable — type a code — and a blank page is
not, so after three it routes there anyway. Note which way that errs: toward
showing a prompt that may be unnecessary, never toward showing nothing.

**AND EVERY PAGE WENT BLANK AFTER VISITING ACCOUNT** (2026-11-10, four reports:
*"pages still blank… in another tab where a different user… hasn't touched 2fa
navigates to Wallet and it's blank"*, and *"F5 displays the page"*). It was
never the gate. `ConfigView` gained `<TwoFactorModal>` as a SIBLING of its root
`<div>`, which made it a two-root component, and `App.vue` wraps every page in
`<transition mode="out-in">`. A fragment cannot be animated, so leaving it never
completes and the next page never mounts: an empty page, no error, no banner
(nothing threw), gone on reload. Three rounds went at the 2FA gate because the
trigger was "enabled 2FA" — which is done on Account, the one page that did it.
Reproduced in Chromium with a minimal router: fragment leaves `#wrap` empty,
single root shows the page. The modal sits INSIDE the root now and `check:vue`
refuses a view with more than one root node.

**The email fallback is the lockout answer, and its cost is stated once:** the
second factor is then only as strong as the mailbox. That was chosen
deliberately over recovery codes, because a self-custodial wallet whose owner
is locked out by a dead handset is the worse failure. Both limits exist —
ten verify attempts per five minutes per ACCOUNT (an IP limit is one proxy
away from nothing when the attacker is authenticated as the user), and five
mailed codes an hour so the verify screen cannot be turned into a way to flood
an inbox.

**AND IT LOCKED A USER OUT WITHIN A MINUTE OF SHIPPING** (2026-11-10: *"huge
bug!! I enabled 2fa on web and entered the code. the popup was still there
asking to enter code again to access wallet or Turn Off. I closed the pop up
and now no page opens."*). Both halves of that are one line of cleanup and one
piece of copy.

**The line: a `twofa-required` 403 cleared the session token.** It looked
obviously right — the server has forgotten this session, so stop presenting
it. It is wrong in the one way that matters here. This app POLLS: the scan
watcher every three seconds, the swap poll, the BitMail checks, the
label-queue flush. The moment `confirm` enabled the factor server-side, every
request **already in flight** came back refused, and each one deleted the
token the confirm had just stored. So a correct code was undone by a stale
answer to a question asked before the code existed — and the gate asked again,
stored a new token, and the next stale refusal wiped that one too. A
self-sustaining lockout, assembled out of a tidy-up.

A refusal is about the request that CARRIED it. It says nothing about a token
acquired since it was sent, and the server is the only thing that can tell a
dead session from a late answer. So the token stays, a verify overwrites it,
and the cost of keeping a genuinely dead one is a header the server ignores.

**And the handler no longer routes on the refusal's word alone.** Even with
the token kept, a late 403 would drag a session that had since been verified
back to the gate. `handleTwofaRequired` asks `GET /auth/2fa` and moves
somebody only when `enabled && !verified`; a status read that fails evicts
nobody, because logging a user out on a guess is the failure being fixed.

**The copy: the "on" state looked like a prompt.** Switching the factor on
rendered *"A code is required to open your wallet"* over a **Current code**
field and a Turn off button — which, on the screen that had just accepted a
code, reads as being asked for one again. That is the *"still there asking to
enter code again to access wallet or Turn Off"* in the report, exactly. The
field now belongs to the turn-off decision and appears only when it is taken.

Both are pinned (`check:twofa`), and the reproduction is worth keeping: drive
the real api module against a fake gate with one wallet request in flight
across the confirm. With the wipe restored the token reads WIPED, the wallet
is unreachable and the server reports the session unverified; without it the
token is held, the wallet answers, and `verified` is true. **The control that
used to sit there asserted the bug** — it required the clear, with the
"otherwise every later request keeps presenting a session the server has
forgotten" reasoning written into it — and is replaced by its opposite, with
that note kept so nobody re-derives it.

The lesson for anything else gated this way: **a client must not invalidate
its own credential on the strength of one refusal**, because it cannot tell
which request that refusal belongs to.

**AND SIGN-OUT THREW, WHICH WAS WORSE THAN A 500** (2026-11-10, from the
instance log): `TypeError: int() argument must be a string… not
'CursorResult'`. `revoke_twofa_session` was written as `return await
db.execute(...)` under an `-> int` annotation — and an annotation is a comment
to Python, so nothing complained until a caller did arithmetic on it.

**The consequence was not the error.** It fired *after*
`clear_session_cookie`, so the Set-Cookie went out with the response the
handler never returned, and the row was never deleted either. Signing out
therefore left BOTH halves of the verified session alive server-side while the
client cleared only its own copy — so the next sign-in in that browser found
the cookie still valid and was never asked for a code. A sign-out that does
not sign the second factor out is the whole of what that endpoint is for.

The pattern it should have copied sits two hundred lines above it in the same
file: `revoke_trusted_device` does `getattr(result, "rowcount", 0) or 0`.
`tests/test_db_execute_rowcount.py` now bans the shape outright across `crud`,
`views_api` and `helpers` — `db.execute` has nothing else worth returning, so
there is no case where returning it is right — and pins that the function it
names as the example still exists. On an instance that ran the broken build,
`DELETE FROM silnt.twofa_sessions;` clears any session a failed sign-out left
behind; otherwise they expire on their own twelve hours later.

**The setup QR is under `check:qr`.** An authenticator's scanner is somebody
else's code and decodes dark-on-light only — the inverted receive QR that cost
six builds is the whole reason that check reads a QR call at all, and it read
one file until this added the second.

**Two things found by the existing controls** when this landed, both worth
knowing. `updated_at` is a name that means a TIMESTAMP column across this
schema (`tests/test_timestamp_columns.py` keys off it), so an INTEGER one here
tripped a guard whose message is about a bug that fails only in production —
the column is gone, since nothing read it. And
`test_the_column_is_guaranteed_whatever_order_an_instance_arrived_in` asserted
`max(migration numbers) == 44`, which reads as "no migration may ever follow"
and broke on the first unrelated one. That was never the rule: LNbits runs
migrations in order, so a LATER number cannot stop an instance reaching 044 —
an EARLIER one is the hazard m039 fell into. The pin is on the numbers below
it now.

## F-Droid, and the two proprietary blobs in the APK

`FDROID.md` carries the steps. Three things belong here because they constrain
unrelated work.

**The signing certificate is the app's identity.** The official f-droid.org
repo signs with ITS key, which makes the result a different app to Android:
nobody on an existing install can update to it, and for a wallet a reinstall
means restoring from the seed phrase. That is why the chosen route
(2026-10-24) is a **self-hosted F-Droid repo**, which keeps our key, so an
install from GitHub, Zapstore or F-Droid all update each other. Same reasoning
as the applicationId note in `zapstore.yaml`.

**`WHISPA_NO_PUSH=1` drops Firebase** from the native build —
`react-native.config.js` turns it into an autolinking exclusion, `npm run
apk:fdroid` sets it. The npm packages stay installed so the JavaScript
resolves; what goes is the native side.

`services/push.ts` therefore has **no static import of
`@react-native-firebase/messaging`**, and must not regain one: a static import
resolves fine and then throws "a firebase module that's not installed
natively" at the first call, on launch, naming a library the user has never
heard of. It asks `NativeModules.RNFBMessagingModule` instead — the question
is "is the native side here", and a build flag can disagree with the APK while
that cannot. Settings → Notifications renders "Alerts unavailable in this
build" rather than a switch storing a preference nothing can honour.

**MLKit is gone from the Android APK** (2026-10-24). It came through
`react-native-camera-kit`, whose Android side depends on
`com.google.mlkit:barcode-scanning` — `libbarhopper_v3.so` and `.tflite`
models. Android now scans with **ZXing**
(`com.journeyapps:zxing-android-embedded`, Apache 2.0) through
`scanner/ZxingScannerModule.kt`, registered by hand in `MainApplication`
beside `ApkInstallerPackage`.

**camera-kit is excluded from ANDROID autolinking only, and the asymmetry is
deliberate.** Its podspec depends on `React-Core` and nothing else: the iOS
decode is AVFoundation's and MLKit was never on that side, so excluding both
platforms would have thrown away a working, already-free scanner to solve an
Android packaging problem. `components/QRScanner.tsx` branches, and its
contract to callers is unchanged — renders on `visible`, calls `onScanned`
once with a trimmed string, then `onClose`.

Two consequences worth knowing. **ZXing opens its own Activity**, so on
Android the scanner is ZXing's screen, not our Modal with the frame overlay —
`DecoratedBarcodeView` in a custom ViewManager would have matched the old look
and meant owning a camera lifecycle on the screen that starts every send. And
**camera-kit must not be imported statically** in `QRScanner.tsx`: on Android
the import resolves and hands back a native module that is not linked, which
is the same failure the Firebase import had.

**The scanner reports chased three different causes, and only one was real
so far.** Worth the whole sequence, because the pattern is the lesson:

1. "Will not read a QR off a monitor" → I tuned the camera (continuous focus,
   SCENE_MODE_BARCODE, metering) and added the `TRY_HARDER` hint. ZXing's
   defaults genuinely are weaker than MLKit's on a backlit screen, so this
   looked right.
2. Still broken → the actual bug was in **JavaScript**: `SendScreen` passes
   `onClose`/`onScanned` as inline arrows, they were in the launch effect's
   dependency array, and any re-render of that screen ran the effect's
   cleanup and made the in-flight scan discard its own result. The scanner
   read the code and threw it away. Callbacks are in refs now and the effect
   depends on `visible` alone; `check:fdroid` pins both halves.
3. Still broken, now with the failure paths made loud (each names itself in
   an Alert) → **the camera screen appears and the decode never fires**, with
   no alert. So launch, module and permission are all fine.
4. Reverted the step-1 tuning to isolate it → **stock decoded nothing either.**
   So the tuning was not the cause, and four builds had now ruled out nothing,
   because step 1 changed four things at once (continuous focus,
   SCENE_MODE_BARCODE, metering, and `fullSensor` in the manifest) and the
   revert put all four back at once.
5. **A device logcat, which is what should have happened at step 3.** It ended
   the guessing about the camera.
6. **The QR itself was inverted, and that was the whole bug.** Six builds
   went into the camera and the camera was never wrong.

**What the logcat settled.** `CameraPreview: Starting preview` is the line
immediately before `previewActive = true; previewStarted()`, and
`BarcodeView.previewStarted()` calls `startDecoderThread()` — with the mode
already SINGLE from `CaptureManager.decode()`. A second camera stream
(`YCbCr_420_888`, `CPU_READ_OFTEN`) is configured 0.4s later, which is the
decoder asking for its first frame, and ~380 frames are delivered over the 13
seconds the screen is open. `DecodeHintManager: Hints from the Intent:
{TRY_HARDER=true}` confirms the intent is parsed. No exception anywhere.

So **the decoder runs, frames reach it, and it cannot read them.** Not the
wiring, not the module, not the permission, not the intent: the image.

And the same log names the one image setting we control:

```
CameraConfiguration: Requesting focus mode value from among: [auto]
CameraConfiguration: Supported focus mode values:
                         [auto, macro, continuous-video, continuous-picture]
focus-distances=Infinity,Infinity,Infinity
```

A list of one is `CameraConfigurationUtils.setFocus` taking its
`FocusMode.AUTO` branch, the library default. Under Camera1 `auto` moves the
lens only when something calls `autoFocus()`, which `AutoFocusManager` does
about every two seconds, and the lens reports as parked at infinity — which
will not resolve a dense QR at reading distance. MLKit ran through camera-kit
with continuous focus.

**So `WhispaCaptureActivity` came back, with continuous focus and nothing
else**, and the manifest mirrored the library's own `sensorLandscape` rather
than the `fullSensor` of the first attempt — for that one build only, so the
focus mode was the sole variable (it is `fullUser` now; see below). That is
the one combination step 1 never tested, because the scene mode it set
alongside can make focus mode read-only.
Whether it took is visible in the log without reading any code: the same line
should become `[continuous-picture, continuous-video, auto]`.

`TRY_HARDER` stays — it is an in-library decode hint passed as an intent
extra named after the `DecodeHintType`, and cannot affect the camera.

**One setting per build, each confirmed to still read at all**, and
`check:fdroid` now counts them rather than trusting review: it fails if
`WhispaCaptureActivity` assigns more than one `settings.*`, and raising that
number is the deliberate act that adds the second variable. It also checks
that the Activity the module launches is declared in the manifest, because
`startActivityForResult` on an undeclared one throws
`ActivityNotFoundException` and nothing in the Kotlin says so.

### And then the actual cause, which was never on the phone

Continuous focus shipped and the scanner still read nothing — but now with
**yellow dots and the red line showing**. Those dots are
`possibleResultPoints`: the decoder running, processing frames, and reporting
candidate finder patterns. A decoder that gets that far is not being starved
of focus.

What it was: **`QrModal.vue` drew the web app's receive QR as orange modules
on near-black**, to match the card behind it.

```js
color: { dark: '#f97316', light: '#080b0f' }   // luma 137 on luma 11
```

The modules the spec calls **dark were the bright ones**. The code was
inverted. MLKit reads inverted QRs natively; **ZXing decodes dark-on-light
only**. So the app stopped being able to read its own receive QR at exactly
the moment the scanner changed, and every symptom followed from that.

Proven with no camera in the loop: render that colour pair perfectly and
noise-free, hand it to ZXing's own decoder, and it fails with
`NotFoundException` with and without `TRY_HARDER`, at 2- and 4-module quiet
zones alike. Swap the two colours and it reads first try. The cost of not
doing that check at step 1 was six builds.

**Both ends are fixed.** `QrModal.vue` renders black-on-white with a 4-module
quiet zone, matching the phone's own renderer — a QR is a machine-readable
artifact that strangers' scanners have to read, and a wallet address QR that
only one reader can manage is an interoperability bug, not a theme. And the
scan intent now carries `Intents.Scan.SCAN_TYPE = MIXED_SCAN`, so
`DefaultDecoderFactory` builds a `MixedDecoder` that alternates normal and
inverted frames — because fixing `QrModal` does nothing for a web build
already deployed, or for the next wallet that styles its QR the same way.

`check:qr` pins the polarity, the contrast and the quiet zone on both clients,
and refuses a phone caller passing its own colours. None of this is a build
error, a lint error, or visible to review: the inverted QR rendered cleanly
and looked exactly like a QR code.

**The lesson is the order.** Every symptom pointed at the reader, so six
builds went at the reader. Nobody looked at the thing being read, and it was
the one artifact in the loop that could be tested in ten seconds with no
device at all.

The camera changes from that hunt stay, because each is defensible on its own
and one setting per build is cheap: continuous focus (the device offers
`continuous-picture` and ZXing's default asks only for `auto`) and
`TRY_HARDER`. Neither is *validated* as necessary — if the scanner ever
misbehaves again, they are the first things to take back out.

**And the scanner is portrait now.** `WhispaCaptureActivity` is declared
`fullUser`, not the library's `sensorLandscape` — a phone held upright was
getting a sideways, stretched preview, reported as "wide perspective, as if
it has been auto rotated". The manifest mirrored `sensorLandscape` for exactly
one build so that focus mode was the only variable while the scanner was being
bisected; that is over.

`fullUser` rather than `fullSensor` because it honours the device's rotation
**lock**, so the scanner behaves like every other screen instead of spinning
when somebody tilts a phone they deliberately locked upright.
`CaptureManager.lockOrientation()` pins whatever it launched in, so the
preview cannot flip mid-scan either way.

It also decodes better, which is the part worth remembering: ZXing's framing
rect insets 10% and then squares itself off, so landscape fed the decoder a
2196×864 letterbox and portrait feeds it an 864×864 square — a third of the
pixels per attempt, in the shape a QR actually is.

`check:fdroid` pins all of it, and it is all **source-side** — config files
read, conclusions drawn. Only an APK shows what shipped, so the
**`fdroid-blobs` CI job** builds `npm run apk:fdroid` and looks inside one:
no `.tflite`, no `libbarhopper_v3.so`, no MLKit native library. By hand it is
`unzip -l app.apk | grep -E '\.so$|\.tflite$'`.

Three things about that job are deliberate. It **proves the listing is real
before asserting anything is absent** — every check in it has the form "X is
not here", and the way those pass by accident is by inspecting nothing, so it
first requires 100+ entries and a React Native `.so`. It carries **no
keystore and no Firebase secret**: the artifact is release-built but
debug-signed and must never be published, and handing the no-push build a
`google-services.json` would test the opposite of the point. And the
**non-free classes in the dex are reported, not enforced** — the self-hosted
repo has no policy about those, that only binds an f-droid.org submission,
and a check nobody has seen the output of should not go red on its first run.

The repo had **no LICENSE file** until 2026-10-24, while asserting MIT in the
README, both zapstore manifests, `TermsView.vue` and `check:terms`. F-Droid
requires one and GitHub showed none.

`fastlane/metadata/android/en-US/` is the metadata tree, in the layout F-Droid
and Zapstore both read. Its changelog file is named for the **versionCode**
(`major * 10000 + minor * 100 + patch`, so 0.5.0 is `500.txt`) — one named
after the version string is silently ignored.

### The F-Droid asset is a second APK, built by CI

Asked for 2026-11-21 (*"can't you build it in CI?"*), after fdroiddata MR 54187
turned out to be set up to compare F-Droid's no-push build against
`whispa-mainnet.apk`, which carries Firebase and so could never match.

Every release carries `whispa-mainnet-fdroid.apk`: the same app built the way
F-Droid builds it, signed with the release key. The mainnet CI job builds it
**after** the normal APK is published (so a failure cannot touch the downloads
that went out) and attaches it to `ci-mainnet-release`; `cut-release.sh` fetches
it and refuses one built from another commit or signed by another key.
Things that must stay true, each pinned by `check:fdroid` and each invisible
otherwise, because the file installs and runs either way:

- `google-services.json` is **removed** before that build — `app/build.gradle`
  applies the plugin whenever the file exists — and it is built after a `clean`.
- **No `-PreactNativeArchitectures`**: F-Droid passes none.
- It is checked against the standard APK's certificate and for Firebase, MLKit
  and Play Services in the dex before it is attached.
- **The previous asset is deleted before the notes are rewritten.** The notes
  name the commit `cut-release.sh` compares against; a stale asset under them
  would be a lie that passes.
- fdroiddata's `Binaries:` is `…/v%v/whispa-mainnet-fdroid.apk`, and only
  releases made after this have it. 0.5.0 and 0.6.0 do not.

Not verified, and only F-Droid's own build can: that its rebuild is
byte-identical (different node and JDK from CI's). That is the failure to
expect first.

### The first real F-Droid pipeline, and what it found (2026-11-22)

fdroiddata MR 54187's pipeline had never run (no runner) until the account was
verified; its first run failed three jobs, all readable from the public job logs
at `gitlab.com/ponthief/fdroiddata/-/jobs/<id>/raw`.

- **`fdroid build`: "No package name found".** F-Droid's scanner **deletes**
  (`os.remove`) any `build.gradle` that mentions `com.google.mlkit`, Firebase or
  Play Services, including inside `node_modules` - here
  `@capacitor-mlkit/barcode-scanning`'s. The React Native CLI evaluates every
  dependency's Android config **before** it applies `react-native.config.js`,
  which only overrides the result afterwards, so `android: null` never
  prevented it. With the file present that evaluation finds a namespace, sees no
  native module class and returns null, which is why our own CI never saw this;
  with it gone the manifest has no `package=` either and the CLI throws. The
  recipe's `prebuild` removes that package's `android/` (in `scripts/fdroid-toolchain.sh`,
  the last entry, which runs in the repository root: prebuild is one `bash -e` script, so
  the `cd ../..` carries over).
  The package is the Vue app's QR scanner and the React Native app never imports
  it. `check:fdroid` runs the real CLI against a copy of the four packages with
  their `build.gradle` files deleted: it must fail without the removal and
  answer with it, and the path is read out of the recipe.
- **`fdroid rewritemeta`.** CI wants a value over 80 characters wrapped: `Binaries: `
  (trailing space) and the URL indented on the next line. The recipe used to say
  that form was local-version skew; CI is the authority. Pinned by `check:fdroid`.
- **`checkupdates`: "Couldn't find any version information".** `UpdateCheckMode:
  Tags` reads `versionName`/`versionCode` as **literals** out of `build.gradle`,
  and ours are derived from `package.json` on purpose (see `src/version.ts`), so
  it finds none. `UpdateCheckData` cannot help: the version code must be matched
  out of a file as an integer, and ours is `x*10000 + y*100 + z`. **Decided
  2026-11-22, on the user's choice: `UpdateCheckMode: None` and `AutoUpdateMode:
  None`.** Every release is bumped by hand in the MR (as RELEASING.md already
  says), and F-Droid no longer proposes new versions by itself - a reviewer may
  ask about that. The other way out, not taken: a literal version-code file that
  gradle asserts equal to the derived one, a third thing to bump per release.
  `check:fdroid` fails if the recipe goes back to `Tags` while `build.gradle`
  still has no literal `versionCode`.
- **`fdroid build`, third failure: "Could not resolve project
  :react-native-svg"** (and `-safe-area-context`, `-get-random-values`). The same
  mechanism as the first, one layer on. `scandelete: node_modules` turns every
  scanner finding under it into a **deletion**, and the scanner flags any
  `build.gradle` that declares a maven repo outside a short list of https ones -
  including the standard React Native `maven { url
  "$rootDir/../node_modules/react-native/android" }` that three of our libraries
  carry. Deleted, a library is an empty Gradle project with no configurations, and
  the app cannot resolve it. `handleproblem` checks `scanignore` **before**
  `scandelete`, so the recipe lists those three files under `scanignore`, which is
  the convention (fdroiddata's own React Native template: "Add other build.gradle
  files here if local maven repo for react-native is used"; other apps list the same
  files). `check:fdroid` applies the scanner's own regex and allow-list to the
  `build.gradle` of **every Android-autolinked library**, so a new library with the
  same repo line cannot slip through.
- **The scanner also deletes the Hermes compiler** (`react-native/sdks/hermesc/
  linux64-bin/hermesc`, a prebuilt binary), and React Native compiles the JS bundle
  with it. This was not in any pipeline log - the build never got that far - and
  was found only by rehearsing (below). It is in `scanignore`, as the template
  says ("Binaries for react-native, JSC and Hermes can be ignored currently"), and
  the bundle that comes out is byte-identical to the one our CI builds.
- **JDK 21, AGP and Kotlin: four failures in a row, each behind the last.**
  F-Droid's server is Debian **trixie: JDK 21 only, no `openjdk-17`**, no Gradle
  toolchain download, and Gradle 8.3 from our wrapper. Our CI uses `setup-java` 17
  and cannot see any of it. In the order Gradle reaches them: (1) the plugin's own
  `jvmToolchain(17)` ("No matching toolchains found") - deleted, and
  `allWarningsAsErrors` turned off because Kotlin 1.9.22 warns where 1.8.0 did not;
  (2) `JdkConfiguratorUtils` pins `jvmToolchain(17)` on the app and every library,
  with the same error; (3) **AGP 8.1.1 on JDK 21 fails in `JdkImageTransform`**:
  jlink "ModuleTarget is malformed: platformString missing delimiter: android" -
  fixed by AGP 8.2.2; (4) **Kotlin 1.8.0 on JDK 21**: "Unknown Kotlin JVM target:
  21", because with no toolchain it takes the target from the JDK it runs on - so
  Kotlin moves to 1.9.22. AGP and Kotlin are pinned in the Gradle plugin's
  `libs.versions.toml`, which the recipe edits.
  **fdroiddata's template line is not used**, and the reason is worth keeping: it
  bumps every `17` to `21`, which makes the modules compile to Java 21 bytecode
  (class major 65), and Gradle 8.3's own class reader fails on it ("Unsupported
  class file major version 65"). It also breaks on Kotlin 1.8.0. The recipe keeps
  Java 17 compileOptions and replaces the Kotlin toolchain pin with an explicit
  `jvmTarget` of 17, so the output is Java 17 as in CI.
- **`rewritemeta` is a byte-for-byte job, and it does not preserve a literal block.**
  The MR's job fails on ANY difference between the recipe and what `fdroid rewritemeta`
  writes. Three trips through it so far, each a different shape: `Binaries:` (wrapped
  onto an indented line with a trailing space), a chained `prebuild` entry (ruamel.yaml
  folds a plain scalar at the first space past column 80), and - the one that cost the
  0.6.3 pipeline (2026-11-22, pipeline 3100225958) - **a `- |` literal block**.
  fdroidserver reads each `prebuild` entry as a plain string and writes it back, so a
  string with a newline in it comes out as ONE double-quoted scalar with `\n` escapes,
  folded at column 80. The recipe was a literal block because **the check that said it
  was safe ran ruamel.yaml on the file directly, which does keep one**, and so called the
  file a fixed point when fdroidserver's own reader and writer would not. That is the
  lesson: **only the real tool answers what the real tool does.** The fix is that every
  `prebuild` entry is one short line and the long commands are a script in the repo,
  `scripts/fdroid-toolchain.sh`, which CI runs as well (one copy, so the two cannot drift).
  The recipe is pinned to a `commit:`, so the script must exist at that commit: it does
  from 0.6.2 on.

  `scripts/fdroid-rewritemeta.sh` runs the real `fdroid rewritemeta` over the canonical
  recipe in a scratch repo and fails on any difference. Against the old literal-block
  recipe it prints the job's own diff, blob ids included (`604021d..cf6a2a5`), which is how
  it was shown to be the right harness before it was trusted. It needs fdroidserver 2.4.5
  with **ruamel.yaml 0.18.x** in the venv (0.17.21, the version fdroidserver pins, wraps
  `Binaries:` differently from CI; 0.18.6 and 0.18.10 agree with CI and with each other;
  pip complains about the pin, and it is right to be ignored). `fdroid-rehearse.sh` runs it
  first. `check:fdroid` cannot run it (not a dependency here), so it pins what it can:
  no `prebuild` entry has a newline in it or a space past column 80, and the script is
  the last entry, after the `cd`. **Run `scripts/fdroid-rewritemeta.sh` after ANY edit to
  `fdroid/`**, and do not describe a recipe as a fixed point without having.

### Rehearse the recipe, do not push it to find out

Five of the failures above were found by **building a tree shaped like F-Droid's**,
not by waiting for a pipeline: `scripts/fdroid-rehearse.sh` takes the canonical
recipe, checks out its pinned `commit:`, runs its `prebuild`, runs **fdroidserver's
real `scan_source`** with its `scandelete` and `scanignore`, then `assembleMainnetRelease`
with Gradle 8.3 on JDK 21 and no toolchain download, and prints what came out (Hermes
bytecode, no ML Kit/Firebase/Play Services) and, with `--compare`, how it differs from a
published APK. **Run it before every push that touches `fdroid/`**; its header lists the
prerequisites (JDK 21, Gradle 8.3, an Android SDK with NDK 25.1.8937393, fdroidserver 2.4.5).
It reproduced the pipeline's failures exactly before any fix (the same three projects, the
same message), which is what makes a pass mean something. Two of my own mistakes were
caught by it and by nothing else: a shortened `sed` that lost its `project.extensions.`
prefix, and a first JDK fix that only covered the plugin's own build.

It talks to Maven Central through a shared egress address that answers **HTTP 429**; the
script retries on that and only that, and Gradle's cache means a retry resumes.

### What is still open: the build succeeds, and F-Droid will say "binary does not match" until a release is built the same way

Measured, not guessed: the F-Droid-shaped build and our published
`whispa-mainnet-fdroid.apk` (v0.6.1) agree on **579 of 590 entries** - `resources.arsc`,
the Hermes bundle, the Hermes engine and every other native library included - and
differ on 11, all toolchain: `classes.dex`/`classes3.dex` and the two baseline-profile
files (Kotlin 1.9.22/AGP 8.2.2/JDK 21 against CI's 1.8.0/8.1.1/17), the four
`kotlin/*.kotlin_builtins` files and `kotlin-tooling-metadata.json` (the Kotlin stdlib
version), and `libconceal.so` in two ABIs (same size, different bytes; cause not
established, probably AGP's strip step). Building the same patches **without** the
scanner gives 590 of 590 equal to the scanned build, so F-Droid's scanner does not change
the output and **the toolchain is the whole difference**.

`Binaries:` makes F-Droid compare its build against ours, so v0.6.1 **cannot** pass: the
asset on that release was built by a workflow that predates the patches and cannot be
rebuilt without changing the tagged commit.

**CI builds the asset the same way now (2026-11-22, on the user's "yes").** The F-Droid
step in `build-android.yml` sets up **JDK 21** (a second `setup-java`, after the standard
APK is built and published) and runs `scripts/fdroid-toolchain.sh` first, which makes the
same edits to `node_modules` as the recipe's `prebuild` block: AGP 8.2.2, Kotlin 1.9.22,
no `jvmToolchain(17)`, an explicit Java 17 target. It fails the step if it is not on JDK 21
or an edit matched nothing. The edits are in `node_modules` in place, which is safe only
because the standard APK was built before it; **do not move that step above the standard
build**, or the push APK is built on the F-Droid toolchain.

The recipe **calls that same script** (`bash scripts/fdroid-toolchain.sh`, its last
`prebuild` entry) rather than carrying a copy: it did carry one, as a literal block, until
the MR's `rewritemeta` job refused it (see the bullet above). One file means CI and
F-Droid cannot disagree about which edits they apply, and `check:fdroid` pins that the
recipe calls it and that CI runs it. The script exists at every commit from 0.6.2.

**0.6.2 was the first asset built that way, and it matched 588 of 590** (compared with
`scripts/fdroid-rehearse.sh --compare` against the published file). The Temurin-versus-Debian
JDK worry did not materialise: the dex, the Kotlin metadata and the baseline profiles are
byte-identical. What differed was `lib/{arm64-v8a,armeabi-v7a}/libconceal.so` - same size,
the **section-name table in a different order**. CI's log said why: *"Unable to strip the
following libraries, packaging them as they are: … libconceal.so …"*. AGP strips with the
NDK's `llvm-strip`, the runner has no NDK 25.1.8937393 (nothing in this build needs one, so
nothing installs it), and F-Droid's recipe says `ndk: r25b`, so F-Droid's build **does**
strip. CI's copy is the AAR's file untouched (`cmp` against `conceal-1.1.3.aar` is equal);
the F-Droid-shaped one is that file passed through strip. The F-Droid step now installs the
NDK `android/build.gradle` pins before building, and `check:fdroid` holds that version to
the recipe's `ndk:` (r25b is 25.1.8937393; the table is in the check). **The asset that
carries the fix is 0.6.3, and it matches: **590 of 590 entries identical** between the
published `whispa-mainnet-fdroid.apk` and a build from the recipe's own `commit:`
(2026-11-22). 0.6.2's asset cannot be redone without moving the tag, so only 0.6.3
onward can pass `Binaries:`. That is a local rehearsal on Debian's JDK 21 and Gradle 8.3,
not F-Droid's server: what it proves is that CI's runner and a F-Droid-shaped machine
produce the same bytes, and a remaining difference on F-Droid's side would be its own
node, JDK or NDK build.

**Do not drop `ndk: r25b` from the recipe to make 0.6.2 match instead.** It would, if
F-Droid's server has no NDK of that version, which is not known and not something this
sandbox can check; installing the NDK in CI makes the two builds do the same thing
whatever the server has.

### The "check apk" job, and the 0.6.4 pipeline that passed (2026-11-22)

After `rewritemeta`, the MR's **check apk** job failed on 0.6.3: `fdroid scanner --exit-code`
over the APK that `Binaries:` names found *"extra signing block 'Dependency metadata'"*. AGP
puts the app's dependency list, encrypted for Google Play, into the APK Signing Block by
default (block id `0x504b4453`). It is in the signature and not among the APK's entries, so
no entry-by-entry comparison sees it, and a build that works and installs carries it.
`android { dependenciesInfo { includeInApk = false; includeInBundle = false } }` in
`android/app/build.gradle` is the documented opt-out, and `check:fdroid` pins it. Proof it took
is parsing a built APK's signing block, since **this container's `fdroid scanner` cannot see
the block** (fdroidserver 2.4.5 against androguard 4.1.4 compares objects with ids and never
matches): the 0.6.3 asset has ids `0x7109871a, 0x504b4453, 0x42726577`, the 0.6.4 asset
`0x7109871a, 0x42726577` (padding and the v2 signature). The fix changes the app's build, so
only a new release carries it: **0.6.4**.

**With 0.6.4 the MR's whole pipeline passed**: `fdroid build`, `rewritemeta`, `check apk`,
`lint` and `checkupdates`. The chain that got there, in the order the jobs found it: scanner
deletions (`scanignore`), JDK 21 / AGP / Kotlin, `ndk:` and the strip, a literal block that
`rewritemeta` cannot keep, and the signing block. **Each was reproduced locally with the real
tool before it was fixed**, and each earlier claim that a recipe was fine was wrong exactly
where the check used something other than the tool the pipeline uses.

## Core account creation was open on the app host (2026-12-04)

Reported with log lines: three more junk LNbits accounts, one address probing with
`?usr=<id>` on core paths, fail2ban silent. **Read the full account in
`CADDY-notes.md`, "Anonymous accounts through `POST /api/v1/account`"**; what has to
stay here is the shape of it.

- **The door is inferred, not seen.** An account id appears in no request before
  the account exists, so the creating request carries none; LNbits' one such door
  that the `/api/v1/auth` allow-list did not name is `POST /api/v1/account`
  (creates the account **and a wallet**). Confirm in `lnbits.log`.
- **The `app.whispawallet.com` block I wrote on 2026-12-03 proxied every `/api/*`
  path**, with none of the main host's closures. Both blocks now allow exactly the
  three core paths the clients call (`/api/v1/auth`, `/api/v1/auth/reset`,
  `/api/v1/wallets`) and answer 404 to the rest of `/api/`, run against Caddy 2.8.4.
  **Not in this repo and the same exposure:** the signet host's block and the
  `lnbits.` host's. **Nothing is closed until those are deployed.**
- **A wallet-holding junk account is not harmless the way the 2026-11-04 ones
  were.** It has an invoice key, and `require_trusted_device` returns after that
  unless `X-Thrilla-Client: 1` is sent, so it passes the device and two-factor
  gates as itself and can create its one siLNt wallet and scan. It cannot reach
  another account's wallet. Not changed (the header gate is a recorded product
  decision); the three existing accounts still need deleting in LNbits' admin.
- **fail2ban** gained two patterns (`usr=<32 hex>` refused; `POST /api/v1/account`
  at any status), with the instance's own lines as test samples
  (`tests/test_fail2ban_filter.py`). It never banned because a 401 on a core path
  matched none of the scanner-path patterns. **Not run against a real fail2ban.**

### The LNbits settings that close it, and WhiSPa signup does not need "allow new accounts" (2026-12-08)

Asked after attacks continued (*"new users are created without email and they try to drain ln
node.. we have to enable allow creation of new users for whispa.. can something be done"*). **WhiSPa
does not need that setting, and it was turned off and signup tested on the instance the same day: a
new user registered and its LN wallet was there** (the user's own check). Read from LNbits `main` on
GitHub, **not from the deployed version**: `_create_verified_account` calls the low-level
`create_account`, which checks neither "allow new accounts" nor activation. Only core
`POST /api/v1/auth/register` and `POST /api/v1/account` do, and no client of ours calls either.
The wallet is not made at signup: `get_user_from_account` creates it on first read, which is the
`GET /api/v1/wallets` both clients make after sign-in, so a user who has not signed in yet shows none on
LNbits' Users page.

The settings, none of which are in this repo:

- **Allow creation of new users: off.** Both core doors then refuse everyone.
- **Require user activation (invitation codes): on**, so that if the first is ever turned back on, core
  registration and `/api/v1/account` need a code. WhiSPa's path bypasses the check, so signup is unaffected.
- **"User ID only" auth method: off.** It gates anonymous account creation and `usr=` login; no client of
  ours uses it (grepped both repos).
- **The Caddy allow-list on every host that proxies `/api/`** stays the layer that does not depend on a
  toggle. The signet and `lnbits.` hosts are still not in this repo.
- **Limit what a junk account can reach on the node:** empty `lnbits_user_default_extensions` (siLNt
  enables them for every new user), disable extensions nothing uses, and fund LNbits from a node or
  channel holding only what Tango change payouts need. A new wallet has no balance, so draining goes
  through an extension or an exploit, not the wallet.

**Know what it costs, and what is not verified:** with "allow new accounts" off, an operator cannot
create users from LNbits' own register page either; the Users page is the way. **If registration fails
with it off**, `grep -i 'Account creation\|register' lnbits.log` names the check that refused (a non-empty
`lnbits_allowed_users` or a `lnbits_max_users` cap would also do it). Not built: a siLNt startup warning
when new accounts are allowed with activation off or user-ID-only on, and a fail2ban pattern for
`POST /api/v1/auth/register` in Caddy's access log. The existing junk accounts still need deleting.

## Sweep to SegWit, a SegWit empty state, and a dust field that took a negative (2026-12-05)

Asked as *"No coins on Segwit chain yet text is nonsense!.. just replace it with None.. setting
dust protection in web app allows negative values input, although doesn't save.. elaborate on
Sweep functionality so that user can sweep all the funds to a single address.. can we build such a
feature"*. **There was no sweep to elaborate**: `sweepAccount` in the code is the BIP-84 account key,
and the slider's *All N* button sets the raw total, which cannot be sent (the fee is not in it).

- **The SegWit list's empty state is "None"** (web `SendView`). The phone has no such line.
- **The dust field** refused nothing: `min="0"` does not stop a typed `-5` or `1e3`, and the server reads
  zero or below as "no override", so a negative looked like it saved. It now says *"Enter a whole number,
  0 or more."*, *"Maximum is 10,000 sats."* (the server's ceiling, the phone's sentence) and the field
  stops the minus, plus, `e` and `.` keys. A paste still gets through the keys and is caught by the check.
- **Sweep all was REMOVED the next day (2026-12-06, on the user's instruction: *"remove sweep all.. instead allow
  change into sweeping sp coins to segwit unused address citing that public keys are not exposed in unused
  address, when hover over the button.. make it more prominent on Send SP tab"*).** What replaced it is
  **Sweep to SegWit**, on the **Silent Payments side of Send only**, web and phone: a highlighted block above the
  form holding one primary button. It **walks the chain** (`loadPlainChain` then `nextReceiveAddress`, the same
  "first address with no history" the Receive card hands out; the walk throws if the index cannot answer, so a
  failed lookup changes nothing and says *"Could not find an unused SegWit address."*), puts that address in the
  recipient, selects every coin the form already offers (not frozen, held by a Tango, unconfirmed or held by
  another tab), and sets the amount to what the fee leaves; the amount **follows** the fee tier until the person
  edits the amount or the selection. After that it is the ordinary Build and Review. The walk happens **on the
  click, not on load** (the preview endpoint is capped at 30 a minute). On the web it steps past an address
  another tab already points at. **The hover is "Public keys are not exposed in an unused address."**, on the
  wrapper span (`.tip`), because a disabled button shows no tooltip. **Needs the SegWit account key** on the
  device, and says *"Keys must be recovered first."* without it; it is not offered otherwise. It sweeps ONE
  pocket (Silent Payments); SegWit coins are left where they are.
- **The card was thrown out the same day (2026-12-06, *"sweep to segwit button and card are really amateurish
  looking.. have a button next to SP segwit.. there should be a tiny text that explains that all the SP coins get
  moved into unused Segwit address where coins are safe about unlikely quantum attack"*).** There is **no card
  and no hover any more**: **Sweep to SegWit** is an outlined accent-colour button in the same row as the
  *Silent Payments / SegWit* pocket buttons, and one 11px line under the row says: *"Moves all Silent Payments
  coins to an unused SegWit address, whose public key is not exposed: safe from an unlikely quantum attack."*
  (`SWEEP_EXPLAINER`, the same words on both clients; the phone shows it as the same tiny line, so the phone
  addition below is now simply the design). On the phone the chips and the button share a wrapping row, and the
  row is now shown when only the sweep applies (a wallet with SegWit keys and no SegWit coins yet, which is the
  usual case for it). The note becomes the error text when there is one.
- **The quantum wording is the user's claim, softened by me to what is true of the mechanism:** an unused
  P2WPKH address has published only a hash of its key, so there is no public key on chain to attack until it is
  spent; a Silent Payments (taproot) output carries its key. What it does **not** say: that the SegWit coins stay
  safe once the address is spent from or reused (the key is then exposed), or that the sweep transaction itself
  (which spends taproot coins) hides anything. Those are not in the UI; do not tighten the line into a promise.
- **A phone has no hover, so the phone shows the same sentence as a dim line under the button** (it becomes the
  error text when there is one). **That is my substitution, not the user's**: if the line is unwanted, deleting
  it leaves the button and the `accessibilityHint`.
- **Know what it costs:** it reuses `maxSendable`, which prices the fee **as if a change output existed**, and a
  sweep has none, so it overpays by one output's vbytes (43 vB, times the rate; about 215 sats at 5 sat/vB).
  Exact pricing means a changeless mode in `spSign`, the server's twin and the signing vectors; **not built**,
  because it changes the signing path for a small saving. Nothing on screen tells the person. The sweep also
  links every coin it spends on chain, which the form's coin-merging warnings say when they apply. **And the
  claim in the hover is the user's**, about the address not having published a public key (only a hash of it is
  on chain until it is spent); it is true of an unused P2WPKH address, and says nothing on its own about what
  that buys. Do not widen it into a claim about quantum safety without being asked.
- **Found by driving it in Chromium (twice):** the first generic sweep turned itself off from `@change` on a
  coin's tick-box, and unticking a coin moved the amount anyway. `v-model` adds its own `change` listener first and
  the browser runs microtasks between listeners, so Vue had already re-applied the sweep for the new selection.
  It is `@click` now (click fires before change), and `check:send` refuses `@change` there. The new button was
  driven against a stubbed backend with a real vault entry: no preview call before the click, the recipient is
  the first unused derived address (the third of a batch whose first two are used), three of the six stubbed coins
  selected (the frozen, held and unconfirmed ones are not), the amount equals the Max-sendable row, follows a fee
  tier change, holds a hand edit, is absent on the SegWit side, and a failing lookup leaves the form untouched.
- **Not verified:** the phone screen on a device (typechecked, linted and pinned by `check:send`), and a real
  broadcast of a sweep: the stub went as far as the amount and the selection, not Build, signing or the network.

### The pocket picker opened a tab for every flip (2026-12-07)

Reported as *"on a Send page in web, there is only Tx1 tab.. selecting check box for Segwit and then clicking
on SP tab opens a new tab.. user can unnecessarily open many tabs"*. `tabHasContent` (which decides whether the
*Silent Payments / SegWit* picker changes the tab in place or keeps it and opens another) counted **a ticked
coin and a typed recipient**, so one tick and one flip made Tx 2, and a few made a row. It now counts only **a
typed amount, a built transaction or a sent one**. A selection is a few taps to redo and the flip already
clears it; a recipient is not touched by the flip (only the selection and the amount are reset), so neither is
lost. **Know what that costs:** ticking coins and then flipping the pocket drops those ticks where it used to
park them in the first tab and open a second one. Driven in Chromium against the built app: three tick-and-flip
rounds leave one tab; a recipient alone leaves one tab and keeps the recipient; a typed amount still opens a
second tab and lands on SegWit. `check:send` pins that the rule names the amount, the build and the broadcast
and none of the selection, the recipient or the SegWit picks. The Sweep to SegWit button is unaffected: it sets
an amount, so a flip after it still keeps the planned sweep in its own tab.

### Replacing the recipient ends a sweep, and free text has a limit (2026-12-14)

Asked as *"end the sweep when recipient changes. issue a warning that you are no
longer sweeping to own wallet.. in Send request for Add partner on Tango, there is
no limit on how many chars one can enter for username.. there should be a limit,
also on the contact being saved.. check the limit on the memo field and other free
text entry fields"*.

**The sweep.** `sweepToSegwit` remembers the address it chose (`sweepAddress` on the
web, `sweepAddressRef` on the phone). When the recipient stops being it, by typing, a
paste, a scan or the contact picker, the sweep ends (the amount stops following the fee)
and the note under the pocket row reads **"You are no longer sweeping to your own
wallet."** in the warning colour. It compares the trimmed recipient, so a stray space
does not end it. **Know what it does not do:** the coins stay ticked and the amount keeps
its last figure, so the form is an ordinary send of that amount to the new recipient until
the person edits it; pressing Sweep to SegWit again starts a fresh sweep and clears the
warning. Driven in Chromium against the built signet app with a stubbed backend (swept
address, a trailing space does nothing, a replaced recipient shows the amber line and keeps
the amount, a hand-edited amount stays, a second sweep resets it); **the phone was typechecked,
linted and pinned by `check:send`, not seen on a device.**

**The audit.** The clients capped a handful of fields and the server capped almost none,
so a script posting at the API could store a page as a label, and the Add-a-partner field
(web and phone) took any length. What each field now has, in siLNt `helpers/textlimits.py`
(the authority) and `src/services/textLimits.ts` (the mirror):

| Field | Limit | Was |
|---|---|---|
| Username (Add a partner, Tango and PayJoin; admin board ban) | 32 | none |
| Partner label (Tango, PayJoin) | 40 | none |
| Saved contact name (either kind) | 40 | 40 in the fields; server only for an SP address |
| Saved contact recipient | 320 | none |
| Wallet title | 40 | phone 40, web none, server none |
| Coin / transaction / address / descriptor label | 60, everywhere | web 40 and 32, phone 60, server none |
| PayJoin invoice memo | 200 | none |
| Send memo | 200 | 200, device-only, unchanged |
| Email (register, forgot, invite) | 254 | none client-side |
| Lightning address | 320 field, 64 + 253 by regex | regex only |
| Tango cancel note, BitMail request message and name | 200, 500, 20 | already capped |

The server **refuses** a value over its limit with a sentence ("A label can be up to 60
characters.") and never cuts it; the username check runs **before the lookup** and tells
nobody who exists, since no account here has a longer name. A wallet title is held to the
limit only when it is being CHANGED, so a wallet named before there was one stays editable.
`tests/test_text_limits.py` pins the routes and the registry; `check:limits` pins every
field above on both clients, that each file imports the cap it names, and that the two
repos' numbers are equal (it skips the server half if `../siLNt` is absent). Both controls
(a removed `maxlength`, a client number moved off the server's) fail it.

**Not capped, on purpose:** addresses, descriptors, PSBTs, seed words and passwords, which
their own formats bound and which a prose limit would cut in half; the admin's URL and
settings fields (operator-only); the login username, which may be an email. **Worth knowing:**
the coin and address labels are 40 and 32 in the web fields and 60 on the phone and server, so
the web was stricter than it needed to be; **raised to 60 the same day** (*"make the web coin and address label fields 60 too"*), so all three clients and the server agree. An account made outside
this app with a username over 32 can no longer be asked to be a partner. The siLNt pytest
file cannot be collected in this container (the pyo3 panic), so its new tests were run by hand.

### Backing out of a sweep, and a sweep no longer opens a tab (2026-12-15)

Asked as *"when Sweep to Segwit on mobile, there is no way for user to back out of the
unbroadcasted tnx.. in web app, clicking sweep to segwit but not broadcast then clicking
Segwit creates new tnx tab, with so many empty tabs open"*.

**Web.** Sweep sets an amount, and `tabHasContent` counts a typed amount, so each *Sweep, then
SegWit* kept the sweep in its tab and opened another, and the new one stayed empty. An
**unbuilt sweep is no longer content** (`sweeping && !txResult`): the flip happens in place and the
`source` watcher drops the sweep, as it drops a ticked coin. A sweep that has been **built** is
still content and still keeps its tab. And `pickSource` now **reuses an empty other tab**
(`emptyOtherTab`: no amount, no coins, no build, not sent) before opening a new one. **Know what it
costs:** flipping the pocket after a sweep drops the sweep, so it is one more click to redo.
Driven in Chromium against the built signet app: three Sweep-then-SegWit rounds leave one tab; a
typed amount still keeps Tx 1 and opens Tx 2; the flip back lands on the empty Tx 2.

**Phone.** There were two ways in and no way out: the form kept a sweep's recipient, ticked coins
and amount with nothing to undo them together, and the Review screen had only *Back* (to the
same form). The form shows **Cancel sweep** under the sweep line while a sweep is in force; it
clears the recipient, the amount and the selection and leaves the memo and the fee alone. The
Review screen gains **Discard transaction** (`reset`: the built transaction, the form and the saved
draft). **Not seen on a device**; pinned by `check:send`.

### A proposal somebody has responded to cannot be withdrawn (2026-12-19)

Asked as *"user who made tango proposal hits Withdraw after another user has already taken
it.. there is pop up that says the coins will be released when user hits Withdraw.. remove
it.. we should remove the option of tango maker to withdraw once it's taken"*. **This reverses
"Withdraw asks first when anything is waiting"** (2026-11-27): the maker's card now shows
**Answer** alone while a response is waiting, on both clients, with no confirm in the code;
**Withdraw** returns when nobody has responded. siLNt `DELETE /tango/offers/{id}` refuses it
too (**409 "Somebody has responded to this proposal. Answer it first."**, before anything is
closed), so a stale page or a script cannot do what the button no longer offers. "Taken" is
read as *a response is waiting* (`waiting > 0`), since an accepted proposal is already gone.
**Know what it costs:** a maker can no longer pull a proposal out from under a taker, which is
the point, but also cannot pull one to change their mind: the way out is **Decline** on the
round, which is free and not a strike, after which Withdraw is back. A maker who simply ignores
the response keeps the taker's coins locked until the two-hour answer window runs out, and that
unanswered response is a strike for the maker on a public proposal, as before. `check:offers`
pins both clients (the old "asks first" pins were replaced, not skipped); siLNt
`tests/test_tango_offers.py` pins the refusal and its order (run by hand here: the file needs
`coincurve`). **Phone not seen on a device**; **deploy siLNt first** only matters for the
refusal, an old server still allows the withdraw the new clients no longer offer.

### A swept address left behind, and a balance that ignored a Tango (2026-12-19)

Asked as *"in Send, when user selects sweep to segwit, but then goes to tango and uses all his
coins for tango, when he returns to Send and clicks on SP tab the segwit address is still
there.. also the Wallet is showing full balance, despite the fact that whole balance is in
Tango"*. **Two bugs, one cause: a coin a live Tango holds was treated as free.**

**Send.** The sweep fills in the recipient, the coins and the amount; the draft kept all
three but not the fact it was a sweep, so the person came back to the swept SegWit address,
an amount and no coins (they had gone to the Tango). A sweep is no longer saved: the **draft**
drops it always (it never held a build) and a **tab** drops it unless it has been built
(`withoutSweep`), and leaving a sweep with the pocket flip **clears the recipient too, but only
if it is still the address the sweep chose** (`sweepAddress`): an address the person typed or
picked stays, as it did. **Know what that costs:** switching tabs or leaving the page mid-sweep
loses the sweep, one click to redo. Driven in Chromium against the built signet app: after a
sweep, Wallets and back leaves the form empty; sweep then SegWit leaves it empty; a typed
recipient survives the flip.

**Wallet.** `balance` is every unspent coin the wallet has, held by a Tango or not. siLNt now
fills **`in_tango`** on `GET /wallet` and `GET /wallet/{id}` (sats of this wallet's unspent coins
that `get_reserved_tango_outpoints` names; computed per request, never stored, `balance`
untouched) and **both Wallet cards show `balance - in_tango` as the headline**, with an
*"In Tango: N sats"* line under it while it is above zero (hidden by the privacy mask on the
phone). The SP tab's figure on the web is the same. **Know what that costs, and what was
decided:** this reads *"showing full balance"* as *"it should show what is free"*. The coins are
still the person's until the Tango transaction is broadcast, and a Tango that is cancelled gives
them straight back, so the headline now moves down and up with rounds; and when the Tango
completes the share comes back as a new coin on the next scan. **Not changed:** the incoming-payment
detection on the phone still compares raw `balance`; Coins' totals do not subtract held coins
(they list them as *in Tango*, as before); and an older server sends no `in_tango`, which reads as
0, the old behaviour. `check:send` pins both clients; siLNt `tests/test_tango_offers.py` pins the
routes and the model (run by hand here: the file needs `coincurve`). **Deploy siLNt first** for
the Wallet half. **Phone not seen on a device.**

### A pasted address squeezed the coin list to nothing (2026-12-07)

Reported as *"when pasting the sp address in Send screen, the card stretches, making Select coins almost
invisible"*. Reproduced in Chromium: paste the **wallet's own** address and the *This is your own address*
warning prints it with no break opportunity; a grid track's minimum is its content's min-content, so the left
column went to 1062px and the coin list to 2px. Pasting somebody else's address did nothing, which is why it
looked intermittent. `.send-grid` is `minmax(0, 1fr)` in both layouts, its children get `min-width: 0`, and the
warning (and any `.alert` in the grid) wraps with `overflow-wrap: anywhere`. Measured after: 389 / 389 at 1100px
with the address pasted. `check:send` pins the columns and the wrapping. **Not checked:** other long strings
(a BitMail with a long domain in an error line) were not tried, though the grid rule covers them; phone width was
not driven.

## The Bitcoin sign is drawn, and BitMail starts with it

Asked for 2026-11-15 (*"in web app there is not a single page with Bitcoin
logo.. also make a changes to display for Bitmail so that B is Bitcoin logo"*).
The phone already had it - the Wallet tab icon and the balance headline - and the
web had nothing, so the web now has the same drawing:
`components/BitcoinSign.vue` is `BitcoinSign.tsx`'s four paths, point for point.

**DRAWN, NEVER TYPED.** U+20BF only reached Unicode in 2017, so a font that
predates it renders an empty box; the phone drew it for exactly that reason on
Android 6-7. An inline SVG is identical in every font and follows the text colour
through `currentColor`. `check:bitcoin` fails if the web's paths differ from the
phone's (two copies of one drawing will drift) and if any source file types the
character outside a comment.

It is on the **Wallet nav item** (both navs), beside the **wallet balance**, and
in the **BitMail name**. The balance carries it **in sats only**: in USD it would
sit beside a dollar figure and say the wrong thing.

**BitMail is `components/BrandText.vue`**, which swaps the B of the name for the
sign wherever the NAME is shown - the nav, page and card headings, the admin's
BitMail Requests and DNS Setup titles. Not running prose: a drawn glyph in the
middle of a sentence is noise, and the explanations still say "BitMail". Two
details were found by looking: the sign has about a quarter of its width as
padding each side, so inside a word it read as "B itMail" until it was pulled in
(`.brand-btc`); and in the phone-width bottom nav the narrow label wrapped
between the sign and "itMail", leaving a lone sign on one line, so the two are
one `nowrap` unit.

**The standard sign has two strokes through the stem, at the TOP and the BOTTOM,
and that is what is drawn** (the request said "two horizontal lines"; if the
intent was something other than the sign people know as the Bitcoin logo, that is
the thing to say).

**The phone does it too** (*"do the same for BitMail on the phone"*, the same day).
`components/BrandText.tsx` draws the sign **inline inside a `<Text>`**, so a title
that has to wrap still wraps as one run, and takes its size, colour and weight
from the style it is given. It is used where the NAME is shown - the BitMail card
title and its Request button, the wallet's tamper warning and its Copy label, and
the Send screen's "Detected: BitMail" line - and not in prose, and **not in an
`Alert`**, whose title is a string and cannot hold a component. The splitting rule
is `services/brandText.ts` (pure, so `check:bitcoin` runs it) and the wrapper
carries the plain name as its `accessibilityLabel`, because the drawn B has no
letter in it and would be read aloud as "Bitcoin". Inside a word the sign is
`BitcoinSign`'s **`tight`** window (`viewBox` `4.5 0 16 24`), the same four paths
cropped to the strokes: the full square left "B itMail", as it did on the web.

**KNOW WHAT WAS NOT SEEN.** This was typechecked, linted, run through
`check:bitcoin`, and the cropped drawing was rendered in Chromium to confirm
nothing clips - but it was NOT run on a device, and there is no React Native
renderer in this environment. The one thing that can only be judged there is
**baseline**: an inline view in a `<Text>` sits with its bottom on the text
baseline, and the drawing has about 2.4 units of tail below the B's own baseline,
so the sign may stand a touch high beside the letters. If it looks raised, the
fix is a smaller size or a bottom offset in `BrandText`, not a different drawing.

### The sweep line waits for the click, and a built transaction can be discarded (2026-12-07)

Reported as *"text for Sweep to Segwit covers all 3 buttons.. should only appear when user clicks on the button..
if tnx built and ready for broadcast user has no way of clearing it and has to build Tx2"*. **The line under the
pocket row** (*"Moves all Silent Payments coins…"*) **is shown only while a sweep is in force** (`sweeping`), or as
the error text; before the click there is nothing under the row. Editing the amount, the coins or the pocket ends
the sweep and takes the line with it, which is a reading of "only when user clicks": it does not stay after the
sweep has been abandoned. **The Built Transaction card has a Discard button** (`discardBuilt`): it drops the built
transaction and keeps what was typed and picked, so the form can be edited and built again. Before it, the only
ways out were changing an input (the watcher clears the build) or opening a second tab. **Know what that costs:**
nothing on screen says before the click what Sweep to SegWit does; the hover/line explaining it is gone until
pressed. Driven in Chromium for the line (absent, present after click, gone after a hand edit); Discard is
source-pinned by `check:send` and **not clicked in a browser**, since a build needs signing.

### A wrong passphrase on restore is refused from the device first (2026-12-07)

Reported as *"when restoring from backup and invalid passphrase is entered it takes a long time just to say invalid
passphrase.. needs to be faster and immediately throw error"*. **The wait is the file's key derivation (scrypt,
N=2^15), and it is the same for a right passphrase and a wrong one**, because running it is how a file says
"wrong". A faster failure from the file alone would be a cheap check value in the header, which lets an attacker
skip the derivation and guess at hash speed against a file that can hold a seed phrase; **not built, and not to be
built without that being the decision**. Chosen instead (*"do option 1"*): `passphraseDisagreesWithDevice`
(`services/walletBackup.ts`) derives from every seed phrase this device stores with the typed passphrase and
compares with that wallet's address, and the restore on both clients says **"Incorrect passphrase."** at once when
at least one stored phrase was tried and none matched, before the file is touched. Only for a file sealed with the
wallet passphrase (`asksFor === 'wallet passphrase'`); a file sealed with a seed phrase or an old password is
never judged this way. **Know what it costs, two things.** It helps only where the device already holds the
phrase (restoring onto a working wallet; **not a new phone, the main restore case**, which still waits for the
derivation and is the only lever left being the work factor, N=2^14 if measured on a phone allows). And a true
answer **assumes the file belongs to this device's wallet**: a backup of a *different* wallet, sealed with its own
passphrase, opened on a device holding another wallet's phrase, is refused with the passphrase that is right for
the file. No bypass was built. The phone's Recover Keys sheet is not covered (it is shown while keys are missing,
when the phrase is normally missing too). `check:backup` runs the helper (refuse, accept, no phrase, broken phrase,
no address) and pins that both screens ask before decrypting and only for that scheme. **Not timed on a device.**

## The web will not save a backup without a stored seed phrase (2026-12-07)

Reported as *"if user doesn't have seed phrase in web app and tries to backup he is allowed to but there is no way
to verify seed phrase.. there is an error: saved, but username has no seed phrase... that is wrong.. if user has
recovered keys with seed phrase and passphrase they should be stored.. if not he shouldn't be allowed to save only
restore"*. **This reverses the keys-only web file** ("the case it must not refuse is a browser holding no phrases",
under "The backup IS a wallet backup"): `BackupModal.vue`'s save now refuses, before anything is written, when
`collectWalletKeys` reports a wallet with reason `none`, saying **"Seed phrase is not stored. Add it under ⚙ → Seed
phrase, then save the backup."** and the *"Saved, but … has no seed phrase"* ending is gone. Restore is untouched.
**The second half of the report was already true**: Recover Keys derives, checks against the wallet's own address
and calls `auth.saveSeed`, so a wallet recovered with phrase and passphrase has its phrase stored. The refusal
reaches only a wallet whose phrase was never typed in here (made in the browser before it kept phrases, or restored
from a keys-only file), and its way out is the *Seed phrase* entry under the card's menu, which checks the words
against the wallet. **Know what that costs:** such a wallet can no longer be backed up from the browser at all until
its words are entered, and that is the user's choice. `collectWalletKeys` still reports `none` and `passphrase`
apart; `check:backup` pins the refusal and its order. **Not driven in Chromium**, source and service level only.

## It is a native SegWit address, and calling it "Plain" said nothing

Renamed on 2026-10-05, in both clients. "Plain" named it by what it is *not*,
which is no help to somebody trying to reach those coins in another wallet.
It is a standard **BIP-84** chain — P2WPKH, `bc1q…`, at
`m/84'/coin'/0'` (`services/derivationPaths.ts`) — so the title, the Receive
segment and every user-facing string say **SegWit**. The code keeps its
`plain` names: it is the same chain whatever the label reads.

**BIP-84, not BIP-85**, and the difference matters to someone recovering
funds. BIP-85 derives child *seeds* from a master one; these addresses hang off
the wallet's own seed on the standard path, so any wallet that takes a recovery
phrase reaches them. Somebody hunting for a BIP-85 option would not find their
coins. `check:plain` bans the string.

The card's copy is the **instruction without the reasoning**: "Use each address
once." It used to carry "so nothing links them", which puts an explanation of
privacy in front of the thing that has to land.

**Two buttons, not three.** Copy and New address; Refresh came off, because
three of them at phone width is a row of cramped stubs. The chain is re-walked
on mount, after a send, and when the foreground watcher finds the totals
changed — `usePlainWatch` publishes through `plainStatus.observe`, and the card
re-walks off `observedAt`. That counter is **separate from `refreshTick`** in
both directions, and both halves are load-bearing: the watcher's own effect
depends on `refreshTick`, so bumping that from inside it would poll forever;
and the card publishes its own walk through `set`, which must not bump
`observedAt` or the card would read its own result as news and walk again.

The button was raised as a way to poke the server, and that was right — but
**removing a button is not a server-side limit**. `GET /api/v1/plain/{id}`
opens a chain-index connection per call and had no cap of any kind, so
`check_plain_preview_allowed` now holds it to 30 a minute per user, checked
**after** ownership so a stranger's refused request cannot spend the owner's
allowance. Ordinary use is four calls.

The web dropped its Refresh button too, once `PlainAddressPanel.vue` got a
watcher of its own — the same five minutes, since it had only `onMounted` and
removing the button before that would have left no way to re-check. Its three
guards are each a bug if they go. It must not poll **under an open send
modal**, because `PlainSendModal` takes `chain` as a prop and builds a
transaction from the coins in it. Not a **hidden tab**, which is waste against
a limited endpoint and throttled by the browser anyway, so the interval it
claims is not the one it gets. And not **on top of a walk already running**,
which spends two of the thirty and can land out of order. The
visibility catch-up sits behind the same five-minute floor, recorded in
`refresh()` so every walk counts: without it, alt-tabbing is a Refresh button
with no label on it.

## Two pockets, one balance — and what that does NOT make them

Reported 2026-10-06: spending the SegWit chain lived on the **Receive** tab,
inside the card that hands out the address. Going to Receive in order to send.
So the paying half moved to Send, under a chain picker beside the Silent
Payments form (`components/SegwitSendPanel.tsx`), and the card keeps the half
it is named for. The picker only appears when there is something on the SegWit
side — a second option that is always empty is a question nobody needs asked.

**One form, and the coin rows are the only branch.** This was two panels for a
day — on the reasoning that a form doing both would branch at every field —
and that was wrong: it meant two of every control. The recipient, the amount
and its slider, the fee tiers, the summary, Review and the review step itself
are the same controls whichever side pays. What differs is the coin list (an
SP coin is an outpoint, a SegWit holding is an address that spends every
payment under it at once), the builder, and the broadcast.

Three things the shared form has to count in **inputs, not rows**: the fee,
the coin-merging warning, and the review's coin count. One SegWit address
holding three payments links three coins on chain exactly as three SP coins
do, and counting rows would skip the warning for the case that most needs it.
`selectedInputCount` is that number on both clients. Selection keys are
prefixed (`sw:<index>`) so a leftover from one side could never be handed to
the other's builder, and flipping clears the selection and the amount anyway.

**The balance is the sum.** "How much have I got" has one answer, and the
SegWit coins used to sit below the balance in a banner reading "held
separately from this balance" — true about how they *spend* and useless as an
answer to what you own. The banner now carries only **arriving** coins, which
are in no total and whose card is on another tab.

**The split was taken off the headline on 2026-10-23**, on the user's
instruction: it had been named directly under the balance on both clients —
`WalletsView.vue`'s card badge and `WalletScreen.tsx`'s headline — and both
lines went.

Know what that cost, because the reason it was there never stopped being true:
the two pockets cannot go into one transaction. A Silent Payments send draws on
SP coins and a SegWit send on the BIP-84 chain, so the headline total can
promise an amount the Send screen then refuses. What keeps that survivable is
that the Send screen's chain picker only appears when there IS something on the
SegWit side, and flipping it re-derives the spendable figure — so the refusal
arrives with the two balances visible rather than as a bare error. If this ever
gets reported as "it says I have X and won't send X", that is this trade, not a
bug.

**The web brought it back as tabs on 2026-10-29**, asked and confirmed first,
because the SegWit side had a second problem the removal made worse: its panel
was the LAST thing on the wallet card, under the labelled addresses and the
Receive explainer, so the pocket nobody mentions was also the hardest thing on
the page to find. `WalletsView.vue` now has a two-tab control per card —
Silent Payments and SegWit, each showing its own figure — with the header badge
still the sum.

That answers the 2026-10-23 objection by shape rather than by omission: the
card still LEADS with one total, and the split is a figure you choose to look
at rather than a second number under the headline. The honest cost is that the
two clients now disagree: `WalletScreen.tsx` is untouched and still shows the
sum alone, which is the usual rule ("a rule enforced in one client usually
belongs in the other too") deliberately not followed, pending whether the tabs
stay.

**Those panels are `v-show`, and that is load-bearing.** `PlainAddressPanel`
is what reports the SegWit balance up to the card, and the header badge adds it
in. A `v-if` would unmount it whenever the SP tab was selected, the emit would
stop, and the headline total would silently fall back to the SP side alone —
no error, no blank space, just a wrong number on the page that exists to say
what you own.

**The Coins list is titled "Silent Payments coins" on both clients** (2026-11-22:
*"maybe we should make it clearer on the Coins page that those are SP coins?"*).
The SegWit section hides when that side holds nothing, which left the list as the
whole page with no heading, and the stats above it are the list's too. Reported
with one SegWit coin mid-send: one SP coin and a Pending figure for it, and the
SegWit send nowhere. Nothing was wrong - the server never holds SegWit coins, so a
SegWit send leaves no `unconfirmed_spent` row, and it shows in Activity (the client
registers it as pending). The heading is what makes that readable; the Pending stat
still does not include a SegWit send in progress, which is a gap and not a decision.
`check:plain` pins the heading and that it does not depend on a SegWit holding.

**A SegWit send in progress is visible only on the device that made it** (2026-11-22,
asked as *"the same account I have logged on in mobile shows no Segwit send in
progress.. that is as per design?"* - yes, and left that way on the user's
instruction). The only record of one is what the sending client writes at
broadcast: `thrilla_pending_sends_v1` in the browser's `localStorage`, the
phone's own store. The server never receives a SegWit transaction, so there is
nothing for another device to read. A second device sees the balance change from
its chain walk and nothing that says why. Silent Payments sends do not have this
gap, because the server records them. Not built, and what building it would take:
asking Fulcrum for the mempool and history of each walked address to find a coin
spent by an unconfirmed transaction - real work, and more queries on a walk the
server already holds to 30 a minute (`check_plain_preview_allowed`). Revisit only
if somebody sends SegWit from one device and watches it from another.

Coins keeps the breakdown on both clients: `CoinsScreen.tsx`'s stats row and
its **SegWit addresses** section, `UtxosView.vue`'s equivalent.

**The wallet card's secondary actions live behind ⚙ Settings** (2026-10-29,
web only). Seven buttons wrapped onto three lines, which left Receive and Send
— the two anyone opened the page for — no more prominent than Delete. Edit,
Background and Delete moved into a per-wallet menu; `Receive`, `Send`,
`Refresh` and the ⚙ stayed in the row.

**Recover Keys deliberately did NOT move.** It renders only when the keys are
missing, and the badge in the header tells you to click it by name. A recovery
affordance behind a menu is one nobody finds at the moment they need it, and
burying it would also make that badge's own wording wrong.

The menu closes on a click anywhere outside through a fixed backdrop element
rather than a document listener — nothing to add on mount and remove on
unmount, so it cannot outlive the card. Every item goes through `fromMenu()`,
which closes before acting: an item that opens a modal and leaves the menu
hanging over it is the failure that pattern exists to prevent.

**Labels, not freezing**, and the distinction is the point. Freezing is a
defence against coins you did not ask for: a dust attack arrives unannounced
and refusing to spend it is the answer. A SegWit address is one you handed
somebody on purpose, so there is nothing to defend against — what is hard is
remembering *which* somebody, six payments later.

`services/segwitLabels.ts` is **device-only**, for the reason
`services/txLabels.ts` already gives: a server-side map of address to "who I
gave it to" is exactly the deanonymisation risk this wallet exists to avoid,
and worse than a txid because the counterparty holds the address too. The
server is never even told these coins exist. Keyed on the **address string**,
not the derivation index — the index is internal bookkeeping that moves if the
chain is re-walked from a different account; the address is the thing that was
given away. Wiped by the duress PIN with the keys.

Every count and total that includes one side must include the other, on both
clients: the web's Coins page reported **7 coins where the phone reported 8**
for the same wallet, because its stats counted only the Silent Payments side
(2026-10-06).

**Spendable means unfrozen**, and the label says so on both. A frozen coin is
unspent and confirmed and still not money you can send — the send path
excludes it, so a figure that counted it promised an amount the form would
then refuse. The web said "Confirmed Balance" and counted everything; the
phone's own two stats disagreed with *each other*, the sats excluding frozen
and the coin count not. Both now exclude it, both are labelled **Spendable**,
and both print what is held back beside the total rather than folding it in —
frozen coins vanishing from every figure on the page is how somebody concludes
their money is gone.

Which made the web's **missing frozen filter** a real gap rather than a
cosmetic one: once the stats stopped counting those coins, nothing on the page
led to them at all. `'frozen'` is a FLAG on an unspent coin, not a
`utxo_state`, so it needs its own clause — filtering on the state would match
nothing and read as "you have none" rather than "that is not how this is
stored". Both clients offer it now.

A SegWit row shows **no derivation index**. It read `#6` beside the address and
meant nothing to anybody: internal bookkeeping, and bookkeeping that *moves* —
re-walking the chain from a different account renumbers it, which is the same
reason the labels are keyed on the address. The address identifies the row.

Still shared between the clients and still arguably wrong: neither excludes a
coin a live Tango holds (`tango_reserved`) from these stats, though the send
path does. They agree with each other, so it has not bitten; it would overstate
by the size of a round in flight.

**Both clients**, which is the rule for anything like this. The web's
`SegwitSendPanel.vue` sits on `SendView.vue` under the same picker,
`PlainAddressPanel.vue` lost its send modal, `WalletsView.vue` adds the two
balances in the card badge, and `UtxosView.vue` grew the label section.
`stores/segwitlabels.js` is the localStorage half, beside `txlabels.js`. Two
differences worth knowing: the web's picker is gated on the wallet *having* a
SegWit chain rather than on its balance, because gating on the balance would
need a walk before the panel that does the walking has mounted; and the wallet
card takes the total from the panel's `balance` emit rather than walking again,
since the preview endpoint is capped at thirty a minute.

The in-app banner for an arriving payment used to say "a payment to your plain
address… Open Receive to view it", which named an internal distinction nobody
asked about and pointed at a tab that no longer holds these coins. It says what
happened and stops. The arriving-coins banner on Wallet lost its **View**
button for the same reason: the payment is a pending row in Recent
transactions directly below it, and a button that navigates away from the
answer is worse than no button.

**A SegWit send has to be registered as pending by the client**, because
nothing else will. The server never lists these — it does not hold the coins —
so `pendingSends` grew a `'segwit'` kind beside `'plain'`, exempt from the
server-list eviction for the same reason: a list that can never contain it is
not evidence it confirmed. Without it the money left the balance with no row
to say where it went until the next chain walk (reported 2026-10-06).

Freeze for SegWit coins was built and then removed the same day, before it
shipped. The decision not to store these coins server-side was taken
deliberately (2026-10-06) and is why there is nowhere to put a freeze flag:
`silnt.utxos` holds the SP wallet's coins and `helpers/plain.py::scan_addresses`
reads SegWit ones live from Fulcrum, keeping nothing.

## A wallet id comes from its address (corrected 2026-12-09)

**This section used to be titled "A wallet id does not survive a reinstall" and
said `wallet_id = urlsafe_short_hash()` at create time. That is not what the
code does.** siLNt `api_wallet_create` sets the id to
`"sp" + sha256(f"{network}:{sp_address}")[:20]` (`tests/test_route_authorization.py`
spells the same rule out): **the same seed, on the same network, always gives the
same id.** The `urlsafe_short_hash()` call a few lines above is overwritten by
that line, which is the likely source of the old claim (an inference; the note
never said how it was read). What follows from the real rule:

- **Removing a wallet and re-importing the seed gets the same id back**, so
  anything keyed on the id lines up with it again. That includes the phone's
  keychain, which is keyed by wallet id and not by account, and which neither a
  sign-out nor an account closed elsewhere clears. Seen 2026-12-09: an account was
  closed on the web, a new account made with the same seed, and the phone found
  the old keys and showed no Recover Keys. No key came from the server. That
  behaviour was **left as it is, on the user's word**.
- **The id is the table's primary key and contains no user**, so on one server an
  address can belong to one account at a time; a second account importing an
  address the first still holds would fail on the duplicate id (read from the
  schema, **not run**). The 2026-11-25 Tango note about *the same seed imported
  into several accounts* reads as though that were possible, and is not corrected
  here.
- **Not known:** when the derivation arrived. siLNt's history starts on 2026-10-03
  with it already in place, so whether wallets created earlier kept a random id is
  unestablished, and the incident below is *consistent with* such a wallet but not
  proven to be one.

What the rest of this section recorded stays true as a record of the mechanisms,
none of which depended on the id being random: per-wallet data is keyed on the
wallet, a `tango_rounds` row is shared by two wallets, and `purge_tango_side`
redacts one side.

Both halves of one bug, reported 2026-10-05 after a mainnet wallet was removed
and re-added. `list_tango_rounds_for_user` and `_tango_role` were keyed on the
user and kept working, so the round was on the Tango screen and a plain send in
the transaction list, which is where `get_tango_txids_for_wallet` was keyed on
the wallet. Round `7e180d9e…` read **"Sent -384"** — both sides of a mix put in
and take back the same amount, so the net is the fee share. That is what a mix
looks like once nothing names it.

The other half: a `tango_rounds` row is **one record shared by two wallets**,
and `delete_silnt_wallet` deleted it outright, so removing a wallet took the
**partner's** Tango history with it. `purge_tango_side` redacts one side
instead, and only two columns — `a_inputs`, which maps the transaction's inputs
to this wallet's coins and is the one thing on the row not already public, and
`a_wallet_id`, emptied so the labelling sweeper stops chasing coins in a wallet
that no longer exists. A round that never reached the chain is still deleted:
nobody's money moved, and leaving it would hold the partner's coins reserved
against a wallet that is gone. Only an **account** deletion takes the user id
and username, and only once both sides are gone does the row go.

Nothing recovers the rows already deleted this way. Going forward, both sides
keep the round.

## The resume point

`wallets.last_scan_height` is one claim: **every block up to here has been
looked at.** Nothing in either app can tell that it is wrong — a wallet whose
resume point is too high reports itself fully scanned while a payment sits in
a block nothing ever read. Two rules keep it honest, and both were broken
until 2026-10-03, when a mainnet balance had to be repaired by editing this
column by hand.

**It starts one BELOW the range.** `last_scanned_height = start - 1`, because
nothing has been looked at yet. It used to start at `start`, which claimed the
first block was scanned before anything had scanned it: a scan that read
nothing — the first block unindexed, or stopped before the first batch — wrote
that block as done and the next scan began above it. Skipped for good.

**It only ever moves forward.** `set_last_scan_height` is a guarded `UPDATE`
(`WHERE last_scan_height IS NULL OR last_scan_height < :height`), in one
statement so two scans finishing at once cannot have the slower one's older
value land last. Scanning an EARLIER range does not make the claim less true,
so a deliberate rescan must not rewind it — the next scan would redo
everything above, which on mainnet is hours.

That second rule is what makes a rescan control safe to offer at all, and the
phone now has one: a lookback chooser on the scan panel inside Receive, live
**even when the wallet is up to date**, because that is exactly when somebody
needs it — a payment that never appeared is in a block the wallet believes it
has already read. Before it, the phone computed its range and never offered
the fields, so "Up to date" disabled the only button and there was no way
back. The web has had editable From/To all along.

It asks in **days (1 / 3 / 5 / 7) or a specific date**, not blocks. It offered
block counts with "about a day" printed beside each, which is the conversion
done in the user's head off a label; somebody whose payment never arrived
knows when it was sent. `services/scanLookback.ts` does the arithmetic and
`check:scan` pins it.

**Two separate limits, and keeping them apart is the whole of it.**

**How far back** a start date may sit is the **oracle's own indexed floor** —
`min_scan_height`, reported with its block time by
`GET /api/v1/blocks/indexed-range`. Not a number of days: an instance that
started indexing last month and one holding all of mainnet are both normal,
and the client cannot guess which. A date below that floor is a 400 from the
scan endpoint, and one just above it reads blocks the oracle cannot answer
for, which comes back as a scan gap rather than as an answer. When the
explorer cannot give the floor's block time, **no calendar is offered at all**
— a floor nobody knows is not a floor to invent.

**How wide** the scan is, from wherever it starts, is `MAX_WINDOW_DAYS` — a
week. A rescan is a search for one payment somebody is waiting on; a month of
blocks is hours against a shared oracle to find something sent on Tuesday, and
the web app's From/To fields are the tool for the other question. The cap is
on the **arithmetic**, not only on what the UI offers. `windowFrom` places a
week from the chosen start and clips at the tip; `rangeFor` anchors a day span
on the tip instead.

The date is a **month grid** (`components/MonthPicker.tsx`), because a start
date may sit years back. It began as a free-text field and somebody typed 2021
— five years of a chain the indexer does not hold. A grid cannot offer a day
that is not there; days outside the range render faint and inert rather than
hidden, or the month before the floor would be blank with nothing saying why.

**A picked date is resolved by the server**, not here:
`GET /api/v1/blocks/height-at?ts=` bisects real block timestamps
(`helpers/blocktime.py`, ~20 probes on mainnet, cached). The client's
arithmetic is tip-anchored and drifts by **months** over years — at nine
minutes a block, five years back overshoots by about five months, and a
seven-day window placed five months early is the wrong window, not a rounding
error. The search answers with the first block **at or after** the timestamp
and then steps back over a slack of blocks, because a window starting before
the chosen day still contains it and one starting after it does not — and
block timestamps are not monotonic, since consensus only constrains
median-time-past. An explorer that cannot answer a probe gives a **503, not an
estimate**. The client sends unix **seconds** off its own local midnight, so
the timezone never leaves the phone.

The one rule on the client arithmetic is that **it must overshoot.** A
rescan's only cost is the blocks it reads, because the resume point never
moves backwards — but a range one block short of the payment reports nothing,
which is what the scan that missed it already did. So blocks are planned at
nine minutes against a target of ten, above every sustained real-world rate,
and every day span covers at least its nominal width.

Three pieces of date arithmetic are pinned because each is quietly wrong the
obvious way. A date is parsed at **local** midnight and round-tripped through
`Date`, since `new Date(2026, 1, 31)` is the 3rd of March — built from parts
it accepts the 31st of February. `shiftMonth` anchors on the **1st** before
stepping, or October + 1 month lands in December. And a month's length comes
from **day 0 of the next month**, which is what stops February being a special
case. Weekday and month names are local arrays, not `Intl`, which Hermes may
not carry — a missing `Intl` throws at render.

A selection whose lookup has not landed **disables the button**, and the held
range is only used for the day it belongs to, so a stale one cannot be scanned
under a day that has since changed.

Separately, a block the scan could not read holds the resume point below it
and is reported as `gap` on the progress record, so neither client claims the
wallet is up to date while there is a hole in it. See
`tests/test_scan_gap_is_reported.py` and `tests/test_resume_point.py`.

### The scan cooldown ran DURING the scan, and the range broke after one

Two reports from one session (2026-11-09), both on the web scan screen.

**"there was no rate limit so I was able to press check for payments
repeatedly. scans took longer than 1 minute so maybe you set timer at the
start, not the end."** Exactly that. `check_scan_allowed` stamps
`_last_scan_time[wallet_id]` at the moment a scan is ALLOWED, so the sixty
seconds ran alongside the scan rather than after it — and a scan longer than a
minute, which on mainnet is most of them, left the window already expired the
instant it finished. The limit was real, correct, and unreachable for the case
it was written for.

`mark_scan_finished` re-stamps it now, so the minute starts when the scan
**ends**. Both stamps are kept deliberately: the START one is what a second
press during a SHORT scan hits, the FINISH one is what the next press after a
long one hits, and `_active_scans` bounds how many run at once while saying
nothing about rate. An explicit stop still clears it
(`reset_wallet_cooldown`) — somebody who stopped a scan to fix the range
retries immediately, and the block budget is the real oracle-load guard there.
`tests/test_scan_cooldown_from_finish.py` drives a fake clock rather than
sleeping, and the reported case fails against the old limiter.

The client mirrors it: `ScanView` armed its cooldown only at the start, so the
same minute expired mid-scan. It re-arms on completion — and **not on a
stop**, which is why that call sits below `wasStopped` rather than at the top
of the branch: arming there would make the client stricter than the server it
mirrors, on the one path somebody takes to fix a range and retry.

**"after scan finished from i.e 330000 to 330050, from height is set to tip
330102 with error message from can't be greater than to."** A consequence of
the resume point only ever moving FORWARD — the rule that makes a deliberate
backward rescan safe. Scan an earlier range, `last_scan_height` stays where it
was, and `onWalletChange` then resumes from there: **above** the custom To the
user set for the scan that has just finished. The screen shows a range error
about something nobody typed.

The To they chose belonged to the scan that is over, so it is **carried up
with the From** rather than left behind, and the next offer is the honest
"resume point → tip". Only when it would otherwise be invalid: a custom To
still ahead of the resume point is untouched. Driven in Chromium against the
real view — without the fix it reproduces as From 330102, To 330050 and the
error; with it, both land on the tip and there is none. `check:scan` pins
both halves source-side, because neither is a syntax error, an undefined
identifier, or visible to any build.

### The catch-up banner scanned the same blocks twice

Reported 2026-11-07, web only. The banner on Wallet said "N blocks behind";
the user pressed **↓ Receive**, which goes to `ScanView` — whose heading is
*"Receive Payments"*, and that is the whole reason the report calls it the
Receive page — scanned there, came back to Wallet, pressed **Scan now** on the
banner still sitting at the top, and it scanned the same range again.

**Both halves were module-level state in a composable.** `loginScanPrompts`
and `_evaluated` live in `composables/useLoginScan.js`, not in the component,
so they outlive the route. Nothing dropped a prompt when the gap was closed
somewhere else, and `_evaluated` then stopped `evaluateLoginScan` from ever
recomputing it — so the banner kept rendering a gap that no longer existed,
over a `fromHeight` captured before the scan that closed it. The only visible
symptom was that the second scan took as long as the first.

Two fixes, and the second is the one that makes it a property of the code:

**A scan started anywhere resets that wallet's evaluation.** `scanWatchWallets`
is the signal every scan already raises — `ScanView`, `App.vue`'s post-send
change scan, and `_startBackgroundScan` all call `notifyScanStarted`. The
watcher resets on ENTRY and on EXIT: entry kills the stale banner as the scan
starts, exit forces a fresh evaluation once it finishes, so a scan that only
partly closed the gap prompts again with the real number rather than going
quiet.

**`acceptLoginScan` never trusts the snapshot.** The watcher only fires for
scans on this client; the gap can also close through the server-side
background scanner, another browser or the phone, with no signal here at all.
So it re-reads `last_scan_height` before scanning anything, takes
`max(live, snapshot)` — `set_last_scan_height` only moves forward, so an
earlier range cannot make the wallet more scanned and is pure cost against a
shared oracle — and says "already up to date" rather than starting a no-op
scan. It also refuses to stack on a running scan, which `evaluateLoginScan`
had always done and the path a user actually presses never did.

Both lookups are best-effort: if the wallet list or the tip cannot be read it
falls back to the snapshot, which is exactly the old behaviour and no worse.

**The phone does not have this bug**, and the difference is worth knowing.
`hooks/useCatchUpScan.ts::accept` reads `wallet.last_scan_height` off the
current prop rather than a value frozen at prompt time, and its `status` is
component state, so it cannot survive a remount the way a module-level ref
does. What it does share is that `evaluated` is not cleared when a scan starts
elsewhere, so it will not re-prompt in the same session — milder, and
arguably the documented intent ("runs at most once per wallet per session").

`check:catchup` EXERCISES the composable rather than reading it, with the
three modules it reaches outside itself stubbed in
`scripts/_loginscan-stubs.mjs`; `stores/scanwatch` is deliberately real, since
the signal it carries is half the fix. Against the unfixed composable it
reports ten failures, including the reported symptom by name. Nothing in the
build, `lint` or `check:vue` could see any of it — stale state in a module
scope is not a syntax error, an undefined identifier, or visibly wrong.

### Matching can run out of process, and the service never gets the last word

Added 2026-11-14, on the user's request to try it on signet. The curve work that
decides which outputs are ours can be done by **whispa-matcher**, a separate
Rust service (its own repo), instead of the in-process Python matchers.
`helpers/rust_matcher.py` is the siLNt side; `scan.py` dispatches through
`_match_jobs`. **Off unless `SILNT_RUST_MATCHER_NETWORKS` names a network**, and
a network not named is untouched — the intended order is signet, then mainnet.

Why it exists is a measurement, not a hunch: the in-process pool is
`max_workers=1`, and widening it made matching about **4x slower** (GIL
contention), so the only way to use more than one core is another process. The
Rust service is ~2x faster per core and scales with `MATCHER_WORKERS`.

Rules, each a bug if it goes:

- **The service is one more source of results, never the only one.** Service
  down, non-200, a response whose heights do not line up with the request, an
  error on one block, a label index nobody asked about: **that block is matched
  in Python.** The failure to keep out is "I could not tell" becoming "nothing
  here" — a block reported empty is a payment that stays invisible *and* a
  resume point that moves past it. `test_rust_matcher.py` breaks each of these
  on purpose and the matching test fails.
- **`shadow` is the default and the way to earn trust.** Python's answer is what
  the scan stores; the service is asked the same question and compared, and a
  difference is an `ERROR` log line (`RUST MATCHER MISMATCH`) plus a counter in
  the `Scan timing` line. Nothing the service says can change a balance in
  shadow mode. `active` is a deliberate second step, after a clean signet run.
- **A whole range batch is one request.** That is what gives it parallelism;
  `match_range_batch` collects its blocks into one `_match_jobs` call for
  that reason. In-process the same call runs them one after another, exactly as
  before.
- **The scan secret goes in every request.** It is the scan key (detects, cannot
  spend) that background scanning already holds, but it is still on a wire, so a
  plain-http URL to a host that is not loopback or private is refused unless
  `SILNT_RUST_MATCHER_ALLOW_REMOTE_HTTP` says otherwise. Nothing logs a body,
  the token or the secret, and a test captures the log to check.
- **Settings are read through `silnt_env` and re-read every 30 seconds**, unlike
  the other `SILNT_SCAN_*` settings (read once at import), so the flag can be
  flipped without a restart. That is on purpose: it is what makes it practical
  to try, and to switch off in a hurry.

**`Scan rust:` is the line that says where a matcher call's time goes** (2026-11-23, after a
mainnet log showed the call at 71% of a 1,436-block catch-up and the ordinary scan
phases could not tell curve work from wire). One log line beside `Scan timing` and
`Scan phases`, written only when a request was made: `build` (Python assembling each
block's wire dicts) | `encode` (the JSON body) | `round-trip` (upload, service, download;
with what the service says it spent, from the `elapsed_ms` in its response, **"n/a" when
it sends none - never 0.0s**, and the MB each way) | `parse` | `convert`. Build and
convert are sequential wall time; encode, round trip and parse are **summed across the
chunks in flight**, so they can exceed the call's wall clock. **Read it as a ratio:** if
the service's own figure is most of the round trip, the curve work is the cost and the lever
is `MATCHER_WORKERS`; if build, encode, parse and the bytes are, the cost is Python handing
the service a million outputs and the answer is to have the service fetch ranges from
BlindBit itself. Whether `elapsed_ms` covers the whole request or only the matching is
the other repo's to say and was not checked. Timing changes nothing sent or answered (a test
holds the body byte-identical), and is kept when the call fails.

**`0 MISMATCHED` means nothing in `active` mode.** Mismatches are counted only when Python
also matches (shadow). A mainnet log of `0.0s matching` lines is active, so its zero is
vacuous; correctness there rests on the shadow run on signet and `tests/fixtures/parity.json`.

**`MATCHER_WORKERS` is what makes the service faster, and it was unset until 2026-11-23.**
Measured on one range (1,401 mainnet blocks, 147,844 tweaks, 305,173 outputs, a 16-core
box): **1 worker** 61.2s wall, match 58.6s, fetch-wait 0.5s (`Scan rust:` round-trip 54.5s
of which the service said 53.9s, so the cost is curve work and not the wire; build, encode
and parse were under 2s together). **8 workers** 36s wall, match 20s, fetch-wait 13s. That
is 2.9x on matching, not 8x: the client sends **one 24-block request at a time**, so
parallelism is only what the service finds inside one request, and a request waits for its
largest block. Do not compare scans of different ranges - per-tweak cost moves with outputs
per tweak (an earlier range read 0.108 ms/tweak, this one 0.39 ms at one worker).

**Once matching got fast, the fetch became the wall**: ~0.58s a batch against ~0.35s to
match, so one batch of lookahead hid only part of it. The scan now keeps
`SILNT_SCAN_PREFETCH_DEPTH` batches (default 3, 1 to 8; 1 is the old behaviour) downloading
ahead. It is N times the concurrent oracle requests, so lower it if BlindBit starts timing
out. `tests/test_scan_prefetch_window.py` pins it source-side.

The Rust side is held to the Python by `tests/fixtures/parity.json`, generated
from the real `helpers/scan.py`. **If matching in `scan.py` changes, regenerate
it** (`scripts/gen_fixtures.py` in whispa-matcher) or the two will drift and the
only thing that notices is shadow mode.

`lint` is two rules, not a style pass: `react-hooks/exhaustive-deps` and
`rules-of-hooks`. It had no config at all until 2026-09-24 and so had never
run — which is how a `useCallback` that read `network` without listing it
shipped. The closure kept the `useState` default for the life of the screen,
the mainnet app asked the server about signet, and the network check passed
for the exact case it was written to refuse. Typechecking cannot see it and
review kept missing it, twice.

The whole tree passes it, so a finding is yours. Prefer narrowing the value
over suppressing the rule — an effect that wants `wallet.id` should depend on
an `id` binding, not on `wallet` — and add rules only when you are willing to
fix what they find.

None of these touch the Android native code. `android/app/src/main/java/…/updater`
is only compiled by a real Gradle build, so a change there needs one:

```bash
npm run apk:signet          # or apk:signet:lowmem
```

`check:signing` holds `src/services/spSign.ts`, `src/services/plainSign.ts`,
`src/services/spPayjoin.ts` and `src/services/chains.ts` to vectors generated
from the backend's own code. Both apps now build and sign every send on the
device, so a change to a fee formula, an output ordering or a derivation —
**on either side** — needs the vectors regenerated:

```bash
cd ../siLNt
python3 helpers/_client_signing_fixtures.py > fixtures/client-signing.json
python3 helpers/_plain_signing_fixtures.py  > fixtures/plain-signing.json
python3 helpers/_payjoin_sp_fixtures.py     > fixtures/payjoin-sp.json
python3 helpers/_chain_guard_fixtures.py    > fixtures/chain-guard.json
python3 helpers/_tango_change_fixtures.py  > fixtures/tango-change-payout.json
```

The last one is the routed Tango change output, and it is the one check with
no fallback behind it. A round's change may pay the **instance's** SP address,
and a client cannot re-derive that script: a BIP-352 output is
`B_spend + t_k·G`, and `t_k` needs the payee's scan key or the inputs' private
keys — `payjoin_sp.py::payment_script` says exactly this about its own output
("the payer cannot compute it and cannot check it"). Since a taproot key-path
signature commits to every output, a client that cannot tell a legitimate
change script from the coordinator's own signs the coin away. So the round
reveals `t_k` and each client checks `script == OP_1 <x(B_spend + t_k·G)>`,
which proves the output is spendable only by the instance. `verifyPayoutOutput`
in `services/spSign.ts` is the mirror of
`helpers/tangochange.py::verify_payout_output`, and the fixture's negatives —
a crossed tweak, a foreign script — matter as much as its positives: a
verifier that ignored the tweak would pass every real case and be worthless.

Whether a side routes at all is checked against **this device's own record**
(`myPayoutIntended`), never the server's flag. A coordinator that turned
routing on would otherwise take a change coin the user never offered.

**Routing is per side.** One party giving a Lightning address has no bearing
on the other: the partner who gave none keeps their change on chain, in their
own wallet, exactly as every round did before the setting existed. The server
snapshots each side's flag from that side's own setting at the moment it joins
— A's at propose, B's at accept — and `enqueue_tango_payouts` creates a payout
row only for a side whose flag is set. A round-wide flag would route both
change outputs to the instance and owe nothing to the side that never asked,
which is the expensive direction; six tests in
`tests/test_tango_change_output.py` pin it.

The clients were not wired to any of this until 2026-10-01, and the gap was
worse than a missing feature. `checkBeforeSigning` had the whole verification
and **no caller passed it anything**: both clients derived their own change
script unconditionally and sent it, so a user who had saved a Lightning
address could not accept or sign a round at all — the server refuses a script
for an output only it can derive. Saving an address broke Tango for that
account, silently, with a 400 at accept. Now each client reads
`payoutIntended(setting)` (`services/lnAddress.ts`, mirroring
`_tango_routes_change`) at the moment it joins, writes the answer into
`tangoCommit`/`tangocommit.js` beside the coin list, withholds `change_spk`
when routing, and reads the intent back from its own record to sign.

Two consequences worth knowing. A **missing record is not "no"**: a routed
round joined on another device cannot be signed here, because the only
evidence the user asked for it would be the server's own flag — the round
expires and the coins come back, which is recoverable, unlike signing one
away. And the intent read and the server's snapshot are **two separate
calls**, so a setting that changes in between (or liquidity dipping below the
floor) produces a disagreement; that is caught before signing and tells the
user to cancel, rather than being resolved in either side's favour.

The last one is the address-to-chain rule, and it is pinned down to the
sentence rather than the verdict. `helpers/chains.py` is the authority;
`services/chains.ts` exists only so a cross-chain recipient is refused while
it is being typed. Two apps that agree to refuse and disagree about why is
still a drift.

The PayJoin one carries the most weight of the three. An ordinary send that
derives wrongly makes an output the recipient cannot find — one party's bug. A
PayJoin has two parties deriving different outputs of the *same* transaction
from the *same* frozen input set, each signing over both: if the client's
`A_sum` or `input_hash` differs from the server's by a byte, both outputs
belong to nobody, both signatures still verify, and the network accepts it.
Nothing anywhere reports an error. That is why `A_sum` is compared compressed,
parity byte included.
