#!/usr/bin/env node
// check:send — four things about the Send page and the Tango banner that each
// broke in a way nothing else could see (all reported 2026-11-13).
//
//  1. A BitMail typed on the SEGWIT side must become an address BEFORE
//     /plain/prepare and the builder see it. They took the raw `name@domain`
//     and refused it as an invalid bech32 address, while the same BitMail
//     worked from Silent Payments (whose /tx/prepare resolves it). Both clients.
//  2. A half-built Send must survive leaving the page — in memory only.
//  3. A Tango connection request must be visible from any page, not only as a
//     badge on a tab inside the Tango page.
//  4. The BitMail "resolve an address" card is last on its page.
//  5. The Send page builds SEVERAL transactions at once, in tabs, and a coin one
//     tab holds is not offered by another (reported 2026-11-13).
//
// These were all driven in Chromium against the built app when they were fixed
// (stubbed backend, real router, real views); this is the part of that which
// can be kept as a source-side tripwire. Comments are stripped before any
// assertion — the trap check:stealth and check:backup both documented.

import { readFileSync } from 'node:fs';

let failed = 0;
function ok(name, cond, detail) {
  if (cond) console.log(`  ok   ${name}`);
  else { failed++; console.log(`  FAIL ${name}`); if (detail) console.log(`         ${detail}`); }
}
const strip = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--[\s\S]*?-->/g, '').replace(/\/\/[^\n]*/g, '');
const read = (rel) => strip(readFileSync(new URL('../' + rel, import.meta.url), 'utf8'));
const fnBody = (src, startMarker) => {
  const at = src.indexOf(startMarker);
  return at < 0 ? '' : src.slice(at, at + 6000);
};

console.log('a BitMail is resolved before the SegWit builder sees it');
for (const [who, file, marker] of [
  ['the web', 'src/views/SendView.vue', 'async function buildSegwitTransaction'],
  ['the phone', 'src/screens/SendScreen.tsx', 'const buildSegwit = useCallback'],
]) {
  const body = fnBody(read(file), marker);
  const resolveAt = body.indexOf('resolveBip353');
  const prepareAt = body.indexOf('preparePlainSpend');
  ok(`${who} resolves an "@" recipient`,
    /includes\('@'\)/.test(body) && resolveAt > -1);
  ok(`${who} resolves it BEFORE /plain/prepare`,
    resolveAt > -1 && prepareAt > resolveAt,
    'prepare takes an address, not a BitMail');
  ok(`${who} passes the resolved destination to the prepare and the builder`,
    /preparePlainSpend\([\s\S]{0,200}\bdestination,/.test(body) &&
      /buildSignedPlainTx\(\{\s*destination,/.test(body),
    'the raw recipient text must not reach either');
}

console.log('a half-built Send survives leaving the page, in memory only');
{
  const store = read('src/stores/senddraft.js');
  ok('the draft store never touches web storage',
    !/localStorage|sessionStorage|indexedDB/.test(store),
    'which coins and who to pay is not something to leave in a profile');
  ok('and does not keep the built transaction',
    !/tx_hex|txResult|segwitBuilt/.test(store));
  const sv = read('src/views/SendView.vue');
  ok('SendView restores after the wallet settles and saves only once it has',
    /await nextTick\(\)\s*await restoreDraft\(\)/.test(sv) && /draftReady = true/.test(sv));
  ok('a prefilled link or swap funding wins over a draft',
    /isSwapFunding\.value \|\| route\.query\.address \|\| route\.query\.amount/.test(sv));
  ok('flipping the chain picker does not wipe a restore in progress',
    /if \(restoringDraft\) return/.test(sv));
  ok('a broadcast and Send Another both rewrite it from what is left',
    /watch\(broadcastDone, persistDraft\)/.test(sv) &&
      /function reset\(\)[\s\S]{0,700}persistDraft\(\)/.test(sv),
    'it is a list of tabs now: clearing it would drop the OTHER tabs');
  ok('a tab that has been broadcast is not saved as a draft',
    /filter\(\(t\) => !t\.snap\.broadcastDone\)/.test(sv));
  ok('signing out clears every draft',
    /clearAllSendDrafts\(\)/.test(read('src/stores/auth.js')));
}

console.log('a Tango connection request is visible from any page');
{
  const w = read('src/stores/tangowatch.js');
  ok('the watcher counts incoming requests and announces new ones',
    /export const tangoRequests/.test(w) && /payjoinListContacts/.test(w) &&
      /_knownRequests/.test(w));
  const app = read('src/App.vue');
  ok('the banner links straight to the Partners tab, off the Tango page',
    /tangoRequests > 0 && route\.name !== 'tango'/.test(app) &&
      /query: \{ tab: 'connections' \}/.test(app));
  ok('the nav badge counts requests as well as rounds',
    /tangoPending \+ tangoRequests/.test(app));
  const tv = read('src/views/TangoView.vue');
  ok('TangoView opens on Partners for that link',
    /route\.query\.tab === 'connections'/.test(tv));
  ok('and tells the watcher after approving or declining',
    (tv.match(/refreshTangoWatch\(\)/g) || []).length >= 3);
}

console.log('the BitMail resolve card is last');
{
  const b = read('src/views/BitMailView.vue');
  const tpl = b.slice(b.indexOf('<template>'));
  const resolveAt = tpl.indexOf('Resolve Address');
  ok('it comes after the request history',
    resolveAt > tpl.indexOf('Your Request History') && tpl.indexOf('Your Request History') > 0);
  ok('and nothing with a card follows it but its own result',
    (tpl.slice(resolveAt).match(/class="card"/g) || []).length === 1,
    'the result card is the one that belongs to it');
}

console.log('the Send page builds several transactions at once, and a coin is in one');
{
  const sv = read('src/views/SendView.vue');
  const store = read('src/stores/senddraft.js');
  ok('the hold is DERIVED from the other tabs, never stored',
    /const reservedSp = computed\(/.test(sv) && /const reservedSegwit = computed\(/.test(sv) &&
      /otherTabs\.value/.test(sv),
    'a stored hold can leak; a derived one is released by the tab closing');
  ok('the lists, the totals and the selection all read what is AVAILABLE here',
    /v-for="u in availableUtxos"/.test(sv) && /v-for="t in availableSegwit"/.test(sv) &&
      /availableUtxos\.value\.reduce/.test(sv) && /availableSegwit\.value\.reduce/.test(sv) &&
      /const selectedUtxos = computed\(\(\) =>\s*availableUtxos/.test(sv));
  ok('a broadcast tab keeps its hold',
    !/reservedSp[\s\S]{0,300}broadcastDone/.test(sv),
    'the chain index can lag the mempool');
  ok('results go onto the form AFTER a tick, inputs before it',
    /await nextTick\(\)\s*txResult\.value = s\.txResult/.test(sv),
    'the form is full of watchers that clear a build when an input moves');
  ok('the chain picker keeps a tab that has something in it',
    /if \(tabHasContent\.value\) \{[\s\S]{0,260}return newTab\(s\)/.test(sv),
    'flipping it used to wipe the build');
  ok('a ticked coin or a typed recipient alone does not make the picker open another tab',
    (() => {
      const body = (sv.match(/const tabHasContent = computed\(\(\) =>([\s\S]*?)\n\)/) || [])[1] || '';
      return body.includes('amount.value') && body.includes('txResult.value') && body.includes('broadcastDone.value') &&
        !/selectedInputCount|selectedSegwit|recipient/.test(body);
    })(),
    'reported 2026-12-07: ticking a SegWit coin and pressing SP spawned a tab each time');
  ok('no switching while a build or broadcast is running',
    /const tabsLocked = computed\(\(\) => tabBusy\.value \|\| building\.value \|\| broadcasting\.value\)/.test(sv) &&
      /if \(id === activeTabId\.value \|\| tabsLocked\.value\) return/.test(sv),
    'a result lands on whatever the form holds when it finishes');
  ok('a second SegWit build steps past a change address another tab uses',
    /taken\.has\(changeAddress\)/.test(sv) && /nextReceiveAddress\(/.test(sv));
  ok('a swap funding stays a single transaction',
    /v-if="!isSwapFunding" class="tx-tabs"/.test(sv) && /isSwapFunding\.value\) return/.test(sv));
  ok('the draft keeps every tab and still no built transaction',
    /tabs: tabs\.map/.test(store) && !/tx_hex|txResult|segwitBuilt/.test(store));
  ok('a tab button states its own text colour',
    /\.tx-tab-main[^{]*\{[^}]*color: var\(--text/.test(read('src/views/SendView.vue')) ||
      /\.tx-tab-main, \.tx-tab-close, \.tx-tab-new \{[^}]*color: var\(--text/.test(readFileSync(new URL('../src/views/SendView.vue', import.meta.url), 'utf8')),
    'a <button> defaults to buttontext, black on a dark card');
}

// THE PHONE'S "★ Save contact" SAVES (2026-11-21: "clicking Save contact after
// entering it on Send screen doesn't save it: you have to enter label and click
// Save"). It was a toggle that opened a label field and a second Save button, so
// the button named for the action did not do it. The web's has always saved
// straight away with an optional label; the phone is that now.
{
  const ss = read('src/screens/SendScreen.tsx');
  ok('the phone has no toggle in front of saving a contact',
    !/showSaveContact|setShowSaveContact/.test(ss),
    'a button called Save contact must be the one that saves');
  ok('the button that says Save contact is the one wired to onSaveContact',
    /onPress=\{onSaveContact\}[\s\S]{0,260}★ Save contact/.test(ss));
  ok('the label is optional only for a BitMail; an address needs a name (2026-12-14)',
    /createContact\(inkey, contactLabel\.trim\(\) \|\| value, value\)/.test(ss) &&
      /Label \(optional/.test(ss) &&
      /!value\.includes\('@'\) && !contactLabel\.trim\(\)/.test(ss) &&
      /disabled=\{savingContact \|\| !!chainWarning \|\| needsContactName\}/.test(ss));
  {
    const sv = read('src/views/SendView.vue');
    ok('web: saving an address with no name is refused, and the button says so',
      /!v\.includes\('@'\) && !saveContactLabel\.value\.trim\(\)/.test(sv) &&
        /needsContactName/.test(sv) && /Give this address a name\./.test(sv));
    ok('web: a long name in Manage wraps instead of stretching the row',
      /\.sc-name \{ overflow-wrap: anywhere; \}/.test(sv) && /class="text-sm sc-name"/.test(sv));
  }
  ok('it is offered only for an address not already saved',
    /saveable && !alreadySaved \? \(\s*<View style=\{styles\.saveContactRow\}/.test(ss));
}

// SWEEP TO SEGWIT (2026-12-05, replacing a generic "Sweep all" the same day).
//
// Moves every Silent Payments coin to the wallet's own next UNUSED SegWit
// address. The amount follows the fee until the person edits the amount or the
// selection. Ways it goes wrong without anything failing: the address comes
// from somewhere that is not a walk of the chain's history (so it may be used);
// it picks from a list that includes frozen or held coins; it keeps following
// after a hand edit; the coin tick-box turns it off from @change (v-model's own
// listener runs first and the browser runs microtasks between listeners, so Vue
// re-applied the sweep for the new selection and the amount moved under the
// person's hand - seen in Chromium); it appears on the SegWit side; it is added
// to the slider, which must set an amount and nothing else; and the old generic
// button comes back.
console.log('sweep to SegWit');
{
  const sv = read('src/views/SendView.vue');
  const svRaw = readFileSync(new URL('../src/views/SendView.vue', import.meta.url), 'utf8');
  const ss = read('src/screens/SendScreen.tsx');
  const sweepWeb = fnBody(sv, 'async function sweepToSegwit');
  ok('the web has the Sweep to SegWit button wired to sweepToSegwit',
    /@click="sweepToSegwit"/.test(sv) && /Sweep to SegWit/.test(sv));
  ok('the generic Sweep all is gone from both clients',
    !/sweepAll|Sweep all/.test(sv) && !/sweepAll|Sweep all/.test(ss));
  ok('the web puts the button in the pocket-picker row, and says why in one tiny line',
    /pickSource\('segwit'\)[\s\S]{0,400}class="btn btn-sm btn-ghost sweep-btn"/.test(sv) &&
      /v-if="showSweep && \(sweepNote \|\| sweeping\)" class="sweep-note" :class="sweepEnded && sweepNote === SWEEP_ENDED \? 'text-amber' : 'text-dim'">\{\{ sweepNote \|\| SWEEP_EXPLAINER \}\}/.test(sv) &&
      /\.sweep-note \{[^}]*font-size: 11px/.test(svRaw));
  ok('the explainer names the unexposed key and the quantum attack, on both clients',
    /public key is[\s\S]{0,40}not exposed[\s\S]{0,40}unlikely quantum attack/.test(sv.replace(/['+\s]+/g, ' ')) &&
      /public key is[\s\S]{0,40}not exposed[\s\S]{0,40}unlikely quantum attack/.test(ss.replace(/['+\s]+/g, ' ')));
  ok('there is no highlighted card for it any more', !/sweep-card|sweepCard/.test(svRaw) && !/sweepCard/.test(ss));
  ok('the web shows it only on the Silent Payments side',
    /source\.value === 'sp' && segwitAvailable\.value/.test(sv) && /v-if="showSweep"/.test(sv));
  ok('the address is walked from the chain history, never taken from a stored guess',
    /loadPlainChain\(/.test(sweepWeb) && /nextReceiveAddress\(/.test(sweepWeb) && /api\.getPlainPreview/.test(sweepWeb));
  ok('the web steps past an address another tab already uses', /otherTabs\.value/.test(sweepWeb) && /taken\.has/.test(sweepWeb));
  ok('the web picks only from the list the form already filters (not frozen, held or reserved)',
    /availableUtxos\.value/.test(sweepWeb) && !/utxos\.value\.filter/.test(sweepWeb));
  ok('the web amount follows the fee while sweeping',
    /watch\(\(\) => \(sweeping\.value \? maxSendable\.value/.test(sv) && /amount\.value = maxSendable\.value/.test(sv));
  ok('the web turns it off on a hand edit of the amount, the slider, All, and the coin tick-box',
    /@input="sweeping = false"/.test(sv) && /@input="sweeping = false; amount =/.test(sv) &&
      /@click="sweeping = false; amount = sliderTop"/.test(sv) &&
      /type="checkbox" v-model="u\.selected" @click="sweeping = false"/.test(sv));
  ok('the coin tick-box does NOT use @change for it',
    !/v-model="u\.selected" @change/.test(sv),
    'v-model\'s listener runs first; Vue re-applies the sweep before @change turns it off');
  ok('the web turns it off for a SegWit coin, a chain flip, reset and a tab switch',
    /function toggleSegwit\(index\) \{\s*sweeping\.value = false/.test(sv) &&
      /watch\(source, \(\) => \{[\s\S]{0,420}\n  sweeping\.value = false; sweepNote\.value = ''/.test(sv) &&
      /function reset\(\) \{\s*sweeping\.value = false/.test(sv) &&
      /async function applySnap\([^)]*\) \{\s*restoringDraft = true\s*sweeping\.value = false/.test(sv));
  const sweepPhone = fnBody(ss, 'const sweepToSegwit = useCallback');
  ok('the phone has the Sweep to SegWit button, on the Silent Payments side only',
    /onPress=\{sweepToSegwit\}/.test(ss) && /source === 'sp' && canSweepSegwit/.test(ss) && /sourceRow[\s\S]{0,1800}onPress=\{sweepToSegwit\}/.test(ss));
  ok('the phone walks the chain for the address and picks from the coins it lists',
    /loadPlainChain\(/.test(sweepPhone) && /nextReceiveAddress\(/.test(sweepPhone) && /utxos\.map\(utxoKey\)/.test(sweepPhone));
  ok('the phone amount follows the fee while sweeping',
    /if \(!sweeping\) return;[\s\S]{0,500}setAmount\(String\(maxSendable\)\)/.test(ss));
  ok('the phone turns it off on a coin, the amount field and the slider',
    /toggleSegwit = useCallback\(\(index: number\) => \{\s*setSweeping\(false\)/.test(ss) &&
      /toggleUtxo = useCallback\(\(u: api\.Utxo\) => \{\s*setSweeping\(false\)/.test(ss) &&
      /onChangeText=\{\(t\) => \{\s*setSweeping\(false\);\s*setAmount\(t\.replace/.test(ss) &&
      /onChange=\{\(sats\) => \{\s*setSweeping\(false\)/.test(ss));
  // A sweep is to this wallet's own unused SegWit address (2026-12-14: "end the sweep
  // when recipient changes. issue a warning that you are no longer sweeping to own
  // wallet"). Replacing the recipient by any route ends it and says so.
  ok('the web ends the sweep when the recipient stops being the swept address, and says so',
    /let sweepAddress = ''/.test(sv) && /sweepAddress = address\s+sweepEnded\.value = false\s+recipient\.value = address/.test(sv) &&
      /watch\(recipient, \(\) => \{\s*if \(sweeping\.value && recipient\.value\.trim\(\) !== sweepAddress\) \{\s*sweeping\.value = false\s*sweepNote\.value = SWEEP_ENDED/.test(sv) &&
      /const SWEEP_ENDED = 'You are no longer sweeping to your own wallet\.'/.test(sv));
  ok('the phone ends it the same way, whatever sets the recipient',
    /sweepAddressRef\.current = swept;\s*setRecipient\(swept\)/.test(ss) &&
      /if \(sweeping && recipient\.trim\(\) !== sweepAddressRef\.current\) \{\s*setSweeping\(false\);\s*setSweepNote\(SWEEP_ENDED\)/.test(ss) &&
      /const SWEEP_ENDED = 'You are no longer sweeping to your own wallet\.'/.test(ss));
  ok('the warning is shown in the warning colour on both',
    /sweepEnded && sweepNote === SWEEP_ENDED \? 'text-amber'/.test(sv) && /sweepNoteWarn/.test(ss));
  // 2026-12-15: a sweep that has not been built is not "content", or Sweep then SegWit left
  // the sweep in its tab and opened another, again and again; and an empty spare tab is
  // reused before a new one is opened.
  ok('the web does not count an unbuilt sweep as content for the pocket picker',
    /!\(sweeping\.value && !txResult\.value\)/.test(sv));
  ok('the web reuses an empty tab before opening a new one',
    /function emptyOtherTab\(\)/.test(sv) && /const spare = emptyOtherTab\(\)[\s\S]{0,200}switchTab\(spare\.id\)[\s\S]{0,200}return newTab\(s\)/.test(sv));
  ok('the phone can cancel a sweep, and discard a built transaction from the review',
    /const cancelSweep = useCallback\(\(\) => \{\s*setSweeping\(false\);[\s\S]{0,200}setRecipient\(''\);\s*setAmount\(''\);\s*setSelected\(new Set\(\)\)/.test(ss) &&
      /onPress=\{cancelSweep\}/.test(ss) && /Cancel sweep/.test(ss) &&
      /onPress=\{reset\}[\s\S]{0,120}Discard transaction/.test(ss));
  // 2026-12-19: the swept address stayed after the coins went to a Tango, and the
  // Wallet card showed coins a Tango was holding as free.
  ok('leaving a sweep by the pocket flip takes the address it filled with it, and only that address',
    /if \(sweeping\.value && !restoringDraft && recipient\.value\.trim\(\) === sweepAddress\) recipient\.value = ''/.test(sv));
  ok('a sweep is not saved into a tab (unbuilt) or the draft (ever)',
    /function withoutSweep\(snap, \{ keepBuilt \}\)/.test(sv) &&
      /t\.snap = withoutSweep\(liveSnap\(\), \{ keepBuilt: true \}\)/.test(sv) &&
      /const live = withoutSweep\(liveSnap\(\), \{ keepBuilt: false \}\)/.test(sv));
  ok('both Wallet screens show what is free and say what a Tango holds',
    /const spendable = \(w\) => Math\.max\(0, \(w\.balance \?\? 0\) - inTango\(w\)\)/.test(read('src/views/WalletsView.vue')) &&
      /In Tango: \{\{ fmt\(inTango\(w\)\) \}\}/.test(read('src/views/WalletsView.vue')) &&
      /spWallet\.balance - inTango/.test(read('src/screens/WalletScreen.tsx')) &&
      /In Tango: \{hidden/.test(read('src/screens/WalletScreen.tsx')));
  ok('the slider module knows nothing about sweeping',
    !/sweep/i.test(read('src/services/sendAmount.ts')));
}

console.log('the dust field refuses a negative');
{
  const dm = read('src/components/DustThresholdModal.vue');
  ok('a negative or fractional value is refused with a message, not sent',
    /!Number\.isInteger\(value\) \|\| value < 0/.test(dm) && /Enter a whole number, 0 or more\./.test(dm));
  ok('the ceiling is the server\'s 10,000, as on the phone',
    /MAX_DUST = 10000/.test(dm) && /value > MAX_DUST/.test(dm) && /Maximum is 10,000 sats\./.test(dm));
  ok('the field stops the minus and exponent keys', /\['-', '\+', 'e', 'E', '\.'\]\.includes\(e\.key\)/.test(dm));
}

console.log('a built transaction can be discarded, and the sweep line waits for the click');
{
  const sv = read('src/views/SendView.vue');
  ok('the built card has a Discard that drops the build and keeps the form',
    /@click="discardBuilt">✕ Discard/.test(sv) &&
      /function discardBuilt\(\) \{\s*txResult\.value = null; segwitBuilt\.value = null/.test(sv));
  ok('the sweep explainer is not shown until the button has been pressed',
    !/v-if="showSweep" class="text-dim sweep-note"/.test(sv));
}

console.log('a pasted address cannot squeeze the coin list');
{
  const sv = read('src/views/SendView.vue');
  ok('the two columns are minmax(0, 1fr), so content cannot widen a track',
    /\.send-grid \{[^}]*grid-template-columns: minmax\(0, 1fr\) minmax\(0, 1fr\)/.test(sv) &&
      /\.send-grid > \* \{ min-width: 0; \}/.test(sv));
  ok('the own-address warning wraps the address it prints',
    /overflow-wrap:anywhere">\s*\{\{ recipient\.trim\(\) \}\} is this/.test(sv) && /\.send-grid \.alert \{ overflow-wrap: anywhere; \}/.test(sv));
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed — Send resolves a BitMail on both sides, keeps a draft, builds several transactions in tabs, sweeps, and a Tango request shows from anywhere');
process.exit(failed ? 1 : 0);
