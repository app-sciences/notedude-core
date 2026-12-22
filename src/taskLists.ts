/**
 * The ToDude task lists (#307).
 *
 * A task is a note that carries one list tag; there is no other task model. A task with no
 * further decision made about it is in the backlog, so the backlog's tag is the bare `#task`,
 * and the other lists are `#task-<name>`. Any other `#task-<name>` is a list of the user's own.
 *
 * Notes written before the rename still hold the old `#tasks-*` tags. They are never rewritten
 * behind the user's back: `aliases` says which list each old tag means, so those notes keep
 * showing up in their list, and moving one to a list (`t` `m`) gives it the current tag.
 *
 * The same table is in notedude2 (src/lib/taskLists.ts) and notedude_mcp. Change all three together.
 */
export interface TaskList {
  /** What the list is called wherever the app names it. */
  readonly name: string;
  /** The tag the app writes. */
  readonly tag: string;
  /** Other tags that mean this list: the names used before #307, and the obvious long form. */
  readonly aliases: readonly string[];
}

export const TASK_LISTS: readonly TaskList[] = [
  {
    name: "backlog",
    tag: "#task",
    aliases: [
      "#task-backlog", "#tasks-backlog", "#tasks-inbox",
      "#tasks-nearterm", "#tasks-shortterm", "#tasks-longterm",
      "#tasks-near-term", "#tasks-short-term", "#tasks-long-term",
    ],
  },
  { name: "todo", tag: "#task-todo", aliases: ["#tasks-todo"] },
  { name: "today", tag: "#task-today", aliases: ["#tasks-today"] },
  { name: "done", tag: "#task-done", aliases: ["#tasks-done"] },
];

const CANONICAL = new Map(TASK_LISTS.flatMap((l) => l.aliases.map((alias) => [alias, l.tag] as const)));
const BY_TAG = new Map(TASK_LISTS.map((l) => [l.tag, l]));

/** The current tag for a list tag in any spelling. Any other tag comes back lower-cased. */
export function canonicalTaskTag(tag: string): string {
  const lower = tag.toLowerCase();
  return CANONICAL.get(lower) ?? lower;
}

/** Every tag a search for `tag` must find: itself and, for a standard list, its old names. */
export function tagSpellings(tag: string): readonly string[] {
  return [tag, ...(BY_TAG.get(tag.toLowerCase())?.aliases ?? [])];
}

// A tag starts a word: `example.com/page#task-3` is a link, not a task. `#tasks` alone was
// never a list and still is not.
const NAMED_LIST_RE = /(?<![\w/])#tasks?-[\w-]+/gi;
const BACKLOG_RE = /(?<![\w/])#task(?![\w-])/i;

/**
 * Where the note's list tag is, or null when the note is not a task. When there are several:
 *
 * 1. A named standard list, in any spelling. It beats a bare `#task`, which people also used as
 *    an ordinary tag before #307.
 * 2. A bare `#task`.
 * 3. A list of the user's own. People use these beside a standard list, as a project tag
 *    (`#tasks-acme #tasks-near-term`), so moving the note must not overwrite them.
 */
export function findTaskTag(content: string): { tag: string; index: number } | null {
  const named = [...content.matchAll(NAMED_LIST_RE)];
  const m = named.find(([tag]) => BY_TAG.has(canonicalTaskTag(tag))) ?? BACKLOG_RE.exec(content) ?? named[0];
  return m ? { tag: m[0], index: m.index } : null;
}
