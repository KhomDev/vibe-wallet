import assert from "node:assert/strict";
import { test } from "node:test";
import { acceptModelIntent, parseIntent, type WalletIntent } from "../lib/intent";

const BOB = "bob.testnet";

function send(amountNear: string, recipient = BOB): WalletIntent {
  return { type: "send", recipient, amountNear };
}

function reaches(message: string, intent: WalletIntent): boolean {
  const accepted = acceptModelIntent(message, intent);
  return JSON.stringify(accepted) === JSON.stringify(intent);
}

test("a swap amount or token the user did not say never reaches the card", () => {
  const swap = (amountNear: string, toSymbol: "USDC" | "USDT" | "ETH" = "USDC"): WalletIntent => ({ type: "quote_swap", amountNear, toSymbol });
  assert.deepEqual(acceptModelIntent("swap 0.1 near to usdc", swap("1")), swap("0.1"));
  assert.deepEqual(acceptModelIntent("swap 0.1 near to usdc", swap("0.1", "USDT")), swap("0.1"));
  assert.equal(acceptModelIntent("can you swap some near into usdc", swap("1")).type, "unknown");
  assert.equal(acceptModelIntent("swap 5 usdc for near", swap("5")).type, "unknown");
  assert.equal(reaches("could you get me usdc for half a near", swap("0.5")), true);
  assert.equal(reaches("trade 0.2 near into tether please, swap it", swap("0.2", "USDT")), true);
});

test("a price rule keeps the said price and the said amount apart", () => {
  const rule = (belowUsd: number, amountNear: string): WalletIntent => ({ type: "price_rule", belowUsd, amountNear, toSymbol: "USDC" });
  const said = "when near goes under $3 please quote 0.5 near into usdc";
  assert.equal(reaches(said, rule(3, "0.5")), true);
  assert.equal(reaches(said, rule(30, "0.5")), false);
  assert.equal(reaches(said, rule(0.5, "3")), false);
});

test("a limit the user did not say is never drafted", () => {
  assert.deepEqual(acceptModelIntent("set daily limit to 3", { type: "set_limit", dailyNear: "300" }), parseIntent("set daily limit to 3"));
  assert.deepEqual(acceptModelIntent("set daily limit to 3", { type: "set_limit", perTxNear: "3" }), parseIntent("set daily limit to 3"));
  assert.equal(reaches("make my daily cap three near", { type: "set_limit", dailyNear: "3" }), true);
});

test("digits inside an account name are not an amount", () => {
  assert.equal(reaches("send some near to bob2.testnet", send("2", "bob2.testnet")), false);
  assert.equal(reaches("pay carol-5.testnet", send("5", "carol-5.testnet")), false);
});

test("a piece of a larger or unclear number is not the amount", () => {
  const cases: [string, string][] = [
    ["please send bob 1,5 near", "5"],
    ["please send bob 1,000 near", "1"],
    ["please send bob five hundred near", "5"],
    ["please send bob twenty five near", "5"],
    ["please send bob point two five near", "0.2"],
    ["please send bob one and a half near", "1"],
    ["please send bob one and a half near", "0.5"],
    ["please send bob 1/2 near", "1"],
    ["please send bob half of my balance", "0.5"],
    ["please send bob 5% of my near", "5"],
    ["please send bob -5 near", "5"],
    ["please send bob 1e3 near", "1"],
    ["please send bob two hundredths near", "2"],
    ["please send bob minus 5 near", "5"],
    ["please send bob 5 k near", "5"],
  ];
  for (const [message, amount] of cases) assert.equal(reaches(message, send(amount)), false, `${message} -> ${amount}`);
});

test("spoken amounts are read as one number", () => {
  const cases: [string, string][] = [
    ["please send bob twenty five near", "25"],
    ["please send bob twenty-five near", "25"],
    ["please send bob point two five near", "0.25"],
    ["please send bob zero point oh five near", "0.05"],
    ["please send bob one point 5 near", "1.5"],
    ["please send bob one and a half near", "1.5"],
    ["please send bob half a near", "0.5"],
    ["please send bob a tenth of a near", "0.1"],
    ["please send bob two near", "2"],
    ["please send bob 0.10near", "0.1"],
  ];
  for (const [message, amount] of cases) assert.equal(reaches(message, send(amount)), true, `${message} -> ${amount}`);
});

test("an amount in another currency is not an amount of NEAR", () => {
  for (const message of ["please send bob 5 usdc", "please send bob $5", "please send bob 5 dollars", "please send bob €5"]) {
    assert.equal(reaches(message, send("5")), false, message);
  }
});

test("two payments in one sentence are never mixed", () => {
  const message = "send 1 near to alice.testnet and 5 to bob.testnet";
  assert.equal(reaches(message, send("5", "alice.testnet")), false);
  assert.equal(reaches(message, send("1", "bob.testnet")), false);
});

test("with several names, only the one after 'to' can be the recipient", () => {
  assert.equal(reaches("alice says hi, please send 1 near to bob", send("1", "alice.testnet")), false);
  assert.equal(reaches("alice says hi, please send 1 near to bob", send("1")), true);
  assert.equal(reaches("send 1 near to bob.testnet, not mallory.testnet", send("1", "mallory.testnet")), false);
  assert.equal(reaches("send 1 near to myself.testnet", send("1", "send.testnet")), false);
});

test("a description such as 'my editor' is not an account", () => {
  for (const message of ["send 0.1 NEAR to my editor", "Every Friday send 0.1 NEAR to my editor", "send 0.1 near to the", "send 1 near to him"]) {
    assert.equal(parseIntent(message).type, "unknown", message);
  }
  assert.equal(reaches("send 0.1 near to my editor", send("0.1", "editor.testnet")), false);
  assert.deepEqual(parseIntent("send 0.1 near to my.testnet"), send("0.1", "my.testnet"));
});

test("the local parser never keeps a piece of a number", () => {
  assert.equal(parseIntent("set daily limit to 1,000").type, "unknown");
  assert.equal(parseIntent("set transaction limit to 1,5").type, "unknown");
  assert.equal(parseIntent("set daily limit to 5k").type, "unknown");
  assert.deepEqual(parseIntent("send 0.1near to bob.testnet"), send("0.1"));
});
