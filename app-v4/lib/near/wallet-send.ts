import { assessSend, assessSwap, phraseMatches, type Policy } from "../policy";
import { NETWORK_ID } from "../config";
import { SendError } from "./broadcast";
import { accountExists, estimateTransferFee, readBalance } from "./read";
import { walletSend, type WalletOutcome, type WalletTx } from "./wallet-connector";

const DECLINED_BY_USER = /\buser (?:has )?(?:reject|cancel|declin|denied|abort|closed)|\b(?:reject|cancell?|declin|deni)ed by (?:the )?user\b|^(?:rejected|cancell?ed|declined|denied)\b|\bpopup closed\b|\bwindow closed\b/i;

export function walletSendError(err: unknown): SendError {
  const message = err instanceof Error ? err.message : String(err);
  return DECLINED_BY_USER.test(message) ? new SendError(message, false, "not-sent") : new SendError(message, true, "unknown");
}

export async function askWalletToSend(accountId: string, transactions: WalletTx[]): Promise<WalletOutcome> {
  try {
    return await walletSend(accountId, transactions);
  } catch (err) {
    throw walletSendError(err);
  }
}

export function reserveSwapSpend(input: {
  readPolicy: () => Policy;
  readSpentTodayYocto: () => bigint;
  facts: Omit<Parameters<typeof assessSwap>[1], "spentTodayYocto">;
  onReserved: () => void;
}): void {
  const check = assessSwap(input.readPolicy(), { ...input.facts, spentTodayYocto: input.readSpentTodayYocto() });
  if (check.blockReason) throw new SendError(check.blockReason, false, "not-sent");
  input.onReserved();
}

export async function walletTransfer(input: {
  accountId: string;
  recipient: string;
  amountYocto: bigint;
  readPolicy: () => Policy;
  readSpentTodayYocto: () => bigint;
  userConfirmed: boolean;
  confirmationPhrase: string | null;
  onBeforeBroadcast?: () => void;
}): Promise<WalletOutcome> {
  const refuse = (message: string): never => {
    throw new SendError(message, false, "not-sent");
  };
  if (!input.userConfirmed) refuse("Not confirmed.");
  if (input.readPolicy().killed) refuse("The kill switch is on. Sending is stopped.");
  const [balance, exists, feeYocto] = await Promise.all([
    readBalance(input.accountId),
    accountExists(input.recipient),
    estimateTransferFee(input.recipient === input.accountId),
  ]);
  if (!balance) refuse(`Your account is not visible on ${NETWORK_ID}.`);
  // From this read to onBeforeBroadcast nothing awaits, so another send or a kill switch cannot slip in between.
  const policy = input.readPolicy();
  const check = assessSend(policy, {
    recipient: input.recipient,
    amountYocto: input.amountYocto,
    feeYocto,
    availableYocto: BigInt(balance!.availableYocto),
    spentTodayYocto: input.readSpentTodayYocto(),
    accountExists: exists,
  }, input.accountId);
  if (check.blockReason) refuse(check.blockReason);
  if (check.needsPhrase && !phraseMatches(policy, input.confirmationPhrase)) refuse("This send needs the confirm phrase as well as the slide.");
  input.onBeforeBroadcast?.();
  return askWalletToSend(input.accountId, [{ receiverId: input.recipient, actions: [{ type: "Transfer", params: { deposit: input.amountYocto.toString() } }] }]);
}
