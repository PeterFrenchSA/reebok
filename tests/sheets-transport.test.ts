import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { Agent, globalAgent } from "node:https";
import { getDefaultAutoSelectFamilyAttemptTimeout } from "node:net";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { createSheetsAuth, googleFailure } from "../src/lib/sheets-transport";

test("token and workbook calls share only the dedicated Google agent", async t => {
  for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"]) {
    const original = process.env[key];
    delete process.env[key];
    t.after(() => { if (original !== undefined) process.env[key] = original; else delete process.env[key]; });
  }
  const originalTimeout = getDefaultAutoSelectFamilyAttemptTimeout();
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  const auth = createSheetsAuth("synthetic@example.invalid", privateKey);
  const seen: string[] = [];
  auth.transporter.defaults.fetchImplementation = async (url, init) => {
    const host = new URL(String(url)).hostname;
    seen.push(host);
    const agent = (init as { agent?: Agent }).agent;
    assert.ok(agent instanceof Agent);
    assert.notEqual(agent, globalAgent);
    assert.equal(agent.options.autoSelectFamilyAttemptTimeout, 1500);
    assert.ok(init?.signal);
    return Response.json(host === "oauth2.googleapis.com" ? { access_token: "synthetic", expires_in: 3600, token_type: "Bearer" } : {});
  };
  await auth.authorize();
  await auth.request({ url: "https://sheets.googleapis.com/v4/spreadsheets/test", timeout: 20000 });
  await auth.request({ url: "https://sheets.googleapis.com/v4/spreadsheets/test:batchUpdate", method: "POST", timeout: 60000 });
  assert.deepEqual(seen, ["oauth2.googleapis.com", "sheets.googleapis.com", "sheets.googleapis.com"]);
  assert.equal(getDefaultAutoSelectFamilyAttemptTimeout(), originalTimeout);
  process.env.HTTPS_PROXY = "https://proxy.invalid";
  assert.equal(createSheetsAuth("synthetic@example.invalid", privateKey).transporter.defaults.agent, undefined);
});

test("Google diagnostics expose stage and actionable cause, not provider data", () => {
  for (const [stage, error, pattern] of [
    ["Google sign-in", { cause: { code: "ETIMEDOUT" } }, /timed out/],
    ["Google sign-in", { response: { status: 400 } }, /rejected authentication/],
    ["Workbook metadata read", { code: "ENOTFOUND" }, /DNS lookup/],
    ["Workbook metadata read", { response: { status: 403 } }, /Editor access/],
    ["Workbook update", { response: { status: 429 } }, /rate limit/],
    ["Workbook update", { response: { status: 503 } }, /server error/],
    ["Workbook update", {}, /Delivery could not be confirmed/],
  ] as const) {
    const failure = googleFailure(stage, { ...error, message: "PRIVATE details", config: { key: "PRIVATE" } });
    assert.ok(failure.message.startsWith(stage)); assert.match(failure.message, pattern); assert.doesNotMatch(failure.message, /PRIVATE/);
  }
});

test("scheduled runner surfaces the curated job error and exits unsuccessfully", () => {
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
    globalThis.fetch = async () => Response.json({ error: "Google sign-in failed: Connection or request timed out." }, { status: 502 });
    await import("./scripts/sync-google-sheets.mjs");
  `], { encoding: "utf8", env: { NODE_ENV: "test", CRON_SECRET: "synthetic" } });
  assert.equal(child.status, 1); assert.match(child.stderr, /HTTP 502.*Google sign-in failed.*timed out/);
});
