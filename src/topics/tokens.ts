// Exact tokens: the details a topic page must copy from its sources, never invent. A line's token is
// supported only when a cited passage has the same token. See docs/specs/topics.md.

const URL_RE = /https?:\/\/[^\s<>()[\]"']+/gi;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const TAG_RE = /#[\w-]+/g;
const HANDLE_RE = /(?<![\w.@])@[A-Za-z0-9_](?:[A-Za-z0-9_.-]*[A-Za-z0-9_])?/g;
const NUMBER_RE = /\d+(?:[.,:/-]\d+)*/g;

export type ExactTokenKind = "url" | "email" | "tag" | "handle" | "number";

export interface ExactToken { readonly kind: ExactTokenKind; readonly value: string; readonly index: number }

/** Every exact token in `text`, in order of appearance, each value once. */
export function extractExactTokens(text: string): string[] {
  return exactTokens(text).map((t) => t.value);
}

export function exactTokens(text: string): ExactToken[] {
  const found: ExactToken[] = [];
  const taken: [number, number][] = [];
  const free = (start: number, end: number) => taken.every(([s, e]) => end <= s || start >= e);
  const collect = (kind: ExactTokenKind, re: RegExp, trim?: (value: string) => string) => {
    for (const m of text.matchAll(re)) {
      const value = trim ? trim(m[0]) : m[0];
      const start = m.index;
      const end = start + value.length;
      if (value === "" || !free(start, end)) continue;
      taken.push([start, end]);
      found.push({ kind, value, index: start });
    }
  };
  collect("url", URL_RE, (v) => v.replace(/[.,;:!?]+$/, ""));
  collect("email", EMAIL_RE);
  collect("tag", TAG_RE);
  collect("handle", HANDLE_RE);
  collect("number", NUMBER_RE);
  found.sort((a, b) => a.index - b.index);
  const seen = new Set<string>();
  return found.filter((t) => {
    const key = `${t.kind}\u0000${comparable(t)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Tags and emails compare case-insensitively; everything else exactly. */
export function comparable(token: Pick<ExactToken, "kind" | "value">): string {
  return token.kind === "tag" || token.kind === "email" ? token.value.toLowerCase() : token.value;
}
