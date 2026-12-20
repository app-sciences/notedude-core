import { comparable, exactTokens } from "./tokens.ts";

// The compiled topic page, its schema for structured output, and the line checker that keeps a page
// faithful to its sources. See docs/specs/topics.md.

export type TopicLineKind = "text" | "bullet" | "todo" | "quote";
export interface TopicLine { readonly text: string; readonly kind: TopicLineKind; readonly sources: readonly string[] }
export interface TopicSection { readonly heading: string; readonly lines: readonly TopicLine[] }
export interface TopicPage { readonly summary: readonly TopicLine[]; readonly sections: readonly TopicSection[] }

export const TOPIC_LINE_KINDS: readonly TopicLineKind[] = ["text", "bullet", "todo", "quote"];
export const MAX_SUMMARY_LINES = 5;

const LINE_SCHEMA = {
  type: "object",
  properties: {
    text: { type: "string", description: "One line of the page. Inline markdown only. Copy numbers, dates, emails, URLs, #tags and @handles exactly as written in the sources." },
    kind: { type: "string", enum: [...TOPIC_LINE_KINDS] },
    sources: { type: "array", items: { type: "string" }, minItems: 1, description: "Ids of the passages this line comes from." },
  },
  required: ["text", "kind", "sources"],
} as const;

/** JSON schema for the model's structured output. Portable keywords only. */
export const TOPIC_PAGE_JSON_SCHEMA = {
  type: "object",
  properties: {
    summary: { type: "array", items: LINE_SCHEMA, maxItems: MAX_SUMMARY_LINES, description: "1 to 5 sentences summing up the topic." },
    sections: {
      type: "array",
      items: {
        type: "object",
        properties: { heading: { type: "string" }, lines: { type: "array", items: LINE_SCHEMA } },
        required: ["heading", "lines"],
      },
    },
  },
  required: ["summary", "sections"],
} as const;

export type PageParse = { ok: true; page: TopicPage } | { ok: false; reason: string };

/** Checks a parsed JSON value against the TopicPage shape. */
export function parseTopicPage(value: unknown): PageParse {
  if (!isRecord(value)) return { ok: false, reason: "page must be an object" };
  const summary = parseLines(value.summary, "summary");
  if (typeof summary === "string") return { ok: false, reason: summary };
  if (summary.length > MAX_SUMMARY_LINES) return { ok: false, reason: `summary has more than ${MAX_SUMMARY_LINES} lines` };
  if (!Array.isArray(value.sections)) return { ok: false, reason: "sections must be an array" };
  const sections: TopicSection[] = [];
  for (const [i, section] of value.sections.entries()) {
    if (!isRecord(section) || typeof section.heading !== "string") return { ok: false, reason: `sections[${i}].heading must be a string` };
    const lines = parseLines(section.lines, `sections[${i}].lines`);
    if (typeof lines === "string") return { ok: false, reason: lines };
    sections.push({ heading: section.heading.trim(), lines });
  }
  return { ok: true, page: { summary, sections } };
}

function parseLines(value: unknown, path: string): TopicLine[] | string {
  if (!Array.isArray(value)) return `${path} must be an array`;
  const out: TopicLine[] = [];
  for (const [i, line] of value.entries()) {
    if (!isRecord(line)) return `${path}[${i}] must be an object`;
    const text = typeof line.text === "string" ? line.text.trim() : "";
    if (text === "") return `${path}[${i}].text must be a non-empty string`;
    if (!TOPIC_LINE_KINDS.includes(line.kind as TopicLineKind)) return `${path}[${i}].kind is not one of ${TOPIC_LINE_KINDS.join(", ")}`;
    if (!Array.isArray(line.sources) || !line.sources.every((s) => typeof s === "string")) return `${path}[${i}].sources must be strings`;
    out.push({ text, kind: line.kind as TopicLineKind, sources: line.sources.map((s: string) => s.trim()) });
  }
  return out;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type DropReason = "no-sources" | "unknown-source" | "token" | "html" | "link" | "too-long" | "over-cap";
export interface DroppedLine { readonly section: number; readonly line: number; readonly reason: DropReason }

export interface PageValidation {
  readonly page: TopicPage;
  readonly dropped: readonly DroppedLine[];
  readonly totalLines: number;
  readonly droppedRatio: number;
  readonly needsRetry: boolean;
}

export interface PageValidationOptions {
  /** Retry the compile when more than this share of lines was dropped. Default 0.1. */
  readonly retryRatio?: number;
  readonly maxLineLength?: number;
  readonly maxLines?: number;
}

const HTML_RE = /<\/?[A-Za-z][^>]*>/;
const LINK_RE = /\]\(\s*([^)\s]*)[^)]*\)/g;

/** Keeps only the lines that cite this topic's passages and copy their exact details faithfully. */
export function validateTopicPage(
  page: TopicPage,
  passages: ReadonlyMap<string, string>,
  options: PageValidationOptions = {},
): PageValidation {
  const retryRatio = options.retryRatio ?? 0.1;
  const maxLineLength = options.maxLineLength ?? 2000;
  const maxLines = options.maxLines ?? 200;

  const tokenCache = new Map<string, { all: Set<string>; urls: Set<string> }>();
  const tokensOf = (id: string) => {
    let entry = tokenCache.get(id);
    if (!entry) {
      const tokens = exactTokens(passages.get(id) ?? "");
      entry = {
        all: new Set(tokens.map((t) => `${t.kind}\u0000${comparable(t)}`)),
        urls: new Set(tokens.filter((t) => t.kind === "url").map((t) => t.value)),
      };
      tokenCache.set(id, entry);
    }
    return entry;
  };
  const supported = (text: string, sources: readonly string[]) =>
    exactTokens(text).every((t) => sources.some((id) => tokensOf(id).all.has(`${t.kind}\u0000${comparable(t)}`)));

  const dropped: DroppedLine[] = [];
  let totalLines = 0;
  let kept = 0;
  const check = (line: TopicLine, section: number, index: number): boolean => {
    totalLines++;
    const reason = lineProblem(line);
    if (reason) { dropped.push({ section, line: index, reason }); return false; }
    if (kept >= maxLines) { dropped.push({ section, line: index, reason: "over-cap" }); return false; }
    kept++;
    return true;
  };
  const lineProblem = (line: TopicLine): DropReason | null => {
    if (line.sources.length === 0) return "no-sources";
    if (!line.sources.every((id) => passages.has(id))) return "unknown-source";
    if (line.text.length > maxLineLength) return "too-long";
    if (HTML_RE.test(line.text)) return "html";
    for (const m of line.text.matchAll(LINK_RE)) {
      const target = m[1];
      if (!/^https?:\/\//i.test(target) || !line.sources.some((id) => tokensOf(id).urls.has(target))) return "link";
    }
    if (!supported(line.text, line.sources)) return "token";
    return null;
  };

  const summary = page.summary.filter((line, i) => check(line, -1, i));
  const sections: TopicSection[] = [];
  page.sections.forEach((section, s) => {
    const lines = section.lines.filter((line, i) => check(line, s, i));
    if (lines.length === 0) return;
    const cited = [...new Set(lines.flatMap((l) => l.sources))];
    let heading = section.heading;
    if (heading !== "" && !supported(heading, cited)) {
      dropped.push({ section: s, line: -1, reason: "token" });
      heading = "";
    }
    sections.push({ heading, lines });
  });

  const droppedLines = dropped.filter((d) => d.line !== -1).length;
  const droppedRatio = totalLines === 0 ? 0 : droppedLines / totalLines;
  return {
    page: { summary, sections },
    dropped,
    totalLines,
    droppedRatio,
    needsRetry: droppedRatio > retryRatio || (totalLines > 0 && kept === 0),
  };
}
