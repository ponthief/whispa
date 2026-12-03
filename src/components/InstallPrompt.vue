<script setup>
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'

// "Install WhiSPa" popup for the MAINNET web app only (2026-12-03, asked as
// "i want to just install Pwa not land user on app.whispawallet.com.. there
// should be a pop up asking user to install it"). It is in the app, not on the
// download page, because a browser installs a web app only from the origin that
// serves it: a page on whispawallet.com cannot trigger the install of
// app.whispawallet.com. The download page therefore links here with
// `?install`, which shows this popup even if it was dismissed before.
//
// A SMALL BAR, not a dialog (2026-12-03: "pop up for installing pwa on desktop is
// horrible!! just a simple prompt as most of other apps do it.. no need to
// explain"). The first version was a blurred modal with a sentence.
//
// Two paths, because the browsers differ:
//  - Chromium (Android, desktop): `beforeinstallprompt` hands us an event whose
//    prompt() opens the browser's own install dialog.
//  - iOS: there is no event and no API; installing is Share -> Add to Home
//    Screen, so the popup says that.
// Anything else (Firefox desktop, Safari desktop) gets no popup: nothing to offer.
//
// It never shows inside the installed app, and "Not now" is remembered for two
// weeks per browser. The key is a display preference and sits in BACKUP_EXCLUDED.

const MAINNET = (import.meta.env.VITE_NETWORK_LOCK || '') === 'mainnet'
const KEY = 'thrilla_install_dismissed'
const QUIET_MS = 14 * 24 * 60 * 60 * 1000

function standalone() {
  try {
    return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true
  } catch { return false }
}
function isIos() {
  const ua = window.navigator.userAgent || ''
  return /iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && window.navigator.maxTouchPoints > 1)
}
function recentlyDismissed() {
  try {
    const t = Number(localStorage.getItem(KEY) || 0)
    return t > 0 && Date.now() - t < QUIET_MS
  } catch { return false }
}

const forced = new URLSearchParams(window.location.search).has('install')
const deferred = ref(null)
const ios = ref(false)
const open = ref(false)
const installed = ref(false)

const canOffer = computed(() => MAINNET && !installed.value && !standalone() && (!!deferred.value || ios.value))

function maybeOpen() {
  if (canOffer.value && (forced || !recentlyDismissed())) open.value = true
}
function onBeforeInstall(e) {
  e.preventDefault()
  deferred.value = e
  maybeOpen()
}
function onInstalled() { installed.value = true; open.value = false; deferred.value = null }

onMounted(() => {
  if (!MAINNET) return
  ios.value = isIos() && !standalone()
  window.addEventListener('beforeinstallprompt', onBeforeInstall)
  window.addEventListener('appinstalled', onInstalled)
  maybeOpen()
})
onBeforeUnmount(() => {
  window.removeEventListener('beforeinstallprompt', onBeforeInstall)
  window.removeEventListener('appinstalled', onInstalled)
})

function notNow() {
  try { localStorage.setItem(KEY, String(Date.now())) } catch { /* storage may be blocked */ }
  open.value = false
}
async function install() {
  const ev = deferred.value
  if (!ev) return
  open.value = false
  try {
    await ev.prompt()
    await ev.userChoice
  } catch { /* the dialog was refused or already used */ }
  // An event can be prompted once; a declined install is a "not now".
  deferred.value = null
  try { localStorage.setItem(KEY, String(Date.now())) } catch { /* ignore */ }
}
</script>

<template>
  <div v-if="open" class="install-bar" role="dialog" aria-label="Install WhiSPa">
    <img class="install-icon" src="/icon.png" alt="" />
    <div class="install-text">
      <b>Install WhiSPa</b>
      <span v-if="!deferred">Share → Add to Home Screen</span>
    </div>
    <button v-if="deferred" class="btn btn-primary btn-sm" type="button" @click="install">Install</button>
    <button class="btn btn-ghost btn-sm btn-icon" type="button" aria-label="Close" @click="notNow">✕</button>
  </div>
</template>

<style scoped>
/* A small bar, the way most apps ask: bottom of the screen, one line, one
   button. No overlay, no explanation. */
.install-bar {
  position: fixed; z-index: 100;
  left: 50%; transform: translateX(-50%);
  bottom: max(16px, env(safe-area-inset-bottom));
  display: flex; align-items: center; gap: 12px;
  width: max-content; max-width: calc(100vw - 32px);
  padding: 10px 12px 10px 14px;
  background: var(--surface-2); border: 1px solid var(--border-hi);
  border-radius: var(--radius-lg); box-shadow: 0 8px 28px rgba(0,0,0,.5);
}
.install-icon { width: 32px; height: 32px; border-radius: 8px; flex: none; }
.install-text { display: flex; flex-direction: column; line-height: 1.25; min-width: 0; }
.install-text b { color: var(--text); font-weight: 600; }
.install-text span { color: var(--text-dim); font-size: .8rem; }
</style>
