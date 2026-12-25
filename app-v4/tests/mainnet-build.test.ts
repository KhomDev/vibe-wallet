import assert from "node:assert/strict";
import { test } from "node:test";
import { installRpcStub } from "./helpers/rpc-stub";

process.env.NEXT_PUBLIC_NEAR_NETWORK = "mainnet";

test("a mainnet build turns every demo, agent and cron route off", async () => {
  const { NextRequest } = await import("next/server");
  const { middleware } = await import("../middleware");
  const get = (path: string) => middleware(new NextRequest(`https://vibe.test${path}`, { headers: { host: "vibe.test" } })).status;
  for (const path of ["/api/demo/session", "/api/demo/send", "/api/demo/policy", "/api/agent/rules", "/api/agent/run", "/api/agent/status", "/api/cron/agent"]) {
    assert.equal(get(path), 404, path);
  }
  assert.equal(get("/api/intents/status"), 200);
});

test("the demo signer refuses a mainnet build even when the node claims to be testnet", async () => {
  const stub = installRpcStub({ chainId: "testnet" });
  try {
    const { NETWORK_ID } = await import("../lib/config");
    const { assertDemoNetwork } = await import("../lib/server/env");
    assert.equal(NETWORK_ID, "mainnet");
    await assert.rejects(assertDemoNetwork(), /only signs on testnet/);
  } finally {
    stub.restore();
  }
});
