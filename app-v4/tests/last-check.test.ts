import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { KeyPair } from "near-api-js";
import { installRpcStub } from "./helpers/rpc-stub";
import { SendError } from "../lib/near/broadcast";
import { executePrepared, executeTransfer } from "../lib/near/signer";
import { reserveSwapSpend, walletSendError, walletTransfer } from "../lib/near/wallet-send";
import { assessSwap, defaultStoredPolicy, toPolicy } from "../lib/policy";
import { parseNear } from "../lib/units";

const key = KeyPair.fromRandom("ed25519");
const ALICE = "alice.testnet";
const BOB = "bob.testnet";
const policy = toPolicy({ ...defaultStoredPolicy(), perTxNear: "2", dailyNear: "3", thresholdNear: "2.5", allowlist: [BOB] });

let stub: ReturnType<typeof installRpcStub>;
before(() => {
  stub = installRpcStub({ known: [ALICE, BOB] });
});
after(() => stub.restore());
beforeEach(() => {
  stub.sent.length = 0;
});

const isRefusal = (err: unknown) => err instanceof SendError && !err.broadcast && err.outcome === "not-sent";

function browserSend(overrides: Partial<Parameters<typeof executeTransfer>[0]> = {}) {
  return executeTransfer({
    accountId: ALICE,
    fullSecret: key.toString(),
    expectedPublicKey: key.getPublicKey().toString(),
    recipient: BOB,
    amountYocto: parseNear("2"),
    readPolicy: () => policy,
    readSpentTodayYocto: () => 0n,
    userConfirmed: true,
    confirmationPhrase: null,
    ...overrides,
  });
}

test("what the browser signer broadcasts is the recipient and amount it was given", async () => {
  await browserSend({ amountYocto: parseNear("0.123456") });
  assert.deepEqual(stub.sent.map(({ signer, receiver, depositYocto }) => ({ signer, receiver, depositYocto })), [
    { signer: ALICE, receiver: BOB, depositYocto: parseNear("0.123456").toString() },
  ]);
});

test("the browser signer refuses what the policy blocks, on its own", async () => {
  await assert.rejects(browserSend({ amountYocto: parseNear("2.1") }), isRefusal);
  await assert.rejects(browserSend({ recipient: "nobody.testnet" }), isRefusal);
  await assert.rejects(browserSend({ readPolicy: () => ({ ...policy, thresholdYocto: parseNear("1") }) }), isRefusal);
  await assert.rejects(browserSend({ userConfirmed: false }), isRefusal);
  assert.equal(stub.sent.length, 0);
});

test("two browser sends started together cannot both pass the same daily limit", async () => {
  let spent = 0n;
  const both = () => browserSend({
    readSpentTodayYocto: () => spent,
    onBeforeBroadcast: () => { spent += parseNear("2"); },
  });
  const results = await Promise.allSettled([both(), both()]);
  assert.deepEqual(results.map((result) => result.status), ["fulfilled", "rejected"]);
  assert.equal(stub.sent.length, 1);
});

test("two connected-wallet sends started together cannot both pass the same daily limit", async () => {
  let spent = 0n;
  let askedWallet = 0;
  const both = () => walletTransfer({
    accountId: ALICE,
    recipient: BOB,
    amountYocto: parseNear("2"),
    readPolicy: () => policy,
    readSpentTodayYocto: () => spent,
    userConfirmed: true,
    confirmationPhrase: null,
    onBeforeBroadcast: () => { spent += parseNear("2"); askedWallet += 1; },
  });
  const results = await Promise.allSettled([both(), both()]);
  assert.equal(askedWallet, 1);
  assert.equal(results.filter((result) => result.status === "rejected" && isRefusal(result.reason)).length, 1);
});

test("a kill switch pressed while the send is being checked still stops it", async () => {
  let reads = 0;
  const pressedMeanwhile = () => ({ ...policy, killed: ++reads > 1 });
  await assert.rejects(browserSend({ readPolicy: pressedMeanwhile }), isRefusal);
  reads = 0;
  await assert.rejects(walletTransfer({ accountId: ALICE, recipient: BOB, amountYocto: parseNear("1"), readPolicy: pressedMeanwhile, readSpentTodayYocto: () => 0n, userConfirmed: true, confirmationPhrase: null }), isRefusal);
  assert.equal(stub.sent.length, 0);
});

test("a swap reserves its spend only if the limits still allow it at that moment", () => {
  const facts = { amountYocto: parseNear("1"), extraYocto: 0n, feeYocto: 0n, availableYocto: parseNear("50"), maxSwapYocto: parseNear("1") };
  let reserved = 0;
  const reserve = (killed: boolean, spentNear: string) => reserveSwapSpend({
    readPolicy: () => ({ ...policy, killed }),
    readSpentTodayYocto: () => parseNear(spentNear),
    facts,
    onReserved: () => { reserved += 1; },
  });
  assert.equal(assessSwap(policy, { ...facts, spentTodayYocto: 0n }).ok, true);
  assert.throws(() => reserve(true, "0"), isRefusal);
  assert.throws(() => reserve(false, "2.5"), isRefusal);
  assert.equal(reserved, 0);
  reserve(false, "2");
  assert.equal(reserved, 1);
});

test("only a wallet error that says the user declined gives the reserved spend back", () => {
  for (const message of ["User rejected the request", "Rejected by user", "User closed the window before completing the action", "Popup closed", "cancelled"]) {
    assert.equal(walletSendError(new Error(message)).outcome, "not-sent", message);
  }
  for (const message of ["Connection closed before the response arrived", "Failed to fetch status for user account", "request timeout", "The transaction was rejected: {\"Failure\":{}}"]) {
    assert.equal(walletSendError(new Error(message)).outcome, "unknown", message);
  }
});

test("prepared swap transactions go only to the contracts the caller allowed, and only when confirmed", async () => {
  const prepared = (receiverId: string, userConfirmed = true) => executePrepared({
    accountId: ALICE,
    fullSecret: key.toString(),
    expectedPublicKey: key.getPublicKey().toString(),
    transactions: [{ receiverId, actions: [{ type: "Transfer", params: { deposit: "5" } }] }],
    allowedReceivers: [BOB],
    userConfirmed,
  });
  await assert.rejects(prepared("mallory.testnet"), isRefusal);
  await assert.rejects(prepared(BOB, false), isRefusal);
  assert.equal(stub.sent.length, 0);
  await prepared(BOB);
  assert.equal(stub.sent.length, 1);
});
