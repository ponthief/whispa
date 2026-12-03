# Closing LNbits' own doors at the proxy

Companion to `CSP-notes.md`, which adds a `header` block to the **same** Caddy
site block. Apply both; don't write two site blocks for one host.

## What this does, and what it deliberately does not

It shuts the parts of LNbits that WhiSPa never calls — above all **core's own
account registration**, which is where ten junk accounts came from on
2026-11-04 (no email address, some with random usernames, no wallets). The
extension's `register-start` cannot produce those: `pending_registrations` has
`email` as its PRIMARY KEY and `confirm_registration` always sets one on the
`Account`. They came in beside it, through a door the extension cannot gate.

**It is not an "only our app" gate, and no proxy config can be one.** The app
ships to users' devices, so anything it sends to prove it is the app — a
header, a user agent, an embedded key, a signed request — is in the APK and in
the web bundle. `device_auth.py::_is_thrilla_request` is the honest version of
that idea: it is `X-Thrilla-Client == "1"`, one header, a filter rather than a
boundary. The same point `helpers/turnstile.py` already makes about `Origin`.

What is already a boundary, and needs nothing here: of 126 siLNt endpoints,
**10** are public. Every other one goes through `require_invoice_key` →
`require_trusted_device`, so it needs a per-wallet API key. That is why the
junk accounts could not reach the extension at all — no wallet, no key.

## The allow-list, and why it is one

The block below allow-lists `/api/v1/auth` rather than naming the doors to
shut. That polarity is the whole point: a deny-list only closes the paths
somebody thought of, so an LNbits upgrade that adds an auth method opens a new
one silently. Here, a new one is closed until somebody adds it on purpose.

Both clients call exactly four core paths. Verified by reading every auth call
in `src/api/index.js` and `src/services/api.ts`:

| Path | Method | Used by |
|---|---|---|
| `/api/v1/auth` | POST | login (`login()`, both clients) |
| `/api/v1/auth` | GET | account info (`getAccount()`, both) |
| `/api/v1/wallets` | GET | wallet list (`getLnbitsWallets()`, both) |
| `/api/v1/auth/reset` | PUT | password reset (web) |

Everything else under `/api/v1/auth/` is closed, which covers core's
`register`, the anonymous `usr` login, and any Nostr or SSO endpoints the build
happens to carry.

Note `path /api/v1/auth/*` does **not** match `/api/v1/auth` itself — Caddy
requires the trailing segment — which is what keeps login and account working
while everything below them is shut.

siLNt's own endpoints live under `/siLNt/api/v1/auth/...`, a different prefix,
so none of this touches registration, device confirmation or password reset in
the app.

## The site block

```caddyfile
whispawallet.com {
	# handle blocks are mutually exclusive and run in written order, so the
	# refusals below cannot be reordered behind the proxy by Caddy's own
	# directive ordering. Do not swap these for bare `respond` directives.

	# ── LNbits core auth: allow-list ────────────────────────────────────
	@core_auth_closed {
		path /api/v1/auth/*
		# BOTH forms. Without the slashed one, `/api/v1/auth/reset/` is
		# refused while `/api/v1/auth/reset` works — found by probing a
		# running Caddy, not by reading this. The clients send the bare
		# form, so it would break only if something ever redirected to
		# the other, which is the kind of outage nobody connects back
		# to a proxy rule.
		not path /api/v1/auth/reset /api/v1/auth/reset/
	}
	handle @core_auth_closed {
		# 404, not 403: a refusal that says "this exists but you may not
		# have it" is a map of the surface. 404 says nothing.
		respond 404
	}

	# ── LNbits core admin and user management ───────────────────────────
	# No WhiSPa client calls any of these. /api/v1/wallets is NOT in this
	# list and must not be — both clients read it after login.
	@core_admin {
		path /api/v1/users* /api/v1/audit* /api/v1/settings*
		path /admin* /users* /node* /extensions* /account*
	}
	handle @core_admin {
		respond 404
	}

	# ── Everything else: the app's own traffic ──────────────────────────
	handle {
		reverse_proxy localhost:5000

		header {
			# ... the CSP and companions from CSP-notes.md go here ...
		}
	}

	log {
		output file /var/log/caddy/whispawallet.access.log
	}
}
```

## This block was run, not just written

Against Caddy 2.8.4 with a stub upstream that answers 200 to everything, so a
404 could only come from Caddy. `caddy validate` passing proves the file
parses and nothing else — the two `path` lines inside `@core_admin` do OR
together, but only a running server says so.

Held at 404: `/api/v1/auth/register`, `/usr`, `/nostr`, `/google/callback`,
`/keycloak`, `/api/v1/users`, `/api/v1/users/abc`, `/api/v1/settings`,
`/admin`, `/admin/users`, `/node`, `/extensions`, `/account`.

Reached the upstream: `POST` and `GET /api/v1/auth`, `GET /api/v1/wallets`,
`PUT /api/v1/auth/reset` (both slash forms), `/siLNt/api/v1/auth/signup-config`,
`/siLNt/api/v1/auth/register-start`, `/siLNt/api/v1/wallet`, and `/`.

Bypass attempts, all held: upper case (`/API/V1/AUTH/REGISTER`), mixed case,
a doubled leading slash, a doubled inner slash, `/./`, `/x/../`, a
percent-encoded letter (`%61uth`), a trailing slash, a query string, and a
trailing `%20`. Caddy normalises the path and matches case-insensitively
before the matcher sees it.

Two results worth keeping because they are not obvious: `/api/v1/auth/resetx`
is still refused, so the `not path` is an exact match rather than a prefix and
does not widen the hole; and `/api/v1/auth/reset/../register` normalises to
the register path and is refused.

## Check it before and after, against the running instance

Blocking by reasoning about the clients is how you break login at 2am. Probe
the doors — none of these creates anything:

```bash
H=https://whispawallet.com

# MUST be closed (expect 404 after, something else before):
for p in /api/v1/auth/register /api/v1/auth/usr /api/v1/auth/nostr; do
  printf '%-28s %s\n' "$p" "$(curl -s -o /dev/null -w '%{http_code}' -X POST \
    "$H$p" -H 'Content-Type: application/json' -d '{}')"
done

# MUST stay open (a 4xx that is NOT 404 means it is reachable and validating):
printf 'POST /api/v1/auth        %s\n' "$(curl -s -o /dev/null -w '%{http_code}' \
  -X POST "$H/api/v1/auth" -H 'Content-Type: application/json' -d '{}')"
printf 'GET  /api/v1/wallets     %s\n' "$(curl -s -o /dev/null -w '%{http_code}' \
  "$H/api/v1/wallets")"
printf 'PUT  /api/v1/auth/reset  %s\n' "$(curl -s -o /dev/null -w '%{http_code}' \
  -X PUT "$H/api/v1/auth/reset" -H 'Content-Type: application/json' -d '{}')"

# The extension's own registration, which must be untouched:
printf 'siLNt signup-config      %s\n' "$(curl -s -o /dev/null -w '%{http_code}' \
  "$H/siLNt/api/v1/auth/signup-config")"
```

Then confirm against a week of real traffic rather than against this file —
the keep-list above is read off the clients' source, and your log is the only
thing that knows what is actually in use:

```bash
grep -oE '"/api/v1/[a-z/]+' /var/log/caddy/whispawallet.access.log \
  | sort | uniq -c | sort -rn
```

Anything with a 2xx that this config would close is a path the source read
missed. Fix the config, not the log.

**Where the web app is served matters.** If this host also serves the WhiSPa
web app's static files, the `@core_admin` matcher's bare paths (`/account*`
and friends) can collide with the SPA's own routes. On mainnet the web app is
closed to the outside anyway (CLAUDE.md: onboarding is mobile-app only), but
check before pasting: if the SPA is here, drop the second matcher's non-`/api`
paths and keep the `/api/v1/...` ones.

## Rate limiting is not in Caddy

There is no built-in rate limiter in Caddy v2. It needs a plugin and therefore
a custom binary:

```bash
xcaddy build --with github.com/mholt/caddy-ratelimit
```

Worth knowing before you plan around it. `register-start` already has limits
inside the application (`helpers/register_rate_limiter.py`: per IP per hour,
per email cooldown, and a global hourly backstop), so the gap a proxy limiter
fills is the flood that should never reach Python at all — not the
registration endpoint specifically.

If a custom Caddy build is unwelcome, Cloudflare in front gives the same thing
plus bot scoring and ASN rules, and the Turnstile account already exists.

## The installable web app (mainnet only) lives on its own host

**`whispawallet.com` is the marketing site, not the app** (found 2026-12-03: the
download page's button to "the mainnet web app" landed on `index.html`, the
landing page). Its block serves `/var/www/whispawallet`, which holds the
siLNt `*.html` pages, and the first version of this section told you to put the
PWA headers there. **Do not**: the manifest would sit on the landing page, and
there was no mainnet web app to install. The web app needs a host of its own,
and `app.whispawallet.com` is the name used here (add the DNS record, proxied,
beside the others).

The mainnet web build emits `manifest.webmanifest` and three icons under `/pwa/`
(see "The mainnet web app is installable" in CLAUDE.md). **Build it for a
same-origin host**, like signet:

```bash
npm run build:mainnet:web        # VITE_LNBITS_URL= vite build --mode mainnet
# copy dist/ to /var/www/whispawallet-app/dist
```

Plain `build:mainnet` bakes in `https://lnbits.whispawallet.com`, which is right
for the phone and wrong here: that host's CORS answers only `https://localhost`,
so a page on another origin would have every API call refused. The blank URL
sends calls to the page's own origin, and the block below proxies them, exactly
as signet's does. It also leaves the built CSP at `connect-src 'self'`, so
signet's header CSP can be copied **as it is** (checked: the blank build's
`<meta>` CSP is the signet one). `npm run check:pwa` still builds with the
default env; the blank build was run separately and has no `lnbits.whispawallet.com`
anywhere in `dist/`.

```caddyfile
app.whispawallet.com {
	header {
		Content-Security-Policy "default-src 'self'; script-src 'self' https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-src https://challenges.cloudflare.com; frame-ancestors 'none'"
		X-Content-Type-Options "nosniff"
		Referrer-Policy "no-referrer"
		X-Frame-Options "DENY"
		Permissions-Policy "geolocation=(), microphone=(), camera=(self), payment=()"
	}
	handle /api/* {
		reverse_proxy localhost:5000 {
			header_up Host lnbits.whispawallet.com
		}
	}
	handle /siLNt/* {
		reverse_proxy localhost:5000 {
			header_up Host lnbits.whispawallet.com
		}
	}
	# Not a page to find on Google; the marketing site is.
	header X-Robots-Tag "noindex, nofollow"

	handle {
		root * /var/www/whispawallet-app/dist

		# Sibling handles run in written order and only one runs. Do NOT put
		# try_files beside them: Caddy runs try_files BEFORE handle whatever the
		# order written, so it rewrites /assets/missing.js to /index.html first and
		# a missing script comes back as a 200 page (found by running Caddy 2.8.4
		# on 2026-12-03; the first version of this block had exactly that).
		handle /assets/* {
			# Only for a file that exists, so a 404 is not cached for a year.
			@found file
			header @found Cache-Control "public, max-age=31536000, immutable"
			file_server
		}
		handle /pwa/* {
			header Cache-Control "public, max-age=86400"
			file_server
		}
		handle /manifest.webmanifest {
			header Content-Type "application/manifest+json"
			header Cache-Control "no-cache"
			file_server
		}
		handle {
			# The page itself (/, /wallets, /index.html): never cached, so a
			# deploy is picked up and the script names inside it are current.
			header Cache-Control "no-store, no-cache, must-revalidate"
			try_files {path} /index.html
			file_server
		}
	}
	log {
		output file /var/log/caddy/app-access.log
		format transform "{common_log}"
	}
}
```

**Deploy the new `assets/` before `index.html`**, or a page can name a script that is not there yet. There is **no service worker**, so nothing here needs `worker-src` or a cache
header for one. The `/api/*` and `/siLNt/*` proxies deliberately do not carry the
`@boltcard`, nostr or `/new` handles: those belong to the marketing host.

Check after deploying, from outside:

```bash
curl -sI https://app.whispawallet.com/manifest.webmanifest   # 200, application/manifest+json
curl -sI https://app.whispawallet.com/pwa/icon-512.png       # 200, image/png
curl -s  https://app.whispawallet.com/ | grep -o 'rel="manifest"[^>]*'
```

Not tested against a running Caddy from here. **Know what this host is:** it is
the real mainnet web wallet, reachable by anyone who has the URL, which is not
the "closed to the outside" setup the project has otherwise had for web mainnet
(onboarding is still the phone app, and account creation on this host is whatever
`/siLNt/api/v1/auth/register-start` allows, with Turnstile's `enforce` setting
deciding whether a browser can register at all). Say so if that host should sit
behind something first.

**Noticed and not changed:** the `whispawallet.com` block sets no
`Content-Security-Policy`, `X-Frame-Options`, `X-Content-Type-Options` or
`Referrer-Policy` header. It is a static marketing site, so that matters less;
the three that are safe to add as they are are `X-Frame-Options "DENY"`,
`X-Content-Type-Options "nosniff"` and `Referrer-Policy "no-referrer"`.

## What is deliberately not here

**Requiring `X-Thrilla-Client` at the proxy.** It would raise the cost of
pointing a script at the API, and it would also block the LNbits-native
extension page, which `_is_thrilla_request` returns false for on purpose. That
is a product decision, not a hardening one, so it is not in the config above.

**mTLS, request signing, or an embedded API key.** All three put the secret in
the app, which is the problem they claim to solve.

**Play Integrity / App Attest.** It would work on Android and it is a Google
dependency, which would undo `WHISPA_NO_PUSH` and the F-Droid build — and it
does nothing for the web app.
