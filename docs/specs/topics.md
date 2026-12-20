# Topics core (`@notedude/core`)

Pure functions behind Topics, the AI-compiled topic pages proposed in app-sciences/notedude2#341 (`docs/proposals/topics-architecture.md` there). The worker in `notedude_mcp` and the web app both import them, so a passage is found, checked and corrected the same way everywhere. Issue: #10.

Nothing here calls a model, touches Firebase or needs the DOM. There are no new dependencies.

**Offsets** everywhere are UTF-16 code-unit indices into the note's `content` (JavaScript string indices), `start` inclusive and `end` exclusive, like `String.prototype.slice`.

## Hashing

- `sha256Hex(text)` returns the SHA-256 of the UTF-8 bytes of `text` as 64 lowercase hex characters. It is synchronous and identical in Node and browsers.
- `normalizeBlockText(text)` is what a block hash covers: Unicode NFC, `\r\n` and `\r` become `\n`, trailing spaces and tabs are trimmed from every line, and leading and trailing blank lines are dropped. Case and inner spacing are kept, because they can change meaning.

## Blocks

`splitBlocks(content, options?)` returns the note's blocks in order. A block (`TopicBlock`) is `{ index, kind, start, end, text, hash }`, where `text` is `content.slice(start, end)` and `hash` is `sha256Hex(normalizeBlockText(text))`.

- **Kinds:** `heading` (a line of 1 to 6 `#` then a space, after at most 3 spaces of indent; `#tag` is not a heading), `list` (a run of lines that start with `-`, `*`, `+` or `1.` / `1)` then a space, including checklist items, plus indented lines that continue an item), `code` (a fenced block from a ```` ``` ```` or `~~~` line to the matching closing fence, or to the end of the note), and `paragraph` (any other run of non-blank lines).
- Blank lines (only spaces or tabs) separate blocks and belong to none. A heading line is always its own block. A fence line starts a code block even in the middle of a paragraph or list.
- **Long blocks:** a block whose estimated size passes `maxTokens` (default 300; estimate `ceil(length / 4)`) is cut. Paragraphs are cut after sentence ends (`.`, `!`, `?` or `…`, optionally followed by closing quotes or brackets, then whitespace); lists and code at line breaks. Pieces are filled greedily up to the limit. A single sentence or line longer than the limit stays whole. Pieces keep the block's kind, and their offsets never include the whitespace between them.
- An empty or blank note has no blocks.

## Passages

- `isShortNote(content, blocks)` is true when there is at most one block or the note has fewer than 150 words (runs of non-whitespace). A short note is one passage and never goes to the model for chunking.
- `wholeNoteGroup(blocks)` returns the single group `{ first: 0, last: blocks.length - 1 }` for a short note, or `null` when there are no blocks.
- `validateChunkGroups(groups, window)` checks the model's chunk output for the blocks it was sent, `window = { first, last }` (block indices, inclusive). Each group is `{ blocks: [first, last], subject }`. The groups, sorted by `first`, must start at `window.first`, end at `window.last`, follow each other with no gap or overlap, and have `first <= last`; every index must be an integer. Subjects are trimmed and cut to their first 8 words; an empty subject fails. It returns `{ ok: true, groups }` (sorted, as `{ first, last, subject }`) or `{ ok: false, reason }`.
- `buildPassages(noteId, content, blocks, groups)` turns the groups of the whole note (kept and new, so occurrences count right) into passages `{ id, noteId, start, end, blockHashes, textHash, subject }`, where `start` is the first block's start, `end` the last block's end, `textHash` is `sha256Hex(content.slice(start, end))` and `subject` is the group's (or `""`).
- `passageId(noteId, firstBlockHash, occurrence)` is the first 32 hex characters of `sha256Hex(noteId + "\u0000" + firstBlockHash + "\u0000" + occurrence)`. `occurrence` counts earlier passages of the same note whose first block has the same hash, from 0. An unchanged passage therefore keeps its id across edits elsewhere in the note, and with it its topics and corrections.

## Anchors

`makeAnchor(content, start, end)` returns `{ start, end, textHash, head, tail, prefix, suffix }`: `textHash` is `sha256Hex` of the exact slice; `head` and `tail` are its first and last 32 characters (the same text when the slice is 32 characters or shorter); `prefix` and `suffix` are up to 32 characters before and after it. No other note text is kept.

`resolveAnchor(content, anchor)` finds the passage in the note as it is now and returns `{ start, end, method }`, or `null` when it can't, in which case the app opens the note at the top with a notice. It tries, in order:

1. **`exact`:** the stored offsets still hold text with the stored hash.
2. **`moved`:** the same text (same hash) starts at another occurrence of `head`; the occurrence nearest the old `start` wins.
3. **`headtail`:** an occurrence of `head` followed by an occurrence of `tail` within twice the old length plus 64 characters; nearest the old `start` wins. The text between them changed.
4. **`context`:** `prefix` followed by `suffix`, with at most twice the old length plus 64 characters between them, nearest the old `start`. The passage is the text between them.
5. **`fuzzy`:** `head` and then `tail` matched with up to a quarter of their characters wrong (insertions, deletions or substitutions), searched near the old position, best match first.

A passage of zero length resolves only by `exact`, which for it also needs the stored `prefix` and `suffix` on either side of the offset.

## Topic pages

```ts
type TopicPage = { summary: TopicLine[]; sections: { heading: string; lines: TopicLine[] }[] };
type TopicLine = { text: string; kind: "text" | "bullet" | "todo" | "quote"; sources: string[] };
```

- `TOPIC_PAGE_JSON_SCHEMA` is the JSON schema handed to the model for structured output. It describes exactly the shape above (summary at most 5 lines, at least one source per line) using only `type`, `properties`, `required`, `items`, `enum`, `minItems`, `maxItems` and `description`, which Gemini's and OpenAI-compatible structured output both accept.
- `parseTopicPage(value)` checks a parsed JSON value against that shape. Unknown keys are dropped; strings are trimmed; a line with an empty text, an unknown kind or a non-string source fails the parse. It returns `{ ok: true, page }` or `{ ok: false, reason }`. A page that fails to parse is treated as a failed compile.
- `validateTopicPage(page, passages, options?)` checks every line against `passages`, a map from this topic's passage ids to their current text. It returns `{ page, dropped, totalLines, droppedRatio, needsRetry }`: `page` keeps only the lines that pass; `dropped` lists `{ section, line, reason }` (`section` is `-1` for the summary); `needsRetry` is true when more than `options.retryRatio` (default 0.1) of the lines were dropped, or when no line survived on a page that had some. A line is dropped when:
  - **`no-sources`:** it cites nothing;
  - **`unknown-source`:** it cites an id that isn't one of this topic's passages;
  - **`token`:** one of its exact tokens appears in none of the cited passages (see below);
  - **`html`:** it contains something shaped like an HTML tag (`<` then a letter or `/`, up to the next `>`);
  - **`link`:** it has a markdown link whose target is not an `http` or `https` URL found in a cited passage;
  - **`too-long`:** its text is longer than `options.maxLineLength` (default 2,000 characters);
  - **`over-cap`:** it comes after the first `options.maxLines` (default 200) lines that passed.

  A section heading is checked for exact tokens against the passages cited by that section's surviving lines. A heading that fails becomes `""` and is listed as dropped with `line: -1`, so its lines read as part of the section before. Sections left with no lines are removed.
- `extractExactTokens(text)` returns the tokens a line must not invent, in order of appearance, without duplicates: URLs (`http://` or `https://` up to whitespace or `<>()[]"'`, minus trailing `.,;:!?`), emails, `#tags`, `@handles` (not part of an email), and numbers, including dates, times, amounts, versions and phone numbers written as digits with `.`, `,`, `:`, `/` or `-` between them. A line's token is supported when it is one of the exact tokens of a cited passage, extracted the same way. Tags and emails compare case-insensitively; everything else must match character for character. So `500` is not supported by `$4,500`, and `10:30` is not supported by `10:30-11:00`: the prompt asks the model to copy such values whole.

## Corrections

A correction is `{ id, kind, by, createdAt, undoneAt? }` plus, by kind:

| `kind` | Fields | Meaning |
|---|---|---|
| `move` | `passageId`, `fromTopicId`, `toTopicId` | The passage leaves `fromTopicId` and belongs to `toTopicId`, as its primary topic. |
| `remove` | `passageId`, `topicId` | The passage never returns to `topicId`. |
| `merge` | `topicId`, `toTopicId` | `topicId` becomes an alias of `toTopicId`. |
| `rename` | `topicId`, `title` | The title is locked; the model never renames it. |
| `dismiss` | `topicId`, optional `title` (the title when dismissed) | The topic is gone; its passages are assigned again and its title is never proposed again. |

- `buildCorrectionState(corrections)` replays the corrections that aren't undone, oldest first (ties by `id`), into `{ aliases, lockedTitles, dismissed, dismissedTitles, forced, blocked, version }`. A later correction overrides an earlier one about the same passage and topic: moving a passage back to a topic it was moved out of unblocks it there. `version` is a hash of the replayed ids, for `topicInputHash`.
- `resolveTopicId(topicId, aliases)` follows merges to the surviving topic. A merge cycle stops at the first topic seen twice.
- `applyCorrections(passageId, assignments, state)` takes the model's assignments for one passage (`{ topicId, primary, confidence, by }[]`) and returns what is stored: topic ids resolved through merges and de-duplicated (highest confidence kept); dismissed topics and topics the user removed the passage from (also resolved through merges) dropped; topics the user moved it to added with `by: "user"`, confidence 1; at most 3 topics, the user's first, then by confidence; exactly one primary when any remain (the user's latest move target, else the model's primary, else the most confident). Ties sort by topic id, so the result is deterministic.

## Cache keys and masking

- `topicInputHash({ topicId, title, passages, correctionsVersion, promptVersion, model })`, where `passages` is `{ id, textHash }[]`, is `sha256Hex` of a canonical JSON of those fields with passages sorted by id. Equal input means the topic doesn't need compiling again.
- `maskSensitiveNumbers(text)` replaces card numbers (13 to 19 digits, optionally grouped by single spaces or hyphens, that pass the Luhn check) with `[card number]`, IBANs (a country code, two check digits and letters or digits up to that country's IBAN length, optionally grouped by single spaces, in either case, that pass the mod-97 check and aren't followed by another letter or digit) with `[IBAN]`, and US social security numbers written `123-45-6789` with `[SSN]`. Other text is unchanged. Masked text is what goes to the model, so these numbers never leave the project and can't be blocked by the model's built-in protections.
