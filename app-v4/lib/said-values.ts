import { isImplicitAccountId, isValidAccountId, resolveAccountInput } from "./account-id";
import { NETWORK_ID } from "./config";

// A bare one of these after "to" describes someone; it is not an account name. "my.near" still is.
const NOT_BARE_NAMES = new Set([
  "a", "an", "the", "my", "our", "your", "his", "her", "their", "its", "this", "that", "these", "those",
  "me", "myself", "him", "them", "us", "you", "it", "someone", "somebody", "everyone", "anyone",
  "send", "pay", "transfer", "swap", "sell", "buy", "quote", "convert", "exchange", "make", "give", "get", "cover", "split",
  "to", "for", "from", "and", "or", "not", "please", "near", "usdc", "usdt", "eth", "every", "each", "allow", "trust", "whitelist", "add",
]);

const POSSESSIVE_RECIPIENT = /\bto (?:my|our|your|his|her|their|the|a|an|this|that|some)\b/;

export function isBareNameWord(token: string): boolean {
  return NOT_BARE_NAMES.has(token);
}

function wordsOf(normalized: string): string[] {
  return normalized
    .replace(/(^| )(\d+(?:\.\d+)?|\.\d+)(?:n|near)(?=[ ,;.]|$)/g, "$1$2 near")
    .split(/[\s;!?()[\]"']+|,(?!\d)|(?<!\d),/)
    .map((word) => word.replace(/[.:]+$/, ""))
    .filter(Boolean);
}

function resolvedAccount(word: string): string | null {
  const token = word.replace(/^@+/, "");
  if (!/^[a-z0-9][a-z0-9._-]{1,63}$/.test(token) || isBareNameWord(token)) return null;
  const accountId = resolveAccountInput(token, NETWORK_ID);
  return isValidAccountId(accountId) ? accountId : null;
}

export function accountsSaid(normalized: string): Set<string> {
  return new Set(wordsOf(normalized).map(resolvedAccount).filter((account): account is string => account !== null));
}

function isPlainNumber(word: string): boolean {
  return /^(?:\d+(?:\.\d+)?|\.\d+)$/.test(word);
}

function looksWrittenAsAccount(word: string): boolean {
  if (word.startsWith("@") || isImplicitAccountId(word)) return true;
  return word.includes(".") && /[a-z]/.test(word);
}

export function isOnlyRecipientSaid(normalized: string, recipient: string): boolean {
  const words = wordsOf(normalized);
  const explicit = new Set<string>();
  words.forEach((word, index) => {
    if (isPlainNumber(word) || NUMBER_WORD.test(word)) return;
    if (!looksWrittenAsAccount(word) && words[index - 1] !== "to") return;
    const account = resolvedAccount(word);
    if (account) explicit.add(account);
  });
  if (explicit.size > 0) return explicit.size === 1 && explicit.has(recipient);
  return !POSSESSIVE_RECIPIENT.test(normalized) && accountsSaid(normalized).has(recipient);
}

const UNITS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
const TEENS = ["ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const DIGIT = `(?:${UNITS.join("|")}|oh)`;
const WHOLE = `(?:(?:${TENS.join("|")})(?:[ -](?:${UNITS.slice(1).join("|")}))?|${TEENS.join("|")}|${UNITS.join("|")}|\\d+)`;
const NUMBER_WORD = new RegExp(`^${WHOLE}$`);
const FRACTIONS: Record<string, string> = { half: "5", quarter: "25", tenth: "1" };
const FRACTION = `(${Object.keys(FRACTIONS).join("|")})`;
const NOT_NEAR_UNIT = /^(?:usdc?|usdt|tether|eth|ether|ethereum|btc|bitcoin|sol|dollars?|bucks|euros?|pounds?|cents?|percent|yocto|yoctonear|wnear|k|m|%)$/;
const USD_UNIT = /^(?:usd|dollars?|bucks)$/;
const UNSUPPORTED_NUMBER_WORD = /\b(?:hundreds?|thousands?|thousandths?|hundredths?|tenths?|million|billion|half|quarters?|thirds?|dozen|couple|few|several|point|double|triple|twice|minus|negative)\b/;

function wholeValue(words: string): string {
  if (/^\d+$/.test(words)) return words;
  return String(words.split(/[ -]/).reduce((sum, word) => {
    if (TENS.includes(word)) return sum + (TENS.indexOf(word) + 2) * 10;
    if (TEENS.includes(word)) return sum + TEENS.indexOf(word) + 10;
    return sum + UNITS.indexOf(word);
  }, 0));
}

function digitsValue(words: string): string {
  return words.split(" ").map((word) => (/^\d+$/.test(word) ? word : word === "oh" ? "0" : String(UNITS.indexOf(word)))).join("");
}

export function canonicalDecimal(value: string): string {
  const [whole, fraction = ""] = value.split(".");
  const significant = fraction.replace(/0+$/, "");
  return `${whole.replace(/^0+(?=\d)/, "") || "0"}${significant ? `.${significant}` : ""}`;
}

export type SaidNumbers = { near: Set<string>; usd: Set<string>; unreadable: boolean };

export function numbersSaid(normalized: string): SaidNumbers {
  let unreadable = false;
  const words = wordsOf(normalized).filter((word, index, all) => {
    if (/^[a-z]+$/.test(word) || isPlainNumber(word) || /^\$(?:\d+(?:\.\d+)?|\.\d+)$/.test(word)) return true;
    if (/^[a-z]+-[a-z]+$/.test(word) && NUMBER_WORD.test(word)) return true;
    if (/^[a-z]/.test(word) || looksWrittenAsAccount(word) || (all[index - 1] === "to" && /[a-z]/.test(word))) return false;
    return true;
  });
  const read = words
    .join(" ")
    .replace(new RegExp(`(?<![\\w.$-])(${WHOLE}) and (?:a|one) ${FRACTION}(?![\\w-])`, "g"), (_m, whole: string, part: string) => `${wholeValue(whole)}.${FRACTIONS[part]}`)
    .replace(new RegExp(`(?<![\\w.$-])(?:(${WHOLE}) )?point ((?:${DIGIT}|\\d+)(?: (?:${DIGIT}|\\d+))*)(?![\\w.-])`, "g"), (_m, whole: string | undefined, digits: string) => `${whole ? wholeValue(whole) : "0"}.${digitsValue(digits)}`)
    .replace(new RegExp(`(?<![\\w.$-])(?:(?:a|one) )?${FRACTION}(?= (?:of )?(?:an? )?near\\b)`, "g"), (_m, part: string) => `0.${FRACTIONS[part]}`)
    .replace(new RegExp(`(?<![\\w.$-])${WHOLE}(?![\\w.-])`, "g"), wholeValue);

  if (UNSUPPORTED_NUMBER_WORD.test(read)) unreadable = true;
  const near = new Set<string>();
  const usd = new Set<string>();
  const tokens = read.split(" ");
  tokens.forEach((token, index) => {
    if (/^\$/.test(token) && /^\$(?:\d+(?:\.\d+)?|\.\d+)$/.test(token)) {
      usd.add(canonicalDecimal(token.slice(1)));
      return;
    }
    if (!isPlainNumber(token)) {
      if (/\p{Nd}/u.test(token) || /^[-+~]/.test(token)) unreadable = true;
      return;
    }
    const value = canonicalDecimal(token);
    const next = tokens[index + 1] ?? "";
    if (USD_UNIT.test(next) || /^(?:below|under)$/.test(tokens[index - 1] ?? "")) usd.add(value);
    else if (NOT_NEAR_UNIT.test(next)) unreadable = true;
    else near.add(value);
  });
  return { near, usd, unreadable };
}

export function isOnlyNearAmountSaid(normalized: string, amountNear: string): boolean {
  const said = numbersSaid(normalized);
  return !said.unreadable && said.usd.size === 0 && said.near.size === 1 && said.near.has(canonicalDecimal(amountNear));
}

const SYMBOL_WORDS = { USDC: /\busdc\b/, USDT: /\b(?:usdt|tether)\b/, ETH: /\b(?:eth|ether|ethereum)\b/ } as const;

export function isOnlySymbolSaid(normalized: string, symbol: keyof typeof SYMBOL_WORDS): boolean {
  const said = (Object.keys(SYMBOL_WORDS) as (keyof typeof SYMBOL_WORDS)[]).filter((name) => SYMBOL_WORDS[name].test(normalized));
  return said.length === 1 && said[0] === symbol;
}
