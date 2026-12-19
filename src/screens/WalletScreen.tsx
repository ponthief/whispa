import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  Image,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';
import Config from 'react-native-config';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuthStore } from '@stores/authStore';
import { useWalletStore } from '@stores/walletStore';
import { useBitmailAlert } from '@stores/bitmailAlert';
import * as api from '@services/api';
import { hasWalletKeys } from '@services/secureKeys';
import { mixFeeNote, mixRowLabel } from '@services/tangoTurns';
import { colors, type } from '@/theme';
import CoinsScreen from './CoinsScreen';
import CreateWalletModal from '../components/CreateWalletModal';
import RecoverKeysModal from '../components/RecoverKeysModal';
import TransactionList, { TxItem } from '../components/TransactionList';
import TxDetailModal from '../components/TxDetailModal';
import BitcoinSign from '../components/BitcoinSign';
import QRCode from '../components/QRCode';
import { usePendingSends } from '@stores/pendingSends';
import { usePlainStatus } from '@stores/plainStatus';
import { usePlainHistory } from '@stores/plainHistoryStore';
import { useScanProgress } from '@stores/scanProgress';
import { flushLabelQueue } from '@services/pendingLabelsStore';
import ScanProgressBar from '../components/ScanProgressBar';
import { useSeedBackup } from '@stores/seedBackup';
import { useTxLabelStore } from '@stores/txLabelStore';
import { useTxMemoStore } from '@stores/txMemoStore';
import { MASK, useBalancePrivacy } from '@stores/balancePrivacy';
import { useCatchUpScan } from '../hooks/useCatchUpScan';
import BrandText from '../components/BrandText';

// Falls back to the brand rather than to an empty header: Config is empty in a
// plain `react-native start` session with no env file selected.
const APP_NAME = Config.APP_NAME || 'WhiSPa';

function normalizeTime(t?: number | string | null): number | null {
  if (t == null) return null;
  if (typeof t === 'number') return t; // unix seconds
  const parsed = Date.parse(t); // ISO string
  return Number.isNaN(parsed) ? null : Math.floor(parsed / 1000);
}

function spTxToItem(t: api.SpTransaction, labelMap: Record<string, string>): TxItem {
  // A MIX IS NOT A PAYMENT. Both sides put in and take back the same amount,
  // so the net is only the fee share: a 13,000 sat round showed as "−427",
  // which is arithmetically exact and tells the owner nothing — one of them
  // read it as the transaction's vbyte size, which at 2 sat/vB split two ways
  // is exactly what it equals.
  //
  // So a mix shows what was MIXED, and the fee it cost goes on the line below.
  // The net is still the truth and is still in the CSV and the detail view;
  // it is just not the headline, because it is the one number about a Tango
  // that nobody is looking for.
  const mix = t.kind === 'tango' ? t.tango : null;
  return {
    id: t.txid,
    direction: mix ? 'mix' : t.amount_sats < 0 ? 'out' : 'in',
    amountSats: mix ? mix.denom_sats : Math.abs(t.amount_sats),
    // Short on purpose. This is one line of a narrow row beside an amount, and
    // the round's own coin labels no longer arrive here to compete with it —
    // the server drops them now that the row itself says "Tango".
    //
    // Otherwise: server label first (it is the shared one), then the
    // device-only label, then the generic fallback. A pending send has no
    // server label to have — its change output does not exist yet.
    label: mix
      ? mixRowLabel(mix)
      : t.labels?.[0] ||
        labelMap[t.txid] ||
        (t.kind === 'send' ? 'Sent' : 'Received'),
    note: mix ? mixFeeNote(mix) || undefined : undefined,
    timestamp: t.timestamp || null,
    // TRUST `confirmed`, AND NOTHING ELSE. This used to read
    // `t.kind !== 'receive' && t.confirmed === false`, on the reasoning that a
    // receive is only recorded once it is in a block. That is true of every
    // receive a SCAN finds, and the backend has one that no scan finds:
    // helpers/transactions.py appends `pending_in` rows — kind "receive",
    // confirmed False — for a payment seen in the mempool, and its own comment
    // calls it "the one receive that CAN be unconfirmed".
    //
    // A plain-address payment into this wallet is exactly that row, so the one
    // case the backend takes care to report as pending was the one case this
    // line threw away: a transaction still being mined, shown as done. The web
    // never had the clause (views/TransactionsView.vue keys on `confirmed`
    // alone), so the two clients disagreed about the same payment.
    //
    // `=== false` and not falsy: `confirmed` is null on a row that cannot say,
    // and unknown is not the same as pending.
    pending: t.confirmed === false,
  };
}

// Group thousands without relying on Intl (Hermes ships without full Intl).
function groupThousands(n: number): string {
  return Math.floor(n)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}


export default function WalletScreen() {
  const inkey = useAuthStore((s) => s.inkey);
  const setBalance = useWalletStore((s) => s.setBalance);
  const tamper = useBitmailAlert((s) => s.tamper);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [rate, setRate] = useState<number | null>(null);
  const [showCreate, setShowCreate] = useState(false);

  // A seed phrase still awaiting backup — the app lock unmounted the modal
  // while it was on screen. Reopen it: the phrase is shown once and stored
  // nowhere, so the alternative is losing the only copy (see stores/seedBackup).
  const seedPending = useSeedBackup((s) => !!s.mnemonic);
  useEffect(() => {
    if (seedPending) setShowCreate(true);
  }, [seedPending]);
  const [showRecover, setShowRecover] = useState(false);
  const [showCoins, setShowCoins] = useState(false);
  const [detailTxid, setDetailTxid] = useState<string | null>(null);
  const [keysMissing, setKeysMissing] = useState(false);

  const [spWallet, setSpWallet] = useState<api.SilntWallet | null>(null);
  const [spError, setSpError] = useState<string | null>(null);
  // No wallet exists on this network (distinct from a request failure).
  const [spMissing, setSpMissing] = useState(false);


  // Server rows, kept raw: the display rows are derived from these plus the
  // device-only labels, so editing a label re-renders the list without a
  // refetch and without remounting it.
  const [spRawTxs, setSpRawTxs] = useState<api.SpTransaction[]>([]);
  const txLabelMap = useTxLabelStore((s) => s.labels);
  // What the sender typed on Send, kept on this device.
  const txMemoMap = useTxMemoStore((s) => s.memos);
  const pendingLocal = usePendingSends((s) => s.sends);
  // The device's own record of what left the SegWit chain (never sent to the
  // server). The detail sheet needs it for the same reason the web's does:
  // `get_wallet_transaction_detail` picks recipients by excluding this wallet's
  // SP coins, and a SegWit spend has none — so its own change address comes
  // back listed as somebody it paid, and nothing says where the payment went.
  const plainHistory = usePlainHistory((s) => s.byWallet);
  // Coins sitting on the plain bech32 chain, found by the background watcher
  // (hooks/usePlainWatch). They are NOT part of the balance above and are not
  // meant to be — they are spent from their own card on the Receive tab, which
  // is collapsed and easy to miss, so say so here where people actually look.
  const plainWalletId = usePlainStatus((s) => s.walletId);
  const plainSats = usePlainStatus((s) => s.spendableSats);
  const plainArriving = usePlainStatus((s) => s.unconfirmedSats);
  const plainSpendPending = usePlainStatus((s) => !!s.pendingSpend);
  // Hidden while a payment from there is in flight: the chain index lags a
  // mempool spend, so the figure it reports is coins already on their way.
  const plainOwn = !!spWallet && plainWalletId === spWallet.id && !plainSpendPending;
  const plainSpendable = plainOwn ? plainSats : 0;
  // Nothing else says a payment is on its way to the plain chain while it is
  // unconfirmed — the card is on another tab and collapsed.
  const plainIncoming = plainOwn ? plainArriving : 0;
  // The id, not the wallet: an effect or memo that wants `wallet.id` depends on
  // an id binding, so a refetch of the same wallet does not re-run it.
  const spWalletId = spWallet?.id;
  const spTxs = useMemo(() => {
    const rows = spRawTxs.map((t) => spTxToItem(t, txLabelMap));
    const known = new Set(spRawTxs.map((t) => t.txid));
    // TWO SOURCES, AND THE DIFFERENCE IS HOW LONG THEY LIVE. `pendingLocal` is
    // a watch list: an entry is dropped the moment the send confirms.
    // `plainHistory` is the permanent device-side record of what left the
    // SegWit chain.
    //
    // Built from the watch list alone, a SegWit send VANISHED FROM ACTIVITY the
    // moment it was mined (reported 2026-10-07) — out of the watch list, and
    // never in the server's, because the server does not hold those coins.
    // Confirming is where a payment becomes permanent history, and it was where
    // this lost it. The rows come off the permanent record now; the watch list
    // only decides which of them still say "pending".
    //
    // A server row always wins on the same txid: a SegWit payment into this
    // wallet's own SP address does get one eventually, once it confirms AND its
    // output is scanned in, and that row is the better one.
    const watching = new Set(
      pendingLocal.filter((x) => x.walletId === spWalletId).map((x) => x.txid),
    );
    const seen = new Set<string>();
    const local: TxItem[] = [];
    for (const r of spWalletId ? plainHistory[spWalletId] || [] : []) {
      if (known.has(r.txid) || seen.has(r.txid)) continue;
      seen.add(r.txid);
      local.push({
        id: r.txid,
        direction: r.toSelf ? 'in' : 'out',
        amountSats: r.amount || 0,
        label: txLabelMap[r.txid] || (r.toSelf ? 'From SegWit address' : 'Sent'),
        timestamp: Math.floor(r.at / 1000),
        pending: watching.has(r.txid),
      });
    }
    // An ordinary Silent Payments send is in the watch list and nowhere else —
    // the server lists it within moments, so this is only a stopgap. A SegWit
    // one broadcast from another device is here for the same reason, without a
    // destination to show.
    for (const x of pendingLocal) {
      if (x.walletId !== spWalletId) continue;
      if (known.has(x.txid) || seen.has(x.txid)) continue;
      seen.add(x.txid);
      local.push({
        id: x.txid,
        direction: x.kind === 'plain' ? 'in' : 'out',
        amountSats: x.amountSats ?? 0,
        label:
          txLabelMap[x.txid] ||
          (x.kind === 'plain' ? 'From SegWit address' : 'Sent'),
        timestamp: Math.floor(x.addedAt / 1000),
        pending: true,
      });
    }
    // Newest first, matching the server's ordering. Sorted in by date rather
    // than pinned on top: one of these was always the most recent thing when
    // they only existed while pending, and a confirmed one from last month has
    // no business above this morning's.
    return [...local, ...rows]
      .map((it) => (txMemoMap[it.id] && it.direction === 'out' ? { ...it, memo: txMemoMap[it.id] } : it))
      .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
  }, [spRawTxs, txLabelMap, txMemoMap, pendingLocal, plainHistory, spWalletId]);

  const load = useCallback(async () => {
    if (!inkey) {
      setLoading(false);
      return;
    }
    const [spRes, rateRes] = await Promise.allSettled([
      api.getSilntWallets(inkey),
      api.getUsdRate(inkey),
    ]);

    let newSpSats: number | null = null;
    if (spRes.status === 'fulfilled') {
      const w = api.pickSilntWallet(spRes.value);
      if (w) {
        newSpSats = w.balance;
        setSpWallet(w);
        setSpError(null);
        setSpMissing(false);
        setKeysMissing(!(await hasWalletKeys(w.id)));

        // BitMail tamper check (best-effort, non-blocking): if the wallet's
        // BitMail resolves over DNS to a different SP address, flag it. The admin
        // is notified server-side (send-time block + backend tamper sweep + ntfy).
        if (w.hr_address) {
          api
            .resolveBip353(inkey, w.hr_address)
            .then((res) => {
              const resolved = api.spFromResolve(res);
              if (resolved && resolved.toLowerCase() !== w.sp_address.toLowerCase()) {
                useBitmailAlert.getState().setTamper({
                  bitmail: w.hr_address,
                  expected: w.sp_address,
                  resolved,
                });
              } else {
                useBitmailAlert.getState().clear();
              }
            })
            .catch(() => {
              /* unresolvable ≠ tampered — leave as-is */
            });
        } else {
          useBitmailAlert.getState().clear();
        }
        // On-chain history needs the wallet id, so fetch it once we have it.
        try {
          const txs = await api.listWalletTransactions(inkey, w.id, 25);
          setSpRawTxs(txs);
          // Hand the watcher whatever is still unconfirmed. This is what makes
          // a send survive an app restart, or arrive from the web app on
          // another device, rather than relying on local registration alone.
          usePendingSends.getState().sync(
            txs
              .filter((t) => t.kind === 'send' && t.confirmed === false)
              .map((t) => ({
                txid: t.txid,
                walletId: w.id,
                amountSats: Math.abs(t.amount_sats) || null,
              })),
          );
        } catch {
          setSpRawTxs([]);
        }
      } else {
        setSpWallet(null);
        setSpError(null);
        setSpMissing(true);
        setSpRawTxs([]);
      }
    } else {
      setSpMissing(false);
      setSpError(spRes.reason?.message || 'Failed to load balance');
    }

    // Fiat is best-effort; a failure must not blank a balance.
    setRate(
      rateRes.status === 'fulfilled' && rateRes.value.rate > 0
        ? rateRes.value.rate
        : null,
    );

    // Mirror the balance into the shared store (BTC). There is one wallet
    // again, so there is nothing left to combine it with.
    setBalance((newSpSats ?? 0) / 1e8);

    setLoading(false);
  }, [inkey, setBalance]);

  // Reload when a send confirms. The watcher flips it server-side, so without
  // this the row keeps its "Pending" badge — and its stale balance — until the
  // user pulls to refresh or switches tabs.
  const confirmedTick = usePendingSends((s) => s.confirmedTick);
  useEffect(() => {
    if (confirmedTick > 0) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [confirmedTick]);

  useEffect(() => {
    load();
  }, [load]);

  // ONE READ PER WALLET, and it is what catches a scan this app did not just
  // start — one left running when the app was closed, or begun on another
  // screen before this one mounted. Everything that starts a scan kicks the
  // store itself, so there is no timer here: see stores/scanProgress.ts.
  const kickScan = useScanProgress((s) => s.kick);
  useEffect(() => {
    kickScan(inkey, spWalletId ?? null);
  }, [kickScan, inkey, spWalletId]);

  // And one attempt at any labels a restore left owed, for the scan that
  // placed them while this app was closed — on the web, or on the server's
  // own background scanner. The completion edge in scanProgress sees only a
  // scan this app watched. Nothing owed costs one keystore read and no
  // network call at all. See services/pendingLabels.ts.
  useEffect(() => {
    flushLabelQueue(inkey);
  }, [inkey]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    // The plain chain is walked on its own schedule, so without this a pull
    // would leave the prompt below reading a figure up to five minutes old.
    usePlainStatus.getState().requestRefresh();
    await load();
    setRefreshing(false);
  }, [load]);

  // Catch-up scan for the SP wallet (auto for small gaps, prompt for large).
  // Reload balances when a scan finishes so newly found funds show up.
  const scan = useCatchUpScan(inkey, spWallet, load);

  // What a live Tango holds is committed, not free (2026-12-19: the card showed the
  // whole balance while every coin was in a Tango). The headline is what can be
  // spent, and the held part is said under it.
  const inTango = spWallet?.in_tango ?? 0;
  const spSats = spWallet ? Math.max(0, spWallet.balance - inTango) : null;
  const error = spError;
  const name = spWallet?.title || 'Silent Payments';

  // ONE NUMBER, TWO POCKETS. "How much have I got" has a single answer and it
  // was not being given: the SegWit coins sat under the balance in a banner
  // saying "held separately", which is true about how they SPEND and useless
  // as an answer to what you own. So the headline is the sum.
  //
  // The split used to be named directly underneath and is not, as of
  // 2026-10-23, on the user's instruction — it lives on Coins alone now. What
  // that gives up is recorded in CLAUDE.md: the two pockets cannot go into one
  // transaction, so this total can promise an amount the Send screen then
  // refuses, and the only place that says why is a screen away.
  const sats = spSats != null ? spSats + plainSpendable : null;

  const btc = sats != null ? (sats / 1e8).toFixed(8) : null;
  const usd = sats != null && rate != null ? (sats / 1e8) * rate : null;

  const hidden = useBalancePrivacy((s) => s.hidden);
  const toggleHidden = useBalancePrivacy((s) => s.toggle);

  // ── the card turns over ───────────────────────────────────────────────────
  //
  // Front: the balance. Back: the address somebody actually has to hand over,
  // with its QR and its BitMail. Receive has had all of that from the start
  // and this does not replace it — the point is that the balance card is
  // where people already are, and "what do I give them" was two taps away on
  // the screen least likely to be open.
  //
  // THE WHOLE-CARD TAP STILL HIDES THE BALANCE. That gesture is one of only
  // two ways to do it and neither announces itself (see the eye below), so
  // taking it for the flip would have removed a feature to add one. The flip
  // is its own button on each face.
  //
  // HOW THE TURN IS DONE, and it is deliberately not the usual two-faces
  // trick. That one stacks both faces absolutely with backfaceVisibility
  // hidden, which forces a fixed height on a card whose two sides are
  // nowhere near the same height — a QR is about twice the balance. So this
  // rotates to 90°, swaps the face, and rotates back from -90°: one face
  // exists at a time, it sits in normal flow so the card is as tall as what
  // is in it, and nothing depends on backfaceVisibility behaving the same on
  // both platforms.
  const [face, setFace] = useState<'front' | 'back'>('front');
  const spin = useRef(new Animated.Value(0)).current;
  const flipTo = useCallback(
    (next: 'front' | 'back') => {
      Animated.timing(spin, {
        toValue: 90,
        duration: 140,
        useNativeDriver: true,
      }).start(({ finished }) => {
        // Only swap if the turn actually completed. An interrupted animation
        // (a re-render, a second tap) that still swapped would leave the card
        // showing one face at the other's angle.
        if (!finished) return;
        setFace(next);
        spin.setValue(-90);
        Animated.timing(spin, {
          toValue: 0,
          duration: 140,
          useNativeDriver: true,
        }).start();
      });
    },
    [spin],
  );
  const cardSpin = {
    transform: [
      { perspective: 900 },
      {
        rotateY: spin.interpolate({
          inputRange: [-90, 0, 90],
          outputRange: ['-90deg', '0deg', '90deg'],
        }),
      },
    ],
  };

  const spAddress = spWallet?.sp_address || '';
  const bitmail = (spWallet?.hr_address || '').trim();

  // Prefill the tx-detail label editor with the real label only (not the
  // "Sent"/"Received" fallback used for display, and not a mix's label either:
  // "Tango · alice" is the app's own wording, and offering it as a draft
  // invites the user to save our text back as if it were theirs).
  const detailTx = spTxs.find((t) => t.id === detailTxid) || null;
  const detailMix =
    spRawTxs.find((t) => t.txid === detailTxid)?.tango || null;
  const detailLabel =
    detailTx && !detailMix && !['Sent', 'Received'].includes(detailTx.label)
      ? detailTx.label
      : '';
  // A receive lists the SENDER's outputs as "not ours"; the modal needs to know
  // so it does not call them recipients.
  const detailIncoming =
    spRawTxs.find((t) => t.txid === detailTxid)?.kind === 'receive';
  // Present only for a send this DEVICE made out of the SegWit chain. Kept for
  // 25 sends a wallet, so an older one degrades to the chain detail alone — the
  // same posture as a label.
  const detailLocal =
    (detailTxid && spWalletId
      ? (plainHistory[spWalletId] || []).find((r) => r.txid === detailTxid)
      : null) || null;

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <ScrollView
        style={styles.content}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} />
        }>
        {/* The wallet tab is the first thing shown after signing in, and until
            now nothing in the app named itself once you were past the login
            screen — the launcher icon was the only branding. Config.APP_NAME is
            the same value as the launcher label, so a Signet build says "WhiSPa
            Signet" here and there is no second copy to keep in sync. */}
        <View style={styles.brand}>
          <Image
            source={require('../assets/icon.png')}
            style={styles.brandMark}
            resizeMode="contain"
            accessibilityIgnoresInvertColors
          />
          <View style={styles.brandText}>
            <Text style={styles.brandName} numberOfLines={1}>
              {APP_NAME}
            </Text>
            <Text style={styles.brandSub}>Silent Payments</Text>
          </View>
        </View>

        {tamper ? (
          <View style={styles.tamperCard}>
            <BrandText style={styles.tamperTitle} text="⚠ BitMail tampering detected" />
            <Text style={styles.tamperBody}>
              {tamper.bitmail} currently resolves to a different address than your
              wallet. Do not rely on it to receive — the DNS record may have been
              altered to redirect funds. Your administrator has been alerted.
            </Text>
          </View>
        ) : null}

        {spMissing && !loading ? (
          <View style={styles.emptyCard}>
            <Text style={styles.emptyIcon}>🔒</Text>
            <Text style={styles.emptyTitle}>No wallet yet</Text>
            <Text style={styles.emptyBody}>
              Create your WhiSPa Silent Payments wallet to start receiving.
            </Text>
            <TouchableOpacity
              style={styles.createBtn}
              onPress={() => setShowCreate(true)}>
              <Text style={styles.createBtnText}>＋ New Wallet</Text>
            </TouchableOpacity>
            {/* A backup file is a way to HAVE a wallet (2026-11-14), so it is
                offered here and not only behind Recover Keys, which needs a
                wallet to exist first. Opens that same sheet with no wallet. */}
            <TouchableOpacity
              style={styles.restoreBtn}
              onPress={() => setShowRecover(true)}>
              <Text style={styles.restoreBtnText}>↑ Restore from backup file</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <>
            {face === 'back' ? (
              <Animated.View style={[styles.card, cardSpin]}>
                <Text style={styles.label}>Your address</Text>

                {spAddress ? (
                  <>
                    <View style={styles.qrWrap}>
                      <QRCode value={spAddress} size={200} />
                    </View>

                    {/* The BitMail first when there is one: it is the thing a
                        person can read out loud, and the sp1… below is what
                        it resolves to. Absent, the address stands alone
                        rather than leaving a gap where a name would be. */}
                    {bitmail ? (
                      <Text style={styles.backBitmail}>{bitmail}</Text>
                    ) : null}
                    <Text style={styles.backAddr} selectable>
                      {spAddress}
                    </Text>
                    <Text style={styles.backNote}>
                      Reusable — safe to share and reuse.
                    </Text>

                    <View style={styles.backActions}>
                      <CardCopyButton
                        value={spAddress}
                        label="Copy address"
                      />
                      {bitmail ? (
                        <CardCopyButton value={bitmail} label="Copy BitMail" />
                      ) : null}
                    </View>
                  </>
                ) : (
                  <Text style={styles.error}>
                    No address yet — scan this wallet first.
                  </Text>
                )}

                <TouchableOpacity
                  style={styles.flipBtn}
                  onPress={() => flipTo('front')}
                  accessibilityRole="button"
                  accessibilityLabel="Back to balance">
                  <Text style={styles.flipBtnText}>← Balance</Text>
                </TouchableOpacity>
              </Animated.View>
            ) : (
              <Animated.View style={cardSpin}>
            <TouchableOpacity
              style={styles.card}
              activeOpacity={0.7}
              onPress={toggleHidden}
              accessibilityRole="button"
              accessibilityLabel={hidden ? 'Show balance' : 'Hide balance'}>
              <Text style={styles.label}>{name}</Text>
              {loading ? (
                <ActivityIndicator style={styles.spinner} color={colors.primary} />
              ) : error ? (
                <Text style={styles.error}>{error}</Text>
              ) : sats == null ? (
                <Text style={styles.error}>No balance available.</Text>
              ) : (
                <>
                  <View style={styles.balanceRow}>
                    <BitcoinSign size={34} color={colors.primary} weight={2.6} />
                    <Text style={styles.balance}>{hidden ? MASK : btc}</Text>
                    {/* THE ONLY THING THAT SAID THIS WAS POSSIBLE WAS THE
                        TAP ITSELF. Hiding balances has been here and worked
                        two ways — tap the card, or Settings > Security — and
                        neither announces itself, so nobody found either. An
                        eye is the one symbol that does not need explaining. */}
                    <Text
                      style={styles.eye}
                      accessibilityElementsHidden
                      importantForAccessibility="no">
                      {hidden ? '🙈' : '👁'}
                    </Text>
                  </View>
                  <Text style={styles.sub}>
                    {hidden ? MASK : groupThousands(sats)} sats
                  </Text>
                  {inTango > 0 ? (
                    <Text style={styles.inTango}>
                      In Tango: {hidden ? MASK : groupThousands(inTango)} sats
                    </Text>
                  ) : null}
                  {usd != null ? (
                    <Text style={styles.sub}>
                      ≈ ${hidden ? MASK : usd.toFixed(2)} USD
                    </Text>
                  ) : null}
                </>
              )}

              {/* The way over, and the only new affordance on this face.
                  Inside the card so it reads as part of it, and a separate
                  touchable so the card's own tap keeps meaning "hide the
                  balance". Hidden while there is nothing to show. */}
              {!loading && !error && spAddress ? (
                <TouchableOpacity
                  style={styles.flipBtn}
                  onPress={() => flipTo('back')}
                  accessibilityRole="button"
                  accessibilityLabel="Show your address">
                  <Text style={styles.flipBtnText}>Details →</Text>
                </TouchableOpacity>
              ) : null}
            </TouchableOpacity>
              </Animated.View>
            )}

            {/* A scan is running — on the screen people sit on, rather than
                only on the one that started it. Catching up can take minutes
                during which the balance above is not yet the whole truth, and
                until this existed nothing here said so unless the catch-up
                prompt had been accepted in this same app session.

                Not gated on the banner below: the banner is the DETAILED
                report of a scan this screen asked for, and only ever appears
                for one. This is every scan, including the ones started from
                Scan, from a send, or before the app was opened. When both are
                up they are the same scan said twice at two volumes, which on
                a two-pixel bar is not the kind of repetition worth a branch
                to avoid. */}
            <ScanProgressBar />

            {keysMissing && !loading ? (
              <View style={styles.scanBanner}>
                <View style={styles.scanTextWrap}>
                  <Text style={styles.scanTitle}>Wallet keys missing</Text>
                  <Text style={styles.scanSub}>
                    This device can't scan or send until you restore the keys.
                  </Text>
                </View>
                <TouchableOpacity
                  style={styles.scanBtn}
                  onPress={() => setShowRecover(true)}>
                  <Text style={styles.scanBtnText}>Recover</Text>
                </TouchableOpacity>
              </View>
            ) : null}

            {scan.status === 'scanning' ? (
              <View style={styles.scanBanner}>
                <ActivityIndicator size="small" color={colors.primary} />
                <View style={styles.scanTextWrap}>
                  <Text style={styles.scanTitle}>
                    Scanning the chain…
                    {scan.progress && scan.progress.total > 0
                      ? ` ${Math.min(
                          100,
                          Math.floor(
                            (scan.progress.current / scan.progress.total) * 100,
                          ),
                        )}%`
                      : ''}
                  </Text>
                  {scan.progress && scan.progress.found > 0 ? (
                    <Text style={styles.scanSub}>
                      {scan.progress.found} output
                      {scan.progress.found === 1 ? '' : 's'} found
                    </Text>
                  ) : null}
                </View>
              </View>
            ) : null}

            {scan.status === 'prompt' ? (
              <View style={styles.scanBanner}>
                <View style={styles.scanTextWrap}>
                  <Text style={styles.scanTitle}>
                    {groupThousands(scan.gap)} blocks behind
                  </Text>
                  <Text style={styles.scanSub}>
                    Scan to detect funds received while you were away.
                  </Text>
                </View>
                <TouchableOpacity style={styles.scanBtn} onPress={scan.accept}>
                  <Text style={styles.scanBtnText}>Scan now</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.scanDismiss}
                  onPress={scan.dismiss}>
                  <Text style={styles.scanDismissText}>Later</Text>
                </TouchableOpacity>
              </View>
            ) : null}

            {/* ARRIVING ONLY, now that the balance includes what has landed.
                This banner used to carry the spendable figure too, under
                "held separately from this balance" — which stopped being true
                the moment the headline started adding them up, and the split
                line under the balance says it better anyway.
                An unconfirmed payment is the case nothing else announces: it
                is not in any total, and the card that would show it is on
                another tab. */}
            {/* NO VIEW BUTTON. It went to the Receive tab's card, which is
                not where these coins are any more — the payment is a pending
                row in Recent transactions right below this, and the balance
                takes it the moment it confirms. A button that navigates away
                from the answer is worse than no button. */}
            {!keysMissing && plainIncoming > 0 ? (
              <View style={styles.plainBanner}>
                <View style={styles.scanTextWrap}>
                  <Text style={styles.scanTitle}>
                    {hidden ? MASK : groupThousands(plainIncoming)} sats arriving
                  </Text>
                  <Text style={styles.scanSub}>
                    Waiting to be mined. It joins your balance once it confirms.
                  </Text>
                </View>
              </View>
            ) : null}

            {!keysMissing ? (
              <TouchableOpacity
                style={styles.coinsBtn}
                onPress={() => setShowCoins(true)}>
                <Text style={styles.coinsBtnText}>Manage coins</Text>
              </TouchableOpacity>
            ) : null}

            <TransactionList
              title="Recent Transactions"
              items={spTxs}
              loading={loading}
              emptyText="No transactions yet"
              onPressItem={(id) => setDetailTxid(id)}
            />

            <Text style={styles.hint}>Pull down to refresh</Text>
          </>
        )}
      </ScrollView>

      <CreateWalletModal
        visible={showCreate}
        // Closing is refused while a phrase is awaiting backup. The modal's own
        // onRequestClose already ignores the back gesture past the form step;
        // this closes the same door here, so nothing dismisses the one copy.
        onClose={() => {
          if (!seedPending) setShowCreate(false);
        }}
        onCreated={() => {
          setShowCreate(false);
          setLoading(true);
          load();
        }}
      />

      <RecoverKeysModal
        visible={showRecover}
        wallet={spWallet}
        onClose={() => setShowRecover(false)}
        onRecovered={() => {
          setShowRecover(false);
          setKeysMissing(false);
          setLoading(true);
          load();
        }}
      />

      <CoinsScreen
        visible={showCoins}
        onClose={() => {
          setShowCoins(false);
          load();
        }}
      />

      <TxDetailModal
        visible={!!detailTxid}
        walletId={spWallet?.id ?? null}
        txid={detailTxid}
        initialLabel={detailLabel}
        mix={detailMix}
        localSend={detailLocal}
        incoming={detailIncoming}
        onClose={() => setDetailTxid(null)}
        onLabelSaved={load}
      />
    </SafeAreaView>
  );
}

// Copy with its own confirmation, because a clipboard write is silent and the
// only way to know it took is to paste somewhere. Mirrors ReceiveScreen's; not
// shared yet because that one is local to its file too, and hoisting both into
// a component is a change to a screen this commit does not otherwise touch.
function CardCopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  return (
    <TouchableOpacity
      style={styles.backActionBtn}
      onPress={() => {
        Clipboard.setString(value);
        setCopied(true);
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), 1500);
      }}>
      <BrandText style={styles.backActionText} text={copied ? '✓ Copied' : label} />
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg },
  brand: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginBottom: 18,
  },
  // The mark is a dark rounded card in the artwork, so it needs no background
  // of its own against colors.bg.
  brandMark: { width: 48, height: 48, borderRadius: 11 },
  // flexShrink, so "WhiSPa Signet" — the longer of the two names — ellipsizes
  // on a narrow screen instead of shoving the mark off the left edge.
  brandText: { justifyContent: 'center', flexShrink: 1 },
  brandName: {
    ...type.title,
    color: colors.text,
    lineHeight: 30,
  },
  // The overline's tracking is what makes uppercase legible this small, and
  // the width it buys is the point: it sets the masthead against the balance
  // below rather than leaving the row trailing off into empty space.
  brandSub: {
    ...type.overline,
    color: colors.muted,
    lineHeight: 15,
  },
  content: { flex: 1, padding: 16 },
  card: {
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderRadius: 12,
    padding: 20,
    marginBottom: 16,
  },
  label: { fontSize: 14, color: colors.muted, marginBottom: 8 },

  // ── the card's other face ───────────────────────────────────────────────
  // White plate behind the QR: the card is dark and a QR needs light modules
  // on a light field to scan at all.
  qrWrap: {
    alignSelf: 'center',
    backgroundColor: '#ffffff',
    padding: 12,
    borderRadius: 10,
    marginBottom: 14,
  },
  backBitmail: {
    ...type.value,
    fontSize: 14,
    color: colors.primary,
    textAlign: 'center',
    marginBottom: 6,
  },
  // Wrapped, not truncated: this face exists so somebody can read the whole
  // address out or check it against another screen, and an ellipsis in the
  // middle defeats both. Selectable for the same reason.
  backAddr: {
    ...type.value,
    fontSize: 11,
    color: colors.text,
    textAlign: 'center',
    lineHeight: 16,
  },
  backNote: {
    fontSize: 12,
    color: colors.muted,
    textAlign: 'center',
    marginTop: 8,
  },
  backActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 8,
    marginTop: 14,
  },
  backActionBtn: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderRadius: 8,
    paddingVertical: 8,
    paddingHorizontal: 14,
  },
  backActionText: { fontSize: 13, color: colors.text },
  flipBtn: { alignSelf: 'flex-end', marginTop: 14, paddingVertical: 4 },
  flipBtnText: { fontSize: 13, color: colors.primary, fontWeight: '600' },
  // Dim on purpose: an affordance, not a control competing with the balance.
  eye: { fontSize: 15, marginLeft: 10, opacity: 0.45 },
  spinner: { marginVertical: 12, alignSelf: 'flex-start' },
  // The sign is set larger than the 30px text on purpose: its B occupies only
  // 15 of the 24 viewBox units (the strokes above and below take the rest), so
  // at a matching size its body would read noticeably shorter than the digits.
  // 34 puts the B's height level with them, with the strokes overshooting, as
  // they do in the real glyph.
  //
  // gap 2, not the 6 used when the sign trailed the amount: leading it reads as
  // a currency prefix like $, and a prefix sits tight against its number —
  // wider spacing makes it look like a separate word.
  balanceRow: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  balance: { fontSize: 30, fontWeight: 'bold', color: colors.primary },
  sub: { fontSize: 15, color: colors.muted, marginTop: 4 },
  inTango: { fontSize: 12, color: colors.muted, marginTop: 2 },
  error: { fontSize: 14, color: colors.danger, marginTop: 4 },
  cardTitle: { fontSize: 16, fontWeight: '600', color: colors.text, marginBottom: 8 },
  emptyState: { fontSize: 14, color: colors.faint },
  hint: { fontSize: 12, color: colors.faint, textAlign: 'center', marginTop: 4 },
  coinsBtn: {
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderRadius: 12,
    paddingVertical: 16,
    alignItems: 'center',
    marginBottom: 16,
  },
  coinsBtnText: { color: colors.primary, fontSize: 15, fontWeight: '600' },
  tamperCard: {
    backgroundColor: colors.surface,
    borderColor: colors.danger,
    borderWidth: 1,
    borderRadius: 12,
    padding: 16,
    marginBottom: 16,
  },
  tamperTitle: { fontSize: 15, fontWeight: '700', color: colors.danger },
  tamperBody: { fontSize: 13, color: colors.danger, marginTop: 6, lineHeight: 19 },
  emptyCard: {
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderRadius: 12,
    padding: 28,
    alignItems: 'center',
  },
  scanBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(249,115,22,0.10)',
    borderRadius: 10,
    padding: 14,
    marginBottom: 16,
    gap: 10,
  },
  // Same shape as the catch-up banner, in green rather than the scan warning
  // colour: coins waiting are an opportunity, not a problem.
  plainBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(34,197,94,0.12)',
    borderRadius: 10,
    padding: 14,
    marginBottom: 16,
    gap: 10,
  },
  scanTextWrap: { flex: 1 },
  scanTitle: { fontSize: 14, fontWeight: '600', color: colors.text },
  scanSub: { fontSize: 12, color: colors.muted, marginTop: 2 },
  scanBtn: {
    backgroundColor: colors.primary,
    borderRadius: 8,
    paddingVertical: 8,
    paddingHorizontal: 14,
  },
  scanBtnText: { color: colors.onPrimary, fontSize: 13, fontWeight: '700' },
  scanDismiss: { paddingVertical: 8, paddingHorizontal: 6 },
  scanDismissText: { color: colors.muted, fontSize: 13, fontWeight: '600' },
  emptyIcon: { fontSize: 40, marginBottom: 12 },
  emptyTitle: { fontSize: 18, fontWeight: '700', color: colors.text, marginBottom: 8 },
  emptyBody: {
    fontSize: 14,
    color: colors.muted,
    textAlign: 'center',
    marginBottom: 20,
    lineHeight: 20,
  },
  createBtn: {
    backgroundColor: colors.primary,
    borderRadius: 8,
    paddingVertical: 14,
    paddingHorizontal: 28,
    alignSelf: 'stretch',
    alignItems: 'center',
  },
  createBtnText: { color: colors.onPrimary, fontSize: 16, fontWeight: '600' },
  restoreBtn: {
    marginTop: 12,
    paddingVertical: 12,
    alignSelf: 'stretch',
    alignItems: 'center',
  },
  restoreBtnText: { color: colors.muted, fontSize: 15, fontWeight: '600' },
});
