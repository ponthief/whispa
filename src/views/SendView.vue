<script setup>
import { CONTACT_VALUE_MAX } from '@/services/textLimits'
import { ref, computed, watch, nextTick, onMounted, onBeforeUnmount } from 'vue'
import { useRoute } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import * as api from '@/api'
import {
  buildSignedTx,
  estimateVsize,
  outputVbytesForAddress,
  TAPROOT_OUTPUT_VBYTES,
} from '@/services/spSign'
import { useAmount } from '@/composables/useAmount'
import { saveTxRecipientLabel, saveSwapTxLabel } from '@/stores/txlabels'
import { saveTxMemo } from '@/stores/txmemos'
import { MEMO_MAX, clampMemo, memoLength } from '@/services/memo'
import { undoesARound } from '@/services/tango'
// Aliased: `sliderTop` is the computed below, and importing the helper under
// that name would shadow it.
import { sliderTop as topOfRange } from '@/services/sendAmount'
import { chainMismatch } from '@/services/chains'
// Shared with the phone, so the two apps cannot say this differently.
import {
  CONTACT_UNVERIFIED,
  CONTACT_VERIFIED,
  TANGO_UNDO_ACK,
  TANGO_UNDO_NOTE,
  TANGO_UNDO_TITLE,
} from '@/services/sendWarnings'
import { pushToast } from '@/stores/toasts'
import { addPendingSend } from '@/stores/pendingsends'
import { getSendDraft, setSendDraft } from '@/stores/senddraft'
import QrScanModal from '@/components/QrScanModal.vue'
import {
  isOwnSpAddress,
  keyMapForIndices,
  loadPlainChain,
  nextReceiveAddress,
  plainAddressTotals,
} from '@/services/plainChain'
import {
  buildSignedPlainTx,
  CHANGE_VBYTES,
  INPUT_VBYTES,
  OVERHEAD_VBYTES,
} from '@/services/plainSign'
import { recordPlainSend } from '@/stores/plainhistory'
import { getSegwitLabel } from '@/stores/segwitlabels'

const route = useRoute()
const auth  = useAuthStore()

// QR scanning only ships on Mainnet for now. The web camera path is unreliable
// on some mobile browsers; the reliable native scanner will land with the
// Mainnet-only Android app. Hide the Scan button on signet/regtest builds.
const NETWORK_LOCK = import.meta.env.VITE_NETWORK_LOCK || null
const SCAN_ENABLED = (NETWORK_LOCK === 'mainnet') || !NETWORK_LOCK
const { fmt } = useAmount()

const wallets       = ref([])
const selectedWallet = ref(route.query.wallet_id || '')
const hasKeys = computed(() => !!(selectedWallet.value && auth.hasWalletKeys(selectedWallet.value)))
// Which chain pays. 'sp' is the Silent Payments form below; 'segwit' is the
// BIP-84 chain, which used to be spendable only from the card on the Wallets
// page — the surface that hands out the address.
const source = ref('sp')
// Offered when this wallet HAS a SegWit chain at all — a vault read, no
// network. Gating on the balance instead would need a chain walk before the
// panel that does the walking has mounted, and would hide the only route to
// coins that arrived since the page loaded. A wallet created before the chain
// existed has no account key and gets no second option.
const segwitAvailable = ref(false)
// The SegWit chain, walked in the browser. Held HERE rather than in a panel of
// its own because the FORM is shared: one recipient field, one amount, one fee
// control, one Review button, and only the coin rows and the builder change
// underneath. Two panels meant two of everything.
const segwitXprv    = ref('')
const segwitChain   = ref(null)
const segwitTotals  = ref([])
const segwitLoading = ref(false)
const segwitBuilt   = ref(null)
// The change address the built SegWit transaction pays, so another tab's build
// can step past it. See `changeAddress` in buildSegwitTransaction.
const segwitChange  = ref(null)
const selectedSegwit = ref([])   // derivation indices
const isSegwit = computed(() => source.value === 'segwit')

// ── SEVERAL TRANSACTIONS AT ONCE ──────────────────────────────────────────
// Reported 2026-11-13: flipping the chain picker threw away a half-built
// SegWit send, and somebody paying two people wants both ready before pressing
// either Broadcast.
//
// The form below stays ONE form. Its refs are the ACTIVE tab's working state;
// every other tab is a snapshot of the same fields (`snap`), swapped in and out
// by switchTab. That is why none of the build, estimate or review code knows
// tabs exist.
//
// A coin picked in one tab is HELD by it: the other tabs do not list it, do not
// count it in their totals and cannot select it. The hold is derived from the
// tabs themselves (reservedSp / reservedSegwit below), never stored, so closing
// a tab releases its coins and nothing can leak a hold.
//
// Declared up here, above the wallet watcher, because that watcher is
// `immediate` and resets the tabs when the wallet changes.
const MAX_TABS = 6
let tabSeq = 0
function emptySnap(src, rate) {
  return {
    source: src,
    recipient: '', amount: null, memo: '',
    feeChoice: 'halfHourFee', feeRate: rate || 1,
    selected: [], selectedSegwit: [],
    // Per-tab results. Never persisted: see stores/senddraft.js.
    txResult: null, segwitBuilt: null, changeAddress: null,
    buildError: null, broadcastError: null, broadcastDone: null,
    resolvedSp: '', planSelfSend: false,
    bitmailWarning: '', bitmailInvalid: false, tangoAck: false,
  }
}
function newTabRecord(src = 'sp', rate = 1, n = 1) {
  tabSeq += 1
  return { id: tabSeq, n, snap: emptySnap(src, rate) }
}
const tabs = ref([newTabRecord()])
const activeTabId = ref(tabs.value[0].id)
// Held while a tab is being swapped in: the swap awaits a tick, and a second
// click in that gap would capture a half-applied form as the other tab's.
const tabBusy = ref(false)

// AFTER the refs it writes, and that is not a style preference: `immediate:
// true` runs this callback synchronously during setup, so placed above
// `source` and `segwitAvailable` it read them in their temporal dead zone and
// the page died with "Cannot access 'g' before initialization" — the minified
// name of whichever one it reached first. Reported 2026-10-06.
//
// Nothing catches this: lint does not cover .vue, and vite compiles an SFC
// without resolving identifiers, so it builds clean. check:vue now looks for
// it specifically.
watch(selectedWallet, async (id) => {
  segwitAvailable.value = false
  // Back to the Silent Payments form when the wallet changes: a chain picker
  // left on 'segwit' would show the new wallet's coins under a choice made
  // about the old one's.
  source.value = 'sp'
  // Another wallet's coins mean nothing to these transactions.
  tabs.value = [newTabRecord()]
  activeTabId.value = tabs.value[0].id
  if (!id) return
  try {
    const keys = await auth.getWalletKeys(id)
    segwitAvailable.value = !!keys?.sweepAccount
  } catch {
    segwitAvailable.value = false
  }
}, { immediate: true })

function segwitLabelOf(address) {
  return getSegwitLabel(selectedWallet.value, address)
}

function toggleSegwit(index) {
  sweeping.value = false
  const i = selectedSegwit.value.indexOf(index)
  if (i >= 0) selectedSegwit.value = selectedSegwit.value.filter((x) => x !== index)
  else selectedSegwit.value = [...selectedSegwit.value, index]
}

async function loadSegwitChain() {
  if (!isSegwit.value || !selectedWallet.value) return
  segwitLoading.value = true
  try {
    const w = wallets.value.find((x) => x.id === selectedWallet.value)
    const keys = await auth.getWalletKeys(selectedWallet.value)
    segwitXprv.value = keys?.sweepAccount || ''
    if (!w || !segwitXprv.value) { segwitChain.value = null; segwitTotals.value = []; return }
    const chain = await loadPlainChain(
      (addresses) => api.getPlainPreview(auth.inkey, selectedWallet.value, addresses),
      segwitXprv.value,
      w.network,
    )
    segwitChain.value = chain
    segwitTotals.value = plainAddressTotals(chain)
  } catch {
    segwitChain.value = null
    segwitTotals.value = []
  } finally {
    segwitLoading.value = false
  }
}

// Walked when the SegWit side is chosen, not on every mount: it costs a
// chain-index request and that endpoint is capped at thirty a minute.
//
// A selection made on one side means nothing on the other, so flipping clears
// both it and the amount.
// Not while a saved draft is being put back: restoring is the one flip that
// must NOT wipe the selection and amount it is about to set.
let restoringDraft = false
watch(source, () => {
  // A sweep fills in the recipient itself, so leaving the sweep takes that address
  // with it (2026-12-19: it stayed behind after the coins had gone elsewhere). An
  // address the person typed or picked is theirs and stays.
  if (sweeping.value && !restoringDraft && recipient.value.trim() === sweepAddress) recipient.value = ''
  sweeping.value = false; sweepNote.value = ''
  if (restoringDraft) return
  selectedSegwit.value = []
  utxos.value.forEach((u) => { u.selected = false })
  amount.value = ''
  segwitBuilt.value = null
  if (isSegwit.value) loadSegwitChain()
})

const utxos         = ref([])
const loadingUtxos  = ref(false)

const recipient  = ref(route.query.address || '')
const amount     = ref(route.query.amount ? Number(route.query.amount) : null)
// SWEEP: every spendable coin in the active pocket to the one recipient, the
// amount being whatever the fee leaves. While it is on, the amount FOLLOWS that
// figure (it moves with the fee tier and the recipient's address type, both of
// which change the fee), and any hand edit of the amount or the coin selection
// turns it off, so the form never keeps a "sweep" the person has since changed.
const sweeping  = ref(false)
const sweepNote = ref('')
// The address the sweep chose. If the recipient stops being it, the transaction
// is no longer a move to this wallet's own SegWit address, and the person is
// told so (2026-12-14) rather than left over a note that says it is.
let sweepAddress = ''
const sweepEnded = ref(false)
const SWEEP_ENDED = 'You are no longer sweeping to your own wallet.'
// A note to yourself, kept on this device (stores/txmemos.js). One per tab.
const memo       = ref('')

// Sats are whole and positive. `min`/`step` on the input stop the spinner
// arrows, but they do not stop a typed or pasted "-500" or "1.5" — the browser
// only marks such a field invalid and hands the value over anyway. And an
// invalid amount used to fail silently: canBuild requires amount > 0, so Build
// simply went dead with nothing on screen saying why. Normalising here is what
// the mobile app has always done by stripping non-digits on input.
watch(amount, (v) => {
  if (v === null || v === undefined || v === '') return
  const n = Math.floor(Number(v))
  if (!Number.isFinite(n) || n < 0) { amount.value = null; return }
  if (n !== v) amount.value = n
})
// Swap-funding context: when SendView is opened to fund a Boltz swap-in, these
// carry the swap id + lightning amount so we can show a banner and (after
// broadcast) point the user back to swap status.
const swapId       = ref(route.query.swap_id || '')
const swapLnAmount = ref(route.query.swap_ln ? Number(route.query.swap_ln) : null)
const isSwapFunding = computed(() => !!swapId.value)
const feeRate    = ref(1)

// Live fee tiers (sat/vB) from the configured mempool. feeRate stays the value
// actually sent to the builder; the selector just sets it.
const feeTiers   = ref(null)          // { fastestFee, halfHourFee, hourFee, economyFee, ... }
const feeChoice  = ref('halfHourFee') // selected tier key, or 'custom'
const feesLoading = ref(false)
const feeTierLabels = {
  fastestFee:  { label: 'Fastest',  hint: '~10 min (next block)' },
  halfHourFee: { label: 'Fast',     hint: '~30 min' },
  hourFee:     { label: 'Normal',   hint: '~1 hour' },
  economyFee:  { label: 'Economy',  hint: 'cheaper, slower' },
}

async function loadFeeRates() {
  feesLoading.value = true
  try {
    const t = await api.getRecommendedFees(auth.inkey)
    feeTiers.value = t
    // Apply current choice (default Fast) unless user is on custom
    if (feeChoice.value !== 'custom' && t[feeChoice.value]) {
      feeRate.value = t[feeChoice.value]
    }
  } catch (e) {
    feeTiers.value = null   // selector hidden; custom input remains usable
  } finally {
    feesLoading.value = false
  }
}

function selectFeeTier(key) {
  feeChoice.value = key
  if (key !== 'custom' && feeTiers.value && feeTiers.value[key]) {
    feeRate.value = feeTiers.value[key]
  }
}

const building   = ref(false)
const buildError = ref(null)
const txResult   = ref(null)

const broadcasting  = ref(false)
const broadcastError = ref(null)
const broadcastDone  = ref(null)
const mempoolUrl     = ref('')
const showConfirm    = ref(false)
// What the last checked BitMail resolved to, and whether the built transaction
// turned out to pay this wallet. A BitMail is never the same string as an sp1…,
// so comparing the typed text alone can never spot a self-send by BitMail.
const resolvedSp     = ref('')
const planSelfSend   = ref(false)

// COINS HELD BY THE OTHER TABS. Derived from their snapshots, so a closed tab
// releases its coins by no longer existing. A tab that has been BROADCAST keeps
// its hold: its coins are spent, but the SegWit chain index can lag the
// mempool, and a coin offered again for one more send is a double-spend
// waiting for the network to say so.
const otherTabs = computed(() => tabs.value.filter((t) => t.id !== activeTabId.value))
const reservedSp = computed(() => {
  const out = new Set()
  for (const t of otherTabs.value) for (const k of t.snap.selected) out.add(k)
  return out
})
const reservedSegwit = computed(() => {
  const out = new Set()
  for (const t of otherTabs.value) for (const i of t.snap.selectedSegwit) out.add(i)
  return out
})
// What THIS tab may choose from. Everything below that used to read `utxos` or
// `segwitTotals` reads these instead — the lists, the totals the slider runs
// over, and the selection itself.
const availableUtxos = computed(() =>
  utxos.value.filter((u) => !reservedSp.value.has(`${u.txid}:${u.vout}`)),
)
const availableSegwit = computed(() =>
  segwitTotals.value.filter((t) => !reservedSegwit.value.has(t.index)),
)
const heldElsewhere = computed(() =>
  isSegwit.value
    ? segwitTotals.value.length - availableSegwit.value.length
    : utxos.value.length - availableUtxos.value.length,
)
const selectedUtxos = computed(() =>
  availableUtxos.value.filter(u => u.selected && u.utxo_state === 'unspent'),
)

// Privacy: detect when user has selected UTXOs with different labels
const mixedLabels = computed(() => {
  const sel = selectedUtxos.value
  if (sel.length < 2) return null
  const labels = new Set(sel.map(u => (u.label || '').trim() || '__unlabeled__'))
  if (labels.size > 1) return Array.from(labels).map(l => l === '__unlabeled__' ? '(unlabeled)' : l)
  return null
})

// A Tango share spent together with Tango change — from any round, not only
// its own. Not a matter of degree like the two warnings around it: change is
// attributable by construction (its value plus a share is an input total), a
// share is the coin that history was cut off from, and one transaction holding
// both repairs the cut. It does not weaken that round, it undoes it, and no
// later mix puts it back.
//
// services/tango.ts::undoesARound is the rule, mirrored from helpers/tango.py
// and cross-checked by check:signing:tango. It reads the labels the backend
// writes when the scanner finds the coins.
const tangoPairing = computed(() =>
  // The whole coin, not just its name: the guard needs the txid to see two
  // pieces of one round. See services/tango.ts::undoesARound.
  undoesARound(selectedUtxos.value.map((u) => ({ txid: u.txid, label: u.label }))),
)
// Gates Build rather than merely appearing above it. The user can still say
// yes — consolidating a round you have stopped caring about is their call —
// but not by not noticing.
const tangoAck = ref(false)
watch(tangoPairing, () => { tangoAck.value = false })

// Privacy: any transaction combining 2+ inputs links those coins on-chain
// (common-input-ownership heuristic), regardless of labels. Surfaced as a softer
// caution when the inputs share a label (or are all unlabeled), since the
// stronger mixedLabels warning already covers the cross-label case.
// INPUTS, not rows: one SegWit address holding three payments links three
// coins on chain exactly as picking three SP coins does, and counting rows
// would skip the warning for the case that most needs it.
const multiInputSelected = computed(
  () => selectedInputCount.value > 1 && !mixedLabels.value
)
// The SegWit rows the selection names, and how many INPUTS they are worth. An
// address holding three payments is three inputs, not one — the difference
// between those two numbers is the fee being wrong, and the coin-merging
// warning being skipped for the case that most needs it.
const selectedSegwitRows = computed(() =>
  availableSegwit.value.filter((t) => selectedSegwit.value.includes(t.index)),
)
const selectedInputCount = computed(() =>
  isSegwit.value
    ? selectedSegwitRows.value.reduce((n, t) => n + t.utxoCount, 0)
    : selectedUtxos.value.length,
)
const selectedTotal = computed(() =>
  isSegwit.value
    ? selectedSegwitRows.value.reduce((s, t) => s + t.sats, 0)
    : selectedUtxos.value.reduce((s, u) => s + u.amount, 0),
)

// Live fee estimate. Sizes come from services/spSign.ts, which mirrors
// helpers/txsize.py, so this agrees with the fee /tx/prepare will quote. It has
// to: the estimate gates the dust checks, and one that came in under the quote
// would let a send through that the builder then refuses.
//
// The recipient's output is sized from the address as typed; change is always
// a P2TR Silent Payments output.
const estimatedVsize = computed(() => {
  const nIn = selectedInputCount.value
  if (!nIn) return 0
  // P2WPKH in on the SegWit side, not P2TR. services/plainSign.ts owns those
  // numbers so this reads them rather than keeping a second copy that drifts.
  if (isSegwit.value) {
    return (
      OVERHEAD_VBYTES +
      nIn * INPUT_VBYTES +
      outputVbytesForAddress(recipient.value) +
      CHANGE_VBYTES
    )
  }
  return estimateVsize(nIn, [
    outputVbytesForAddress(recipient.value),
    TAPROOT_OUTPUT_VBYTES,
  ])
})
const estimatedFee = computed(() => {
  const rate = Number(feeRate.value) || 0
  if (!estimatedVsize.value || rate <= 0) return 0
  return Math.max(1, Math.ceil(estimatedVsize.value * rate))
})
// Does the selection cover amount + estimated fee?
const feeExceedsFunds = computed(() => {
  if (!amount.value || !selectedTotal.value) return false
  return (Number(amount.value) + estimatedFee.value) > selectedTotal.value
})

// The builder's dust floor (helpers/wallet.py DUST_SATS). Stricter than Bitcoin
// Core's 330-sat relay floor for a P2TR output, and the same number that flags a
// received output as suspected dust.
const DUST_SATS = 546
// What is left to send once the fee is paid.
const maxSendable = computed(() =>
  selectedTotal.value > 0 ? selectedTotal.value - estimatedFee.value : 0,
)
// SWEEP TO SEGWIT. Moves every Silent Payments coin to this wallet's own next
// UNUSED SegWit address: the button picks the address, selects every coin the
// form already offers (`availableUtxos` leaves out frozen, held-by-Tango,
// unconfirmed and held-by-another-tab coins) and sets the amount to what the fee
// leaves, then it is the ordinary Build and Review. The reason given on hover is
// the person's: an UNUSED address has not published its public key (only a hash
// of it is on chain), where a Silent Payments output carries its key.
//
// KNOW THE COST: `maxSendable` prices the fee as though a change output
// existed, and a sweep has none, so it pays about one output's worth of vbytes
// more than strictly necessary (43 vB, times the fee rate). Pricing it exactly
// would mean a changeless mode in both signers, the server's twin and the signing
// vectors, which was not done here.
function applySweepAmount() {
  if (estimatedFee.value <= 0) {
    sweepNote.value = 'Choose a fee first.'
    amount.value = null
    return
  }
  if (maxSendable.value < DUST_SATS) {
    sweepNote.value = 'Too small to sweep at this fee.'
    amount.value = null
    return
  }
  sweepNote.value = ''
  amount.value = maxSendable.value
}
const sweepBusy = ref(false)
// Shown on the Silent Payments side, when this wallet holds a SegWit key to derive
// the address from and there is something to move.
const showSweep = computed(
  () => source.value === 'sp' && segwitAvailable.value && !isSwapFunding.value &&
    !broadcastDone.value && spendableTotal.value > 0,
)
const SWEEP_EXPLAINER =
  'Moves all Silent Payments coins to an unused SegWit address, whose public key is ' +
  'not exposed: safe from an unlikely quantum attack.'
async function sweepToSegwit() {
  sweepNote.value = ''
  sweepEnded.value = false
  if (!availableUtxos.value.length) { sweepNote.value = 'Nothing to sweep.'; return }
  const w = wallets.value.find((x) => x.id === selectedWallet.value)
  if (!w) return
  sweepBusy.value = true
  try {
    const keys = await auth.getWalletKeys(selectedWallet.value)
    const xprv = keys?.sweepAccount || ''
    if (!xprv) { sweepNote.value = 'Keys must be recovered first.'; return }
    // A walk of the chain, because "unused" is a fact about its history. It
    // throws when the index cannot answer, so a failed lookup never turns into
    // an address nobody checked.
    const chain = await loadPlainChain(
      (addresses) => api.getPlainPreview(auth.inkey, selectedWallet.value, addresses),
      xprv,
      w.network,
    )
    // Step past an address another tab already points at (as its change or its
    // recipient): two transactions to one fresh address would use it twice.
    const taken = new Set(
      otherTabs.value
        .flatMap((t) => [t.snap.changeAddress, (t.snap.recipient || '').trim()])
        .filter(Boolean),
    )
    let address = ''
    for (let ahead = 0; ahead < 20; ahead++) {
      address = nextReceiveAddress(xprv, w.network, chain, ahead).address
      if (!taken.has(address)) break
    }
    sweepAddress = address
    sweepEnded.value = false
    recipient.value = address
    const ok = new Set(availableUtxos.value.map((u) => `${u.txid}:${u.vout}`))
    utxos.value.forEach((u) => { u.selected = ok.has(`${u.txid}:${u.vout}`) })
    sweeping.value = true
    await nextTick()          // let the selection reach selectedTotal and the fee
    applySweepAmount()
  } catch {
    sweepNote.value = 'Could not find an unused SegWit address.'
  } finally {
    sweepBusy.value = false
  }
}
watch(() => (sweeping.value ? maxSendable.value + ':' + estimatedFee.value : ''), () => {
  if (sweeping.value) applySweepAmount()
})
// Every spendable coin in the wallet, which is what the slider runs over
// before any have been picked. `utxos` is already filtered to unspent,
// unfrozen and not held by a live Tango.
const spendableTotal = computed(() =>
  isSegwit.value
    ? availableSegwit.value.reduce((s, t) => s + t.sats, 0)
    : availableUtxos.value.reduce((s, u) => s + u.amount, 0),
)
// The slider's top. The wallet's spendable total, and it does NOT tighten as
// coins are picked — see services/sendAmount.ts::sliderTop for why a range
// that moves while you are using it is the worse of the two wrongs.
const sliderTop = computed(() => topOfRange(spendableTotal.value))
// Pinned to the end rather than running off it when a typed amount exceeds
// what the selection can send: the field is the authority, the slider is a
// second view of it. Computed rather than inline, because a Vue template has
// no `Math` in scope — the exact shape of bug check:vue exists for.
const sliderValue = computed(() =>
  Math.min(Number(amount.value) || 0, sliderTop.value),
)
const belowDust = computed(() => {
  const a = Number(amount.value) || 0
  return a > 0 && a < DUST_SATS
})
// A selection so small that no amount works — checking amount + fee ≤ total
// misses it, because a sub-dust amount IS affordable. It is just not payable.
const selectionTooSmall = computed(() =>
  selectedInputCount.value > 0 &&
  Number(feeRate.value) > 0 &&
  maxSendable.value < DUST_SATS,
)

// The chain the selected wallet is on, and whether the recipient is on it.
// Mirrors helpers/chains.py; the server refuses the send either way, and this
// is so the refusal arrives while the address is being typed. The whole reason
// it needs saying at all: a mainnet sp1… derives a perfectly valid signet
// output, so nothing downstream notices.
const walletNetwork = computed(
  () => (wallets.value.find((w) => w.id === selectedWallet.value) || {}).network || '',
)
// A BitMail names no chain, so it is judged on the address it resolves to
// (resolvedSp, cleared whenever the recipient changes). Mirrors the server's
// bitmail_chain_mismatch, which is the authority and also refuses to SAVE such a
// contact.
const chainWarning = computed(() => {
  if (!walletNetwork.value) return null
  const direct = chainMismatch(recipient.value, walletNetwork.value)
  if (direct) return direct
  return recipient.value.includes('@') && resolvedSp.value
    ? chainMismatch(resolvedSp.value, walletNetwork.value)
    : null
})

const canBuild = computed(() =>
  selectedWallet.value &&
  recipient.value.trim() &&
  !chainWarning.value &&
  amount.value > 0 &&
  selectedInputCount.value > 0 &&
  feeRate.value > 0 &&
  // These three were computed and displayed but never gated on, so Build stayed
  // enabled through a warning the user could simply click past.
  !feeExceedsFunds.value &&
  !belowDust.value &&
  !selectionTooSmall.value &&
  !bitmailInvalid.value &&
  !bitmailChecking.value &&
  (!tangoPairing.value || tangoAck.value)
)

async function loadWallets() {
  try {
    wallets.value = await api.getSilntWallets(auth.inkey)
    // Single-wallet model: auto-select the user's wallet
    if (wallets.value.length && !selectedWallet.value) {
      selectedWallet.value = wallets.value[0].id
    }
  } catch (e) { console.error('[SendView] getSilntWallets failed:', e.status, e.detail || e.message) }
}

async function loadUtxos() {
  if (!selectedWallet.value) return
  loadingUtxos.value = true
  try {
    const res = await api.getUtxos(auth.inkey, selectedWallet.value)
    utxos.value = (res.utxos || [])
      // A coin a live Tango holds is not spendable: the server refuses it,
      // and offering it here would fail at /tx/prepare. Shown under Coins as
      // held, the same posture as frozen.
      .filter(u => u.utxo_state === 'unspent' && !u.frozen && !u.tango_reserved)
      .map(u => ({ ...u, selected: false }))
  } catch {}
  finally { loadingUtxos.value = false }
}

// Build and sign in this browser. The spend key never leaves it.
//
// The server still decides which coins may be spent and what a BitMail
// resolves to — /tx/prepare runs the same guards /tx/build does — but it never
// sees a key. buildSignedTx then derives the outputs and signs here, and only
// the finished transaction goes back out, through the broadcast endpoint that
// has always taken a tx_hex.
//
// SendScreen.tsx does the same thing on the phone; the two are deliberately the
// same sequence, including the amounts check below.
// The SegWit build. Same shape as the Silent Payments one below — the server
// finds the coins and does the arithmetic because only it can reach the chain
// index, the browser signs, and the two are cross-checked before anything is
// broadcast — but a different prepare, a different builder and a different
// broadcast. That is the whole of what the chain picker changes.
async function buildSegwitTransaction() {
  building.value = true; buildError.value = null; txResult.value = null
  segwitBuilt.value = null; segwitChange.value = null
  try {
    const w = wallets.value.find((x) => x.id === selectedWallet.value)
    if (!w || !segwitXprv.value || !segwitChain.value) {
      buildError.value = 'SegWit addresses are not set up for this wallet.'
      return
    }
    const keys = keyMapForIndices(segwitXprv.value, w.network, selectedSegwitRows.value.map((t) => t.index))

    // A BITMAIL HAS TO BECOME AN ADDRESS BEFORE ANYTHING BELOW SEES IT.
    // Reported 2026-11-13: sending from the SegWit side with a BitMail in the
    // recipient field failed with an "invalid bech32" error while the same
    // BitMail worked from the Silent Payments side. That side hands the typed
    // text to /tx/prepare, which resolves it; /plain/prepare and the builder
    // take an ADDRESS, so the raw `name@domain` went in as though it were one.
    // A BitMail here resolves to a Silent Payments address, which the SegWit
    // builder already pays (spOutputScript over P2WPKH inputs).
    let destination = recipient.value.trim()
    if (destination.includes('@')) {
      const sp = api.spFromResolve(await api.resolveBip353(auth.inkey, destination))
      if (!sp) throw new Error(`${destination} did not resolve to an address.`)
      destination = sp
      resolvedSp.value = sp   // so a BitMail that resolves HERE is seen as a self-send
    }

    // Change goes to the chain's next unused address, so paying out does not
    // put the remainder back on one that has now been seen spending.
    const amt = Number(amount.value) || 0
    const sendingAll = amt >= selectedTotal.value - estimatedFee.value
    // Another tab may already have built (or sent) a transaction whose change
    // goes to the first unused address. Reusing it is valid and is exactly what
    // "use each address once" is about, so step past any that is taken.
    let changeAddress = null
    if (!sendingAll) {
      const taken = new Set(otherTabs.value.map((t) => t.snap.changeAddress).filter(Boolean))
      let ahead = 0
      for (; ahead < 20; ahead++) {
        changeAddress = nextReceiveAddress(segwitXprv.value, w.network, segwitChain.value, ahead).address
        if (!taken.has(changeAddress)) break
      }
    }

    const plan = await api.preparePlainSpend(
      auth.adminkey,
      selectedWallet.value,
      Object.keys(keys),
      destination,
      amt,
      changeAddress,
      Number(feeRate.value),
    )

    const res = buildSignedPlainTx({
      destination,
      utxos: plan.utxos,
      keys,
      amount: amt,
      feeRate: Number(feeRate.value),
      changeAddress,
      network: w.network,
      expectDestinationScriptHex: plan.destination_script,
    })

    // The server quoted these before anything was signed and the signature
    // commits to them. A disagreement means the two sides built different
    // transactions, and neither should go out.
    if (res.fee !== plan.fee || res.change !== plan.change || res.amount !== plan.amount) {
      throw new Error(
        `Refusing to send: this browser and the server disagree on the amounts ` +
          `(fee ${res.fee} vs ${plan.fee}, change ${res.change} vs ${plan.change}). ` +
          `Try again in a moment.`,
      )
    }
    segwitBuilt.value = res
    segwitChange.value = changeAddress
    // The review step reads one shape whichever side built it, and the two
    // builders already produce the same one except for a single name:
    // plainSign calls it `destination`, spSign calls it `recipient`.
    //
    // SPREAD, DO NOT ENUMERATE. Listing four fields by hand is what left the
    // confirm modal's **Recipient** blank and its fee row reading
    // "(​ sat/vB)", with Fee rate and Size blank on the built-transaction card
    // above it — every field the SP side has and this list forgot (reported
    // 2026-10-07). A row the review step grows next would go blank the same
    // way.
    //
    // The destination comes off the BUILT transaction rather than out of the
    // input field, for the same reason the Silent Payments side takes
    // `plan.recipient`: what is on screen above a Confirm button has to be
    // what the signature commits to, not what is still being typed.
    txResult.value = { ...res, recipient: res.destination }
  } catch (e) {
    buildError.value = e.detail || e.message || 'Could not build the transaction.'
  } finally {
    building.value = false
  }
}

async function buildTransaction() {
  if (isSegwit.value) return buildSegwitTransaction()
  building.value = true; buildError.value = null; txResult.value = null
  try {
    const keys = await auth.getWalletKeys(selectedWallet.value)
    if (!keys) { buildError.value = 'Wallet keys not found locally. Go to Wallets and click "🔑 Recover Keys" on this wallet to restore them.'; building.value = false; return }

    const plan = await api.prepareTx(auth.adminkey, {
      walletId: selectedWallet.value,
      recipient: recipient.value.trim(),
      amount: amount.value,
      feeRate: feeRate.value,
      utxos: selectedUtxos.value,
    })

    // /tx/prepare is where a BitMail actually becomes an address, so it is the
    // first point at which "am I paying myself?" is answerable for every
    // recipient — including one typed by hand, which is never pre-resolved.
    const ownSp = (ownWallet.value?.sp_address || '').trim().toLowerCase()
    planSelfSend.value =
      !!ownSp && (plan.recipient || '').trim().toLowerCase() === ownSp

    const built = buildSignedTx({
      recipient: plan.recipient,
      recipientScriptHex: plan.recipient_script || undefined,
      amount: plan.amount,
      feeRate: plan.fee_rate,
      utxos: plan.utxos,
      spendKey: keys.spendKey,
      scanSecret: keys.scanSecret,
      network: plan.network,
    })

    // The server quoted these before anything was signed; the signature commits
    // to them. A disagreement means the two sides computed different
    // transactions, and the only safe move is to stop rather than broadcast one
    // of them.
    if (built.fee !== plan.fee || built.change !== plan.change) {
      throw new Error(
        `Refusing to send: this browser and the server disagree on the ` +
        `amounts (fee ${built.fee} vs ${plan.fee}, change ${built.change} vs ` +
        `${plan.change}). Reload and try again.`,
      )
    }
    txResult.value = built
  } catch (e) { buildError.value = e.detail || e.message }
  finally { building.value = false }
}

function friendlyBroadcastError(msg) {
  const m = (msg || '').toLowerCase()
  if (m.includes('missing inputs') || m.includes('bad-txns') || m.includes('inputs')) {
    return "Broadcast failed — the network rejected the transaction. Some inputs may already be spent or the mempool endpoint isn't configured correctly."
  }
  if (m.includes('502') || m.includes('bad gateway') || m.includes('unavailable') || m.includes('timeout')) {
    return "Broadcast failed — couldn't reach the broadcast service. Check the mempool endpoint configuration and try again."
  }
  if (m.includes('fee')) {
    return "Broadcast failed — the transaction fee was rejected by the network. Try a different fee rate."
  }
  return "Broadcast failed: " + msg
}

async function broadcastTransaction() {
  if (!txResult.value) return
  broadcasting.value = true; broadcastError.value = null

  // The SegWit broadcast. Separate because the server tracks nothing about
  // these coins: there are no outpoints to mark spent, and the only record of
  // where the money went is the one written here.
  if (isSegwit.value && segwitBuilt.value) {
    try {
      const w = wallets.value.find((x) => x.id === selectedWallet.value)
      // `to` stays what was TYPED (a BitMail is what Activity should show);
      // whether it is a self-send is decided on what it RESOLVED to.
      const to = recipient.value.trim()
      const self = !!w?.sp_address && isOwnSpAddress(segwitBuilt.value.destination, w.sp_address)
      const res = await api.broadcastPlainTx(
        auth.adminkey,
        selectedWallet.value,
        segwitBuilt.value.tx_hex,
        self ? segwitBuilt.value.amount : null,
      )
      broadcastDone.value = res.txid
      saveTxRecipientLabel(res.txid, to)
      saveTxMemo(res.txid, memo.value)
      recordPlainSend(selectedWallet.value, {
        txid: res.txid,
        amount: segwitBuilt.value.amount,
        fee: segwitBuilt.value.fee,
        destination: to,
        at: Date.now(),
        toSelf: self,
      })
      showConfirm.value = false
      // WITHOUT THIS NOTHING WATCHES IT. The server never lists these as
      // pending because it does not hold the coins, so the money would leave
      // with no confirmation ever reported. Reported 2026-10-06.
      addPendingSend(
        res.txid,
        selectedWallet.value,
        segwitBuilt.value.amount,
        // Into this wallet's own SP address is an INCOMING row and needs the
        // confirming block scanned; out to somebody else is an outgoing one
        // and has no SP output to find.
        self ? 'plain' : 'segwit',
        auth.username,
      )
      try { window.__kickSendWatch && window.__kickSendWatch() } catch { /* ignore */ }
      await loadSegwitChain()
    } catch (e) {
      broadcastError.value = friendlyBroadcastError(e.detail || e.message)
    } finally {
      broadcasting.value = false
    }
    return
  }

  try {
    const res = await api.broadcastTx(
      auth.adminkey,
      txResult.value.tx_hex,
      selectedWallet.value,
      selectedUtxos.value.map(u => ({ txid: u.txid, vout: u.vout })),
      { recipient: recipient.value, amount: amount.value, fee: txResult.value.fee }
    )
    broadcastDone.value = res.txid
    // If this send funded a Boltz swap, record the lockup outpoint so a refund
    // can be built later if the swap fails. Non-fatal if it errors.
    if (swapId.value) {
      try { await api.markSwapFunded(auth.adminkey, swapId.value, res.txid) }
      catch (e) { console.error('[swap] markSwapFunded failed:', e.detail || e.message) }
      // Mark this tx as a Lightning swap so Activity shows context.
      saveSwapTxLabel(res.txid, amount.value)
      // Wake the global swap poller (it sleeps when no swap is pending).
      try { window.__kickSwapPolling && window.__kickSwapPolling() } catch { /* ignore */ }
    }
    // Save the entered recipient locally (client-only) so Activity can show the
    // BitMail address. Only stores human-readable (@) addresses; never sent to server.
    saveTxRecipientLabel(res.txid, recipient.value)
    saveTxMemo(res.txid, memo.value)
    showConfirm.value = false
    // Reload UTXOs so spent ones immediately show as unconfirmed_spent
    await loadUtxos()
    // Spending needs no scan. Register this send so the GLOBAL poller watches
    // its confirmation and toasts from any screen, then finalizes UTXOs/balance.
    addPendingSend(res.txid, selectedWallet.value, amount.value, 'send', auth.username)
    try { window.__kickSendWatch && window.__kickSendWatch() } catch { /* ignore */ }
  } catch (e) {
    broadcastError.value = friendlyBroadcastError(e.detail || e.message)
  }
  finally { broadcasting.value = false }
}

function reset() {
  sweeping.value = false; sweepNote.value = ''
  txResult.value = null; broadcastDone.value = null; buildError.value = null
  broadcastError.value = null; recipient.value = ''; amount.value = null; memo.value = ''
  feeChoice.value = 'halfHourFee'; if (feeTiers.value?.halfHourFee) feeRate.value = feeTiers.value.halfHourFee
  utxos.value.forEach(u => u.selected = false)
  selectedSegwit.value = []; segwitBuilt.value = null; segwitChange.value = null
  // This tab only. The others still hold what they hold, so the draft is
  // rewritten from what is left rather than cleared.
  persistDraft()
}

// Throw away a built transaction without broadcasting it. The form keeps what
// was typed and picked, so it can be edited and built again; without this the
// only ways out of a built transaction were to change an input or to open a
// second tab.
function discardBuilt() {
  txResult.value = null; segwitBuilt.value = null; segwitChange.value = null
  broadcastError.value = null; buildError.value = null; showConfirm.value = false
  persistDraft()
}

function copyText(t) { navigator.clipboard.writeText(t).catch(() => {}) }

// Paying this wallet's own address. Easy to do by accident, and it costs a fee
// while linking the coins you spend to the new output on-chain. Legitimate for
// consolidation, so it warns rather than blocks.
//
// Three ways to name your own wallet and text equality only catches the first:
// the sp1… itself, this wallet's own BitMail (hr_address), and any BitMail that
// RESOLVES here. `planSelfSend` is the authoritative one — set from what
// /tx/prepare resolved — because a typed BitMail is never pre-resolved.
const ownWallet = computed(
  () => wallets.value.find(w => w.id === selectedWallet.value) || null,
)
const isSelfSend = computed(() => {
  const own = (ownWallet.value?.sp_address || '').trim().toLowerCase()
  const ownBitmail = (ownWallet.value?.hr_address || '').trim().toLowerCase()
  const typed = (recipient.value || '').trim().toLowerCase()
  if (!typed) return false
  return (
    planSelfSend.value ||
    (!!own && typed === own) ||
    (!!ownBitmail && typed === ownBitmail) ||
    (!!own && !!resolvedSp.value && resolvedSp.value.trim().toLowerCase() === own)
  )
})

// Invalidate a built transaction when any input that affects it changes, so the
// stale hex/Broadcast can't be used and the Build button reappears for a rebuild.
watch(
  [recipient, amount, feeRate, selectedWallet, selectedUtxos, selectedSegwit],
  () => { if (txResult.value) { txResult.value = null; broadcastError.value = null } },
)

// A change to the recipient clears any prior BitMail-resolution result (the
// warning/block only applies to the exact value that was validated).
watch(recipient, () => {
  if (sweeping.value && recipient.value.trim() !== sweepAddress) {
    sweeping.value = false
    sweepNote.value = SWEEP_ENDED
    sweepEnded.value = true
  }
  bitmailWarning.value = ''
  bitmailInvalid.value = false
  // A new recipient is a new question — neither the old resolution nor the
  // verdict on the last build applies to it.
  resolvedSp.value = ''
  planSelfSend.value = false
})

async function loadMempoolUrl() {
  try {
    // Read from the same config the admin's System Settings writes to, so the
    // explorer link matches the configured network (e.g. signet), not mainnet.
    const cfg = await api.getBlindbitConfig(auth.adminkey)
    mempoolUrl.value = (cfg?.mempool_url || 'https://mempool.space').replace(/\/+$/, '')
  } catch (e) {
    // Fallback: try the generic config endpoint, then default
    try {
      const cfg2 = await api.getAppConfig(auth.inkey)
      mempoolUrl.value = (cfg2?.mempool_url || 'https://mempool.space').replace(/\/+$/, '')
    } catch (e2) {
      mempoolUrl.value = 'https://mempool.space'
    }
  }
}

function explorerTxUrl(txid) {
  // mempool.space uses /tx/<txid>; signet uses /signet/tx/<txid> which is
  // already encoded in the configured mempool_url for signet builds.
  return `${mempoolUrl.value}/tx/${txid}`
}

// ── Saved contacts (per-user private address book) ──
const contacts = ref([])
const editingContact = ref(null)
const contactDraft = ref('')
const savingContactValue = ref(false)

async function saveContactValue(c) {
  savingContactValue.value = true
  try {
    await api.spContactUpdate(auth.inkey, c.id, { value: contactDraft.value.trim() })
    editingContact.value = null
    await loadContacts()
  } catch (e) {
    pushToast(e.detail || e.message || 'Could not update that contact.', { type: 'error' })
  } finally {
    savingContactValue.value = false
  }
}

// Derived, not stored: the recipient is set from a picker, a paste, a scan and
// the keyboard, and a flag would have to be cleared in every one of them.
const recipientUnverified = computed(() => {
  const v = (recipient.value || '').trim().toLowerCase()
  if (!v) return false
  const c = contacts.value.find(x => (x.value || '').trim().toLowerCase() === v)
  return !!c && c.kind === 'sp' && c.whispa === false
})
const showContacts = ref(false)
const bitmailWarning = ref('')      // why a BitMail didn't resolve, as the backend put it
const bitmailInvalid = ref(false)   // true → block Build/Send (BitMail didn't resolve)
const bitmailChecking = ref(false)  // resolution in flight
const saveContactLabel = ref('')
const savingContact = ref(false)
// An SP address is a hundred unbroken characters, so it needs a name of its own
// to be saved under; only a BitMail is short enough to stand in for its own
// name. The server refuses the same thing (2026-12-14).
const needsContactName = computed(() =>
  !!recipient.value.trim() && !recipient.value.includes('@') && !saveContactLabel.value.trim())
const recipientIsSaved = computed(() => {
  const v = recipient.value.trim().toLowerCase()
  return !!v && contacts.value.some(c => (c.value || '').trim().toLowerCase() === v)
})
async function loadContacts() {
  try { contacts.value = (await api.spContactsList(auth.inkey)).contacts || [] }
  catch { contacts.value = [] }
}
// Verify a recipient that is a BitMail (name@domain) resolves, before the user
// gets as far as Build. SP/on-chain addresses need no resolution and are always
// valid here.
//
// This used to swallow the error and substitute one blanket line, "this BitMail
// is no longer valid", then block Build/Send. That claim is wrong twice over: a
// DNS outage does not make an address invalid, and a DNSSEC failure is a
// security refusal rather than a stale address — and hard-blocking on a
// transient lookup failure left a perfectly good payment unsendable.
//
// So: show what the backend said, and only block on a verdict about the
// address itself. A 502 means the lookup did not complete, which is not a
// verdict — warn, let them proceed, and the build-time resolve will decide.
async function validateBitmail(value) {
  const v = (value || '').trim()
  bitmailWarning.value = ''
  bitmailInvalid.value = false
  if (!v || !v.includes('@')) return
  bitmailChecking.value = true
  try {
    resolvedSp.value = api.spFromResolve(await api.resolveBip353(auth.inkey, v))
  } catch (e) {
    // No status at all means fetch itself failed — also transient, and its
    // raw "Failed to fetch" is not worth showing anyone.
    const transient = !e.status || e.status >= 500
    bitmailWarning.value = e.detail || (transient
      ? `Couldn’t check ${v} right now — the lookup didn’t complete. The address may be fine; try again in a moment.`
      : e.message)
    bitmailInvalid.value = !transient
  } finally {
    bitmailChecking.value = false
  }
}
async function pickContact(e) {
  const v = e.target.value
  e.target.value = ''   // reset the dropdown to placeholder
  if (!v) return
  recipient.value = v
  await validateBitmail(v)
}
function onRecipientBlur() {
  // Validate typed BitMails when the user leaves the field.
  if (recipient.value.includes('@')) validateBitmail(recipient.value)
}

// QR scanning: fill the recipient from a scanned code and run the same
// validation the manual-entry path gets (BitMail resolution on '@' addresses).
const showScan = ref(false)
function onScanned(value) {
  recipient.value = (value || '').trim()
  showScan.value = false
  if (recipient.value.includes('@')) validateBitmail(recipient.value)
}
async function saveContact() {
  const v = recipient.value.trim()
  if (!v) return
  // A contact is stored per network and only ever offered on that network, so
  // one on the wrong chain is a send that cannot succeed, saved under a name
  // that says it can. The endpoint refuses it too.
  if (chainWarning.value) {
    pushToast(chainWarning.value, { type: 'error' })
    return
  }
  // Don't save a BitMail contact that doesn't resolve — verify first so we never
  // persist an already-dead address the user can't actually send to.
  if (v.includes('@')) {
    await validateBitmail(v)
    if (bitmailInvalid.value) {
      pushToast('This BitMail could not be resolved — contact not saved.', { type: 'error' })
      return
    }
  }
  if (!v.includes('@') && !saveContactLabel.value.trim()) {
    pushToast('Give this address a name.', { type: 'error' })
    return
  }
  savingContact.value = true
  try {
    await api.spContactCreate(auth.inkey, saveContactLabel.value.trim() || v, v)
    saveContactLabel.value = ''
    await loadContacts()
    pushToast('Contact saved.', { type: 'success' })
  } catch (e) {
    pushToast(e.detail || e.message || 'Could not save contact.', { type: 'error' })
  } finally { savingContact.value = false }
}
async function deleteContact(c) {
  try {
    await api.spContactDelete(auth.inkey, c.id)
    await loadContacts()
  } catch (e) { pushToast(e.detail || e.message || 'Could not remove.', { type: 'error' }) }
}

// ── Tabs: swapping the form in and out ────────────────────────────────────
// What the form holds right now, as a snapshot. The persisted subset is the
// first seven fields; the rest is per-tab RESULT and is never written to the
// draft store (a built transaction is signed against a coin set that may have
// moved).
function liveSnap() {
  return {
    source: source.value,
    recipient: recipient.value,
    amount: amount.value,
    memo: memo.value,
    feeChoice: feeChoice.value,
    feeRate: feeRate.value,
    selected: utxos.value.filter((u) => u.selected).map((u) => `${u.txid}:${u.vout}`),
    selectedSegwit: [...selectedSegwit.value],
    txResult: txResult.value,
    segwitBuilt: segwitBuilt.value,
    changeAddress: segwitChange.value,
    buildError: buildError.value,
    broadcastError: broadcastError.value,
    broadcastDone: broadcastDone.value,
    resolvedSp: resolvedSp.value,
    planSelfSend: planSelfSend.value,
    bitmailWarning: bitmailWarning.value,
    bitmailInvalid: bitmailInvalid.value,
    tangoAck: tangoAck.value,
  }
}
const activeTab = computed(() => tabs.value.find((t) => t.id === activeTabId.value))
// A sweep is not something to keep: it fills in the recipient, the coins and the amount
// itself, and the coins it chose may be somewhere else (a Tango, another tab) by the time
// the tab or the draft comes back. Saved without them, the form returns to what it was
// before the sweep. A sweep that has been BUILT is a transaction and is kept as it is in
// a tab; the draft never holds a build, so it drops the sweep either way.
function withoutSweep(snap, { keepBuilt }) {
  if (!sweeping.value || (keepBuilt && snap.txResult)) return snap
  return { ...snap, recipient: '', amount: null, selected: [], selectedSegwit: [] }
}
function saveActiveTab() {
  const t = activeTab.value
  if (t) t.snap = withoutSweep(liveSnap(), { keepBuilt: true })
}

// Put a snapshot on the form. ORDER IS THE WHOLE JOB, because the form is full
// of watchers that clear things when their input changes: the build is dropped
// when the recipient, amount, fee or coins move; a BitMail verdict when the
// recipient does; the Tango acknowledgement when the pairing does; and the
// chain picker wipes the selection when it flips. So the INPUTS go in first,
// a tick lets every one of those fire (the picker's is told to stand down),
// and only then do the RESULTS go in — otherwise a tab comes back with its
// fields and none of the transaction it had built.
async function applySnap(s, { reloadSegwit = false } = {}) {
  restoringDraft = true
  sweeping.value = false; sweepNote.value = ''
  source.value = s.source
  const want = new Set(s.selected)
  utxos.value.forEach((u) => { u.selected = want.has(`${u.txid}:${u.vout}`) })
  selectedSegwit.value = [...s.selectedSegwit]
  recipient.value = s.recipient
  amount.value = s.amount
  memo.value = s.memo || ''
  if (s.feeChoice === 'custom') { feeChoice.value = 'custom'; feeRate.value = s.feeRate }
  else { feeRate.value = s.feeRate; selectFeeTier(s.feeChoice) }
  txResult.value = null; segwitBuilt.value = null; segwitChange.value = null
  buildError.value = null; broadcastError.value = null; broadcastDone.value = null
  showConfirm.value = false
  await nextTick()
  restoringDraft = false
  if (isSegwit.value && (reloadSegwit || !segwitChain.value)) await loadSegwitChain()
  if (isSegwit.value) {
    // Only indices that still exist: a tab cannot resurrect a coin.
    const have = new Set(segwitTotals.value.map((t) => t.index))
    selectedSegwit.value = selectedSegwit.value.filter((i) => have.has(i))
  }
  await nextTick()
  txResult.value = s.txResult; segwitBuilt.value = s.segwitBuilt
  segwitChange.value = s.changeAddress
  buildError.value = s.buildError; broadcastError.value = s.broadcastError
  broadcastDone.value = s.broadcastDone
  resolvedSp.value = s.resolvedSp; planSelfSend.value = s.planSelfSend
  bitmailWarning.value = s.bitmailWarning; bitmailInvalid.value = s.bitmailInvalid
  tangoAck.value = s.tangoAck
}

// Not while a build or broadcast is running: its result lands on whatever the
// form holds when it finishes, which by then would be another tab's.
const tabsLocked = computed(() => tabBusy.value || building.value || broadcasting.value)

async function switchTab(id) {
  if (id === activeTabId.value || tabsLocked.value) return
  const target = tabs.value.find((t) => t.id === id)
  if (!target) return
  tabBusy.value = true
  try {
    saveActiveTab()
    activeTabId.value = id
    await applySnap(target.snap)
  } finally { tabBusy.value = false }
}

async function newTab(src = 'sp') {
  if (tabsLocked.value || tabs.value.length >= MAX_TABS || isSwapFunding.value) return
  tabBusy.value = true
  try {
    saveActiveTab()
    const n = Math.max(0, ...tabs.value.map((t) => t.n)) + 1
    const rec = newTabRecord(src, feeTiers.value?.halfHourFee || 1, n)
    tabs.value.push(rec)
    activeTabId.value = rec.id
    await applySnap(rec.snap, { reloadSegwit: src === 'segwit' })
  } finally { tabBusy.value = false }
}

async function closeTab(id) {
  if (tabsLocked.value || tabs.value.length < 2) return
  const at = tabs.value.findIndex((t) => t.id === id)
  if (at < 0) return
  if (id !== activeTabId.value) {
    tabs.value = tabs.value.filter((t) => t.id !== id)
    return
  }
  // Closing the one in front: its snapshot is dropped, not saved, and its coins
  // are released by the tab no longer existing.
  tabBusy.value = true
  try {
    const rest = tabs.value.filter((t) => t.id !== id)
    const next = rest[Math.min(at, rest.length - 1)]
    tabs.value = rest
    activeTabId.value = next.id
    await applySnap(next.snap)
  } finally { tabBusy.value = false }
}

// Does this tab hold anything worth keeping? Used by the pocket picker: a tab
// without it is changed in place, one with it is KEPT and the picker opens a new
// tab instead.
//
// A TYPED AMOUNT, A BUILT TRANSACTION OR A SENT ONE count; a ticked coin and a
// recipient do NOT. Reported 2026-12-07: with only Tx 1 open, ticking a SegWit coin
// and then pressing the SP button opened a second tab, and a few presses made a
// row of them. A selection is a few taps to redo and flipping already clears it;
// a recipient survives the flip untouched (only the selection and the amount are
// reset), so neither is lost by changing the pocket in place.
//
// A SWEEP THAT HAS NOT BEEN BUILT IS NOT CONTENT either (2026-12-15: *"clicking sweep to
// segwit but not broadcast then clicking Segwit creates new tnx tab, with so many empty
// tabs open"*). Sweep sets an amount, so each Sweep then SegWit left the sweep in its tab
// and opened another, and the new one stayed empty. A sweep is one click to redo; the
// flip drops it (the `source` watcher resets it) exactly as it drops a ticked coin.
const tabHasContent = computed(() =>
  (amount.value !== null && amount.value !== undefined && amount.value !== '' &&
    !(sweeping.value && !txResult.value)) ||
  !!txResult.value || !!broadcastDone.value,
)
// A tab with nothing in it, other than the one in front: what a pocket flip should
// land on before a new one is opened, or the strip fills with empty tabs.
function emptyOtherTab() {
  return tabs.value.find((t) =>
    t.id !== activeTabId.value &&
    !t.snap.broadcastDone && !t.snap.txResult &&
    !(Number(t.snap.amount) > 0) &&
    !(t.snap.selected && t.snap.selected.length) &&
    !(t.snap.selectedSegwit && t.snap.selectedSegwit.length))
}
async function pickSource(s) {
  if (source.value === s || tabsLocked.value) return
  if (tabHasContent.value) {
    const spare = emptyOtherTab()
    if (spare) {
      await switchTab(spare.id)
      if (source.value !== s) source.value = s
      return
    }
    return newTab(s)
  }
  source.value = s
}

// What each tab looks like in the strip. Read off the live form for the one in
// front, and off the snapshot for the rest.
const tabStrip = computed(() =>
  tabs.value.map((t) => {
    const snap = t.id === activeTabId.value ? liveSnap() : t.snap
    const sats = Number(snap.amount) || 0
    return {
      id: t.id,
      n: t.n,
      chain: snap.source === 'segwit' ? 'SegWit' : 'SP',
      amount: sats > 0 ? sats : null,
      done: !!snap.broadcastDone,
      built: !!snap.txResult && !snap.broadcastDone,
    }
  }),
)

// ── The draft (stores/senddraft.js) ───────────────────────────────────────
// Saved as the form changes, put back when the page is entered again — every
// tab, with the one that was in front.
//
// `draftReady` is what keeps the first, empty state of the form from
// overwriting the draft it is about to restore: nothing is saved until the
// restore has run.
let draftReady = false
const PERSISTED = ['source', 'recipient', 'amount', 'memo', 'feeChoice', 'feeRate', 'selected', 'selectedSegwit']
const pickPersisted = (snap) => Object.fromEntries(PERSISTED.map((k) => [k, snap[k]]))
const draftSnapshot = computed(() => {
  const live = withoutSweep(liveSnap(), { keepBuilt: false })
  const list = tabs.value.map((t) => ({
    id: t.id,
    snap: t.id === activeTabId.value ? live : t.snap,
  }))
  // A tab that has been broadcast is not a draft: saving it would bring the
  // same payment back next time, and its coins are spent.
  const kept = list.filter((t) => !t.snap.broadcastDone)
  return {
    tabs: kept.map((t) => pickPersisted(t.snap)),
    active: Math.max(0, kept.findIndex((t) => t.id === activeTabId.value)),
  }
})
function persistDraft() {
  if (!draftReady || !selectedWallet.value) return
  setSendDraft(selectedWallet.value, draftSnapshot.value)
}
watch(draftSnapshot, persistDraft)
watch(broadcastDone, persistDraft)

async function restoreDraft() {
  try {
    const id = selectedWallet.value
    // A prefilled link (a payment request, a swap's funding step) says what to
    // send and wins over whatever was half-typed before.
    if (!id || isSwapFunding.value || route.query.address || route.query.amount) return
    const d = getSendDraft(id)
    if (!d || !d.tabs.length) return
    const keys = await auth.getWalletKeys(id)
    const canSegwit = !!keys?.sweepAccount
    const rate = feeTiers.value?.halfHourFee || 1
    const records = d.tabs.map((t, i) => {
      const rec = newTabRecord('sp', rate, i + 1)
      const segwit = t.source === 'segwit' && canSegwit
      rec.snap = {
        ...rec.snap,
        ...t,
        source: segwit ? 'segwit' : 'sp',
        selectedSegwit: segwit ? t.selectedSegwit : [],
      }
      return rec
    })
    tabs.value = records
    const front = records[Math.min(d.active, records.length - 1)]
    activeTabId.value = front.id
    await applySnap(front.snap)
    // Keys, not coin objects: a coin spent or frozen while away is simply not
    // in the list now, so it cannot come back selected. (applySnap does that
    // for both sides.)
    if (recipient.value.includes('@')) validateBitmail(recipient.value)
  } finally {
    restoringDraft = false
    draftReady = true
  }
}

onMounted(async () => {
  await loadMempoolUrl()
  await loadFeeRates()
  await loadWallets()
  if (selectedWallet.value) await loadUtxos()
  loadContacts()
  startScanWatch()
  // After the wallet's own watcher has settled (it resets the chain picker when
  // the wallet is first set), so the restored choice is the one that stands.
  await nextTick()
  await restoreDraft()
})

// ── Scan-in-progress notice ───────────────────────────────────────────────
// A non-blocking heads-up: while the selected wallet is scanning, its balance
// and coin set can change under the user. Sends still work (the backend
// re-validates coins at build time), but this warns them a failure may just
// mean "coins moved — reselect".
const walletScanning = ref(false)
const scanNoticeDismissed = ref(false)
let scanWatchTimer = null
async function checkScanState() {
  if (!selectedWallet.value) { walletScanning.value = false; return }
  try {
    const p = await api.getScanProgress(auth.inkey, selectedWallet.value)
    walletScanning.value = !!(p && p.active)
  } catch { walletScanning.value = false }
}
function startScanWatch() {
  checkScanState()
  if (scanWatchTimer) clearInterval(scanWatchTimer)
  scanWatchTimer = setInterval(checkScanState, 5000)
}
watch(selectedWallet, () => {
  scanNoticeDismissed.value = false
  // The self-send verdict was about the PREVIOUS wallet's own address.
  planSelfSend.value = false
  checkScanState()
})
onBeforeUnmount(() => { if (scanWatchTimer) clearInterval(scanWatchTimer) })
</script>

<template>
  <div>
    <div style="margin-bottom:24px">
      <h1>Send</h1>
      <p class="text-dim text-sm" style="margin-top:2px">Build and broadcast a Bitcoin transaction</p>
    </div>

    <!-- WHICH POCKET. Both are spendable balances on this wallet and they
         cannot share a transaction, so the choice has to be made before
         anything else on the form means something: a recipient and an amount
         read differently depending on which chain pays them. -->
    <!-- ONE TAB PER TRANSACTION. Build several, broadcast each when ready; a
         coin picked in one is not offered in the others. -->
    <div v-if="!isSwapFunding" class="tx-tabs" role="tablist">
      <div v-for="t in tabStrip" :key="t.id" class="tx-tab"
           :class="{ active: t.id === activeTabId, done: t.done }">
        <button type="button" role="tab" class="tx-tab-main"
                :aria-selected="t.id === activeTabId" :disabled="tabsLocked"
                @click="switchTab(t.id)">
          <span>Tx {{ t.n }}</span>
          <span class="tx-tab-chain">{{ t.chain }}</span>
          <span v-if="t.amount" class="mono tx-tab-amt">{{ fmt(t.amount) }}</span>
          <span v-if="t.done" class="text-green" title="Broadcast">✓</span>
          <span v-else-if="t.built" class="text-orange" title="Built, not yet broadcast">●</span>
        </button>
        <button v-if="tabStrip.length > 1" type="button" class="tx-tab-close"
                title="Close this transaction" :disabled="tabsLocked"
                @click="closeTab(t.id)">✕</button>
      </div>
      <button v-if="tabStrip.length < MAX_TABS" type="button" class="tx-tab-new"
              title="Start another transaction" :disabled="tabsLocked"
              @click="newTab(source)">＋ New</button>
    </div>

    <!-- WHICH POCKET. Choosing the other one while this tab holds something
         opens a new tab rather than throwing it away.
         Beside the two: SWEEP TO SEGWIT, on the Silent Payments side only. It
         was a highlighted card of its own and read as an advert; it belongs with
         the choice of pocket, and the reason is one tiny line under the row,
         shown only once the button has been pressed. -->
    <div v-if="segwitAvailable || source === 'segwit'" style="margin-bottom:20px">
      <div class="flex gap-2" style="flex-wrap:wrap;align-items:center">
        <button class="btn btn-sm" :class="source === 'sp' ? 'btn-primary' : 'btn-ghost'"
                :disabled="tabsLocked" @click="pickSource('sp')">Silent Payments</button>
        <button class="btn btn-sm" :class="source === 'segwit' ? 'btn-primary' : 'btn-ghost'"
                :disabled="tabsLocked" @click="pickSource('segwit')">SegWit</button>
        <button v-if="showSweep" type="button" class="btn btn-sm btn-ghost sweep-btn"
                :disabled="sweepBusy || building" @click="sweepToSegwit">
          {{ sweepBusy ? 'Finding an unused address…' : '→ Sweep to SegWit' }}
        </button>
      </div>
      <p v-if="showSweep && (sweepNote || sweeping)" class="sweep-note" :class="sweepEnded && sweepNote === SWEEP_ENDED ? 'text-amber' : 'text-dim'">{{ sweepNote || SWEEP_EXPLAINER }}</p>
    </div>

    <!-- A Tango undone: a share selected with change, from any round. Top of
         the page and in the tampering alert's colours, because it is the only
         warning here about something that cannot be taken back once the
         transaction is out — and it used to sit below the coin list, off the
         bottom of the screen, where the selection that caused it had already
         scrolled away. -->
    <div v-if="tangoPairing && !broadcastDone" class="alert alert-warn"
         style="margin-bottom:20px;border-color:var(--red,#ff5f56);background:rgba(255,95,86,.08)">
      <div style="display:flex;align-items:flex-start;gap:10px">
        <span style="font-size:18px;line-height:1">⛔</span>
        <div style="flex:1;min-width:0">
          <strong style="color:var(--red,#ff5f56)">{{ TANGO_UNDO_TITLE }}</strong>
          <div class="text-sm" style="margin-top:4px">{{ TANGO_UNDO_NOTE }}</div>
          <label class="text-sm" style="margin-top:8px;display:flex;align-items:center;gap:8px">
            <input type="checkbox" v-model="tangoAck" />
            {{ TANGO_UNDO_ACK }}
          </label>
        </div>
      </div>
    </div>

    <div v-if="walletScanning && !scanNoticeDismissed" class="card"
         style="border:1px solid rgba(234,179,8,.4);background:rgba(234,179,8,.07);margin-bottom:20px">
      <div class="card-body" style="display:flex;align-items:flex-start;gap:12px;flex-wrap:wrap">
        <span style="font-size:18px">⏳</span>
        <div style="flex:1;min-width:220px">
          <strong>This wallet is scanning</strong>
          <div class="text-sm text-dim" style="margin-top:3px">
            Its balance and available coins may change while the scan runs. You can still send — if a build fails, refresh your UTXOs and reselect, then try again.
          </div>
        </div>
        <button class="btn btn-ghost btn-sm" @click="scanNoticeDismissed = true">Dismiss</button>
      </div>
    </div>

    <div v-if="isSwapFunding" class="card" style="border:1px solid rgba(34,197,94,.4);background:rgba(34,197,94,.06);margin-bottom:20px">
      <div class="card-body" style="display:flex;align-items:flex-start;gap:12px;flex-wrap:wrap">
        <span style="font-size:20px">⚡</span>
        <div style="flex:1;min-width:220px">
          <strong class="text-green">Funding a Lightning swap</strong>
          <div class="text-sm text-dim" style="margin-top:3px">
            You're sending on-chain to Boltz to receive <strong>{{ swapLnAmount ? swapLnAmount.toLocaleString() : '—' }} sats</strong> on Lightning. Send the exact amount and fee shown below; once Boltz sees the payment it pays your Lightning invoice. The recipient address and amount are pre-filled — review your coin selection before broadcasting.
          </div>
        </div>
      </div>
    </div>

    <div v-if="selectedWallet && !hasKeys" class="card" style="border:1px solid rgba(249,115,22,.5);background:rgba(249,115,22,.06);margin-bottom:20px">
      <div class="card-body" style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
        <span style="font-size:20px">🔑</span>
        <div style="flex:1;min-width:200px"><strong>Keys must be recovered first.</strong></div>
        <router-link :to="{ name: 'wallets', query: { recover: selectedWallet } }" class="btn btn-primary btn-sm">🔑 Recover Keys</router-link>
      </div>
    </div>

    <!-- Success state -->
    <div v-if="broadcastDone" class="card">
      <div class="card-body" style="text-align:center;padding:48px 24px">
        <div style="font-size:40px;margin-bottom:16px">✓</div>
        <h2 class="text-green" style="margin-bottom:8px">Transaction Broadcast!</h2>
        <p class="text-dim text-sm" style="margin-bottom:16px">Your transaction has been submitted to the network.</p>
        <div class="mono text-orange" style="font-size:11px;word-break:break-all;background:var(--bg);border:1px solid var(--border);border-radius:var(--radius);padding:10px;margin-bottom:16px">
          {{ broadcastDone }}
        </div>
        <div style="display:flex;flex-direction:column;gap:10px;align-items:center">
          <a :href="explorerTxUrl(broadcastDone)" target="_blank" rel="noopener noreferrer" class="btn btn-primary">
            🔍 View on block explorer
          </a>
          <button class="btn btn-ghost" @click="reset">Send Another</button>
        </div>
      </div>
    </div>

    <!-- Built TX (full-width, above the grid) so the Broadcast action is visible
         without scrolling past the form + UTXO list. Shown ABOVE the grid; the
         form/UTXO selection stay visible below for review. -->
    <template v-if="!broadcastDone">
      <div v-if="txResult" class="card" style="margin-bottom:20px;border:1px solid rgba(34,197,94,.4)">
        <div class="card-header">
          <h2>Built Transaction</h2>
          <span class="badge badge-green">Ready to broadcast</span>
        </div>
        <div class="card-body" style="display:flex;flex-direction:column;gap:12px">
          <div class="tx-detail-row"><span>Amount</span><span class="text-orange mono">{{ fmt(txResult.amount) }}</span></div>
          <div class="tx-detail-row"><span>Fee</span><span class="mono">{{ fmt(txResult.fee) }}</span></div>
          <div class="tx-detail-row"><span>Fee rate</span><span class="mono">{{ txResult.fee_rate_used }} sat/vB</span></div>
          <div class="tx-detail-row"><span>Change</span><span class="mono">{{ fmt(txResult.change) }}</span></div>
          <div class="tx-detail-row"><span>Size</span><span class="mono">~{{ txResult.vsize }} vB</span></div>
          <div class="hex-box">
            <div class="mono text-orange" style="word-break:break-all;font-size:10px;max-height:80px;overflow-y:auto">{{ txResult.tx_hex }}</div>
          </div>
          <div class="flex gap-2">
            <button class="btn btn-ghost btn-sm" @click="copyText(txResult.tx_hex)">⎘ Copy Hex</button>
            <button class="btn btn-ghost btn-sm" @click="discardBuilt">✕ Discard</button>
            <button class="btn btn-success" @click="showConfirm = true">↗ Broadcast</button>
          </div>
          <div v-if="broadcastError" class="alert alert-error">⚠ {{ broadcastError }}</div>
        </div>
      </div>

      <div class="send-grid">
      <!-- Left: form -->
      <div style="display:flex;flex-direction:column;gap:16px">
        <div class="card">
          <div class="card-header"><h2>Transaction Details</h2></div>
          <div class="card-body" style="display:flex;flex-direction:column;gap:14px">
            <div class="field">
              <label v-if="isSwapFunding">Swap destination (Boltz lockup — locked)</label>
              <label v-else>Recipient (payment code, on-chain address, or BitMail)</label>
              <div v-if="!isSwapFunding && contacts.length" class="flex gap-2 items-center" style="flex-wrap:wrap;margin-bottom:4px">
                <select class="input sc-pick" @change="pickContact($event)">
                  <option value="">— Saved contacts —</option>
                  <option v-for="c in contacts.filter(x => !x.unreadable)" :key="c.id" :value="c.value">{{ c.label }}{{ c.kind === 'bitmail' ? ' ✉' : '' }}</option>
                </select>
                <a href="#" class="text-xs text-dim" @click.prevent="showContacts = !showContacts">Manage</a>
              </div>
              <div class="recipient-row">
                <input
                  class="input"
                  v-model="recipient"
                  @blur="onRecipientBlur"
                  :readonly="isSwapFunding"
                  :style="isSwapFunding ? 'opacity:.75;cursor:not-allowed' : ''"
                  placeholder="sp1q… / tsp1q… / bc1q… / alice@domain.com" />
                <button
                  v-if="!isSwapFunding && SCAN_ENABLED"
                  type="button"
                  class="btn btn-ghost btn-sm scan-btn"
                  title="Scan a QR code"
                  @click="showScan = true">▦ Scan</button>
              </div>
              <div v-if="bitmailChecking" class="text-dim text-xs" style="margin-top:6px">Checking BitMail…</div>
              <div v-if="bitmailWarning" class="alert alert-warn" style="margin-top:6px">
                ⚠ {{ bitmailWarning }}
              </div>
              <!-- A saved address no live WhiSPa wallet holds. Said here and
                   not only in the picker, because this is the last screen
                   before coins leave and the picker is long closed. -->
              <div v-if="recipientUnverified" class="alert alert-warn" style="margin-top:6px">
                {{ CONTACT_UNVERIFIED }}
              </div>
              <!-- Wrong chain. Refused rather than warned: there is no version
                   of this that works, and it is the one mistake here with no
                   feedback of any kind — it would build, sign, broadcast and
                   confirm, and the recipient would never see it. -->
              <div v-if="chainWarning" class="alert alert-error" style="margin-top:6px">
                ⛔ {{ chainWarning }}
              </div>
              <div v-if="!isSwapFunding && recipient.trim() && !recipientIsSaved" class="flex gap-2 items-center" style="margin-top:6px;flex-wrap:wrap">
                <input class="input sc-label" v-model="saveContactLabel" :placeholder="recipient.includes('@') ? 'Label (optional, e.g. Alice)' : 'Name (e.g. Alice)'" maxlength="40" />
                <button class="btn btn-ghost btn-sm" :disabled="savingContact || bitmailChecking || bitmailInvalid || !!chainWarning || needsContactName" @click="saveContact">★ Save contact</button>
              </div>
              <p v-if="isSwapFunding" class="text-dim text-xs" style="margin:4px 0 0">
                This must go to the exact Boltz address for your swap — it can't be changed. Editing or sending elsewhere would forfeit the funds without completing the swap.
              </p>
            </div>
            <div class="field">
              <label>Amount (sats)</label>
              <input
                class="input send-amt"
                v-model.number="amount"
                @input="sweeping = false"
                type="number"
                min="0"
                step="1"
                inputmode="numeric"
                :readonly="isSwapFunding"
                :style="isSwapFunding ? 'opacity:.75;cursor:not-allowed' : ''"
                placeholder="100000" />
              <p v-if="isSwapFunding" class="text-dim text-xs" style="margin:4px 0 0">
                Exact amount required by Boltz (includes swap fees). Don't change it.
              </p>
              <!-- Dial the amount without typing it. Runs 0..maxSendable —
                   the selection minus its fee — because a slider whose own
                   maximum lands in "amount + fee exceeds your coins" is a
                   strange control. It changes the amount and NOTHING else:
                   picking coins stays the user's job, and a slider that
                   quietly selected more of them would undo the coin control
                   this screen is built around. Hidden while a swap is
                   funding, where the amount is Boltz's and not a choice. -->
              <div v-if="!isSwapFunding" class="amt-slider">
                <input
                  type="range"
                  min="0"
                  :max="sliderTop"
                  step="1"
                  :disabled="sliderTop <= 0"
                  :value="sliderValue"
                  @input="sweeping = false; amount = Number($event.target.value) || null" />
                <div class="amt-slider-ends">
                  <span class="text-dim text-xs">0</span>
                  <button
                    type="button"
                    class="btn btn-ghost btn-sm"
                    :disabled="sliderTop <= 0"
                    @click="sweeping = false; amount = sliderTop">
                    {{ sliderTop > 0 ? 'All ' + fmt(sliderTop) : '—' }}
                  </button>
                </div>
              </div>
            </div>
            <!-- A note to yourself. Kept on this device and in your backup; it is
                 not in the transaction and the recipient never sees it. Not
                 offered while a swap is funding, where the payment is Boltz's. -->
            <div v-if="!isSwapFunding" class="field">
              <label>Memo <span class="text-dim text-xs">(optional)</span></label>
              <input
                class="input"
                v-model="memo"
                type="text"
                :maxlength="MEMO_MAX"
                autocomplete="off"
                placeholder="What is this payment for?" />
              <span class="text-dim text-xs">{{ memoLength(memo) }}/{{ MEMO_MAX }}</span>
            </div>
            <div class="field">
              <label>Fee Rate</label>
              <div v-if="feeTiers" class="fee-tiers">
                <button
                  v-for="(meta, key) in feeTierLabels"
                  :key="key"
                  type="button"
                  class="fee-tier"
                  :class="{ active: feeChoice === key }"
                  @click="selectFeeTier(key)"
                  :disabled="!feeTiers[key]"
                >
                  <span class="ft-label">{{ meta.label }}</span>
                  <span class="ft-rate">{{ feeTiers[key] }} sat/vB</span>
                  <span class="ft-hint">{{ meta.hint }}</span>
                </button>
                <button
                  type="button"
                  class="fee-tier"
                  :class="{ active: feeChoice === 'custom' }"
                  @click="selectFeeTier('custom')"
                >
                  <span class="ft-label">Custom</span>
                  <span class="ft-rate">{{ feeChoice === 'custom' ? feeRate + ' sat/vB' : '—' }}</span>
                  <span class="ft-hint">set manually</span>
                </button>
              </div>
              <input
                v-if="!feeTiers || feeChoice === 'custom'"
                class="input"
                v-model.number="feeRate"
                type="number" min="0.01" step="0.1"
                :placeholder="feeTiers ? 'sat/vB' : 'sat/vB (live rates unavailable)'"
                style="margin-top:8px"
              />
              <span v-if="feeTiers?.source === 'fallback'" class="text-dim text-xs">Live rates unavailable — showing defaults. You can set a custom rate.</span>
              <!-- Their own node may relay below 1 sat/vB; almost nothing else
                   will. Saying so is the difference between a deliberate
                   choice and a transaction that quietly goes nowhere. -->
              <div v-if="feeRate > 0 && feeRate < 1" class="text-xs" style="color:var(--orange,#f97316);margin-top:4px">
                ⚠ {{ feeRate }} sat/vB is below the 1 sat/vB minimum most nodes relay at.
                Your own node will accept it, but the transaction may not propagate and
                could stay unconfirmed for a long time.
              </div>
              <div v-if="estimatedFee > 0" class="fee-estimate" :class="{ over: feeExceedsFunds || selectionTooSmall }">
                <span>Estimated fee</span>
                <span class="mono">≈ {{ fmt(estimatedFee) }}</span>
                <span class="fe-detail">{{ feeRate }} sat/vB · ~{{ estimatedVsize }} vB</span>
              </div>
              <div v-if="estimatedFee > 0" class="fee-estimate">
                <span>Max sendable</span>
                <span class="mono">{{ maxSendable > 0 ? '≈ ' + fmt(maxSendable) : 'nothing' }}</span>
              </div>
              <!-- Most specific first: a selection that can never clear the dust
                   limit also reads as "amount too small", and telling someone to
                   retype an amount that has no valid value wastes their time. -->
              <div v-if="selectionTooSmall" class="text-xs" style="color:#ff7b72;margin-top:4px">
                <template v-if="maxSendable > 0">
                  ⚠ These coins leave {{ fmt(maxSendable) }} after the fee — under the
                  {{ fmt(DUST_SATS) }} sat dust limit, so they can't fund any payment at
                  this fee rate. Select more coins, or wait for a lower fee.
                </template>
                <template v-else>
                  ⚠ These coins don't cover the {{ fmt(estimatedFee) }} sat fee.
                </template>
              </div>
              <div v-else-if="belowDust" class="text-xs" style="color:#ff7b72;margin-top:4px">
                ⚠ {{ fmt(Number(amount)) }} is below the {{ fmt(DUST_SATS) }} sat dust
                limit. An output that small costs more to spend than it holds, and the
                network may refuse to relay it.
              </div>
              <div v-else-if="feeExceedsFunds" class="text-xs" style="color:#ff7b72;margin-top:4px">
                ⚠ Amount + fee ({{ fmt(Number(amount) + estimatedFee) }}) exceeds selected UTXOs ({{ fmt(selectedTotal) }}) — the most they can send is {{ fmt(maxSendable) }}.
              </div>
            </div>
          </div>
        </div>

        <!-- Paying yourself. A warning rather than a block: consolidating is a
             real reason to do it, it just should not happen by accident. -->
        <div v-if="isSelfSend" class="alert alert-warn" style="display:flex;align-items:flex-start;gap:10px">
          <span style="font-size:18px;line-height:1">⚠</span>
          <div style="flex:1">
            <strong>This is your own address</strong>
            <div class="text-sm text-dim" style="margin-top:2px;overflow-wrap:anywhere">
              {{ recipient.trim() }} is this wallet's own address. It works, but it
              costs a fee and links the coins you spend to the new output on-chain.
              Send elsewhere unless you meant to consolidate.
            </div>
          </div>
        </div>

        <div v-if="buildError" class="alert alert-error">⚠ {{ buildError }}</div>

        <button v-if="!txResult" class="btn btn-primary" style="align-self:flex-start" :disabled="!canBuild || building || !hasKeys" @click="buildTransaction">
          <span v-if="building" class="spinner" style="border-top-color:#000"></span>
          {{ building ? 'Building…' : 'Build Transaction' }}
        </button>
      </div>

      <!-- Right: UTXO selection -->
      <div class="card">
        <div class="card-header">
          <h2>Select coins</h2>
          <span v-if="selectedInputCount" class="text-orange text-sm mono">{{ fmt(selectedTotal) }}</span>
        </div>
        <div v-if="heldElsewhere > 0" class="text-dim text-xs" style="padding:8px 16px 0">
          {{ heldElsewhere }} {{ heldElsewhere === 1 ? 'coin is' : 'coins are' }} in other transactions and not shown here.
        </div>
        <!-- THE ONE PART THAT DIFFERS. Everything else on this page — the
             recipient, the amount and its slider, the fee tiers, the summary,
             Build and the review — is the same control whichever side is
             paying. An SP coin is an outpoint; a SegWit holding is an address
             that spends every payment under it at once. -->
        <div class="card-body" style="padding:0">
          <div v-if="loadingUtxos || (isSegwit && segwitLoading)" class="flex items-center gap-2 text-dim" style="padding:24px">
            <span class="spinner"></span> Loading…
          </div>
          <div v-else-if="!selectedWallet" class="text-dim text-sm" style="padding:24px">Select a wallet first.</div>
          <div v-else-if="isSegwit && !segwitXprv" class="text-dim text-sm" style="padding:24px">
            This wallet predates SegWit addresses. Set them up from its card on Wallets.
          </div>
          <div v-else-if="isSegwit && !segwitTotals.length" class="text-dim text-sm" style="padding:24px">None</div>
          <div v-else-if="isSegwit && !availableSegwit.length" class="text-dim text-sm" style="padding:24px">Every SegWit coin is in another transaction.</div>
          <div v-else-if="isSegwit" class="utxo-list">
            <label v-for="t in availableSegwit" :key="t.address" class="utxo-item"
                   :class="{ selected: selectedSegwit.includes(t.index) }">
              <input type="checkbox" :checked="selectedSegwit.includes(t.index)"
                     @change="toggleSegwit(t.index)" />
              <div class="utxo-info">
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                  <span class="mono text-orange" style="font-size:12px;font-weight:600">{{ fmt(t.sats) }}</span>
                  <span v-if="segwitLabelOf(t.address)" class="utxo-label-badge">🏷 {{ segwitLabelOf(t.address) }}</span>
                  <span v-else class="text-dim" style="font-size:10px;font-style:italic">unlabeled</span>
                  <span v-if="t.utxoCount > 1" class="text-dim" style="font-size:10px">{{ t.utxoCount }} payments</span>
                </div>
                <span class="mono text-dim" style="font-size:10px">{{ t.address }}</span>
              </div>
            </label>
          </div>
          <div v-else-if="!utxos.length" class="text-dim text-sm" style="padding:24px">No unspent coins. Scan the blockchain first.</div>
          <div v-else-if="!availableUtxos.length" class="text-dim text-sm" style="padding:24px">Every coin is in another transaction.</div>
          <div v-else class="utxo-list">
            <label v-for="u in availableUtxos" :key="u.txid+':'+u.vout" class="utxo-item" :class="{ selected: u.selected }">
              <!-- @click, not @change: v-model's own change listener runs first and
                   the browser runs microtasks between listeners, so by the time a
                   @change handler turned the sweep off, Vue had already re-applied
                   it for the new selection (seen in Chromium: untick one coin and the
                   amount moved). Click fires before the change. -->
              <input type="checkbox" v-model="u.selected" @click="sweeping = false" />
              <div class="utxo-info">
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                  <span class="mono text-orange" style="font-size:12px;font-weight:600">{{ fmt(u.amount) }}</span>
                  <span v-if="u.label" class="utxo-label-badge">🏷 {{ u.label }}</span>
                  <span v-else class="text-dim" style="font-size:10px;font-style:italic">unlabeled</span>
                  <span v-if="u.suspected_dust" class="utxo-dust-badge" title="Suspected dust attack">⚠ dust?</span>
                </div>
                <span class="mono text-dim" style="font-size:10px">{{ u.txid?.slice(0,10) }}…:{{ u.vout }}</span>
              </div>
            </label>
          </div>
        </div>
      </div>

      <!-- Mixed labels warning (privacy) -->
      <div v-if="!tangoPairing && mixedLabels" class="alert alert-warn" style="margin-top:14px;display:flex;align-items:flex-start;gap:10px">
        <span style="font-size:18px;line-height:1">⚠</span>
        <div style="flex:1">
          <strong>Mixed coin labels selected</strong>
          <div class="text-sm text-dim" style="margin-top:2px">
            Combining coins from different identities in one transaction links them on-chain — chain analysis can deduce they belong to the same wallet, reducing your privacy. Currently mixing: <strong>{{ mixedLabels.join(', ') }}</strong>.
          </div>
        </div>
      </div>

      <!-- Multi-input caution (privacy) — softer, fires when 2+ inputs share a label -->
      <div v-else-if="!tangoPairing && multiInputSelected" class="alert alert-info" style="margin-top:14px;display:flex;align-items:flex-start;gap:10px">
        <span style="font-size:18px;line-height:1">ⓘ</span>
        <div style="flex:1">
          <strong>Spending {{ selectedUtxos.length }} coins together</strong>
          <div class="text-sm text-dim" style="margin-top:2px">
            Any transaction that spends multiple UTXOs links them on-chain — observers can infer they belong to the same wallet. Spend fewer inputs, or send separately, if you'd rather not link these coins.
          </div>
        </div>
      </div>
    </div>

    </template>

    <!-- Manage saved contacts -->
    <!-- card-header and card-body, like every other modal on this page. It was
         bare children of .card, which carries no padding of its own — so the
         heading and every row sat against the border. And the row centred its
         two columns, which put Use and Remove at a different height in each
         one, because the left column grows by a line for a verification notice
         and another for the editor. Top-aligned, they line up down the list. -->
    <div v-if="showContacts" class="modal-overlay" @click.self="showContacts = false">
      <div class="card modal" style="max-width:440px">
        <div class="card-header">
          <h2 style="font-size:18px">Saved contacts</h2>
          <button class="btn btn-ghost btn-sm btn-icon" title="Close"
                  @click="showContacts = false">✕</button>
        </div>
        <div class="card-body">
          <div v-if="!contacts.length" class="text-dim text-sm">No saved contacts yet. Enter a recipient and tap “Save contact”.</div>
          <div v-for="c in contacts" :key="c.id" class="sc-item">
            <div class="sc-row">
              <div class="sc-main">
                <div class="text-sm sc-name"><b>{{ c.label }}</b> <span class="text-dim text-xs">{{ c.kind === 'bitmail' ? '✉ BitMail' : 'SP' }}</span></div>
                <div v-if="c.unreadable" class="text-xs text-amber sc-value">
                  This address cannot be read. Use Change address to enter it again.
                </div>
                <div v-else class="mono text-xs text-dim sc-value">{{ c.value }}</div>
                <!-- What the server can honestly say. It cannot tell a wallet
                     that is gone from a recipient who never used WhiSPa, so
                     neither does this. -->
                <div v-if="c.kind === 'sp' && c.whispa === true" class="text-xs text-green" style="margin-top:2px">
                  {{ CONTACT_VERIFIED }}
                </div>
                <div v-else-if="c.kind === 'sp' && c.whispa === false" class="text-xs text-amber" style="margin-top:2px">
                  {{ CONTACT_UNVERIFIED }}
                </div>
              </div>
              <div class="sc-actions">
                <button v-if="!c.unreadable" class="btn btn-ghost btn-sm" @click="recipient = c.value; showContacts = false">Use</button>
                <button class="btn btn-ghost btn-sm" @click="deleteContact(c)">Remove</button>
              </div>
            </div>
            <!-- Full width, under both columns. Inside the left one the address
                 field had whatever was left beside two buttons. -->
            <div v-if="editingContact === c.id" class="sc-edit">
              <input class="input mono" v-model="contactDraft"
                     placeholder="sp1… or name@domain" :maxlength="CONTACT_VALUE_MAX" autocapitalize="off" autocomplete="off" />
              <button class="btn btn-primary btn-sm" :disabled="savingContactValue || !contactDraft.trim()"
                      @click="saveContactValue(c)">
                {{ savingContactValue ? 'Saving…' : 'Save' }}
              </button>
              <button class="btn btn-ghost btn-sm" @click="editingContact = null">Cancel</button>
            </div>
            <button v-else class="btn btn-ghost btn-sm sc-change"
                    @click="editingContact = c.id; contactDraft = c.value">
              Change address
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- Broadcast confirm modal -->
    <div v-if="showConfirm && txResult" class="modal-overlay" @click.self="showConfirm = false">
      <div class="card modal" style="max-width:400px">
        <div class="card-header"><h2>Confirm Broadcast</h2></div>
        <div class="card-body" style="display:flex;flex-direction:column;gap:12px">
          <div class="tx-detail-row"><span>Amount</span><span class="text-orange mono">{{ fmt(txResult.amount) }}</span></div>
          <div class="tx-detail-row"><span>Recipient</span><span class="mono" style="font-size:11px;word-break:break-all">{{ txResult.recipient }}</span></div>
          <div class="tx-detail-row"><span>Fee</span><span class="mono">{{ fmt(txResult.fee) }} ({{ txResult.fee_rate_used }} sat/vB)</span></div>
          <div v-if="clampMemo(memo)" class="tx-detail-row"><span>Memo</span><span style="font-size:12px;word-break:break-word;text-align:right">{{ clampMemo(memo) }}</span></div>
          <!-- Last chance, and the first place a typed BitMail can be caught:
               planSelfSend comes from what /tx/prepare actually resolved. -->
          <div v-if="planSelfSend" class="alert alert-warn" style="margin-top:4px">
            ⚠ <strong>This pays your own wallet.</strong> It costs a fee and links
            the coins you spend to the new output on-chain.
          </div>
          <div class="flex gap-2 justify-between" style="margin-top:8px">
            <button class="btn btn-ghost" @click="showConfirm = false">Cancel</button>
            <button class="btn btn-success" :disabled="broadcasting" @click="broadcastTransaction">
              <span v-if="broadcasting" class="spinner"></span>
              {{ broadcasting ? 'Broadcasting…' : 'Confirm Broadcast' }}
            </button>
          </div>
        </div>
      </div>
    </div>

    <QrScanModal :show="showScan" @close="showScan = false" @scanned="onScanned" />
  </div>
</template>

<style scoped>
.send-amt { max-width: 160px; align-self: flex-start; }
.recipient-row { display: flex; gap: 8px; align-items: stretch; }
.recipient-row .input { flex: 1 1 auto; min-width: 0; }
.recipient-row .scan-btn { flex: 0 0 auto; white-space: nowrap; }
.sc-pick { max-width: 220px; }
.sc-label { max-width: 200px; }
.sc-item { padding: 12px 0; border-bottom: 1px solid var(--border); }
.sc-item:first-child { padding-top: 0; }
.sc-item:last-child { border-bottom: none; padding-bottom: 0; }
.sc-row { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.sc-main { flex: 1 1 auto; min-width: 0; }
.sc-value { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* A name saved before an address needed one can be the address itself: unbroken
   and over a hundred characters, which has to wrap rather than push the row wide. */
.sc-name { overflow-wrap: anywhere; }
.sc-actions { flex: 0 0 auto; display: flex; gap: 6px; }
/* Reads as a link under the address rather than as a third button beside the
   other two, which at this width would wrap. */
.sc-change { margin-top: 6px; padding-left: 0; padding-right: 0; }
.sc-edit { display: flex; gap: 8px; margin-top: 8px; flex-wrap: wrap; }
.sc-edit .input { flex: 1 1 200px; min-width: 0; font-size: 12px; }
.fee-tiers { display: grid; grid-template-columns: repeat(auto-fit, minmax(96px,1fr)); gap: 8px; }
.fee-tier {
  display: flex; flex-direction: column; gap: 2px; align-items: flex-start;
  padding: 10px 12px; border: 1px solid var(--border, #1f2a27); border-radius: 10px;
  background: rgba(255,255,255,.02); cursor: pointer; text-align: left;
  transition: border-color .15s, background .15s;
}
/* One tab per transaction. A <button> does not inherit the page's text colour
   (it defaults to buttontext, black), so each states `color` itself. */
/* Same weight as the pocket buttons beside it, in the accent colour so it is not
   read as a third pocket: .btn-ghost sets both properties, so the selector is doubled. */
.btn.sweep-btn { margin-left: 6px; border-color: var(--orange); color: var(--orange); background: var(--orange-bg); }
.btn.sweep-btn:hover:not(:disabled) { border-color: var(--orange); color: var(--orange); }
.sweep-note { margin: 6px 0 0; font-size: 11px; line-height: 1.4; }
.tx-tabs { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 14px; }
.tx-tab { display: inline-flex; align-items: stretch; border: 1px solid var(--border, #1f2d29); border-radius: var(--radius, 8px); background: var(--bg-card, transparent); }
.tx-tab.active { border-color: var(--orange, #f7931a); background: rgba(247,147,26,.08); }
.tx-tab-main, .tx-tab-close, .tx-tab-new { background: none; border: 0; color: var(--text, inherit); font: inherit; cursor: pointer; }
.tx-tab-main { display: inline-flex; align-items: center; gap: 8px; padding: 7px 12px; font-size: 13px; font-weight: 600; }
.tx-tab-chain { font-size: 10px; font-weight: 500; color: var(--dim, #8a9b94); }
.tx-tab-amt { font-size: 11px; font-weight: 500; color: var(--orange, #f7931a); }
.tx-tab-close { padding: 0 10px 0 2px; font-size: 11px; color: var(--dim, #8a9b94); }
.tx-tab-close:hover:not(:disabled) { color: var(--text, inherit); }
.tx-tab-new { padding: 7px 12px; font-size: 13px; color: var(--dim, #8a9b94); border: 1px dashed var(--border, #1f2d29); border-radius: var(--radius, 8px); }
.tx-tab-new:hover:not(:disabled) { color: var(--text, inherit); }
.tx-tab-main:disabled, .tx-tab-close:disabled, .tx-tab-new:disabled { opacity: .5; cursor: not-allowed; }
.fee-tier:hover:not(:disabled) { border-color: var(--border-bright, #2c3d38); }
.fee-tier.active { border-color: var(--orange, #f7931a); background: rgba(247,147,26,.08); }
.fee-tier:disabled { opacity: .4; cursor: not-allowed; }
.fee-tier .ft-label { font-size: 13px; font-weight: 600; }
.fee-tier .ft-rate  { font-size: 12px; font-family: var(--mono, monospace); color: var(--orange, #f7931a); }
.fee-tier .ft-hint  { font-size: 10px; color: var(--dim, #8a9b94); }
.fee-estimate {
  display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap;
  margin-top: 10px; padding: 8px 12px; border-radius: 8px;
  background: rgba(247,147,26,.06); border: 1px solid rgba(247,147,26,.2);
  font-size: 13px;
}
.fee-estimate.over { background: rgba(255,123,114,.06); border-color: rgba(255,123,114,.3); }
.fee-estimate .mono { font-weight: 600; color: var(--orange, #f7931a); }
.fee-estimate .fe-detail { font-size: 11px; color: var(--dim, #8a9b94); margin-left: auto; }
.toggle-label { display: flex; align-items: center; gap: 8px; font-size: 13px; cursor: pointer; color: var(--text-dim); }
.toggle-label input { accent-color: var(--orange); width: 14px; height: 14px; }
.tx-detail-row { display: flex; justify-content: space-between; align-items: center; gap: 1rem; font-size: 13px; padding: 6px 0; border-bottom: 1px solid var(--border); }
.tx-detail-row:last-child { border-bottom: none; }
.tx-detail-row span:first-child { color: var(--text-dim); flex-shrink: 0; }
.tx-detail-row span:last-child { text-align: right; min-width: 0; }
.hex-box { background: var(--bg); border: 1px solid var(--border); border-radius: var(--radius); padding: 10px 12px; }
.utxo-list { max-height: 400px; overflow-y: auto; }
.utxo-item { display: flex; align-items: center; gap: 10px; padding: 12px 16px; border-bottom: 1px solid var(--border); cursor: pointer; transition: background .1s; }
.utxo-item:last-child { border-bottom: none; }
.utxo-item:hover { background: var(--surface-2); }
.utxo-item.selected { background: var(--orange-bg); }
.utxo-item input { accent-color: var(--orange); width: 14px; height: 14px; flex-shrink: 0; }
.utxo-info { display: flex; flex-direction: column; gap: 2px; flex: 1; }

.send-grid { display: grid; gap: 20px; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); align-items: start; }
/* A grid track's minimum is its content's min-content, so one unbroken string
   (a pasted address in the own-address warning) widened the left column and
   left the coin list two pixels wide. minmax(0, 1fr) plus min-width:0 lets
   the column stay its share and the text wrap inside it. */
.send-grid > * { min-width: 0; }
.send-grid .alert { overflow-wrap: anywhere; }
@media (max-width: 768px) { .send-grid { grid-template-columns: minmax(0, 1fr); } }

.utxo-dust-badge {
  display: inline-flex; align-items: center;
  font-family: var(--font-mono); font-size: 10px;
  background: rgba(249, 115, 22, 0.1); color: #f97316;
  border: 1px solid rgba(249, 115, 22, 0.4); border-radius: 3px;
  padding: 1px 6px; letter-spacing: .04em;
}
.utxo-label-badge {
  display: inline-flex; align-items: center;
  font-family: var(--font-mono); font-size: 10px;
  background: var(--orange-bg); color: var(--orange);
  border: 1px solid var(--orange-dim); border-radius: 3px;
  padding: 1px 6px; letter-spacing: .04em;
}
.alert-warn {
  background: rgba(249, 115, 22, 0.08);
  border: 1px solid rgba(249, 115, 22, 0.3);
  color: var(--text);
  border-radius: var(--radius);
  padding: 12px 14px;
}

/* The amount slider. The browser's default range control is grey and flat
   against a dark card, so the track and thumb are drawn here — both WebKit
   and Firefox pseudo-elements, since they do not share one. */
.amt-slider { margin-top: 8px; }
.amt-slider input[type="range"] {
  width: 100%;
  appearance: none;
  -webkit-appearance: none;
  background: transparent;
  cursor: pointer;
}
.amt-slider input[type="range"]:disabled { cursor: not-allowed; opacity: .45; }
.amt-slider input[type="range"]::-webkit-slider-runnable-track {
  height: 4px; border-radius: 2px; background: var(--border);
}
.amt-slider input[type="range"]::-moz-range-track {
  height: 4px; border-radius: 2px; background: var(--border);
}
.amt-slider input[type="range"]::-webkit-slider-thumb {
  appearance: none; -webkit-appearance: none;
  width: 18px; height: 18px; border-radius: 50%;
  background: var(--orange); border: 2px solid var(--bg);
  /* Centres the thumb on the 4px track: half the thumb, less half the track. */
  margin-top: -7px;
}
.amt-slider input[type="range"]::-moz-range-thumb {
  width: 18px; height: 18px; border-radius: 50%;
  background: var(--orange); border: 2px solid var(--bg);
}
.amt-slider-ends {
  display: flex; align-items: center; justify-content: space-between;
  margin-top: 2px;
}
</style>
