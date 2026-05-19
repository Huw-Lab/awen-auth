# Adding (or removing) users from awen-auth

This is the operational guide for the human running the Worker. ~30 seconds per change.

The allowlist source-of-truth lives in **`../allowlist.yaml`**. Edit that file; then push the change to the live Worker secret. The Worker reads the secret on every request, so changes take effect immediately on the next sign-in attempt.

---

## Add a user

1. Open `awen-auth/allowlist.yaml` in any editor.
2. Add a new entry to the `users:` list:
   ```yaml
   - email: someone@example.com
     name: First Last
     role: tutor               # lead | tutor | curator | partner | founder | observer
     tools: [cards]            # subset of the available tool slugs
   ```
3. Save the file.
4. Push the change to the live Worker. From the `awen-auth/` folder:
   ```bash
   node scripts/sync-allowlist.js
   ```
   That script reads `allowlist.yaml`, converts to JSON, and pushes it via `wrangler secret put ALLOWLIST_JSON`.

5. (Optional) confirm:
   ```bash
   npx wrangler secret list
   ```
   You'll see `ALLOWLIST_JSON` listed with a recent `last_modified`.

---

## Remove a user

Same flow — delete (or comment out) the entry in `allowlist.yaml`, then run `node scripts/sync-allowlist.js`. Their existing 24-hour session JWTs stay valid until expiry; for a hard kick, also rotate `AUTH_SECRET` via `wrangler secret put AUTH_SECRET` (regenerates with a new random value — all sessions die).

---

## Change a user's tools

Edit the `tools:` list on their entry, save, sync. Next sign-in respects the new list. Existing sessions are tool-locked at the JWT level, so they retain whatever tool access they signed in with until that session expires.

---

## Available role labels (free-form, but conventional)

- **lead** — owns the system; gets all tools
- **tutor** — Welsh language tutor (Catrin Stephens, future similar)
- **curator** — Town Dataset curator; can edit UPRN/TOID via Lleolydd
- **partner** — RSPB, Community Hub, Council partners
- **founder** — co-founders (Richard Scott when ready)
- **observer** — read-only sign-in for visibility

The role string is stored in the JWT and stamped on every attestation. Downstream tools can filter or weight by role.

---

## Available tool slugs (current as of 2026-05-19)

- **cards** — Welsh tutor card deck (LIVE at `awen-cards.huw-a77.workers.dev`)
- **lleolydd** — UPRN/TOID curator PWA (planned)
- **town-dataset** — Town Dataset curator workflows (planned)
- **community-mapping** — Gwynedd Community Mapping intake (planned, Path B)
- **translation-tool** — generalised translation-provenance tool (planned)

When a new tool ships, add its slug to this list AND set its app URL in the Worker's `APP_BASE_URLS_JSON` secret:

```bash
echo '{"cards":"https://awen-cards.huw-a77.workers.dev/","lleolydd":"https://lleolydd.example/"}' | npx wrangler secret put APP_BASE_URLS_JSON
```

---

## Verification

If a user reports "can't sign in" after you've added them:

1. Check the error message in the UI. `not_allowed` means email isn't on the allowlist; `tool_not_permitted` means email exists but tool isn't in their list.
2. Tail the Worker logs during their attempt:
   ```bash
   npx wrangler tail
   ```
3. If you see their `POST /auth/request` come through but it 403s, the allowlist push didn't take effect. Re-run `node scripts/sync-allowlist.js`.

---

## Why we don't have an admin web UI

Deliberately. At our volume (single-digit users) the YAML+script flow is faster than building and maintaining an admin panel. When we hit 20+ users or want self-service, we'll add one. Until then: discipline over scaffolding.
