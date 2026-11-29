// Hold src/services/tango.ts to the Python reference.
//
//   node scripts/check-tango-signing.mjs [path/to/tango.json]
//
// Vectors from siLNt helpers/_tango_fixtures.py. Regenerate after any change
// to the amounts, the output ordering or the derivation — on either side.
//
// WHY THIS ONE IS STRICT ABOUT AMOUNTS. Tango's whole claim is that both mixed
// outputs are the same. A client whose arithmetic drifts by a satoshi does not
// make a weaker mix; it makes two outputs an observer can tell apart, which is
// a PayJoin with nobody being paid, sold as privacy. So the denomination, both
// changes, both fee shares and `clean` are all compared, not just the total.
//
// Signatures are verified against the sighash rather than compared: BIP-340
// uses random aux data.

import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { pathToFileURL } from 'node:url';

register('./ts-resolve.mjs', import.meta.url);

const FIXTURES = process.argv[2] || '../../siLNt/fixtures/tango.json';

let failed = 0;
function ok(name, cond, detail = '') {
  console.log((cond ? '  ok   ' : '  FAIL ') + name);
  if (!cond) {
    if (detail) console.log('         ' + detail);
    failed++;
  }
}

const t = await import(
  pathToFileURL(new URL('../src/services/tango.ts', import.meta.url).pathname).href
);
const sp = await import(
  pathToFileURL(new URL('../src/services/spSign.ts', import.meta.url).pathname).href
);
const { schnorr } = await import('@noble/curves/secp256k1');
const { toHex, fromHex } = sp;

const data = JSON.parse(readFileSync(new URL(FIXTURES, import.meta.url), 'utf8'));

for (const c of data.cases) {
  console.log('\n' + c.name);
  const e = c.expected;
  const aIn = c.a.inputs;
  const bIn = c.b.inputs;
  const all = [...aIn, ...bIn];

  // ── the amounts, every one of them ──
  let amounts;
  try {
    amounts = t.plan(aIn, bIn, c.denom, c.fee_rate, c.pieces || 1);
  } catch (err) {
    ok('plan', false, String(err));
    continue;
  }
  for (const f of ['denom', 'pieces', 'share', 'a_in', 'b_in', 'a_change',
                   'b_change', 'a_fee', 'b_fee', 'fee', 'vsize', 'clean']) {
    ok(f, amounts[f] === e[f], `js ${amounts[f]} py ${e[f]}`);
  }
  ok('both sides get the same amount', amounts.denom === e.denom);
  ok('the arithmetic balances',
    amounts.a_in + amounts.b_in
      === 2 * amounts.denom + amounts.a_change + amounts.b_change + amounts.fee);
  ok('the pieces add up to the denomination',
    amounts.share * amounts.pieces === amounts.denom);

  // ── each side derives one output per piece, plus change ──
  const pieces = c.pieces || 1;
  const aOut = t.deriveOwnOutputs(c.a.scan_secret, fromHex(c.a.spend_pub), all,
    !!amounts.a_change, pieces);
  const bOut = t.deriveOwnOutputs(c.b.scan_secret, fromHex(c.b.spend_pub), all,
    !!amounts.b_change, pieces);
  // Order matters here, unlike in the transaction: the k-th script must be the
  // k-th counter on both sides, or a client that derived its pieces in another
  // order would still agree on the SET and disagree with its own next round.
  ok('A derives every mixed output',
    JSON.stringify(aOut.mix.map(toHex)) === JSON.stringify(e.a_mix_spks),
    `js ${aOut.mix.map(toHex)} py ${e.a_mix_spks}`);
  ok('B derives every mixed output',
    JSON.stringify(bOut.mix.map(toHex)) === JSON.stringify(e.b_mix_spks),
    `js ${bOut.mix.map(toHex)} py ${e.b_mix_spks}`);
  ok('a side derives exactly one script per piece',
    aOut.mix.length === pieces && bOut.mix.length === pieces);
  ok('A change script', (aOut.change ? toHex(aOut.change) : null) === e.a_change_spk);
  ok('B change script', (bOut.change ? toHex(bOut.change) : null) === e.b_change_spk);
  // Every script this round actually has must be distinct. Counting absent
  // change as a placeholder made this pass two and fail two for no reason —
  // a clean round has two scripts, not four. With pieces it also catches the
  // real mistake: deriving every coin at k=0, which pays one address twice.
  const present = [...aOut.mix.map(toHex), ...bOut.mix.map(toHex)];
  if (aOut.change) present.push(toHex(aOut.change));
  if (bOut.change) present.push(toHex(bOut.change));
  ok('every script in this round is distinct',
    new Set(present).size === present.length, present.join(' '));
  ok('a side with no change derived none',
    (!!aOut.change === !!amounts.a_change) && (!!bOut.change === !!amounts.b_change));

  // ── the transaction ──
  const asm = t.assemble(all, amounts, aOut.mix, bOut.mix, aOut.change, bOut.change);
  ok('input order is canonical',
    JSON.stringify(asm.vin.map((i) => `${i.txid}:${i.vout}`)) ===
      JSON.stringify(e.input_order));
  ok('output values match', JSON.stringify(asm.vout.map((o) => o.value)) ===
      JSON.stringify(e.output_values));
  ok('output scripts match', JSON.stringify(asm.vout.map((o) => toHex(o.script))) ===
      JSON.stringify(e.output_scripts));
  ok('the unsigned transaction is identical', asm.unsignedHex === e.unsigned_tx,
    `js ${asm.unsignedHex}\n         py ${e.unsigned_tx}`);
  // 2*pieces of them, all the same size. The COUNT matters as much as the
  // value: a round where one side took three coins and the other one would be
  // two sides an observer can tell apart.
  ok('every side gets the same number of identical coins',
    asm.vout.filter((o) => o.value === amounts.share).length === 2 * pieces,
    `${asm.vout.filter((o) => o.value === amounts.share).length} at ${amounts.share}`);

  // ── sighashes and signatures ──
  const ordered = t.canonical(all);
  const digests = ordered.map((_i, n) =>
    sp.taprootSighash(asm.vin, asm.vout, n, asm.amounts, asm.scripts));
  ok('every sighash matches',
    JSON.stringify(digests.map(toHex)) === JSON.stringify(e.sighashes));

  for (const [who, party, mine, idx] of [
    ['A', c.a, aIn, e.a_indices], ['B', c.b, bIn, e.b_indices],
  ]) {
    const sigs = t.signOwnInputs(asm, all, mine, party.spend_secret);
    ok(`${who} signs exactly its own inputs`,
      JSON.stringify(Object.keys(sigs).map(Number).sort((x, y) => x - y)) ===
        JSON.stringify(idx));
    let good = true;
    for (const [n, hex] of Object.entries(sigs)) {
      if (!schnorr.verify(fromHex(hex), digests[Number(n)],
                          fromHex(ordered[Number(n)].pub_key))) good = false;
    }
    ok(`every ${who} signature verifies`, good);
  }
}

// ── what each side refuses to sign ───────────────────────────────────────────

// Run over a one-piece round AND a multi-piece one. The refusals that matter
// most for pieces — a substituted script, a side left with the wrong number of
// coins — cannot fire on a round that has one each.
for (const c of [
  data.cases[0],
  data.cases.find((x) => (x.pieces || 1) > 1),
].filter(Boolean)) {
  const pieces = c.pieces || 1;
  console.log(`\nguards (${pieces} piece${pieces > 1 ? 's' : ''} a side)`);
  const aIn = c.a.inputs, bIn = c.b.inputs, all = [...aIn, ...bIn];
  const amounts = t.plan(aIn, bIn, c.denom, c.fee_rate, pieces);
  const aOut = t.deriveOwnOutputs(c.a.scan_secret, fromHex(c.a.spend_pub), all, !!amounts.a_change, pieces);
  const bOut = t.deriveOwnOutputs(c.b.scan_secret, fromHex(c.b.spend_pub), all, !!amounts.b_change, pieces);

  const base = {
    side: 'a', inputs: all, mine: aIn, amounts,
    aMix: aOut.mix, bMix: bOut.mix, aChange: aOut.change, bChange: bOut.change,
    expectMix: aOut.mix, expectChange: aOut.change,
    committed: aIn, denom: c.denom, feeRate: c.fee_rate, pieces,
  };

  let err = null;
  try { t.checkBeforeSigning(base); } catch (e2) { err = e2; }
  ok('an honest round passes A\'s checks', err === null, String(err));

  err = null;
  try {
    t.checkBeforeSigning({ ...base, side: 'b', mine: bIn, committed: bIn,
      expectMix: bOut.mix, expectChange: bOut.change });
  } catch (e2) { err = e2; }
  ok('an honest round passes B\'s checks', err === null, String(err));

  const refuses = (name, opts, match) => {
    let e3 = null;
    try { t.checkBeforeSigning(opts); } catch (x) { e3 = x; }
    ok(name, e3 !== null && new RegExp(match).test(e3.message),
      e3 ? e3.message : 'it was accepted');
  };

  // The one that matters: unequal outputs are not a weaker mix, they are no
  // mix at all. The server would have to lie about the plan to get here.
  refuses('A refuses a round where the two shares differ',
    { ...base, amounts: { ...amounts, denom: amounts.denom + 1 } },
    'this device computes|does not pay both sides the same');

  refuses('A refuses a fee it did not compute',
    { ...base, amounts: { ...amounts, fee: amounts.fee + 1000 } },
    'this device computes');

  refuses('A refuses a share sent to a script it did not derive',
    { ...base, aMix: aOut.mix.map((m, i) =>
        i === 0 ? fromHex('5120' + 'ff'.repeat(32)) : m) },
    'not going to the addresses this device derived');

  // Swapping one of A's pieces for another of A's own is still a substitution:
  // it leaves A with fewer coins than the round planned, and the count is what
  // the extra readings are made of.
  if (pieces > 1) {
    refuses('A refuses one of its pieces being replaced by another of its own',
      { ...base, aMix: aOut.mix.map(() => aOut.mix[0]) },
      'not going to the addresses this device derived');
  }

  refuses('A refuses change sent somewhere else',
    { ...base, aChange: fromHex('5120' + 'ee'.repeat(32)) },
    'change is not going where');

  refuses('A refuses coins it did not choose',
    { ...base, committed: [{ ...aIn[0], vout: aIn[0].vout + 9 }] },
    'not the ones you chose');

  refuses('A refuses its own coin listed at the wrong amount',
    { ...base, committed: [{ ...aIn[0], amount: aIn[0].amount + 1 }] },
    'wrong amount');

  // The attack the check is actually for, in its real shape: the server swaps
  // one of A's coins for ANOTHER of A's coins. Same amount, so every sum still
  // balances; same key, so this device holds a tweak for it and would sign it
  // without complaint. Nothing but the committed list can catch this, and the
  // committed list only catches it if it came from the device. Handing back the
  // server's own set here — which is what the PayJoin screen did — makes the
  // comparison trivially true and this substitution invisible.
  {
    const swapped = { ...aIn[0], txid: 'a'.repeat(63) + '1', vout: 3 };
    const tampered = [swapped, ...aIn.slice(1)];
    refuses('A refuses one of its coins swapped for another of its own',
      { ...base, inputs: [...tampered, ...bIn], mine: tampered, committed: aIn },
      'not the ones you chose');
    // And the same substitution sails through when the check is fed the
    // server's set as its own record. This asserts the hole exists, so that
    // anyone tempted to pass `mine` again can see what it costs.
    let slipped = null;
    try {
      t.checkBeforeSigning({
        ...base, inputs: [...tampered, ...bIn], mine: tampered, committed: tampered,
      });
    } catch (x) { slipped = x; }
    ok('and comparing the server\'s set to itself would have let it through',
      slipped === null, slipped ? slipped.message : '');
  }

  // The wire set carries no tweaks, by design.
  const wire = aIn.map(({ priv_key_tweak, ...rest }) => rest);
  err = null;
  try {
    t.signOwnInputs(t.assemble(all, amounts, aOut.mix, bOut.mix, aOut.change, bOut.change),
      all, wire, c.a.spend_secret);
  } catch (e2) { err = e2; }
  ok('the wire input set alone cannot be signed',
    err !== null && /no tweak for it/.test(err.message),
    err ? err.message : 'it was signed');

  const rejoined = t.withLocalTweaks(wire, aIn.map((i) => ({
    txid: i.txid, vout: i.vout, priv_key_tweak: i.priv_key_tweak, pub_key: i.pub_key,
  })));
  err = null;
  try {
    t.signOwnInputs(t.assemble(all, amounts, aOut.mix, bOut.mix, aOut.change, bOut.change),
      all, rejoined, c.a.spend_secret);
  } catch (e2) { err = e2; }
  ok('and it can once this device\'s tweaks are joined back on', err === null,
    err ? err.message : '');

  err = null;
  try {
    t.deriveOwnOutputs(c.a.scan_secret, fromHex(c.b.spend_pub), all, false);
  } catch (e2) { err = e2; }
  const forged = err ? null : t.deriveOwnOutputs(c.a.scan_secret, fromHex(c.b.spend_pub), all, false);
  ok('A cannot derive B\'s output with its own scan key',
    forged === null || toHex(forged.mix) !== toHex(bOut.mix));
}

// ── the coin labels, and the pairing a client must refuse ────────────────────
// The backend writes these labels; the clients read them and refuse the one
// combination that undoes a round. A prefix that drifted by a character would
// stop refusing anything while every other check here still passed.

console.log('\nlabels');
{
  const L = data.labels;
  ok('the mixed share is named after the counterparty',
    t.mixLabel('alice') === L.mix, `js ${t.mixLabel('alice')} vs py ${L.mix}`);
  ok('so is the change',
    t.changeLabel('alice') === L.change,
    `js ${t.changeLabel('alice')} vs py ${L.change}`);
  ok('an unnamed round still names its coins',
    t.mixLabel(null) === L.bare_mix && t.changeLabel('') === L.bare_change);
  ok('the day distinguishes two rounds with one person',
    t.mixLabel('alice', '2026-09-24') === L.dated_mix &&
    t.changeLabel('alice', '2026-10-01') === L.dated_change,
    `js ${t.mixLabel('alice', '2026-09-24')} vs py ${L.dated_mix}`);
  ok('a date with no name still reads',
    t.mixLabel('', '2026-09-24') === L.marker_only);
  // Rows come back as text or as a timestamp depending on the driver, and two
  // coins of one round must not end up dated differently.
  ok('a timestamp is cut to its day, the same way on both sides',
    t.changeLabel('alice', '2026-09-24T13:05:00Z') === L.date_from_timestamp,
    `js ${t.changeLabel('alice', '2026-09-24T13:05:00Z')} vs py ${L.date_from_timestamp}`);
  ok('and a Date object gives the same string',
    t.mixLabel('alice', new Date('2026-09-24T13:05:00Z')) === L.dated_mix);

  let agree = true;
  let where = '';
  for (const c of L.cases) {
    const mine = t.undoesARound(c.labels);
    if (mine !== c.undoes) {
      agree = false;
      where = `${JSON.stringify(c.labels)}: js ${JSON.stringify(mine)} vs py ${JSON.stringify(c.undoes)}`;
      break;
    }
  }
  ok(`both sides agree on all ${L.cases.length} selections`, agree, where);

  // The txid-aware rule: two pieces of ONE round together undo it, two pieces
  // of different rounds do not. A label cannot express either.
  if (L.coin_cases) {
    let coinsAgree = true;
    let coinWhere = '';
    for (const c of L.coin_cases) {
      const mine = t.undoesARound(c.coins);
      if (mine !== c.undoes) {
        coinsAgree = false;
        coinWhere = `${JSON.stringify(c.coins)}: js ${JSON.stringify(mine)} vs py ${JSON.stringify(c.undoes)}`;
        break;
      }
    }
    ok(`both sides agree on all ${L.coin_cases.length} coin selections`,
      coinsAgree, coinWhere);

    const mix = (txid, who) => ({ txid, label: `Tango share - ${who}` });
    ok('two pieces of ONE round together undo it',
      t.undoesARound([mix('aa'.repeat(32), 'bob'), mix('aa'.repeat(32), 'bob')])
        === 'bob');
    ok('pieces of DIFFERENT rounds are not this failure',
      t.undoesARound([mix('aa'.repeat(32), 'bob'), mix('bb'.repeat(32), 'carol')])
        === null);
    // Labels alone carry no round, so they cannot trip it — and must still
    // trip the rule they always did.
    ok('labels with no txid keep the older rule and only that',
      t.undoesARound(['Tango share - bob', 'Tango share - bob']) === null &&
      t.undoesARound(['Tango share - bob', 'Tango change - bob']) === 'bob');
  }

  // Stated separately from the table so the point is not just "they agree".
  ok('a share with its own change is refused',
    t.undoesARound(['Tango share - alice', 'Tango change - alice']) === 'alice');
  // This one read the other way round until the reasoning was corrected: the
  // sums not meeting is not what makes it safe, and it is not safe.
  ok('a share with ANOTHER round\'s change is refused too',
    t.undoesARound(['Tango share - alice', 'Tango change - bob']) === 'alice');
  ok('a marker does not make a pair safe',
    t.undoesARound([
      'Tango share - alice · 2026-09-24', 'Tango change - alice · 2026-10-01',
    ]) === 'alice');
  ok('and the round-id marker it replaced is still recognised',
    t.undoesARound(['Tango share - alice #7c2e', 'Tango change - alice #3f9a'])
      === 'alice');
  ok('two shares together are not this failure',
    t.undoesARound(['Tango share - alice', 'Tango share - bob']) === null);
  ok('nor are two changes',
    t.undoesARound(['Tango change - alice', 'Tango change - bob']) === null);
  ok('a label the user wrote themselves is left alone',
    t.undoesARound(['my Tango share - alice', 'Tango change - alice']) === null &&
    t.undoesARound(['Tango shared fund', 'Tango change - alice']) === null);

  // Coins labelled before the share/mix rename are in wallets right now and
  // can never be relabelled — the label is written once, at the scan that
  // found the coin. A guard that stopped seeing them would stop refusing them
  // silently, which is the failure this whole block exists to prevent.
  ok('a coin labelled "Tango mix" is still one of ours',
    t.undoesARound(['Tango mix - alice', 'Tango change - alice']) === 'alice' &&
    t.undoesARound([
      { txid: 'aa', label: 'Tango share - bob' },
      { txid: 'aa', label: 'Tango mix - bob' },
    ]) === 'bob' &&
    t.undoesARound(['Tango mix - alice · 2026-09-24', 'Tango change - alice'])
      === 'alice');
  ok('and the user\u2019s own words still are not, either spelling',
    t.undoesARound(['my Tango mix - alice', 'Tango change - alice']) === null &&
    t.undoesARound(['Tango mixer fund', 'Tango change - alice']) === null);
}

// ── how a round ended, and who ended it ──
//
// The column keeps the SIDE, so the two clients are the only place it becomes
// a name. The web printed it raw for a while and put "cancelled by a" on the
// screen; these hold the parser to the wording the server actually writes.
if (data.endings) {
  console.log('\nhow a round ended');
  const E = data.endings;

  let agree = true;
  let where = '';
  for (const c of E.cases) {
    const mine = t.whoCancelled(c.reason) ?? null;
    if (mine !== c.who) {
      agree = false;
      where = `${JSON.stringify(c.reason)}: js ${JSON.stringify(mine)} vs py ${JSON.stringify(c.who)}`;
      break;
    }
  }
  ok(`both sides read all ${E.cases.length} reasons the same way`, agree, where);

  ok('the side who cancelled reads it as themselves',
    t.cancelledLine(E.cancelled_by_a, 'a', 'alice', 'bob') === 'You cancelled it');
  ok('and the other side reads their name',
    t.cancelledLine(E.cancelled_by_a, 'b', 'alice', 'bob') === 'alice cancelled it',
    t.cancelledLine(E.cancelled_by_a, 'b', 'alice', 'bob'));
  ok('the same, the other way round',
    t.cancelledLine(E.cancelled_by_b, 'b', 'alice', 'bob') === 'You cancelled it' &&
    t.cancelledLine(E.cancelled_by_b, 'a', 'alice', 'bob') === 'bob cancelled it');
  ok('a nameless counterparty still reads as a sentence',
    t.cancelledLine(E.cancelled_by_b, 'a', 'alice', '') === 'They cancelled it');
  // Nobody refused: the time ran out and the coins came back.
  ok('an expiry is not a cancellation by anyone',
    t.cancelledLine(E.expired, 'a', 'alice', 'bob') === 'Expired');
  ok('a severed connection says so',
    t.cancelledLine(E.connection_removed, 'a', 'alice', 'bob')
      === 'Cancelled — the connection was removed');
  // A reason this build does not know is shown, not swallowed: it is either a
  // newer wording or something a human wrote.
  ok('an unknown reason is still shown',
    t.cancelledLine('spilled coffee', 'a', 'alice', 'bob')
      === 'Cancelled — spilled coffee');
  ok('and no reason at all is just Cancelled',
    t.cancelledLine(null, 'a', 'alice', 'bob') === 'Cancelled' &&
    t.cancelledLine('', 'a', 'alice', 'bob') === 'Cancelled');
}

console.log('a round that cannot be priced says what is required against what is selected');
{
  // Reported 2026-11-29 and again 2026-11-30. A proposal has one amount, so
  // there is no smaller one to agree, and the text is only required against
  // selected - for the READER's own side first. Both sides pay the same fee
  // share, so a proposer and a matcher who each put in 36,000 for a 35,750 round
  // are both short, and the matcher used to be told about the proposer
  // ("Required 36028 from them ... Fewer coins lower the fee").
  const coin = (n, amount) => ({ txid: n.toString(16).padStart(64, '0'), vout: 0, amount,
    pub_key: '00'.repeat(32) });
  const fail = (a, b, mine) => {
    try { t.plan(a, b, 35_750, 8, 1, mine); return ''; } catch (e) { return e.message; }
  };
  const both = fail([coin(1, 36_000)], [coin(2, 18_000), coin(3, 18_000)], 'b');
  ok('both short: the matcher is told about their own coins',
    /^Required \d+ sats, selected 36000\.$/.test(both), both);
  ok('and it names no "them"', !/them|they/.test(both), both);
  const other = fail([coin(1, 36_000)], [coin(4, 90_000)], 'b');
  const bothSay = fail([coin(1, 36_000)], [coin(4, 90_000)], 'a');
  ok('only the other side short: required against what they selected',
    /^Required \d+ sats, they selected 36000\.$/.test(other), other);
  ok('the proposer reading the same round is told about their own side',
    /^Required \d+ sats, they selected 90000\.$|^Required \d+ sats, selected 36000\.$/.test(bothSay), bothSay);
  const mine = fail([coin(6, 1_000)], [coin(7, 90_000)], 'a');
  ok('your own side being short reads required against selected',
    /^Required \d+ sats, selected 1000\.$/.test(mine), mine);
  for (const m of [both, other, mine]) {
    ok('no advice, and no smaller amount',
      !/smaller amount|Pick more|pick more|Fewer coins|lower the fee/.test(m), m);
  }
  const src = readFileSync(new URL('../src/services/tango.ts', import.meta.url), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
  ok('the source says neither', !/smaller amount|Fewer coins/.test(src));
  ok('the reader\'s own side is checked first',
    /sort\(\(x, y\) => Number\(y\[0\] === mine\) - Number\(x\[0\] === mine\)\)/.test(src));
}

console.log('a matcher with plenty of coins is told how many the round takes, not a shortfall');
{
  // Reported 2026-11-30: 122,665 sats selected against a 35,750 round, "Required
  // 36201, they selected 36000". The proposer's single 36,000 coin has 250 sats
  // over the amount; the fee grows with every input and both pay half, so only
  // the NUMBER of coins the matcher brings decides it, never their total.
  const coin = (n, amount) => ({ txid: n.toString(16).padStart(64, '0'), vout: 0, amount,
    pub_key: '00'.repeat(32) });
  const a = [coin(1, 36_000)];
  const lim = t.maxMatcherCoins(a, 35_750, 1, 1);
  ok('one coin of 36,000 for 35,750 can be matched by a few coins at 1 sat/vB, not many',
    lim >= 1 && lim < 12, lim);
  const bring = (k) => Array.from({ length: k }, (_, i) => coin(100 + i, 30_000));
  const works = (k) => { try { t.plan(a, bring(k), 35_750, 1, 1, 'b'); return true; } catch { return false; } };
  ok('the limit is exactly where plan() starts to fail',
    works(lim) && !works(lim + 1), `limit ${lim}`);
  const tight = t.maxMatcherCoins(a, 35_750, 8, 1);
  ok('at a dearer rate fewer coins fit, and it never goes below zero', tight >= 0 && tight <= lim, tight);
  ok('the lines say the constraint and nothing else',
    t.matcherLimitLine(0) === 'This Tango cannot be matched.' &&
    t.matcherLimitLine(1) === 'You must only select 1 coin.' &&
    t.matcherLimitLine(3) === 'You must only select 3 coins.');
  ok('the line over the coin list says what to select and what it totals',
    t.matchInstructionLine(2, '36,201 sats') === 'Select up to 2 coins that total 36,201 sats to Tango.' &&
    t.matchInstructionLine(1, '36,201 sats') === 'Select 1 coin that totals 36,201 sats to Tango.' &&
    t.matchInstructionLine(12, '36,201 sats') === 'Select coins that total 36,201 sats to Tango.');
  ok('what it must total moves with the number of coins, as the fee does',
    t.matcherNeed(a, 35_750, 1, 1, 2) > t.matcherNeed(a, 35_750, 1, 1, 1) &&
    t.matcherNeed(a, 35_750, 1, 1, 0) === t.matcherNeed(a, 35_750, 1, 1, 1));
  ok('a proposal with no headroom for a few matcher coins is refused with required against selected',
    /^Required \d+ sats, selected 36000\.$/.test(t.proposalShortfall(a, 35_750, 2, 1) || ''),
    t.proposalShortfall(a, 35_750, 2, 1));
  ok('a proposal with headroom is not', t.proposalShortfall([coin(9, 60_000)], 35_750, 1, 1) === null);
  ok('the room is for the number of coins the constant names',
    t.MATCHER_COIN_ROOM === 3 && t.maxMatcherCoins([coin(9, 60_000)], 35_750, 1, 1) >= t.MATCHER_COIN_ROOM);
  for (const f of ['src/views/TangoView.vue', 'src/screens/TangoScreen.tsx']) {
    const src = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
    ok(`${f} says how many coins the round takes`,
      /maxMatcherCoins\(/.test(src) && /matcherLimitLine\(/.test(src));
    ok(`${f} no longer says they put in coins, or that the round takes coins from you`,
      !/They put in|Choose\s+yours|takes at most|takes only/.test(src));
    ok(`${f} shows the instruction line`, /matchInstruction\(/.test(src));
    ok(`${f} leaves room for a matcher's coins in the proposal preview`,
      /proposalShortfall\(/.test(src));
  }
}

console.log(
  failed
    ? `\n${failed} check(s) failed`
    : '\nall checks passed — both sides mix what the server mixes',
);
process.exit(failed ? 1 : 0);
