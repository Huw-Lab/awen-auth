#!/usr/bin/env node
// sync-allowlist.js
// Reads ../allowlist.yaml, converts to JSON, pipes it into `wrangler secret put ALLOWLIST_JSON`.
// Single source of truth: allowlist.yaml. Run this after any edit.

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const ALLOWLIST_PATH = path.resolve(__dirname, "..", "allowlist.yaml");
const WORKER_DIR = path.resolve(__dirname, "..", "worker");

if (!fs.existsSync(ALLOWLIST_PATH)) {
  console.error("ERROR: allowlist.yaml not found at", ALLOWLIST_PATH);
  process.exit(2);
}
if (!fs.existsSync(path.join(WORKER_DIR, "wrangler.toml"))) {
  console.error("ERROR: wrangler.toml not found at", WORKER_DIR, "— is this the awen-auth folder?");
  process.exit(2);
}

let yaml;
try {
  yaml = require(path.join(WORKER_DIR, "node_modules", "js-yaml"));
} catch (e) {
  console.error("ERROR: js-yaml not found. Run `npm install` in the worker folder first:");
  console.error("       cd", WORKER_DIR, "&& npm install js-yaml");
  process.exit(2);
}

const raw = fs.readFileSync(ALLOWLIST_PATH, "utf8");
const parsed = yaml.load(raw);

if (!parsed || !Array.isArray(parsed.users)) {
  console.error("ERROR: allowlist.yaml must have a top-level `users:` list.");
  process.exit(2);
}

console.log(`Allowlist has ${parsed.users.length} user(s):`);
for (const u of parsed.users) {
  console.log(`  - ${u.email}  (${u.role})  tools: ${(u.tools || []).join(", ")}`);
}
console.log();

const allowlistJson = JSON.stringify({ users: parsed.users });

console.log("Pushing to Cloudflare Worker secret ALLOWLIST_JSON...");
const result = spawnSync(
  "npx",
  ["wrangler", "secret", "put", "ALLOWLIST_JSON"],
  {
    cwd: WORKER_DIR,
    input: allowlistJson,
    stdio: ["pipe", "inherit", "inherit"],
  },
);

if (result.status !== 0) {
  console.error("\nFAILED. Check the wrangler output above.");
  process.exit(result.status || 1);
}

console.log("\nDone. Changes are live immediately on the next sign-in attempt.");
