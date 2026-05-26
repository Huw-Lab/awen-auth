#!/usr/bin/env node
/**
 * Reproduce consumer JWKS verification against live awen-auth JWKS.
 * Usage: node scripts/repro-jwks-verify.mjs [session_jwt]
 * Without arg: mints a test token using SIGNING_PRIVATE_JWK from worker/.dev.vars or env.
 */
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { createRemoteJWKSet, jwtVerify, SignJWT, importJWK } from "jose";

const __dirname = dirname(fileURLToPath(import.meta.url));
const JWKS_URL = "https://awen-auth.huw-a77.workers.dev/.well-known/jwks.json";

async function loadPrivateJwk() {
  if (process.env.SIGNING_PRIVATE_JWK) {
    return JSON.parse(process.env.SIGNING_PRIVATE_JWK);
  }
  const devVars = readFileSync(join(__dirname, "../worker/.dev.vars"), "utf8");
  const m = devVars.match(/SIGNING_PRIVATE_JWK='([^']+)'/);
  if (!m) throw new Error("No SIGNING_PRIVATE_JWK in .dev.vars or env");
  return JSON.parse(m[1]);
}

async function mintSessionToken(privateJwk) {
  const key = await importJWK({ ...privateJwk, alg: "EdDSA" }, "EdDSA");
  const kid = privateJwk.kid || "awen-auth-1";
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    email: "test@example.com",
    name: "Test",
    role: "lead",
    tool: "darllen",
    sid: "a".repeat(32),
    iat: now,
    exp: now + 3600,
    typ: "session",
  })
    .setProtectedHeader({ alg: "EdDSA", typ: "JWT", kid })
    .sign(key);
}

async function verifyDarllenPath(token) {
  const jwks = createRemoteJWKSet(new URL(JWKS_URL));
  try {
    const { payload, protectedHeader } = await jwtVerify(token, jwks, {
      algorithms: ["EdDSA"],
    });
    return { ok: true, payload, protectedHeader };
  } catch (e) {
    return { ok: false, error: e.message, code: e.code, name: e.name };
  }
}

async function main() {
  let token = process.argv[2];
  if (!token) {
    const privateJwk = await loadPrivateJwk();
    token = await mintSessionToken(privateJwk);
    console.log("Minted test session token (darllen tool)\n");
  }

  const jwksRes = await fetch(JWKS_URL);
  console.log("JWKS status:", jwksRes.status);
  console.log("JWKS body:", await jwksRes.text());
  console.log("\n--- darllen path (jose createRemoteJWKSet + jwtVerify) ---");
  const result = await verifyDarllenPath(token);
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
