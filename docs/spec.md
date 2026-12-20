# NoteDude Core — Specification

Final decisions only. Core implements the note semantics that NoteDude clients share. Where a
rule here comes from the web app, notedude2's [`spec.md`](https://github.com/app-sciences/notedude2/blob/main/spec.md)
is the source, and the section it comes from is named; the two must never disagree. If they do,
notedude2's spec wins and core is fixed.

Each section carries an ID in brackets; tests cite it. **Test coverage** at the end maps IDs to
test files.

## Boundaries [CORE-BND]

- The domain core (`@notedude/core`) has no React, DOM, browser, Firebase, Node-only or network
  dependency. Persistence, clocks and ids come in through ports (`NoteRepository`, `Clock`,
  `IdGenerator`).
- `@notedude/core/ui` holds the shared React widgets and design tokens; React is a peer
  dependency. UI behaviour that depends on focus, viewport or keyboard stays in each app.
- `@notedude/core/local` is the file-backed repository for Node.
- `packages/firebase-adapter` is published separately and is absent from the core export graph.

## Note [CORE-NOTE]

A note is `{ id, content, pinned, tagPinned, createdAt, updatedAt, isNew? }`. Timestamps are epoch
milliseconds. Tags, archive state and task state live in `content` only.

- **Title** = the first line with something on it (whitespace-only lines are blank). A blank note
  is `No Text Entered`; a note still `isNew` whose content is only tags is `New Note`.
- **Snippet** = the next non-blank line after the title, or `No Content`.
- Markdown markers are stripped from both (app spec: Note List Item Display).

## Tags and archive [CORE-TAGS]

- A tag is `#` followed by `[\w-]+`, matched case-insensitively and compared lower-case.
- An exact tag match is followed by whitespace, `,`, `.` or the end of the content:
  `#work` does not match `#workshop`.
- **Archived** ⇔ the content carries `#archived` as a whole tag: preceded by the start of the
  content or whitespace, and followed by whitespace, `,`, `.` or the end. `foo#archived`,
  `example.com/#archived`, `#archived-2024`, `#archivedstuff` and `#archive` are not archived
  (app spec: Archive, #75).
- `#archived` is never inherited by a new note.
- A task tag is `#tasks-[\w-]+`. A note has at most one: moving it to a task list replaces the
  current task tag, or appends one.

## Query and order [CORE-QUERY]

`queryNotes(notes, query)` returns `{ active, archived }`.

- A query is split on whitespace. Every term must match: a `#term` as an exact tag, any other term
  as a case-insensitive substring.
- **No query:** pinned notes first, then last modified (`updatedAt`) descending, ties by
  `createdAt` descending, in both sections (app spec: Behaviors, Sort order, #252).
- **With a query:** in the active section, tag-pinned notes whose first tag is one of the query's
  tags come first; then last modified, ties by creation. `pinned` gives no boost. The archived
  section is ordered by last modified, ties by creation.

## Actions [CORE-ACT]

`applyAction(note, action, "do" | "undo")` reverses or reapplies a note action as a transform on
the note's current content, never a stale snapshot (app spec: Undo / Redo, Semantics).

| Action | Do | Undo |
|---|---|---|
| `archive` | Append `#archived` (never twice) | Strip `#archived` |
| `pin` / `tagPin` | Flip the flag | Restore the previous value |
| `taskMove` | Set the target task tag | Restore the previous task tag, or remove it |

## Note service [CORE-SVC]

- `create` makes a note with the inherited tags of the query (see Tags) and `isNew: true` unless
  content is supplied. Created and updated times are the clock's now.
- `changeContent` writes `content`, `updatedAt` and `isNew: false`.
- `setPinned` / `setTagPinned` write only the flag: pinning is not an edit and never changes
  `updatedAt` (#252).

## Share payload [CORE-SHARE]

`composeSharedNote({ title, text, url })` joins the non-blank, trimmed values with newlines in that
order and drops duplicates (app spec: Web Share Target).

## Markdown engine [CORE-MD]

Same rules as the app spec's **Markdown** section, which this engine implements:

- Free: three heading levels (`# `, `## `, `### `) and three list kinds (`* `, `- `, `1. `). A
  marker needs a space after it, so `#tag` is never a heading. Numbered lists renumber on render.
- With `{ premium: true }`: inline marks, links (`http:`, `https:`, `mailto:` only), code blocks,
  quotes, rules, tables and task boxes. Without it, that syntax renders exactly as typed. At
  launch every app passes premium for everyone.
- **Checklists have three states:** `[ ]` open, `[/]` in progress, `[x]` done (#293 in notedude2).
  `setTask(text, selStart, selEnd, "todo" | "progress" | "done")` applies the checklist shortcuts
  as the app spec's **Checklists** describes. `Enter` on a checklist item opens a fresh `[ ]` item.
- `@notedude/core/ui` draws boxes as ☐ (open), ◐ (in progress) and ☑ (done); only done items are
  dimmed and struck through.
- Rich-text paste converts HTML lists to the same Markdown source; attachment references use the
  `attach:` scheme.

## Invitations [CORE-INV]

For people who will use NoteDude only through an MCP-capable assistant. Core holds the rules; the
host service supplies the store, mailer and admin check. *Post-launch* (notedude_mcp #41, #44).

- Only an administrator can invite; anyone else gets `NotInviteAdminError`.
- The address is trimmed and lower-cased and must be a plain mailbox of at most 254 characters.
  The optional first name has control characters removed and whitespace collapsed, at most 40
  characters.
- An optional quota gate runs before anything is stored.
- Reservation is create-only: an address already invited returns `already_invited` and nothing is
  sent or overwritten. If the email cannot be queued the reservation is released and the error
  is raised.
- The email links to the connector URL; the name, when given, greets the recipient.

## Test coverage [CORE-COV]

| Section | Tests |
|---|---|
| CORE-NOTE, CORE-TAGS, CORE-QUERY, CORE-ACT, CORE-SVC, CORE-SHARE | `test/core.test.ts` |
| CORE-MD | `test/markdown.test.ts`, `test/markdown-full.test.ts`, `test/htmlPaste.test.ts`, `test/attachments.test.ts` |
| CORE-INV | `test/invites.test.ts` |
| CORE-BND | `test/dist.test.ts`, `test/local-file.test.ts`, `e2e/ui-gallery.spec.ts` |
