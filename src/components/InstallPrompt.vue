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
  <div v-if="open" class="modal-overlay" @click.self="notNow">
    <div class="card modal" role="dialog" aria-label="Install WhiSPa">
      <div class="card-header">
        <h2>Install WhiSPa</h2>
        <button class="btn btn-ghost btn-sm btn-icon" type="button" aria-label="Close" @click="notNow">✕</button>
      </div>
      <div class="card-body" style="display:flex;flex-direction:column;gap:18px">
        <p v-if="deferred" class="text-dim" style="margin:0">Add WhiSPa to your device and open it like an app.</p>
        <p v-else class="text-dim" style="margin:0">Tap <strong>Share</strong>, then <strong>Add to Home Screen</strong>.</p>
        <div class="flex gap-2" style="justify-content:flex-end">
          <button class="btn btn-ghost" type="button" @click="notNow">Not now</button>
          <button v-if="deferred" class="btn btn-primary" type="button" @click="install">Install</button>
          <button v-else class="btn btn-primary" type="button" @click="notNow">Got it</button>
        </div>
      </div>
    </div>
  </div>
</template>
