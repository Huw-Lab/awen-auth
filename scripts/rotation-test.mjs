#!/usr/bin/env node
/**
 * Rotation acceptance test (acceptance #4).
 * Proves consumers verify via JWKS refetch without redeploy.
 *
 * Prereq: awen-auth deployed; darllen deployed; SIGNING_PRIVATE_JWK set.
 * Huw operator steps printed at end — this script verifies consumer paths only
 * when SESSION_JWT_OLD and SESSION_JWT_NEW env vars are supplied.
 */
import { createLocalJWKSet, jwtVerify } from "jose";
import { readFileSync } from "fs";
import { pathToFileURL } from "url";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { spawnSync } from "child_process";

const __dirname = dirname(fileURLToPath(import.meta.url));
const JWKS_URL =
  process.env.AUTH_JWKS_URL ||
  "https://awen-auth.huw-a77.workers.dev/.well-known/jwks.json";

async function darllenVerify(token) {
  const res = await fetch(JWKS_URL, {
    headers: { "User-Agent": "Huw-Lab/darllen-worker", Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`JWKS ${res.status}`);
  const jwks = createLocalJWKSet(await res.json());
  const { payload } = await jwtVerify(token, jwks, {
    algorithms: ["EdDSA"],
    clockTolerance: 30,
  });
  return payload;
}

async function lleolyddVerify(token) {
  const py = spawnSync("python3", [join(__dirname, "repro-jwks-verify.py"), token], {
    encoding: "utf8",
    env: { ...process.env, AUTH_JWKS_URL: JWKS_URL },
  });
  if (py.status !== 0) {
    throw new Error(py.stderr || py.stdout || "PyJWT verify failed");
  }
  return JSON.parse(py.stdout);
}

async function main() {
  const oldTok = process.env.SESSION_JWT_OLD;
  const newTok = process.env.SESSION_JWT_NEW;
  if (!oldTok || !newTok) {
    console.log(`Rotation consumer test — manual mode

1. Before rotation: sign in, export token → SESSION_JWT_OLD
2. Huw runs rotation (see below)
3. Sign in again → SESSION_JWT_NEW
4. Re-run:
   SESSION_JWT_OLD=... SESSION_JWT_NEW=... node scripts/rotation-test.mjs

Operator rotation commands:
  cd awen-auth/worker && node ../scripts/generate-signing-key.js
  # Merge both public keys into JWKS_JSON secret; flip SIGNING_PRIVATE_JWK to new private JWK
  npx wrangler secret put JWKS_JSON --name awen-auth
  npx wrangler secret put SIGNING_PRIVATE_JWK --name awen-auth
  npx wrangler deploy
`);
    process.exit(0);
  }

  console.log("JWKS:", JWKS_URL);
  const jwksRes = await fetch(JWKS_URL);
  const jwks = await jwksRes.json();
  console.log("keys published:", jwks.keys?.map((k) => k.kid).join(", "));

  console.log("\n--- darllen path: old token ---");
  const d1 = await darllenVerify(oldTok);
  console.log("OK", d1.tool, d1.email);

  console.log("\n--- darllen path: new token ---");
  const d2 = await darllenVerify(newTok);
  console.log("OK", d2.tool, d2.email);

  console.log("\n--- lleolydd path: old token ---");
  console.log(await lleolyddVerify(oldTok));

  console.log("\n--- lleolydd path: new token ---");
  console.log(await lleolyddVerify(newTok));

  console.log("\nRotation consumer test PASSED (both keys verify via JWKS, no consumer redeploy)");
}

main().catch((e) => {
  console.error("FAIL", e);
  process.exit(1);
});
