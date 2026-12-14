// check:limits — free text has a length limit, and the two repos agree on it.
//
// Asked for 2026-12-14 (*"for Add partner on Tango there is no limit on how many
// chars one can enter for username… check the limit on the memo field and other
// free text entry fields"*). Comments are stripped before any source assertion
// (the trap check:stealth and check:backup both fell into).
//
// Three things, each a way a limit quietly stops being one:
//   1. the numbers in src/services/textLimits.ts equal siLNt's
//      helpers/textlimits.py (the authority) — a client cap above the server's
//      is a field that accepts what the server then refuses;
//   2. every field listed below still carries its cap — nothing else notices a
//      maxlength going missing, it is not a build error or a lint error;
//   3. the server's routes ask (that half is siLNt tests/test_text_limits.py).
import fs from 'node:fs';
import path from 'node:path';

let bad = 0;
const ok = (name, cond, extra) => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}`);
  if (!cond) { bad++; if (extra) console.log('     ' + extra); }
};
const strip = (s) => s
  .replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--[\s\S]*?-->/g, '')
  .replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
// A .vue template holds `/*` inside a placeholder (a descriptor example), which a
// block-comment strip would take for the start of a comment and swallow the
// fields below it; a template only needs its HTML comments and whole-line `//`s.
const stripVue = (s) => s.replace(/<!--[\s\S]*?-->/g, '').replace(/^\s*\/\/.*$/gm, '');
const read = (f) => (f.endsWith('.vue') ? stripVue : strip)(fs.readFileSync(f, 'utf8'));

// ── 1. the numbers ──────────────────────────────────────────────────────────
const ts = fs.readFileSync('src/services/textLimits.ts', 'utf8');
const tsNums = Object.fromEntries(
  [...ts.matchAll(/^export const (\w+) = (\d+);/gm)].map((m) => [m[1], Number(m[2])]));
const py = path.join('..', 'siLNt', 'helpers', 'textlimits.py');
if (fs.existsSync(py)) {
  const pyNums = Object.fromEntries(
    [...fs.readFileSync(py, 'utf8').matchAll(/^(\w+) = (\d+)/gm)].map((m) => [m[1], Number(m[2])]));
  // client name -> server name
  const pairs = {
    USERNAME_MAX: 'USERNAME_MAX', WALLET_TITLE_MAX: 'WALLET_TITLE_MAX',
    PARTNER_LABEL_MAX: 'PARTNER_LABEL_MAX', LABEL_MAX: 'LABEL_MAX',
    INVOICE_MEMO_MAX: 'MEMO_MAX', EMAIL_MAX: 'EMAIL_MAX', CONTACT_VALUE_MAX: 'CONTACT_VALUE_MAX',
  };
  for (const [c, s] of Object.entries(pairs)) {
    ok(`${c} (${tsNums[c]}) equals the server's ${s} (${pyNums[s]})`,
      tsNums[c] !== undefined && tsNums[c] === pyNums[s]);
  }
} else {
  console.log('skip the server numbers: ../siLNt is not beside this checkout');
}
const memoTs = fs.readFileSync('src/services/memo.ts', 'utf8');
ok('the Send memo is 200 and the invoice memo is the same', /MEMO_MAX = 200;/.test(memoTs) && tsNums.INVOICE_MEMO_MAX === 200);
// A registration refuses a username over 32, so a partner's cannot be longer.
ok('a username is 32, what registration allows', tsNums.USERNAME_MAX === 32);

// ── 2. the fields ───────────────────────────────────────────────────────────
// [file, text that locates the field, the cap it must carry]
const FIELDS = [
  ['src/views/TangoView.vue', 'v-model="newContact"', 'USERNAME_MAX'],
  ['src/views/TangoView.vue', 'v-model="c.label"', 'PARTNER_LABEL_MAX'],
  ['src/views/PayJoinView.vue', 'v-model="newContact"', 'USERNAME_MAX'],
  ['src/views/PayJoinView.vue', 'v-model="c.label"', 'PARTNER_LABEL_MAX'],
  ['src/views/PayJoinView.vue', 'v-model="newLabel"', 'LABEL_MAX'],
  ['src/views/PayJoinView.vue', 'v-model="invMemo"', 'INVOICE_MEMO_MAX'],
  ['src/views/AdminView.vue', 'v-model="boardBanName"', 'USERNAME_MAX'],
  ['src/components/EditWalletModal.vue', 'v-model="form.title"', 'WALLET_TITLE_MAX'],
  ['src/views/WalletsView.vue', 'v-model="createForm.title"', 'WALLET_TITLE_MAX'],
  ['src/views/WalletsView.vue', 'v-model="addr.labelDraft"', 'LABEL_MAX'],
  ['src/views/UtxosView.vue', 'v-model="u.labelDraft"', 'LABEL_MAX'],
  ['src/views/UtxosView.vue', 'v-model="segwitDraft"', 'MAX_LABEL_LENGTH'],
  ['src/views/ConfigView.vue', 'v-model="inviteEmail"', 'EMAIL_MAX'],
  ['src/views/RegisterView.vue', 'v-model="email"', 'EMAIL_MAX'],
  ['src/views/ForgotPasswordView.vue', 'v-model="email"', 'EMAIL_MAX'],
  ['src/views/SendView.vue', 'v-model="contactDraft"', 'CONTACT_VALUE_MAX'],
  ['src/views/SendView.vue', 'v-model="memo"', 'MEMO_MAX'],
  ['src/screens/TangoScreen.tsx', 'value={newPerson}', 'USERNAME_MAX'],
  ['src/screens/TangoScreen.tsx', "value={labels[c.id] || ''}", 'PARTNER_LABEL_MAX'],
  ['src/screens/settings/AccountPage.tsx', 'value={inviteEmail}', 'EMAIL_MAX'],
  ['src/screens/ForgotPasswordScreen.tsx', 'value={email}', 'EMAIL_MAX'],
  ['src/screens/RegisterScreen.tsx', 'value={email}', 'EMAIL_MAX'],
  ['src/components/ContactsModal.tsx', 'value={draft}', 'CONTACT_VALUE_MAX'],
  ['src/screens/SendScreen.tsx', 'value={memo}', 'MEMO_MAX'],
];
for (const [file, anchor, cap] of FIELDS) {
  const s = read(file);
  const at = s.indexOf(anchor);
  if (at < 0) { ok(`${file}: ${anchor} exists`, false); continue; }
  const open = Math.max(s.lastIndexOf('<input', at), s.lastIndexOf('<textarea', at),
    s.lastIndexOf('<TextInput', at), s.lastIndexOf('<Field', at));
  const end = s.indexOf('/>', at);
  const tag = s.slice(open, end);
  ok(`${file}: ${anchor} is capped by ${cap}`,
    open >= 0 && new RegExp(`max[Ll]ength[=:{"\\s]+\\{?${cap}\\b`).test(tag.replace(/[=:]\s*"?\{?/g, '=')) ||
    new RegExp(`max[Ll]ength=["{]*${cap}`).test(tag));
}
// The payout fields use a name the shared file does not, so they are pinned apart.
for (const [file, anchor] of [
  ['src/components/TangoPayoutPanel.vue', 'v-model="draft"'],
  ['src/components/TangoPayoutCard.tsx', 'value={draft}'],
]) {
  const s = read(file);
  const at = s.indexOf(anchor);
  const tag = s.slice(Math.max(s.lastIndexOf('<input', at), s.lastIndexOf('<TextInput', at)), s.indexOf('/>', at));
  ok(`${file}: the Lightning address field is capped by LN_ADDRESS_MAX`, /LN_ADDRESS_MAX/.test(tag));
}
// Every file that names a cap imports it, or the field gets `undefined` and no cap.
for (const f of new Set(FIELDS.map((x) => x[0]))) {
  const s = read(f);
  for (const name of new Set([...s.matchAll(/\b(USERNAME_MAX|PARTNER_LABEL_MAX|LABEL_MAX|INVOICE_MEMO_MAX|EMAIL_MAX|CONTACT_VALUE_MAX|WALLET_TITLE_MAX|LN_ADDRESS_MAX)\b/g)].map((m) => m[1]))) {
    const imported = new RegExp(`import[^;]*\\b${name}\\b[^;]*from '[^']*textLimits'`).test(s);
    ok(`${f} imports ${name}`, imported);
  }
}

console.log(bad ? `\n${bad} FAILED` : '\nall checks passed — free text is capped, and both repos agree on the cap');
process.exit(bad ? 1 : 0);
