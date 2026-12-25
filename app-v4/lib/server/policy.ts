import type { StoredPolicy } from "../policy";
import { type AgentState, visitorRecord } from "./state";

export const DEMO_POLICY_DEFAULTS: Omit<StoredPolicy, "allowlist" | "killed"> = {
  perTxNear: "0.3",
  dailyNear: "2",
  thresholdNear: "0.2",
  confirmPhrase: "confirm send",
  allowlistOnly: true,
};

export function demoStoredPolicy(recipientId: string, killed: boolean, allowlist: string[]): StoredPolicy {
  const allowed = [recipientId, ...allowlist.filter((id) => id !== recipientId)];
  return {
    ...DEMO_POLICY_DEFAULTS,
    allowlist: [...new Set(allowed)],
    killed,
  };
}

export function visitorPolicy(state: AgentState, recipientId: string, visitorKey: string): StoredPolicy & { globalKilled: boolean; stopped: boolean } {
  const visitor = visitorRecord(state, visitorKey);
  const policy = demoStoredPolicy(recipientId, state.killed || visitor.stopped, [...state.allowlist, ...visitor.allowlist]);
  return { ...policy, globalKilled: state.killed, stopped: visitor.stopped };
}
