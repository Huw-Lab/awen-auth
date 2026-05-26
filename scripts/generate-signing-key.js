#!/usr/bin/env node
"use strict";
// Run from awen-auth/: node scripts/generate-signing-key.js
// Requires: cd worker && npm install

const path = require("path");
const { pathToFileURL } = require("url");

const workerDir = path.resolve(__dirname, "../worker");

(async () => {
  const josePath = path.join(workerDir, "node_modules/jose/dist/node/esm/index.js");
  const { generateKeyPair, exportJWK } = await import(pathToFileURL(josePath).href);

  const kid = process.env.SIGNING_KID || "awen-auth-1";
  const { privateKey, publicKey } = await generateKeyPair("EdDSA", { crv: "Ed25519" });
  const privateJwk = await exportJWK(privateKey);
  privateJwk.kid = kid;
  privateJwk.alg = "EdDSA";
  const publicJwk = await exportJWK(publicKey);
  publicJwk.kid = kid;
  publicJwk.use = "sig";
  publicJwk.alg = "EdDSA";

  console.log("Private JWK (wrangler secret put SIGNING_PRIVATE_JWK --name awen-auth):");
  console.log(JSON.stringify(privateJwk));
  console.log("\nPublic JWKS (/.well-known/jwks.json shape):");
  console.log(JSON.stringify({ keys: [publicJwk] }, null, 2));
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
