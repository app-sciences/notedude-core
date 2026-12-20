import { normalizeBlockText, sha256Hex } from "./hash.ts";

// Blocks are the unit of change detection for Topics: an edit changes a few block hashes and leaves
// the rest alone. See docs/specs/topics.md.

export type TopicBlockKind = "heading" | "paragraph" | "list" | "code";

export interface TopicBlock {
  readonly index: number;
  readonly kind: TopicBlockKind;
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly hash: string;
}

export interface SplitOptions {
  /** A block estimated above this many tokens (length / 4) is cut. Default 300. */
  readonly maxTokens?: number;
}

const HEADING_RE = /^ {0,3}#{1,6}[ \t]+\S/;
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;
const LIST_RE = /^[ \t]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/;
const INDENTED_RE = /^[ \t]+\S/;
const BLANK_RE = /^[ \t]*$/;
const SENTENCE_END_RE = /[.!?\u2026]+["'\u201d\u2019)\]]*(?=\s)/g;

interface Line { readonly start: number; readonly end: number; readonly text: string }
interface Span { readonly kind: TopicBlockKind; readonly start: number; readonly end: number }

export const DEFAULT_MAX_BLOCK_TOKENS = 300;

/** Splits a note into blocks: headings, paragraphs, list runs and fenced code. */
export function splitBlocks(content: string, options: SplitOptions = {}): TopicBlock[] {
  const maxTokens = options.maxTokens ?? DEFAULT_MAX_BLOCK_TOKENS;
  // ceil(length / 4) <= maxTokens  <=>  length <= 4 * maxTokens
  const maxChars = 4 * maxTokens;
  const spans: Span[] = [];
  for (const span of scan(lines(content))) {
    if (span.end - span.start <= maxChars || span.kind === "heading") spans.push(span);
    else spans.push(...cut(content, span, maxChars));
  }
  return spans.map((span, index) => {
    const text = content.slice(span.start, span.end);
    return { index, kind: span.kind, start: span.start, end: span.end, text, hash: sha256Hex(normalizeBlockText(text)) };
  });
}

function lines(content: string): Line[] {
  const out: Line[] = [];
  let pos = 0;
  for (;;) {
    const nl = content.indexOf("\n", pos);
    const rawEnd = nl === -1 ? content.length : nl;
    const end = rawEnd > pos && content[rawEnd - 1] === "\r" ? rawEnd - 1 : rawEnd;
    out.push({ start: pos, end, text: content.slice(pos, end) });
    if (nl === -1) return out;
    pos = nl + 1;
  }
}

function* scan(all: Line[]): Generator<Span> {
  const blank = (i: number) => BLANK_RE.test(all[i].text);
  const fence = (i: number) => FENCE_RE.test(all[i].text);
  const heading = (i: number) => HEADING_RE.test(all[i].text);
  const list = (i: number) => LIST_RE.test(all[i].text);
  const span = (kind: TopicBlockKind, from: number, to: number): Span => ({ kind, start: all[from].start, end: all[to].end });

  let i = 0;
  while (i < all.length) {
    if (blank(i)) { i++; continue; }
    if (fence(i)) {
      const open = FENCE_RE.exec(all[i].text)![1];
      const close = new RegExp(`^ {0,3}${open[0] === "`" ? "`" : "~"}{${open.length},}[ \\t]*$`);
      let j = i + 1;
      while (j < all.length && !close.test(all[j].text)) j++;
      if (j === all.length) { j = all.length - 1; while (j > i && blank(j)) j--; }
      yield span("code", i, j);
      i = j + 1;
      continue;
    }
    if (heading(i)) { yield span("heading", i, i); i++; continue; }
    const breaks = (k: number) => blank(k) || fence(k) || heading(k);
    let j = i;
    if (list(i)) {
      while (j + 1 < all.length && !breaks(j + 1) && (list(j + 1) || INDENTED_RE.test(all[j + 1].text))) j++;
      yield span("list", i, j);
    } else {
      while (j + 1 < all.length && !breaks(j + 1) && !list(j + 1)) j++;
      yield span("paragraph", i, j);
    }
    i = j + 1;
  }
}

/** Cuts a long block: paragraphs after sentence ends, lists and code at line breaks. */
function cut(content: string, span: Span, maxChars: number): Span[] {
  const text = content.slice(span.start, span.end);
  const segments: { start: number; end: number }[] = [];
  if (span.kind === "paragraph") {
    let segStart = 0;
    for (const m of text.matchAll(SENTENCE_END_RE)) {
      const end = m.index + m[0].length;
      segments.push({ start: segStart, end });
      segStart = end;
      while (segStart < text.length && /\s/.test(text[segStart])) segStart++;
    }
    if (segStart < text.length) segments.push({ start: segStart, end: text.length });
  } else {
    let pos = 0;
    for (const line of text.split("\n")) {
      const end = pos + line.replace(/[ \t\r]+$/, "").length;
      if (!BLANK_RE.test(line)) segments.push({ start: pos, end });
      pos += line.length + 1;
    }
  }
  const pieces: Span[] = [];
  let first = segments[0];
  let last = segments[0];
  for (const seg of segments.slice(1)) {
    if (seg.end - first.start <= maxChars) { last = seg; continue; }
    pieces.push({ kind: span.kind, start: span.start + first.start, end: span.start + last.end });
    first = last = seg;
  }
  pieces.push({ kind: span.kind, start: span.start + first.start, end: span.start + last.end });
  return pieces;
}
