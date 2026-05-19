# Deploying awen-auth

Step-by-step guide to deploying the shared magic-link auth substrate. Assumes a fresh laptop and no Cloudflare account yet. Time: ~45 minutes first time, ~5 minutes for subsequent redeploys.

---

## What you'll have at the end

- A live Cloudflare Worker at `https://awen-auth.<your-subdomain>.workers.dev`
- Magic-link sign-in working for the Welsh tutor cards (and any future Awen tool)
- Allowlisted users (Huw, the tutor, anyone you add) can sign in via verified email
- A small operational footprint: edit `allowlist.yaml`, redeploy in ~30 seconds

---

## Quick local test (no external accounts required — start here)

Before signing up for Cloudflare and Resend, verify the Worker works on your laptop. This takes ~3 minutes.

```bash
cd worker
npm install
node ../scripts/smoke-test.js
```

The script:

1. Builds a `.dev.vars` with a dev-mode allowlist
2. Starts `wrangler dev` locally on port 8787
3. Runs 13 tests (health, allowlist enforcement, JWT integrity, redirect flow, session validation, CORS, per-tool scoping)
4. Tears wrangler down

Expected last line: **`ALL TESTS PASSED`**. If anything fails, the Worker code or the wrangler setup has drifted — fix that before going further. Once green, proceed to the deployment steps below.

The local Worker uses **dev mode** (`RESEND_API_KEY="dev:console-only"`): instead of sending an email, `POST /auth/request` returns the magic link in the JSON response. The smoke test plus your own browser are enough to exercise the full flow without any third-party setup.

If you want to manually click through the flow against the local Worker:

```bash
cd worker
# write a .dev.vars (see .dev.vars.example, or copy from worker-test if smoke-test.js made one)
cp .dev.vars.example .dev.vars
# start wrangler in one terminal
npx wrangler dev --local --port 8787

# in another terminal: rebuild the cards HTML pointed at local Worker
cd ../../welsh-tutor-cards
AUTH_BASE_URL="http://127.0.0.1:8787" node build-html.js

# serve the HTML statically on :8000 — any tool works, e.g.:
python3 -m http.server 8000

# open http://localhost:8000/welsh-tutor-cards.html
# enter the dev-allowlist email; the "magic link" appears in the wrangler console
# paste it into your browser; you're signed in.
```

This is the loop you want green before doing any real deployment.

---

## Prerequisites

You'll need:

1. **Cloudflare account** — free tier. Sign up at <https://dash.cloudflare.com/sign-up>.
2. **Resend account** — free tier (3,000 emails/month). Sign up at <https://resend.com/signup>.
3. **A domain you can add DNS records to** — needed for Resend to verify the sending address. Easiest path: `awenweave.com` if it's already registered. Otherwise any domain you own.
4. **Node 18+ and npm** — to install Wrangler (Cloudflare's CLI).
5. **yq** (optional, but recommended) — to convert `allowlist.yaml` to JSON for the secret. Install via `brew install yq` or `npm install -g yaml-cli`. If you skip it, hand-convert the YAML to JSON.

---

## Step 1 — Verify the Resend sending domain (10 min)

Resend won't let you send from an arbitrary address without verifying ownership.

1. Log into Resend → **Domains** → **Add Domain**.
2. Enter the domain (e.g. `awenweave.com`).
3. Resend gives you 3 DNS records (DKIM, SPF, return-path). Add them in Cloudflare DNS for that zone (or wherever your DNS lives).
4. Wait 2–10 minutes for Resend to verify.
5. Once verified, decide your *from* address — recommended: `[email protected]` for tomorrow's session, can migrate to `[email protected]` later.

Get a Resend API key: **API Keys** → **Create API Key** → name it `awen-auth-prod`. Copy the key (you'll need it shortly). Resend only shows it once.

---

## Step 2 — Install Wrangler and authenticate (5 min)

```bash
npm install -g wrangler
wrangler login
```

This opens a browser tab; sign in to your Cloudflare account and approve. Wrangler caches credentials.

Verify:
```bash
wrangler whoami
```

Should print your Cloudflare account email and account ID.

---

## Step 3 — Configure the Worker (5 min)

From this folder:

```bash
cd worker
npm install
```

Generate an `AUTH_SECRET` — at least 32 random bytes:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Copy the output. This is your HMAC signing secret. Keep it private; if it leaks, all issued JWTs become forgeable.

Set the secrets via Wrangler (these prompts ask you to paste each value):

```bash
wrangler secret put AUTH_SECRET
# paste the 64-char hex string

wrangler secret put RESEND_API_KEY
# paste the Resend API key from Step 1
```

---

## Step 4 — Set the allowlist and tool URLs (5 min)

The allowlist lives as JSON in a secret (because it contains personal emails). Convert from the YAML source-of-truth:

```bash
# From the awen-auth/ root (the parent of worker/):
yq -o=json . allowlist.yaml | wrangler secret put ALLOWLIST_JSON --config worker/wrangler.toml
```

If you don't have `yq`, hand-convert and paste the JSON when prompted.

Set the app base URLs (where each tool lives, so the Worker knows where to redirect after sign-in):

```bash
echo '{"cards": "https://huw-thomas.github.io/awen-cards/welsh-tutor-cards.html"}' | wrangler secret put APP_BASE_URLS_JSON --config worker/wrangler.toml
```

Update the `cards` URL to wherever you actually host the HTML (see Step 6). You can extend this JSON as you add more tools (`lleolydd`, `town-dataset`, etc.).

Edit `worker/wrangler.toml` if you want to customise the `RESEND_FROM` address. Default is `Awen <[email protected]>` — change to your verified sender.

---

## Step 5 — Deploy the Worker (2 min)

```bash
cd worker
npm run deploy
```

Wrangler builds, uploads, and prints the live URL — something like:

```
✓  Deployed awen-auth (4.2s)
   https://awen-auth.<your-subdomain>.workers.dev
```

Verify it's alive:

```bash
curl https://awen-auth.<your-subdomain>.workers.dev/health
# {"ok":true,"service":"awen-auth","version":"v1"}
```

---

## Step 6 — Host the cards HTML (5 min)

The `welsh-tutor-cards.html` file needs the Worker URL baked in. Rebuild it with the live URL:

```bash
cd /path/to/welsh-tutor-cards
AUTH_BASE_URL="https://awen-auth.<your-subdomain>.workers.dev" node build-html.js
```

Then host the resulting `welsh-tutor-cards.html` on any static host. Easiest options:

**Option A — GitHub Pages.** Create a repo, push the HTML, enable Pages. URL: `https://<user>.github.io/<repo>/welsh-tutor-cards.html`.

**Option B — Cloudflare Pages.** Drag-drop the HTML at <https://pages.cloudflare.com>. Live in minutes; same Cloudflare account as the Worker.

**Option C — Netlify drop.** <https://app.netlify.com/drop> accepts a single file. Instant deploy.

After hosting, update the Worker's `APP_BASE_URLS_JSON` secret to point at the real URL, then redeploy:

```bash
echo '{"cards": "https://your-real-host/welsh-tutor-cards.html"}' | wrangler secret put APP_BASE_URLS_JSON --config worker/wrangler.toml
```

---

## Step 7 — End-to-end test (5 min)

1. Open `https://your-host/welsh-tutor-cards.html`.
2. Welcome screen → enter the email you put in `allowlist.yaml`.
3. Click **Send sign-in link**.
4. Check the inbox at that email. The link should arrive in 5–30 seconds.
5. Click the link → redirects through `/auth/verify` → back to the cards app with a session.
6. Top bar should show your name + role chip; banner reads *"Signed in as [your-email]. Every answer is stamped with your verified attestation."*
7. Pick a candidate on the first card; **Finish** → **Download JSON** → confirm `attestor.email`, `auth_method: "magic-link"`, etc. are all present.

If anything fails, check `wrangler tail` to see the Worker's logs in real time:

```bash
cd worker
wrangler tail
```

---

## Updating the allowlist later

Edit `allowlist.yaml`, then:

```bash
yq -o=json . allowlist.yaml | wrangler secret put ALLOWLIST_JSON --config worker/wrangler.toml
```

The Worker picks up the new secret immediately on the next request. No redeploy needed.

---

## Rotating the auth secret

If the secret ever leaks (e.g. accidentally committed, machine compromised):

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
# generate a new one
wrangler secret put AUTH_SECRET
# paste the new one
```

All issued sessions and magic links become invalid immediately. Users will need to sign in again. This is a deliberate breaking change; do it whenever rotation is warranted.

---

## Adding a second tool (e.g. Lleolydd)

Once Lleolydd is built and hosted somewhere:

1. Add `lleolydd` to each relevant user's `tools` list in `allowlist.yaml`, redeploy the secret.
2. Add to `APP_BASE_URLS_JSON`:

   ```bash
   echo '{
     "cards": "https://your-host/welsh-tutor-cards.html",
     "lleolydd": "https://your-host/lleolydd.html"
   }' | wrangler secret put APP_BASE_URLS_JSON --config worker/wrangler.toml
   ```

3. In Lleolydd's HTML, set `TOOL_SLUG = "lleolydd"` and `AUTH_BASE_URL` to the same Worker URL.

Zero Worker code changes. The auth substrate is now shared.

---

## Cost estimate

At our volume (tutor + Huw + a handful of partners, a few sessions per week):

| Service | Free tier | Our usage |
|---|---|---|
| Cloudflare Workers | 100,000 requests/day | <100/day |
| Resend | 3,000 emails/month | <50/month |
| Cloudflare Pages | unlimited bandwidth | trivial |

Total: **£0/month** for years. Scales gracefully to thousands of users on paid tiers.

---

## What's intentionally NOT here yet

- **KV-backed nonce invalidation.** Right now a magic-link token can be reused within its 15-minute window if intercepted. KV-stored "used nonces" would make each link single-use. Easy follow-up; add when traffic warrants.
- **Server-side audit log.** Each response carries an attestor in its JSON export, but the Worker doesn't keep its own log of who signed in when. Cheap to add via KV or R2 if needed.
- **Admin endpoint for self-service allowlist edits.** For now: edit YAML, redeploy. If the human cost of that ever bites, we add an admin endpoint.
- **Custom domain.** v1 lives on `*.workers.dev`. Migrate to `auth.awenweave.com` when the parent domain is fully operational — just add a `[[routes]]` block in `wrangler.toml` and configure DNS.
- **Ed25519 keypair binding** for genuine cryptographic provenance. v3 territory.

All are clean follow-ups. None block v2.
