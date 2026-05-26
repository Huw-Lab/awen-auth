# awen-auth

Shared magic-link email authentication substrate for Awen tools.

Build state: **v1, locally tested green, ready to deploy.** Not yet live on Cloudflare. The Worker has been exercised end-to-end via `scripts/smoke-test.js` — 13 tests, 39 assertions, all passing. See `DEPLOY.md` for the step-by-step.

---

## What this is

A single Cloudflare Worker (~350 lines of TypeScript) that provides:

1. **`POST /auth/request`** — receives `{email, tool}`, looks up the email in the allowlist, mints a 15-minute magic-link JWT, emails it via Resend.
2. **`GET /auth/verify?token=...`** — validates the magic-link JWT, mints a 24-hour session JWT, redirects to the app's URL with the session in the fragment.
3. **`GET /auth/me`** — given a session JWT in `Authorization: Bearer`, returns the user payload. (Useful for tools to validate sessions.)
4. **`GET /.well-known/jwks.json`** — public signing keys (JWKS) for consumers.
5. **`GET /health`** — liveness probe.

The Worker is **stateless** — no database, no KV store needed at v1. JWTs are signed **EdDSA (Ed25519)** with a private key held only on this Worker (`SIGNING_PRIVATE_JWK`). Consumers verify via **`GET /.well-known/jwks.json`** — no shared secret. The allowlist lives in a secret env var; updates are a 30-second redeploy.

---

## Why this exists

Every Awen tool that wants attested human input — *who said this Welsh term?*, *who edited this UPRN?*, *who approved this community group entry?* — needs a way to verify identity without trusting self-declared names.

Magic-link email is the right level for the Awen audience: tutors, curators, community partners. Verified email = verified attestor. No passwords, no app installs, no specialist hardware.

Building this once gives every subsequent Awen tool an auth surface for free. The first tool (Welsh tutor cards) takes ~3 days including this infrastructure; the second tool (Lleolydd, community mapping, translation tool) takes hours because the auth is already there.

---

## Files

```
awen-auth/
├── README.md              ← this file
├── DEPLOY.md              ← step-by-step deployment guide (with local-test section)
├── allowlist.yaml         ← canonical user allowlist (human-edited)
├── scripts/
│   └── smoke-test.js      ← end-to-end test: 13 tests, 39 assertions, runs against local wrangler
└── worker/
    ├── src/index.ts       ← the Worker code
    ├── wrangler.toml      ← Cloudflare config
    ├── package.json
    ├── tsconfig.json
    └── .dev.vars.example  ← local-dev env template (copy to .dev.vars; never commit real values)
```

---

## Architecture summary

```
[User] ─── opens app ────────► [App: welsh-tutor-cards.html]
                                  │
                                  │ enter email + click "Send link"
                                  ▼
                            [POST awen-auth/auth/request {email, tool}]
                                  │
                                  │  Worker:
                                  │    1. validate email format
                                  │    2. check allowlist + tool permission
                                  │    3. mint magic-link JWT (15-min expiry, signed HS256)
                                  │    4. POST to Resend API → email sent
                                  ▼
                            ── email arrives at user's inbox ──
                                  │
                                  │ user clicks link
                                  ▼
                            [GET awen-auth/auth/verify?token=...]
                                  │
                                  │  Worker:
                                  │    1. verify JWT signature
                                  │    2. check typ === "magic_link", not expired
                                  │    3. mint session JWT (24h)
                                  │    4. redirect to app with #session=<jwt>
                                  ▼
                            [App reads fragment, stores session, shows cards]
                                  │
                                  │ user picks Welsh forms; each response
                                  │ stamped with verified attestor
                                  ▼
                            [JSON export carries attestor on every card]
```

---

## JWT shapes

**Magic-link token** (15-minute expiry):
```json
{
  "typ": "magic_link",
  "email": "[email protected]",
  "name": "Huw Thomas",
  "role": "lead",
  "tool": "cards",
  "nonce": "<random 16 bytes hex>",
  "iat": 1715961600,
  "exp": 1715962500
}
```

**Session token** (24-hour expiry):
```json
{
  "typ": "session",
  "email": "[email protected]",
  "name": "Huw Thomas",
  "role": "lead",
  "tool": "cards",
  "sid": "<random 16 bytes hex>",
  "iat": 1715961600,
  "exp": 1716048000
}
```

Both signed HS256 with the same `AUTH_SECRET`.

---

## Attestation shape in tool exports

Every response in a tool's export carries:

```json
{
  "card_id": "concept-claim",
  "english": "claim",
  "response": {
    "welsh": "honiad",
    "source": "prior pass (v2 worksheet)",
    "explanation": "used throughout the v2 notes; tutor confirmed",
    "confidence": "H",
    "attestor": {
      "email": "[email protected]",
      "name": "Sian Roberts",
      "role": "tutor",
      "tool": "cards",
      "sid": "f3a7b2…",
      "auth_method": "magic-link",
      "auth_verified_at": "2026-05-19T14:22:03.000Z"
    },
    "captured_at": "2026-05-19T14:35:18.402Z",
    "session_date": "2026-05-19"
  }
}
```

The `auth_method` field distinguishes magic-link-verified responses from any v1 typed-name imports. Downstream tools (schema PR generators, future translation tool training) can weight by attestation rigour.

---

## Allowlist model

The `allowlist.yaml` is the source of truth for who can sign in:

```yaml
users:
  - email: [email protected]
    name: Huw Thomas
    role: lead
    tools: [cards, lleolydd, town-dataset, community-mapping, translation-tool]
  - email: [email protected]
    name: Welsh tutor
    role: tutor
    tools: [cards, translation-tool]
```

Per user:
- `email` — case-insensitive lookup; must match exactly the address used at sign-in
- `name` — display name shown on every attestation
- `role` — free-form short string (lead / curator / tutor / partner / admin / observer)
- `tools` — list of tool slugs this user may sign into

Editing the allowlist:
1. Edit `allowlist.yaml`
2. Convert to JSON and update the Worker secret (see `DEPLOY.md`)
3. Next sign-in respects the new allowlist (no Worker code change)

---

## Cross-tool design

The `tool` claim in the JWT makes this substrate genuinely multi-tool. To onboard a new Awen tool:

1. Add the tool slug to relevant users' `tools` lists in `allowlist.yaml`
2. Add the tool's app URL to `APP_BASE_URLS_JSON` secret
3. The tool's HTML uses `TOOL_SLUG = "<slug>"` and the same `AUTH_BASE_URL`

Zero Worker code changes. The first tool (Welsh tutor cards) bears the build cost; subsequent tools inherit auth for free.

---

## Security notes

- `AUTH_SECRET` must be at least 32 random bytes. Generated via `crypto.randomBytes(32)` in deployment.
- Magic-link tokens are single-use *by intent* (15-minute expiry) but not enforced single-use (no nonce-blocking store at v1). Stretch: KV-backed used-nonce list.
- Session tokens are stored in `localStorage` on the user's device. Lost device = potential session reuse until 24h expiry. For higher-risk use, lower `SESSION_TTL_SECONDS`.
- CORS allows the configured app URLs only (set in `APP_BASE_URLS_JSON`).
- HTML error responses on `/auth/verify` deliberately don't echo the token; failures redirect to a generic error page.

---

## What's intentionally missing at v1

Documented in `DEPLOY.md`. Summary: single-use nonces, server-side audit log, admin endpoint, custom domain binding, Ed25519 cryptographic provenance. All are clean follow-ups.

---

## Operational handover

When deployed, day-to-day operation is:

- **Add a user:** edit `allowlist.yaml`, run the convert + `wrangler secret put` command. 30 seconds.
- **Remove a user:** same.
- **View logs:** `wrangler tail` shows live Worker requests.
- **Check health:** `curl https://awen-auth.<sub>.workers.dev/health`.
- **Rotate signing key:** generate a new Ed25519 keypair (`node scripts/generate-signing-key.js`); publish **both** public keys in JWKS; switch `SIGNING_PRIVATE_JWK` to the new private JWK; after one session TTL, drop the old public key from JWKS. Consumers (darllen, Lleolydd) are **not** redeployed — they refetch JWKS on unknown `kid`.

Total weekly operational load: ~zero, unless someone needs adding.

### JWKS URL (production)

`https://awen-auth.huw-a77.workers.dev/.well-known/jwks.json`
