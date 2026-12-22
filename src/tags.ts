import type { Note } from "./note.ts";
import { findTaskTag } from "./taskLists.ts";

const TAG_RE = /#[\w-]+/g;
const ARCHIVED_RE = /#archived(?=[\s,.]|$)/i;
const NON_INHERITABLE_TAGS = new Set(["#archived"]);

export function extractTagNames(content: string): string[] {
  return Array.from(new Set((content.match(TAG_RE) ?? []).map((tag) => tag.toLowerCase())));
}

export function inheritedTags(query: string): string[] {
  return extractTagNames(query).filter((tag) => !NON_INHERITABLE_TAGS.has(tag));
}

export function isArchived(note: Pick<Note, "content">): boolean {
  return ARCHIVED_RE.test(note.content);
}

export function appendTag(content: string, tag: string): string {
  if (hasExactTag(content, tag)) return content;
  const separator = content === "" || content.endsWith("\n") ? "" : " ";
  return `${content}${separator}${tag}`;
}

export function stripTag(content: string, tag: string): string {
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return content.replace(new RegExp(`[ \\t]?${escaped}(?=[\\s,.]|$)`, "i"), "");
}

export function hasExactTag(content: string, tag: string): boolean {
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`${escaped}(?=[\\s,.]|$)`, "i").test(content);
}

/** Moves a note to a task list, replacing the list tag it carries in any spelling. */
export function withTaskTag(content: string, tag: string): string {
  const current = findTaskTag(content);
  if (!current) return appendTag(content, tag);
  return content.slice(0, current.index) + tag + content.slice(current.index + current.tag.length);
}

/** The note's list tag as written, or null when the note is not a task. */
export function taskTagOf(content: string): string | null {
  return findTaskTag(content)?.tag ?? null;
}

export function withoutTaskTag(content: string): string {
  const current = taskTagOf(content);
  return current ? stripTag(content, current) : content;
}

export interface TagUsage { readonly tag: string; readonly lastUsed: number }

export function extractTags(notes: readonly Note[]): TagUsage[] {
  const usage = new Map<string, number>();
  for (const note of notes) {
    for (const tag of extractTagNames(note.content)) {
      usage.set(tag, Math.max(usage.get(tag) ?? 0, note.updatedAt));
    }
  }
  return [...usage].map(([tag, lastUsed]) => ({ tag, lastUsed }))
    .sort((a, b) => b.lastUsed - a.lastUsed || a.tag.localeCompare(b.tag));
}
