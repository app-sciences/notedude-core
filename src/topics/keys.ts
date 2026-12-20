import { sha256Hex } from "./hash.ts";

// Cache keys and the mask applied to text before it goes to a model. See docs/specs/topics.md.

export interface TopicInput {
  readonly topicId: string;
  readonly title: string;
  readonly passages: readonly { readonly id: string; readonly textHash: string }[];
  readonly correctionsVersion: string;
  readonly promptVersion: string;
  readonly model: string;
}

/** Equal input means the topic doesn't need compiling again. */
export function topicInputHash(input: TopicInput): string {
  const passages = [...input.passages]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((p) => [p.id, p.textHash]);
  return sha256Hex(JSON.stringify([input.topicId, input.title, passages, input.correctionsVersion, input.promptVersion, input.model]));
}

// IBAN lengths by country (SWIFT IBAN registry).
const IBAN_LENGTHS: Record<string, number> = {
  AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22, BH: 22, BR: 29, BY: 28, CH: 21, CR: 22, CY: 28,
  CZ: 24, DE: 22, DK: 18, DO: 28, EE: 20, EG: 29, ES: 24, FI: 18, FO: 18, FR: 27, GB: 22, GE: 22, GI: 23, GL: 18,
  GR: 27, GT: 28, HR: 21, HU: 28, IE: 22, IL: 23, IQ: 23, IS: 26, IT: 27, JO: 30, KW: 30, KZ: 20, LB: 28, LC: 32,
  LI: 21, LT: 20, LU: 20, LV: 21, LY: 25, MC: 27, MD: 24, ME: 22, MK: 19, MR: 27, MT: 31, MU: 30, NL: 18, NO: 15,
  PK: 24, PL: 28, PS: 29, PT: 25, QA: 29, RO: 24, RS: 22, SA: 24, SC: 31, SD: 18, SE: 24, SI: 19, SK: 24, SM: 27,
  ST: 25, SV: 28, TL: 23, TN: 24, TR: 26, UA: 29, VA: 22, VG: 24, XK: 20,
};

const IBAN_CANDIDATE_RE = /(?<![A-Za-z0-9])([A-Za-z]{2})(\d{2})((?: ?[A-Za-z0-9]){11,30})/g;
const DIGIT_RUN_RE = /\d+(?:[ -]\d+)*/g;
const SSN_RE = /(?<![\d-])\d{3}-\d{2}-\d{4}(?![\d-])/g;

/** Masks card numbers, IBANs and US SSNs so they never reach a model. */
export function maskSensitiveNumbers(text: string): string {
  return maskCards(maskIbans(text)).replace(SSN_RE, "[SSN]");
}

function maskIbans(text: string): string {
  return text.replace(IBAN_CANDIDATE_RE, (match: string, country: string) => {
    const length = IBAN_LENGTHS[country.toUpperCase()];
    if (!length) return match;
    // Walk the match until `length` letters or digits are consumed; the rest is not part of it.
    let count = 0;
    let end = 0;
    while (end < match.length && count < length) {
      if (match[end] !== " ") count++;
      end++;
    }
    const compact = match.slice(0, end).replace(/ /g, "").toUpperCase();
    if (compact.length !== length || !ibanChecksumOk(compact)) return match;
    const rest = match.slice(end);
    if (/^[A-Za-z0-9]/.test(rest)) return match;
    return `[IBAN]${rest}`;
  });
}

function ibanChecksumOk(iban: string): boolean {
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const ch of rearranged) {
    const value = /\d/.test(ch) ? ch : String(ch.charCodeAt(0) - 55);
    for (const digit of value) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
}

function maskCards(text: string): string {
  return text.replace(DIGIT_RUN_RE, (run: string, offset: number) => {
    if (/\d/.test(text[offset - 1] ?? "") || /\d/.test(text[offset + run.length] ?? "")) return run;
    // Digit groups separated by single spaces or hyphens; mask the longest valid window from the left.
    const groups: { start: number; end: number; digits: string }[] = [];
    for (const m of run.matchAll(/\d+/g)) groups.push({ start: m.index, end: m.index + m[0].length, digits: m[0] });
    let out = "";
    let cursor = 0;
    let i = 0;
    while (i < groups.length) {
      let matched = -1;
      let digits = "";
      for (let j = i; j < groups.length; j++) {
        digits += groups[j].digits;
        if (digits.length > 19) break;
        if (digits.length >= 13 && luhnOk(digits)) matched = j;
      }
      if (matched === -1) { i++; continue; }
      out += run.slice(cursor, groups[i].start) + "[card number]";
      cursor = groups[matched].end;
      i = matched + 1;
    }
    return out + run.slice(cursor);
  });
}

function luhnOk(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
}
