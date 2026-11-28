// Where a signature's nonce comes from, pinned.
//
//   node scripts/check-nonce.mjs
//
// Two signers, two rules, and a way for each to go wrong that still gives a
// signature that verifies:
//
//  * Taproot (Schnorr, BIP-340): the nonce is hash(key XOR hash(aux) || P || m).
//    The aux bytes are random per signature, from the platform CSPRNG. Passing a
//    constant aux is legal and still verifies - it just makes the signature
//    deterministic with none of the randomness's side-channel protection - and
//    a nonce reused across two messages leaks the key, so no caller may pass one.
//  * SegWit (ECDSA): RFC 6979, deterministic by design, plus low-R grinding whose
//    extra entropy is a COUNTER. Real randomness here would be harmless; a
//    constant "extra" would be the bug.
//
// And the generator must FAIL CLOSED: no CSPRNG means no signature, never a
// Math.random() one.

import { readFileSync } from 'node:fs';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';

let failed = 0;
function ok(name, cond, detail = '') {
  console.log((cond ? '  ok   ' : '  FAIL ') + name);
  if (!cond) { if (detail) console.log('         ' + detail); failed++; }
}
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
const read = (p) => strip(readFileSync(new URL('../' + p, import.meta.url), 'utf8'));
const hex = (u) => Buffer.from(u).toString('hex');

const SIGNERS = ['src/services/spSign.ts', 'src/services/spPayjoin.ts', 'src/services/tango.ts', 'src/services/plainSign.ts'];
const src = Object.fromEntries(SIGNERS.map((p) => [p, read(p)]));

console.log('Schnorr: random aux, never supplied');
{
  const key = secp256k1.utils.randomPrivateKey();
  const pub = schnorr.getPublicKey(key);
  const msg = new Uint8Array(32).fill(7);
  const a = schnorr.sign(msg, key), b = schnorr.sign(msg, key);
  ok('two signatures over one message differ (a fresh nonce each time)', hex(a) !== hex(b));
  ok('both verify', schnorr.verify(a, msg, pub) && schnorr.verify(b, msg, pub));
  ok('the library checks its own output before returning it', /Invalid signature produced/.test(
    readFileSync(new URL('../node_modules/@noble/curves/secp256k1.js', import.meta.url), 'utf8')));
  for (const p of SIGNERS) {
    const bad = [];
    for (const m of src[p].matchAll(/schnorr\.sign\(/g)) {
      let depth = 1, i = m.index + m[0].length, args = 1;
      for (; i < src[p].length && depth; i++) {
        const c = src[p][i];
        if (c === '(' || c === '[' || c === '{') depth++;
        else if (c === ')' || c === ']' || c === '}') depth--;
        else if (c === ',' && depth === 1) args++;
      }
      // a trailing comma before the closing paren is not an argument
      const tail = src[p].slice(m.index, i).replace(/\s+/g, '');
      if (args - (/,\)$/.test(tail) ? 1 : 0) > 2) bad.push(tail);
    }
    ok(`${p}: no schnorr.sign call passes aux bytes`, bad.length === 0, bad.join(' | '));
  }
  ok('the three Schnorr signers all still call schnorr.sign',
    ['spSign', 'spPayjoin', 'tango'].every((n) => /schnorr\.sign\(/.test(src[`src/services/${n}.ts`])));
}

console.log('ECDSA: RFC 6979, low-S, counter-only grinding');
{
  const key = secp256k1.utils.randomPrivateKey();
  const msg = new Uint8Array(32).fill(9);
  const a = secp256k1.sign(msg, key), b = secp256k1.sign(msg, key);
  ok('same key and message give the same signature (deterministic)', a.toCompactHex() === b.toCompactHex());
  ok('low-S', !a.hasHighS());
  const body = src['src/services/plainSign.ts'];
  const extra = body.match(/extraEntropy:\s*([A-Za-z_]+)/g) || [];
  ok('extraEntropy is passed from exactly one place, and it is the counter-derived bytes',
    extra.length === 1 && /extraEntropy:\s*extra\b/.test(body) && /let v = counter/.test(body));
  ok('grinding is bounded', /counter\s*<=\s*200/.test(body));
}

console.log('Randomness fails closed');
{
  const utils = readFileSync(new URL('../node_modules/@noble/hashes/utils.js', import.meta.url), 'utf8');
  ok('randomBytes throws when there is no crypto.getRandomValues', /throw new Error\('crypto\.getRandomValues must be defined'\)/.test(utils));
  ok('the native RNG polyfill is the first import of the app entry',
    /^import 'react-native-get-random-values';/m.test(strip(readFileSync(new URL('../index.js', import.meta.url), 'utf8'))));
  for (const p of SIGNERS) ok(`${p}: no Math.random`, !/Math\.random/.test(src[p]));
}

console.log(failed ? `\n${failed} FAILED` : '\nall checks passed — nonces come from the right place');
process.exit(failed ? 1 : 0);
