import { sha256Hex } from "./hash.ts";

// Finding a passage again after its note was edited, in the spirit of Hypothesis's annotation
// anchoring: exact offsets, then exact text elsewhere, then head…tail, then surrounding context,
// then approximate matching. See docs/specs/topics.md.

export const ANCHOR_CONTEXT = 32;

export interface PassageAnchor {
  readonly start: number;
  readonly end: number;
  readonly textHash: string;
  readonly head: string;
  readonly tail: string;
  readonly prefix: string;
  readonly suffix: string;
}

export type AnchorMethod = "exact" | "moved" | "headtail" | "context" | "fuzzy";

export interface ResolvedAnchor { readonly start: number; readonly end: number; readonly method: AnchorMethod }

export function makeAnchor(content: string, start: number, end: number): PassageAnchor {
  const text = content.slice(start, end);
  return {
    start,
    end,
    textHash: sha256Hex(text),
    head: text.slice(0, ANCHOR_CONTEXT),
    tail: text.slice(-ANCHOR_CONTEXT),
    prefix: content.slice(Math.max(0, start - ANCHOR_CONTEXT), start),
    suffix: content.slice(end, end + ANCHOR_CONTEXT),
  };
}

export function resolveAnchor(content: string, anchor: PassageAnchor): ResolvedAnchor | null {
  const length = anchor.end - anchor.start;
  if (length <= 0) {
    const holds = content.slice(Math.max(0, anchor.start - anchor.prefix.length), anchor.start) === anchor.prefix
      && content.slice(anchor.start, anchor.start + anchor.suffix.length) === anchor.suffix
      && anchor.start <= content.length;
    return holds ? { start: anchor.start, end: anchor.start, method: "exact" } : null;
  }
  if (sha256Hex(content.slice(anchor.start, anchor.end)) === anchor.textHash) {
    return { start: anchor.start, end: anchor.end, method: "exact" };
  }

  const heads = byDistance(occurrences(content, anchor.head), anchor.start);
  for (const h of heads) {
    if (sha256Hex(content.slice(h, h + length)) === anchor.textHash) return { start: h, end: h + length, method: "moved" };
  }

  const maxSpan = 2 * length + 64;
  for (const h of heads) {
    const t = content.indexOf(anchor.tail, h);
    if (t === -1) continue;
    const end = t + anchor.tail.length;
    if (end - h <= maxSpan) return { start: h, end, method: "headtail" };
  }

  if (anchor.prefix !== "" || anchor.suffix !== "") {
    const prefixes = anchor.prefix === ""
      ? (anchor.start === 0 ? [0] : [])
      : byDistance(occurrences(content, anchor.prefix).map((p) => p + anchor.prefix.length), anchor.start);
    for (const start of prefixes) {
      const end = anchor.suffix === "" ? content.length : content.indexOf(anchor.suffix, start);
      if (end !== -1 && end > start && end - start <= maxSpan) return { start, end, method: "context" };
    }
  }

  const head = fuzzyFind(content, anchor.head, anchor.start, 0);
  if (head) {
    const tail = fuzzyFind(content, anchor.tail, head.start + length - anchor.tail.length, head.start);
    if (tail && tail.end > head.start && tail.end - head.start <= maxSpan) return { start: head.start, end: tail.end, method: "fuzzy" };
  }
  return null;
}

function occurrences(content: string, needle: string): number[] {
  const out: number[] = [];
  if (needle === "") return out;
  for (let i = content.indexOf(needle); i !== -1; i = content.indexOf(needle, i + 1)) out.push(i);
  return out;
}

function byDistance(positions: number[], target: number): number[] {
  return positions.sort((a, b) => Math.abs(a - target) - Math.abs(b - target) || a - b);
}

/**
 * Approximate search for a pattern of at most 32 characters with up to a quarter of them wrong
 * (Wu–Manber bitap, Levenshtein distance). Returns the best match at or after `from`: fewest errors,
 * then nearest to `near`.
 */
function fuzzyFind(text: string, pattern: string, near: number, from: number): { start: number; end: number } | null {
  const m = pattern.length;
  if (m === 0 || m > 32) return null;
  const maxErrors = Math.floor(m / 4);
  const masks = new Map<string, number>();
  for (let i = 0; i < m; i++) masks.set(pattern[i], (masks.get(pattern[i]) ?? 0) | (1 << i));
  const goal = 1 << (m - 1);
  const rows = new Int32Array(maxErrors + 1);
  for (let d = 0; d <= maxErrors; d++) rows[d] = (1 << d) - 1;

  let best: { end: number; errors: number } | null = null;
  for (let j = Math.max(0, from); j < text.length; j++) {
    const mask = masks.get(text[j]) ?? 0;
    let previousOld = rows[0];
    rows[0] = ((rows[0] << 1) | 1) & mask;
    for (let d = 1; d <= maxErrors; d++) {
      const old = rows[d];
      // match | substitution | insertion (extra text char) | deletion (skipped pattern char)
      rows[d] = (((old << 1) | 1) & mask) | ((previousOld << 1) | 1) | previousOld | ((rows[d - 1] << 1) | 1);
      previousOld = old;
    }
    for (let d = 0; d <= maxErrors; d++) {
      if (rows[d] & goal) {
        const better = !best || d < best.errors
          || (d === best.errors && Math.abs(j - m + 1 - near) < Math.abs(best.end - m + 1 - near));
        if (better) best = { end: j, errors: d };
        break;
      }
    }
  }
  if (!best) return null;
  // The bitap pass gives the match's last character; pick the start with the smallest edit distance.
  const end = best.end + 1;
  let bestStart = Math.max(from, end - m);
  let bestDistance = Infinity;
  for (let s = Math.max(from, end - m - maxErrors); s <= Math.min(end - 1, end - m + maxErrors); s++) {
    const distance = levenshtein(pattern, text.slice(s, end));
    if (distance < bestDistance || (distance === bestDistance && Math.abs(end - s - m) < Math.abs(end - bestStart - m))) {
      bestDistance = distance;
      bestStart = s;
    }
  }
  return { start: bestStart, end };
}

function levenshtein(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    previous = current;
  }
  return previous[b.length];
}
