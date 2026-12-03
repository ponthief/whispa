// The installable web app: mainnet only, and a manifest with nothing behind it.
//
// Asked for 2026-12-02 ("installable manifest only, but Mainnet only, not
// Signet"). Two things go wrong silently here: the manifest leaks into a build
// it was not meant for (nothing on a signet page says it is installable until
// somebody sees the prompt), and a service worker arrives "just to make it
// work" and starts serving cached wallet code. So this BUILDS: mainnet, signet
// and an admin build, each into a scratch directory, and looks at what came out.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let bad = 0;
const ok = (name, cond, extra = '') => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${!cond && extra ? ` — ${extra}` : ''}`);
  if (!cond) bad++;
};

function build(mode) {
  const out = mkdtempSync(join(tmpdir(), `whispa-pwa-${mode}-`));
  execFileSync('npx', ['vite', 'build', '--mode', mode, '--outDir', out, '--emptyOutDir'], {
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  return out;
}
const walk = (dir) => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  return statSync(p).isDirectory() ? walk(p) : [p];
});
const pngSize = (file) => {
  const b = readFileSync(file);
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
};

const dirs = [];
try {
  console.log('mainnet');
  const main = build('mainnet'); dirs.push(main);
  const html = readFileSync(join(main, 'index.html'), 'utf8');
  ok('index.html links the manifest', /<link rel="manifest" href="\/manifest\.webmanifest"/.test(html));
  ok('index.html carries a theme colour and the iOS standalone tags',
    /name="theme-color"/.test(html) && /name="apple-mobile-web-app-capable"/.test(html));
  const mf = JSON.parse(readFileSync(join(main, 'manifest.webmanifest'), 'utf8'));
  ok('standalone, scoped to the site root', mf.display === 'standalone' && mf.scope === '/' && mf.start_url === '/');
  ok('named', !!mf.name && !!mf.short_name);
  ok('colours are hex', /^#[0-9a-f]{6}$/i.test(mf.theme_color) && /^#[0-9a-f]{6}$/i.test(mf.background_color));
  const sizes = mf.icons.map((i) => i.sizes).sort();
  ok('a 192, a 512 and a maskable 512', sizes.join() === '192x192,512x512,512x512' &&
    mf.icons.some((i) => i.purpose === 'maskable'));
  for (const i of mf.icons) {
    const f = join(main, i.src.replace(/^\//, ''));
    const [w, h] = existsSync(f) ? pngSize(f) : [0, 0];
    ok(`${i.src} exists and is ${i.sizes}`, `${w}x${h}` === i.sizes);
  }
  const files = walk(main).map((f) => f.slice(main.length + 1));
  ok('NO service worker is emitted',
    !files.some((f) => /(^|\/)(sw\.js|service-worker[^/]*\.js|workbox[^/]*\.js|registerSW\.js)$/i.test(f)));
  const code = files.filter((f) => f.endsWith('.js')).map((f) => readFileSync(join(main, f), 'utf8')).join('\n');
  ok('nothing registers one', !/serviceWorker\s*\.\s*register/.test(code));

  for (const mode of ['signet', 'admin']) {
    console.log(mode);
    const d = build(mode); dirs.push(d);
    const h = readFileSync(join(d, 'index.html'), 'utf8');
    const fs = walk(d).map((f) => f.slice(d.length + 1));
    ok(`${mode}: no manifest file`, !fs.includes('manifest.webmanifest'));
    ok(`${mode}: no pwa icons`, !fs.some((f) => f.startsWith('pwa/')));
    ok(`${mode}: no manifest link or standalone tags`,
      !/rel="manifest"/.test(h) && !/apple-mobile-web-app-capable/.test(h));
  }

  // Source-side pins for 2026-12-03: no swaps on the mainnet web app, and the
  // install popup is mainnet-only, never in the installed app, and mounted.
  console.log('source');
  const strip = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/<!--[\s\S]*?-->/g, '');
  const app = strip(readFileSync('src/App.vue', 'utf8'));
  const router = strip(readFileSync('src/router/index.js', 'utf8'));
  ok('the web app offers swaps on regtest only', /const SWAP_ENABLED = NETWORK_LOCK === 'regtest'\s*\n/.test(app));
  ok('the swap route is refused unless regtest', /lock !== 'regtest'\) return/.test(router) && !/lock !== 'mainnet'/.test(router));
  const ip = strip(readFileSync('src/components/InstallPrompt.vue', 'utf8'));
  ok('the install popup is mainnet only', /VITE_NETWORK_LOCK[^\n]*===\s*'mainnet'/.test(ip) && /if \(!MAINNET\) return/.test(ip));
  ok('it never shows inside the installed app', /display-mode: standalone/.test(ip) && /!standalone\(\)/.test(ip));
  ok('?install shows it even after a dismissal', /has\('install'\)/.test(ip) && /forced \|\| !recentlyDismissed\(\)/.test(ip));
  ok('it is a small bar, not a modal', /class="install-bar"/.test(ip) && !/modal-overlay/.test(ip));
  ok('App.vue mounts it', /<InstallPrompt \/>/.test(app));
} finally {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
}
if (bad) { console.log(`\n${bad} check(s) failed`); process.exit(1); }
console.log('\nall checks passed');
