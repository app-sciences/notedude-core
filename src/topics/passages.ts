import type { TopicBlock } from "./blocks.ts";
import { sha256Hex } from "./hash.ts";

// Passages are the slices of a note that get assigned to topics. They store offsets and hashes,
// never a copy of the note's text. See docs/specs/topics.md.

export interface ChunkGroup { readonly first: number; readonly last: number; readonly subject: string }

export interface Passage {
  readonly id: string;
  readonly noteId: string;
  readonly start: number;
  readonly end: number;
  readonly blockHashes: readonly string[];
  readonly textHash: string;
  readonly subject: string;
}

export type ChunkCheck = { ok: true; groups: ChunkGroup[] } | { ok: false; reason: string };

export const SHORT_NOTE_WORDS = 150;
export const MAX_SUBJECT_WORDS = 8;

/** One block, or fewer than 150 words: one passage, no model call. */
export function isShortNote(content: string, blocks: readonly TopicBlock[]): boolean {
  if (blocks.length <= 1) return true;
  return content.split(/\s+/).filter(Boolean).length < SHORT_NOTE_WORDS;
}

/** The single group covering every block of a short note, or null for an empty note. */
export function wholeNoteGroup(blocks: readonly TopicBlock[]): { first: number; last: number } | null {
  return blocks.length === 0 ? null : { first: 0, last: blocks.length - 1 };
}

/** Checks the model's chunk output for the window of blocks it was sent. */
export function validateChunkGroups(groups: unknown, window: { readonly first: number; readonly last: number }): ChunkCheck {
  if (!Array.isArray(groups) || groups.length === 0) return { ok: false, reason: "groups must be a non-empty array" };
  const parsed: ChunkGroup[] = [];
  for (const g of groups) {
    const range = (g as { blocks?: unknown })?.blocks;
    const subject = (g as { subject?: unknown })?.subject;
    if (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isInteger)) {
      return { ok: false, reason: "each group needs blocks: [first, last] as integers" };
    }
    const [first, last] = range as [number, number];
    if (first > last) return { ok: false, reason: `group [${first}, ${last}] is reversed` };
    const words = typeof subject === "string" ? subject.trim().split(/\s+/).filter(Boolean) : [];
    if (words.length === 0) return { ok: false, reason: `group [${first}, ${last}] has no subject` };
    parsed.push({ first, last, subject: words.slice(0, MAX_SUBJECT_WORDS).join(" ") });
  }
  parsed.sort((a, b) => a.first - b.first);
  let expected = window.first;
  for (const g of parsed) {
    if (g.first !== expected) {
      return { ok: false, reason: g.first < expected ? `group [${g.first}, ${g.last}] overlaps` : `blocks ${expected}..${g.first - 1} are not covered` };
    }
    expected = g.last + 1;
  }
  if (expected !== window.last + 1) {
    return { ok: false, reason: expected <= window.last ? `blocks ${expected}..${window.last} are not covered` : `groups run past block ${window.last}` };
  }
  return { ok: true, groups: parsed };
}

/** Stable id: unchanged first block, same note and same occurrence give the same id. */
export function passageId(noteId: string, firstBlockHash: string, occurrence: number): string {
  return sha256Hex(`${noteId}\u0000${firstBlockHash}\u0000${occurrence}`).slice(0, 32);
}

/** Turns chunk groups (block index ranges) into passages with ids, offsets and hashes. */
export function buildPassages(
  noteId: string,
  content: string,
  blocks: readonly TopicBlock[],
  groups: readonly { readonly first: number; readonly last: number; readonly subject?: string }[],
): Passage[] {
  const seen = new Map<string, number>();
  return [...groups].sort((a, b) => a.first - b.first).map((g) => {
    const firstBlock = blocks[g.first];
    const lastBlock = blocks[g.last];
    if (!firstBlock || !lastBlock || g.first > g.last) throw new RangeError(`group [${g.first}, ${g.last}] is outside the note's ${blocks.length} blocks`);
    const occurrence = seen.get(firstBlock.hash) ?? 0;
    seen.set(firstBlock.hash, occurrence + 1);
    return {
      id: passageId(noteId, firstBlock.hash, occurrence),
      noteId,
      start: firstBlock.start,
      end: lastBlock.end,
      blockHashes: blocks.slice(g.first, g.last + 1).map((b) => b.hash),
      textHash: sha256Hex(content.slice(firstBlock.start, lastBlock.end)),
      subject: g.subject ?? "",
    };
  });
}
