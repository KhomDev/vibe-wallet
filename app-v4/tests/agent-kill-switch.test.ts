import assert from "node:assert/strict";
import { after, before, beforeEach, mock, test } from "node:test";
import { KeyPair } from "near-api-js";
import { installRpcStub } from "./helpers/rpc-stub";
import { LIMITS, MemoryStore, normalize, prune, setStateStore, spentToday, STATE_VERSION, transact, utcDay, type AgentState } from "../lib/server/state";
import { resetRateLimits } from "../lib/server/rate-limit";
import { resetDemoNetworkCheck } from "../lib/server/env";
import { parseNear } from "../lib/units";
import * as cron from "../app/api/cron/agent/route";

const CRON_SECRET = "test-cron-secret-not-real";
const demoKey = KeyPair.fromRandom("ed25519");
process.env.DEMO_NEAR_ACCOUNT_ID = "demo-account.testnet";
process.env.DEMO_NEAR_PRIVATE_KEY = demoKey.toString();
process.env.DEMO_NEAR_PUBLIC_KEY = demoKey.getPublicKey().toString();
process.env.DEMO_RECIPIENT_ACCOUNT_ID = "demo-friend.testnet";
process.env.CRON_SECRET = CRON_SECRET;
process.env.AGENT_SOCIAL_MIRROR = "off";
process.env.VIBE_SECRETS_DIR = "/nonexistent-test-dir";
delete process.env.VERCEL;
delete process.env.BLOB_READ_WRITE_TOKEN;

const DAY_MS = 86_400_000;
const LONG_AGO = utcDay(new Date(Date.now() - 60 * DAY_MS));

let stub: ReturnType<typeof installRpcStub>;
before(() => {
  stub = installRpcStub({ known: ["demo-account.testnet", "demo-friend.testnet", "carol.testnet"] });
});
after(() => {
  stub.restore();
  setStateStore(null);
});
beforeEach(() => {
  resetRateLimits();
  resetDemoNetworkCheck();
  stub.sent.length = 0;
});

function stateWithDailyPayment(change: Partial<AgentState>): AgentState {
  return {
    ...normalize({ version: STATE_VERSION }),
    rules: [{ id: "rent", type: "schedule_send", createdAt: LONG_AGO, enabled: true, amountNear: "0.1", recipient: "demo-friend.testnet", cadence: "daily", owner: "v:alice" }],
    ...change,
  };
}

async function runCron(state: AgentState): Promise<void> {
  setStateStore(new MemoryStore(state));
  const response = await cron.GET(new Request("https://vibe.test/api/cron/agent", { headers: { authorization: `Bearer ${CRON_SECRET}` } }));
  assert.equal(response.status, 200);
}

test("the daily cron pays a due rule when nothing is stopped", async () => {
  await runCron(stateWithDailyPayment({}));
  assert.equal(stub.sent.length, 1);
});

test("a visitor's kill switch still stops scheduled payments long after they pressed it", async () => {
  const state = stateWithDailyPayment({ visitors: { "v:alice": { allowlist: [], stopped: true, seen: LONG_AGO } } });
  await runCron(state);
  await runCron(prune(state));
  assert.equal(stub.sent.length, 0);
});

test("the operator's global kill switch stops scheduled payments", async () => {
  await runCron(stateWithDailyPayment({ killed: true }));
  assert.equal(stub.sent.length, 0);
});

test("pruning drops idle visitors but never one who owns a rule or pressed stop", () => {
  const recent = Array.from({ length: LIMITS.visitors + 5 }, (_, index) => [`v:new${index}`, { allowlist: ["bob.testnet"], stopped: false, seen: utcDay() }] as const);
  const state = stateWithDailyPayment({
    visitors: {
      ...Object.fromEntries(recent),
      "v:alice": { allowlist: ["carol.testnet"], stopped: false, seen: LONG_AGO },
      "v:stopped": { allowlist: [], stopped: true, seen: LONG_AGO },
      "v:idle": { allowlist: ["bob.testnet"], stopped: false, seen: LONG_AGO },
    },
  });
  const kept = prune(state).visitors;
  assert.deepEqual(kept["v:alice"]?.allowlist, ["carol.testnet"]);
  assert.equal(kept["v:stopped"]?.stopped, true);
  assert.equal(kept["v:idle"], undefined);
  assert.ok(Object.keys(kept).length <= LIMITS.visitors);
});

test("a run that crosses midnight UTC does not reset what the new day has already spent", async () => {
  const beforeMidnight = new Date("2026-12-24T23:59:59Z");
  const afterMidnight = new Date("2026-12-25T00:00:01Z");
  const stubbedFetch = globalThis.fetch;
  mock.timers.enable({ apis: ["Date"], now: beforeMidnight });
  let crossed = false;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!crossed) {
      crossed = true;
      mock.timers.setTime(afterMidnight.getTime());
      await transact((current) => ({ state: { ...current, spentDay: utcDay(afterMidnight), spentYocto: parseNear("5").toString() }, result: undefined }));
    }
    return stubbedFetch(input as RequestInfo, init);
  }) as typeof fetch;
  try {
    const store = new MemoryStore(stateWithDailyPayment({}));
    setStateStore(store);
    await cron.GET(new Request("https://vibe.test/api/cron/agent", { headers: { authorization: `Bearer ${CRON_SECRET}` } }));
    assert.equal(crossed, true);
    assert.ok(spentToday(store.peek()!, afterMidnight) > parseNear("5"));
  } finally {
    globalThis.fetch = stubbedFetch;
    mock.timers.reset();
  }
});

test("a scheduled payment stops when its recipient is no longer on the allowlist", async () => {
  await runCron(stateWithDailyPayment({ rules: [{ ...stateWithDailyPayment({}).rules[0], recipient: "carol.testnet" }] }));
  assert.equal(stub.sent.length, 0);
});
