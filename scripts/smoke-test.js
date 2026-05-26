// Build .dev.vars dynamically (so the harness can't strip emails),
// start wrangler dev, run smoke tests, kill wrangler.
//
// Works from the awen-auth/scripts/ directory; locates the worker folder
// at ../worker (sibling). The .dev.vars file goes into the worker folder
// so wrangler dev picks it up, and wrangler is spawned with the worker
// folder as its cwd so it can find wrangler.toml.

const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

// Resolve the worker directory — sibling of this scripts/ folder.
const WORKER_DIR = path.resolve(__dirname, "..", "worker");
if (!fs.existsSync(path.join(WORKER_DIR, "wrangler.toml"))) {
  console.error("ERROR: couldn't find wrangler.toml at", WORKER_DIR);
  console.error("This script expects to live at awen-auth/scripts/ with worker/ as a sibling.");
  process.exit(2);
}
console.log("worker dir:", WORKER_DIR);

const AT = String.fromCharCode(64);
const TEST_EMAIL = `huw${AT}with-aw.com`;
const TUTOR_EMAIL = `sian${AT}tutor.cymru`;
const UNKNOWN_EMAIL = `nobody${AT}nowhere.invalid`;

// Step 1: write .dev.vars in the worker folder (where wrangler dev looks)
const allowlist = {
  users: [
    { email: TEST_EMAIL, name: "Huw Thomas", role: "lead", tools: ["cards", "lleolydd"] },
    { email: TUTOR_EMAIL, name: "Welsh tutor", role: "tutor", tools: ["cards"] },
  ],
};
const appBaseUrls = { cards: "http://localhost:8000/welsh-tutor-cards.html" };

async function devSigningJwk() {
  const josePath = path.join(WORKER_DIR, "node_modules/jose/dist/node/esm/index.js");
  const { generateKeyPair, exportJWK } = await import(
    require("url").pathToFileURL(josePath).href
  );
  const { privateKey } = await generateKeyPair("EdDSA", { crv: "Ed25519" });
  const privateJwk = await exportJWK(privateKey);
  privateJwk.kid = "dev-smoke-1";
  privateJwk.alg = "EdDSA";
  return JSON.stringify(privateJwk);
}

(async () => {
const signingJwk = await devSigningJwk();
const devVars = [
  `SIGNING_PRIVATE_JWK='${signingJwk}'`,
  `RESEND_API_KEY="dev:console-only"`,
  `ALLOWLIST_JSON='${JSON.stringify(allowlist)}'`,
  `APP_BASE_URLS_JSON='${JSON.stringify(appBaseUrls)}'`,
].join("\n") + "\n";
fs.writeFileSync(path.join(WORKER_DIR, ".dev.vars"), devVars);
console.log("wrote", path.join(WORKER_DIR, ".dev.vars"), "with TEST_EMAIL=", TEST_EMAIL);
console.log();

// Step 2: spawn wrangler dev, with worker dir as cwd so it finds wrangler.toml
console.log("starting wrangler dev...");
const wrangler = spawn("npx", ["wrangler", "dev", "--local", "--port", "8787", "--ip", "127.0.0.1"], {
  cwd: WORKER_DIR,
  stdio: ["ignore", "pipe", "pipe"],
});
wrangler.stdout.on("data", d => process.stdout.write(`[wrangler] ${d}`));
wrangler.stderr.on("data", d => process.stderr.write(`[wrangler.err] ${d}`));

// Step 3: wait for /health to respond, then run smoke tests
const BASE = "http://127.0.0.1:8787";

async function waitReady(maxSec = 15) {
  for (let i = 0; i < maxSec; i++) {
    try {
      const r = await fetch(BASE + "/health", { signal: AbortSignal.timeout(1000) });
      if (r.ok) return true;
    } catch {}
    await new Promise(r => setTimeout(r, 1000));
  }
  return false;
}

async function req(method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
    redirect: "manual",
  });
  const ct = res.headers.get("content-type") || "";
  const parsed = ct.includes("json") ? await res.json().catch(() => null) : await res.text();
  return { status: res.status, headers: Object.fromEntries(res.headers), body: parsed };
}

let failures = 0;
function pass(name, cond, detail) {
  if (cond) console.log(`  PASS  ${name}`);
  else { console.log(`  FAIL  ${name}  ${detail || ""}`); failures++; }
}

(async () => {
  const ready = await waitReady(15);
  if (!ready) {
    console.error("wrangler never became ready");
    wrangler.kill();
    process.exit(2);
  }
  console.log("\n=== SMOKE TEST ===\n");

  // T1: health
  console.log("T1: GET /health");
  const t1 = await req("GET", "/health");
  pass("status 200", t1.status === 200);
  pass("ok=true", t1.body?.ok === true);

  // T2: unknown email rejected
  console.log("\nT2: POST /auth/request with unknown email");
  const t2 = await req("POST", "/auth/request", { email: UNKNOWN_EMAIL, tool: "cards" });
  pass("status 403", t2.status === 403);
  pass("error=not_allowed", t2.body?.error === "not_allowed");

  // T3: allowed email, wrong tool
  console.log("\nT3: POST /auth/request with allowed email, wrong tool");
  const t3 = await req("POST", "/auth/request", { email: TEST_EMAIL, tool: "no-such-tool" });
  pass("status 403", t3.status === 403);
  pass("error=tool_not_permitted", t3.body?.error === "tool_not_permitted");

  // T4: invalid email format
  console.log("\nT4: POST /auth/request with malformed email");
  const t4 = await req("POST", "/auth/request", { email: "not-an-email", tool: "cards" });
  pass("status 400", t4.status === 400);
  pass("error=invalid_email", t4.body?.error === "invalid_email");

  // T5: allowed email + tool → returns magic link (dev mode)
  console.log("\nT5: POST /auth/request with allowed email + tool (dev mode)");
  const t5 = await req("POST", "/auth/request", { email: TEST_EMAIL, tool: "cards" });
  pass("status 200", t5.status === 200);
  pass("ok=true", t5.body?.ok === true);
  pass("dev_magic_link present", !!t5.body?.dev_magic_link);
  const magicUrl = t5.body?.dev_magic_link;
  if (!magicUrl) { console.error("no link, aborting"); wrangler.kill(); process.exit(1); }
  console.log("  magic link host:", new URL(magicUrl).host);
  console.log("  magic link path+query length:", new URL(magicUrl).pathname.length + new URL(magicUrl).search.length);

  // T6: magic-link JWT decodes correctly (EdDSA)
  console.log("\nT6: decode magic-link JWT header + payload");
  const linkToken = new URL(magicUrl).searchParams.get("token");
  const header = JSON.parse(Buffer.from(linkToken.split(".")[0], "base64url").toString());
  const payload = JSON.parse(Buffer.from(linkToken.split(".")[1], "base64url").toString());
  pass("alg=EdDSA", header.alg === "EdDSA");
  pass("kid present", typeof header.kid === "string" && header.kid.length > 0);
  pass("typ=magic_link", payload.typ === "magic_link");
  pass("email matches", payload.email === TEST_EMAIL);
  pass("tool=cards", payload.tool === "cards");
  pass("role=lead", payload.role === "lead");
  pass("name=Huw Thomas", payload.name === "Huw Thomas");
  pass("nonce present", typeof payload.nonce === "string" && payload.nonce.length > 0);
  pass("exp - iat = 900 (15 min)", (payload.exp - payload.iat) === 900);

  // T7: GET /auth/verify redirects to app with session JWT
  console.log("\nT7: GET /auth/verify (expect 302)");
  const verifyPath = new URL(magicUrl).pathname + new URL(magicUrl).search;
  const t7 = await req("GET", verifyPath);
  pass("status 302", t7.status === 302);
  const location = t7.headers.location || t7.headers.Location;
  pass("Location header present", !!location);
  pass("Location includes #session=", !!(location && location.includes("#session=")));
  const sessionJwt = location ? decodeURIComponent(location.split("#session=")[1]) : "";
  pass("session JWT non-empty", sessionJwt.length > 50);

  // T8: tampered token rejected
  console.log("\nT8: GET /auth/verify with mangled token");
  const t8 = await req("GET", "/auth/verify?token=this.is.not.valid");
  pass("status 400 (bad token)", t8.status === 400);

  // T9: GET /auth/me with valid session
  console.log("\nT9: GET /auth/me with valid session JWT");
  const t9 = await fetch(BASE + "/auth/me", {
    headers: { "Authorization": "Bearer " + sessionJwt },
  });
  const t9body = await t9.json();
  pass("status 200", t9.status === 200);
  pass("ok=true", t9body.ok === true);
  pass("user.email matches", t9body.user?.email === TEST_EMAIL);
  pass("user.role=lead", t9body.user?.role === "lead");
  pass("user.tool=cards", t9body.user?.tool === "cards");
  pass("user.sid is 32 hex", /^[a-f0-9]{32}$/.test(t9body.user?.sid || ""));
  pass("user.exp > now", t9body.user?.exp > Math.floor(Date.now()/1000));

  // T10: /auth/me without token
  console.log("\nT10: GET /auth/me with no Authorization");
  const t10 = await req("GET", "/auth/me");
  pass("status 401", t10.status === 401);

  // T11: /auth/me with junk token
  console.log("\nT11: GET /auth/me with garbage token");
  const t11 = await fetch(BASE + "/auth/me", {
    headers: { "Authorization": "Bearer not.a.real.jwt" },
  });
  pass("status 401", t11.status === 401);

  // T12: CORS preflight
  console.log("\nT12: OPTIONS /auth/request (CORS preflight)");
  const t12 = await fetch(BASE + "/auth/request", {
    method: "OPTIONS",
    headers: { "Origin": "https://example.com", "Access-Control-Request-Method": "POST" },
  });
  pass("status 204", t12.status === 204);
  pass("Access-Control-Allow-Origin set", !!t12.headers.get("access-control-allow-origin"));
  pass("Access-Control-Allow-Methods includes POST", (t12.headers.get("access-control-allow-methods") || "").includes("POST"));

  // T13: tutor email + cards = ok; tutor + lleolydd = denied (proves per-tool scoping)
  console.log("\nT13: tutor email permitted on cards, denied on lleolydd");
  const t13a = await req("POST", "/auth/request", { email: TUTOR_EMAIL, tool: "cards" });
  pass("tutor + cards = 200", t13a.status === 200);
  const t13b = await req("POST", "/auth/request", { email: TUTOR_EMAIL, tool: "lleolydd" });
  pass("tutor + lleolydd = 403", t13b.status === 403);

  // T14: JWKS endpoint
  console.log("\nT14: GET /.well-known/jwks.json");
  const t14 = await req("GET", "/.well-known/jwks.json");
  pass("status 200", t14.status === 200);
  pass("keys array", Array.isArray(t14.body?.keys) && t14.body.keys.length >= 1);
  pass("key alg EdDSA", t14.body?.keys?.[0]?.alg === "EdDSA");
  pass("key has kid", !!t14.body?.keys?.[0]?.kid);

  const t14h = await fetch(BASE + "/.well-known/jwks.json", { method: "HEAD" });
  pass("HEAD jwks status 200", t14h.status === 200);

  // T15: consumer-path verify (darllen / lleolydd simulation)
  console.log("\nT15: verify session JWT via remote JWKS (consumer path)");
  const josePath = path.join(WORKER_DIR, "node_modules/jose/dist/node/esm/index.js");
  const { createLocalJWKSet, jwtVerify } = await import(
    require("url").pathToFileURL(josePath).href
  );
  const jwksRes = await fetch(BASE + "/.well-known/jwks.json", {
    headers: { "User-Agent": "Huw-Lab/darllen-worker" },
  });
  const jwksJson = await jwksRes.json();
  const localJwks = createLocalJWKSet(jwksJson);
  try {
    const { payload: consumerPayload } = await jwtVerify(sessionJwt, localJwks, {
      algorithms: ["EdDSA"],
    });
    pass("consumer JWKS verify ok", consumerPayload.typ === "session");
    pass("consumer tool=cards", consumerPayload.tool === "cards");
  } catch (e) {
    pass("consumer JWKS verify ok", false, e.message);
  }

  // T16: PyJWT consumer path (Lleolydd simulation)
  console.log("\nT16: PyJWT JWKS verify (spawn python)");
  const { spawnSync } = require("child_process");
  const py = spawnSync(
    "python3",
    [path.join(__dirname, "repro-jwks-verify.py"), sessionJwt],
    {
      env: {
        ...process.env,
        AUTH_JWKS_URL: BASE + "/.well-known/jwks.json",
      },
    },
  );
  const pyOut = (py.stdout?.toString() || "") + (py.stderr?.toString() || "");
  pass("PyJWT consumer script exit 0", py.status === 0, pyOut.slice(0, 200));

  console.log("\n=== RESULTS ===");
  if (failures === 0) console.log("  ALL TESTS PASSED");
  else console.log(`  ${failures} TEST(S) FAILED`);

  wrangler.kill();
  setTimeout(() => process.exit(failures === 0 ? 0 : 1), 500);
})();
})();
