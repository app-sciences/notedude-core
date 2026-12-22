import { test } from "node:test";
import assert from "node:assert/strict";
import { TASK_LISTS, canonicalTaskTag, findTaskTag, tagSpellings } from "../src/index.ts";
import { matchesQuery, queryNotes, taskTagOf, withTaskTag, withoutTaskTag, type Note } from "../src/index.ts";

const matches = (content: string, query: string) => matchesQuery({ content }, query);

const OLD_TO_NEW: Record<string, string> = {
  "#tasks-inbox": "#task",
  "#tasks-nearterm": "#task-todo",
  "#tasks-shortterm": "#task",
  "#tasks-longterm": "#task",
  "#tasks-near-term": "#task-todo",
  "#tasks-short-term": "#task",
  "#tasks-long-term": "#task",
  "#tasks-backlog": "#task",
  "#task-backlog": "#task",
  "#tasks-todo": "#task-todo",
  "#tasks-today": "#task-today",
  "#tasks-done": "#task-done",
};

test("the lists are backlog, todo, today and done, and backlog is the bare #task", () => {
  assert.deepEqual(TASK_LISTS.map((l) => [l.name, l.tag]), [
    ["backlog", "#task"], ["todo", "#task-todo"], ["today", "#task-today"], ["done", "#task-done"],
  ]);
});

test("every old tag means exactly one current list, whatever its case", () => {
  assert.deepEqual(
    Object.fromEntries(TASK_LISTS.flatMap((l) => l.aliases.map((a) => [a, l.tag]))),
    OLD_TO_NEW,
  );
  for (const [old, now] of Object.entries(OLD_TO_NEW)) {
    assert.equal(canonicalTaskTag(old), now);
    assert.equal(canonicalTaskTag(old.toUpperCase()), now);
    assert.equal(canonicalTaskTag(now), now, "a current tag is its own canonical form");
  }
  assert.equal(canonicalTaskTag("#Work"), "#work");
  assert.equal(canonicalTaskTag("#tasks-errands"), "#tasks-errands", "a user's own list is left alone");
});

test("searching a list finds notes under its old tags, and only that list's", () => {
  for (const [old, now] of Object.entries(OLD_TO_NEW)) {
    const note = `Call the vet ${old}\nBring the carrier`;
    for (const list of TASK_LISTS) {
      assert.equal(matches(note, list.tag), list.tag === now, `${old} in ${list.tag}`);
      assert.equal(matches(note, `vet ${list.tag}`), list.tag === now);
    }
  }
});

test("searching #task finds the backlog, not the other lists, #tasks or a longer tag", () => {
  assert.equal(matches("Call the vet #task", "#task"), true);
  assert.equal(matches("Call the vet #TASK", "#task"), true);
  for (const other of ["#task-todo", "#task-today", "#task-done", "#tasks", "#tasks-today", "#task-errands", "#tasking"]) {
    assert.equal(matches(`Call the vet ${other}`, "#task"), false, other);
  }
});

test("searching an old tag still means exactly that tag", () => {
  assert.equal(matches("a #tasks-nearterm", "#tasks-nearterm"), true);
  assert.equal(matches("a #task", "#tasks-nearterm"), false);
  assert.deepEqual(tagSpellings("#work"), ["#work"]);
  assert.deepEqual(tagSpellings("#tasks-today"), ["#tasks-today"]);
});

test("the list tag is found in every spelling, and look-alikes are not task tags", () => {
  for (const tag of [...Object.keys(OLD_TO_NEW), ...TASK_LISTS.map((l) => l.tag), "#task-errands", "#tasks-errands", "#Task-Today"]) {
    assert.equal(taskTagOf(`Call the vet ${tag}`), tag);
    assert.equal(taskTagOf(`${tag}\nCall the vet`), tag);
    assert.equal(taskTagOf(`Call the vet (${tag}).`), tag);
  }
  for (const text of ["#tasks", "#tasking", "#task_force", "#work", "task", "#subtask", "https://example.com/#task", "https://example.com/list#task-12"]) {
    assert.equal(taskTagOf(`Call the vet ${text}`), null, text);
  }
});

test("a named list wins over a bare #task elsewhere in the note", () => {
  const note = "Sort #task tags #tasks-today";
  assert.deepEqual(findTaskTag(note), { tag: "#tasks-today", index: 16 });
  assert.equal(withTaskTag(note, "#task-done"), "Sort #task tags #task-done");
});

test("a standard list, in any spelling, wins over a list of the user's own, and only it is replaced", () => {
  const note = "Plan the launch\n\n#tasks-acme #tasks-near-term";
  assert.equal(taskTagOf(note), "#tasks-near-term");
  const moved = withTaskTag(note, "#task-today");
  assert.equal(moved, "Plan the launch\n\n#tasks-acme #task-today");
  assert.equal(withTaskTag(moved, "#tasks-near-term"), note, "undo puts the old tag back");
  assert.equal(withoutTaskTag(moved), "Plan the launch\n\n#tasks-acme");

  assert.equal(taskTagOf("Plan the launch #tasks-acme #task"), "#task");
  assert.equal(withTaskTag("Plan the launch #tasks-acme #task", "#task-todo"), "Plan the launch #tasks-acme #task-todo");
  assert.equal(taskTagOf("Plan the launch #tasks-acme"), "#tasks-acme", "a list of the user's own still counts by itself");
});

test("moving a note replaces its tag in place, old spelling or new, and undo puts it back", () => {
  for (const before of [...Object.keys(OLD_TO_NEW), ...TASK_LISTS.map((l) => l.tag)]) {
    for (const { tag: after } of TASK_LISTS) {
      const note = `Call the vet #work ${before} #home\nBring the carrier`;
      const moved = withTaskTag(note, after);
      assert.equal(moved, `Call the vet #work ${after} #home\nBring the carrier`);
      assert.equal(withTaskTag(moved, before), note);
    }
  }
});

test("adding a list tag to a plain note and taking it away are inverses", () => {
  for (const { tag } of TASK_LISTS) {
    for (const note of ["Call the vet", "Call the vet #work", "Line one\nLine two", "See #tasks and #tasking"]) {
      assert.equal(withoutTaskTag(withTaskTag(note, tag)), note);
    }
  }
});

test("a tag-pinned note under an old tag tops its list like one under the current tag", () => {
  const note = (id: string, content: string, updatedAt: number, tagPinned = false): Note =>
    ({ id, content, pinned: false, tagPinned, createdAt: 1, updatedAt });
  const notes = [note("new", "a #task-today", 3), note("old", "b #tasks-today", 2, true)];
  assert.deepEqual(queryNotes(notes, "#task-today").active.map((n) => n.id), ["old", "new"]);
});
