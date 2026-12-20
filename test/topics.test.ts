import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  TOPIC_PAGE_JSON_SCHEMA, applyCorrections, buildCorrectionState, buildPassages, extractExactTokens,
  isShortNote, makeAnchor, maskSensitiveNumbers, normalizeBlockText, parseTopicPage, passageId,
  resolveAnchor, resolveTopicId, sha256Hex, splitBlocks, topicInputHash, validateChunkGroups,
  validateTopicPage, wholeNoteGroup,
  type TopicAssignment, type TopicCorrection, type TopicPage,
} from "../src/index.ts";

// Spec: docs/specs/topics.md. Issue #10.

// ---------------------------------------------------------------------------------------------
// Hashing

test("sha256Hex matches the standard test vectors", () => {
  assert.equal(sha256Hex(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  assert.equal(sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.equal(
    sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
    "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
  );
});

test("sha256Hex hashes UTF-8 bytes exactly like node:crypto, across block boundaries", () => {
  const samples = ["é", "日本語のノート", "emoji 🧠 and ✅", "x".repeat(55), "y".repeat(56), "z".repeat(64), "long ".repeat(400)];
  let seed = 7;
  for (let i = 0; i < 40; i++) {
    let s = "";
    for (let j = 0; j < i * 7; j++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      s += String.fromCodePoint([32 + (seed % 90), 0x400 + (seed % 200), 0x1f300 + (seed % 80)][seed % 3]);
    }
    samples.push(s);
  }
  for (const s of samples) assert.equal(sha256Hex(s), createHash("sha256").update(s, "utf8").digest("hex"), s.slice(0, 20));
});

test("normalizeBlockText ignores line endings, trailing spaces and outer blank lines, keeps case", () => {
  assert.equal(normalizeBlockText("\n\nA  b \r\nc\t\r\n\n"), "A  b\nc");
  assert.equal(normalizeBlockText("e\u0301"), "\u00e9");
  assert.notEqual(normalizeBlockText("Word"), normalizeBlockText("word"));
});

// ---------------------------------------------------------------------------------------------
// Blocks

const SAMPLE = [
  "# Title",
  "Intro line one",
  "line two",
  "",
  "- a",
  "- [ ] b",
  "  continued",
  "",
  "```js",
  "code",
  "",
  "more",
  "```",
  "After #tag",
].join("\n");

test("splitBlocks recognises headings, paragraphs, list runs and fenced code", () => {
  const blocks = splitBlocks(SAMPLE);
  assert.deepEqual(blocks.map((b) => [b.kind, b.text]), [
    ["heading", "# Title"],
    ["paragraph", "Intro line one\nline two"],
    ["list", "- a\n- [ ] b\n  continued"],
    ["code", "```js\ncode\n\nmore\n```"],
    ["paragraph", "After #tag"],
  ]);
  blocks.forEach((b, i) => {
    assert.equal(b.index, i);
    assert.equal(SAMPLE.slice(b.start, b.end), b.text);
    assert.equal(b.hash, sha256Hex(normalizeBlockText(b.text)));
  });
});

test("splitBlocks: a #tag line is a paragraph, a heading splits a paragraph, a fence runs to the end", () => {
  assert.deepEqual(splitBlocks("#tag only").map((b) => b.kind), ["paragraph"]);
  assert.deepEqual(splitBlocks("para\n## H\nmore").map((b) => [b.kind, b.text]), [
    ["paragraph", "para"], ["heading", "## H"], ["paragraph", "more"],
  ]);
  assert.deepEqual(splitBlocks("text\n```\ncode\n\nstill code").map((b) => [b.kind, b.text]), [
    ["paragraph", "text"], ["code", "```\ncode\n\nstill code"],
  ]);
  assert.deepEqual(splitBlocks("1. one\n2) two\n+ three").map((b) => b.kind), ["list"]);
  assert.deepEqual(splitBlocks("   \n\t\n"), []);
  assert.deepEqual(splitBlocks(""), []);
});

test("splitBlocks cuts long paragraphs at sentence ends and long lists at line breaks", () => {
  const para = "One two three four. Five six seven eight. Nine ten.";
  const pieces = splitBlocks(para, { maxTokens: 10 });
  assert.deepEqual(pieces.map((b) => b.text), ["One two three four.", "Five six seven eight. Nine ten."]);
  for (const b of pieces) assert.equal(para.slice(b.start, b.end), b.text);
  assert.ok(pieces.every((b) => b.kind === "paragraph"));

  const lone = "A single sentence that is much longer than the tiny limit allows";
  assert.deepEqual(splitBlocks(lone, { maxTokens: 5 }).map((b) => b.text), [lone]);

  const list = "- first item here\n- second item here\n- third item here";
  assert.deepEqual(splitBlocks(list, { maxTokens: 10 }).map((b) => b.text), [
    "- first item here\n- second item here", "- third item here",
  ]);
  assert.deepEqual(splitBlocks("Quoted end.\" Next one?) Last…  Done", { maxTokens: 3 }).map((b) => b.text), [
    "Quoted end.\"", "Next one?)", "Last…  Done",
  ]);
});

test("an edit changes only the hash of the block it touches", () => {
  const before = splitBlocks("Alpha para.\n\nBeta para.\n\nGamma para.");
  const after = splitBlocks("Alpha para.\n\nBeta para, edited.\n\nGamma para.");
  assert.equal(after[0].hash, before[0].hash);
  assert.notEqual(after[1].hash, before[1].hash);
  assert.equal(after[2].hash, before[2].hash);
  const spaces = splitBlocks("Alpha para.   \r\n\nBeta para.\n\nGamma para.");
  assert.equal(spaces[0].hash, before[0].hash);
});

// ---------------------------------------------------------------------------------------------
// Passages

const words = (n: number, w = "word") => Array.from({ length: n }, (_, i) => `${w}${i}`).join(" ");

test("isShortNote: one block, or fewer than 150 words", () => {
  const one = words(400);
  assert.equal(isShortNote(one, splitBlocks(one)), true);
  const small = `${words(40)}\n\n${words(40)}`;
  assert.equal(isShortNote(small, splitBlocks(small)), true);
  const big = `${words(80)}\n\n${words(80)}`;
  assert.equal(isShortNote(big, splitBlocks(big)), false);
  assert.deepEqual(wholeNoteGroup(splitBlocks(big)), { first: 0, last: 1 });
  assert.equal(wholeNoteGroup([]), null);
});

test("validateChunkGroups accepts contiguous groups covering the window, sorted, subjects cut to 8 words", () => {
  const result = validateChunkGroups(
    [{ blocks: [3, 4], subject: " one two three four five six seven eight nine " }, { blocks: [1, 2], subject: "Intro" }],
    { first: 1, last: 4 },
  );
  assert.deepEqual(result, {
    ok: true,
    groups: [{ first: 1, last: 2, subject: "Intro" }, { first: 3, last: 4, subject: "one two three four five six seven eight" }],
  });
});

test("validateChunkGroups rejects gaps, overlaps, wrong ends, reversed or non-integer ranges and empty subjects", () => {
  const w = { first: 0, last: 3 };
  const bad: unknown[] = [
    [{ blocks: [0, 1], subject: "a" }, { blocks: [3, 3], subject: "b" }],
    [{ blocks: [0, 2], subject: "a" }, { blocks: [2, 3], subject: "b" }],
    [{ blocks: [1, 3], subject: "a" }],
    [{ blocks: [0, 2], subject: "a" }],
    [{ blocks: [3, 0], subject: "a" }],
    [{ blocks: [0, 1.5], subject: "a" }, { blocks: [2, 3], subject: "b" }],
    [{ blocks: [0, 3], subject: "   " }],
    [{ blocks: [0], subject: "a" }],
    "nope",
  ];
  for (const groups of bad) {
    const r = validateChunkGroups(groups, w);
    assert.equal(r.ok, false, JSON.stringify(groups));
    if (!r.ok) assert.ok(r.reason.length > 0);
  }
});

test("buildPassages gives stable ids, offsets, hashes and occurrence counters", () => {
  const content = "Same start.\n\nOther.\n\nSame start.\n\nTail.";
  const blocks = splitBlocks(content);
  const groups = [{ first: 0, last: 1, subject: "A" }, { first: 2, last: 3, subject: "B" }];
  const passages = buildPassages("note1", content, blocks, groups);
  assert.equal(passages.length, 2);
  assert.equal(passages[0].id, passageId("note1", blocks[0].hash, 0));
  assert.equal(passages[1].id, passageId("note1", blocks[2].hash, 1));
  assert.notEqual(passages[0].id, passages[1].id);
  assert.match(passages[0].id, /^[0-9a-f]{32}$/);
  assert.deepEqual([passages[0].start, passages[0].end], [blocks[0].start, blocks[1].end]);
  assert.equal(passages[1].textHash, sha256Hex(content.slice(blocks[2].start, blocks[3].end)));
  assert.deepEqual(passages[1].blockHashes, [blocks[2].hash, blocks[3].hash]);
  assert.equal(passages[1].subject, "B");
  assert.equal(passages[0].noteId, "note1");

  const edited = "Same start.\n\nOther, changed.\n\nSame start.\n\nTail.";
  const again = buildPassages("note1", edited, splitBlocks(edited), groups);
  assert.equal(again[0].id, passages[0].id, "first block unchanged keeps the id");
  assert.notEqual(again[0].textHash, passages[0].textHash);
  assert.notEqual(passageId("note2", blocks[0].hash, 0), passages[0].id);
});

// ---------------------------------------------------------------------------------------------
// Anchors

const LONG = "The quarterly review with Anna covered the hiring plan, the office move and the budget for next year.";

test("makeAnchor keeps offsets, a hash and 32-character context, no other text", () => {
  const content = `Intro text before it all. ${LONG} And the closing remarks follow.`;
  const start = content.indexOf(LONG);
  const anchor = makeAnchor(content, start, start + LONG.length);
  assert.equal(anchor.textHash, sha256Hex(LONG));
  assert.equal(anchor.head, LONG.slice(0, 32));
  assert.equal(anchor.tail, LONG.slice(-32));
  assert.equal(anchor.prefix, content.slice(Math.max(0, start - 32), start));
  assert.equal(anchor.suffix, content.slice(start + LONG.length, start + LONG.length + 32));
  const short = makeAnchor("ab", 0, 2);
  assert.deepEqual([short.head, short.tail, short.prefix, short.suffix], ["ab", "ab", "", ""]);
});

test("resolveAnchor: exact, then moved, then head…tail", () => {
  const content = `Intro text before it all. ${LONG} And the closing remarks follow.`;
  const start = content.indexOf(LONG);
  const anchor = makeAnchor(content, start, start + LONG.length);
  assert.deepEqual(resolveAnchor(content, anchor), { start, end: start + LONG.length, method: "exact" });

  const moved = `A new first paragraph.\n\n${content}`;
  const movedStart = moved.indexOf(LONG);
  assert.deepEqual(resolveAnchor(moved, anchor), { start: movedStart, end: movedStart + LONG.length, method: "moved" });

  const inner = LONG.replace("the hiring plan", "the new hiring plan");
  const changed = content.replace(LONG, inner);
  assert.deepEqual(resolveAnchor(changed, anchor), { start, end: start + inner.length, method: "headtail" });
});

test("resolveAnchor: context when head and tail changed, fuzzy when everything shifted a little", () => {
  const content = `Intro text before it all. ${LONG} And the closing remarks follow.`;
  const start = content.indexOf(LONG);
  const anchor = makeAnchor(content, start, start + LONG.length);

  const rewritten = "Completely rewritten passage text with nothing left of the original wording at all here.";
  const ctx = content.replace(LONG, rewritten);
  assert.deepEqual(resolveAnchor(ctx, anchor), { start, end: start + rewritten.length, method: "context" });

  const typoHead = LONG.replace("quarterly review", "quartely reveiw").replace("budget for next year", "budget for the next year");
  const fuzzy = `Some other intro now. ${typoHead} Different ending sentence.`;
  const found = resolveAnchor(fuzzy, anchor);
  assert.ok(found, "found");
  assert.equal(found.method, "fuzzy");
  const fStart = fuzzy.indexOf(typoHead);
  assert.ok(Math.abs(found.start - fStart) <= 2, `start ${found.start} vs ${fStart}`);
  assert.ok(Math.abs(found.end - (fStart + typoHead.length)) <= 2, `end ${found.end}`);
});

test("resolveAnchor returns null when the passage is gone, and zero-length anchors resolve only exactly", () => {
  const content = `Intro text before it all. ${LONG} And the closing remarks follow.`;
  const start = content.indexOf(LONG);
  const anchor = makeAnchor(content, start, start + LONG.length);
  assert.equal(resolveAnchor("Entirely different note about gardening and tomatoes.", anchor), null);
  const empty = makeAnchor(content, 5, 5);
  assert.deepEqual(resolveAnchor(content, empty), { start: 5, end: 5, method: "exact" });
  assert.equal(resolveAnchor(`xx${content}`, empty), null);
});

test("resolveAnchor prefers the occurrence nearest the old position", () => {
  const para = "Repeated paragraph with the exact same words in it, twice over.";
  const content = `${para}\n\nmiddle\n\n${para}`;
  const second = content.lastIndexOf(para);
  const anchor = makeAnchor(content, second, second + para.length);
  const shifted = `x${content}`;
  assert.deepEqual(resolveAnchor(shifted, anchor), { start: second + 1, end: second + 1 + para.length, method: "moved" });
});

// ---------------------------------------------------------------------------------------------
// Exact tokens

test("extractExactTokens finds URLs, emails, tags, handles and numbers, in order, once each", () => {
  assert.deepEqual(
    extractExactTokens("Pay $1,200.50 by 2026-12-20 to bob@example.com, see https://ex.com/a?b=1. #work @leo v3.5 #work"),
    ["1,200.50", "2026-12-20", "bob@example.com", "https://ex.com/a?b=1", "#work", "@leo", "3.5"],
  );
  assert.deepEqual(extractExactTokens("at 10:30 on 12/20, call 555-123-4567"), ["10:30", "12/20", "555-123-4567"]);
  assert.deepEqual(extractExactTokens("(see https://x.org/p)."), ["https://x.org/p"]);
  assert.deepEqual(extractExactTokens("Plain words only."), []);
});

// ---------------------------------------------------------------------------------------------
// Topic pages

const PASSAGES = new Map([
  ["p1", "Met Anna on 2026-12-03 about the #acme budget of $4,500."],
  ["p2", "Call bob@example.com; deck at https://ex.com/deck."],
]);

const line = (text: string, sources: string[], kind: "text" | "bullet" | "todo" | "quote" = "bullet") => ({ text, kind, sources });

test("parseTopicPage accepts the shape, trims strings and drops unknown keys", () => {
  const r = parseTopicPage({
    summary: [{ text: " Budget is set. ", kind: "text", sources: ["p1"], extra: 1 }],
    sections: [{ heading: " Budget ", lines: [line("x", ["p1"])], note: "drop me" }],
    junk: true,
  });
  assert.deepEqual(r, {
    ok: true,
    page: { summary: [{ text: "Budget is set.", kind: "text", sources: ["p1"] }], sections: [{ heading: "Budget", lines: [line("x", ["p1"])] }] },
  });
});

test("parseTopicPage rejects a wrong shape", () => {
  const good = { summary: [line("a", ["p1"], "text")], sections: [] };
  const bad: unknown[] = [
    null, "page", [], {},
    { summary: [], sections: "x" },
    { ...good, summary: Array.from({ length: 6 }, () => line("a", ["p1"], "text")) },
    { ...good, sections: [{ heading: "H", lines: [{ text: "", kind: "text", sources: ["p1"] }] }] },
    { ...good, sections: [{ heading: "H", lines: [{ text: "a", kind: "table", sources: ["p1"] }] }] },
    { ...good, sections: [{ heading: "H", lines: [{ text: "a", kind: "text", sources: [1] }] }] },
    { ...good, sections: [{ heading: 3, lines: [] }] },
  ];
  for (const value of bad) assert.equal(parseTopicPage(value).ok, false, JSON.stringify(value));
  assert.equal(parseTopicPage({ ...good, sections: [{ heading: "H", lines: [line("a", [])] }] }).ok, true, "empty sources is the checker's job");
});

test("TOPIC_PAGE_JSON_SCHEMA uses only portable keywords and requires every field", () => {
  const allowed = new Set(["type", "properties", "required", "items", "enum", "minItems", "maxItems", "description"]);
  const walk = (node: unknown, path: string): void => {
    if (!node || typeof node !== "object") return;
    for (const [key, value] of Object.entries(node)) {
      if (path.endsWith(".properties")) { walk(value, `${path}.${key}`); continue; }
      assert.ok(allowed.has(key), `${path}.${key}`);
      if (key === "properties" || key === "items") walk(value, `${path}.${key}`);
    }
  };
  walk(TOPIC_PAGE_JSON_SCHEMA, "$");
  const schema = TOPIC_PAGE_JSON_SCHEMA as any;
  assert.deepEqual(schema.required, ["summary", "sections"]);
  assert.equal(schema.properties.summary.maxItems, 5);
  const lineSchema = schema.properties.summary.items;
  assert.deepEqual(lineSchema.required, ["text", "kind", "sources"]);
  assert.deepEqual(lineSchema.properties.kind.enum, ["text", "bullet", "todo", "quote"]);
  assert.equal(lineSchema.properties.sources.minItems, 1);
  assert.deepEqual(schema.properties.sections.items.properties.lines.items, lineSchema);
});

test("validateTopicPage keeps faithful lines and drops each kind of unfaithful one", () => {
  const page: TopicPage = {
    summary: [line("Budget for #ACME is $4,500.", ["p1"], "text")],
    sections: [
      {
        heading: "Budget",
        lines: [
          line("Agreed with Anna on 2026-12-03.", ["p1"]),
          line("Budget raised to $5,000.", ["p1"]),
          line("Mentioned elsewhere.", ["p3"]),
          line("No source at all.", []),
          line("Bold <b>claim</b>.", ["p1"]),
          line("See [the deck](https://evil.example/deck).", ["p2"]),
          line("Email bob@example.com about the [deck](https://ex.com/deck).", ["p2"]),
          line("Spent 4,50 already.", ["p1"]),
          line("Tagged #acm.", ["p1"]),
          line("[Write](mailto:bob@example.com) to him.", ["p2"]),
        ],
      },
      { heading: "Plans for 2027", lines: [line("Call Bob.", ["p2"], "todo")] },
      { heading: "Empty", lines: [line("Invented 99 items.", ["p2"])] },
    ],
  };
  const r = validateTopicPage(page, PASSAGES);
  assert.deepEqual(r.page, {
    summary: [line("Budget for #ACME is $4,500.", ["p1"], "text")],
    sections: [
      { heading: "Budget", lines: [line("Agreed with Anna on 2026-12-03.", ["p1"]), line("Email bob@example.com about the [deck](https://ex.com/deck).", ["p2"])] },
      { heading: "", lines: [line("Call Bob.", ["p2"], "todo")] },
    ],
  });
  assert.deepEqual(r.dropped, [
    { section: 0, line: 1, reason: "token" },
    { section: 0, line: 2, reason: "unknown-source" },
    { section: 0, line: 3, reason: "no-sources" },
    { section: 0, line: 4, reason: "html" },
    { section: 0, line: 5, reason: "link" },
    { section: 0, line: 7, reason: "token" },
    { section: 0, line: 8, reason: "token" },
    { section: 0, line: 9, reason: "link" },
    { section: 1, line: -1, reason: "token" },
    { section: 2, line: 0, reason: "token" },
  ]);
  assert.equal(r.totalLines, 13);
  assert.equal(r.droppedRatio, 9 / 13);
  assert.equal(r.needsRetry, true);
});

test("validateTopicPage: retry threshold, too-long lines, the line cap, and an emptied page", () => {
  const ok = Array.from({ length: 10 }, (_, i) => line(`Point ${i === 0 ? "" : "about Anna "}here.`, ["p1"]));
  const oneBad = [...ok.slice(0, 9), line("Costs $9.", ["p1"])];
  const tenPercent = validateTopicPage({ summary: [], sections: [{ heading: "H", lines: oneBad }] }, PASSAGES);
  assert.equal(tenPercent.droppedRatio, 0.1);
  assert.equal(tenPercent.needsRetry, false);
  assert.equal(validateTopicPage({ summary: [], sections: [{ heading: "H", lines: oneBad }] }, PASSAGES, { retryRatio: 0.05 }).needsRetry, true);

  const long = validateTopicPage({ summary: [line("a".repeat(30), ["p1"], "text")], sections: [] }, PASSAGES, { maxLineLength: 20 });
  assert.deepEqual(long.dropped, [{ section: -1, line: 0, reason: "too-long" }]);
  assert.equal(long.needsRetry, true, "nothing survived");

  const capped = validateTopicPage({ summary: [line("One.", ["p1"], "text")], sections: [{ heading: "H", lines: [line("Two.", ["p1"]), line("Three.", ["p2"])] }] }, PASSAGES, { maxLines: 2 });
  assert.deepEqual(capped.dropped, [{ section: 0, line: 1, reason: "over-cap" }]);
  assert.equal(capped.page.sections[0].lines.length, 1);

  const empty = validateTopicPage({ summary: [], sections: [] }, PASSAGES);
  assert.deepEqual([empty.totalLines, empty.droppedRatio, empty.needsRetry], [0, 0, false]);
});

// ---------------------------------------------------------------------------------------------
// Corrections

let seq = 0;
const corr = (c: Record<string, unknown>): TopicCorrection => ({ id: `c${++seq}`, by: "user", createdAt: seq, ...c }) as TopicCorrection;
const ai = (topicId: string, confidence: number, primary = false): TopicAssignment => ({ topicId, confidence, primary, by: "ai" });

test("resolveTopicId follows merge chains and stops on cycles", () => {
  const state = buildCorrectionState([
    corr({ kind: "merge", topicId: "x", toTopicId: "y" }),
    corr({ kind: "merge", topicId: "y", toTopicId: "z" }),
    corr({ kind: "merge", topicId: "a", toTopicId: "b" }),
    corr({ kind: "merge", topicId: "b", toTopicId: "a" }),
  ]);
  assert.equal(resolveTopicId("x", state.aliases), "z");
  assert.equal(resolveTopicId("q", state.aliases), "q");
  assert.ok(["a", "b"].includes(resolveTopicId("a", state.aliases)));
});

test("applyCorrections resolves merges, drops removed and dismissed topics, and adds moves as primary", () => {
  const corrections = [
    corr({ kind: "merge", topicId: "x", toTopicId: "y" }),
    corr({ kind: "dismiss", topicId: "d", title: "Misc" }),
    corr({ kind: "move", passageId: "p", fromTopicId: "w", toTopicId: "v" }),
  ];
  const state = buildCorrectionState(corrections);
  assert.deepEqual(state.dismissedTitles, ["Misc"]);
  assert.deepEqual(applyCorrections("p", [ai("x", 0.9, true), ai("w", 0.8), ai("d", 0.7), ai("y", 0.4)], state), [
    { topicId: "v", primary: true, confidence: 1, by: "user" },
    { topicId: "y", primary: false, confidence: 0.9, by: "ai" },
  ]);
  assert.deepEqual(applyCorrections("other", [ai("x", 0.9, true)], state), [{ topicId: "y", primary: true, confidence: 0.9, by: "ai" }]);

  const removed = buildCorrectionState([...corrections, corr({ kind: "remove", passageId: "p", topicId: "y" })]);
  assert.deepEqual(applyCorrections("p", [ai("x", 0.9, true)], removed), [{ topicId: "v", primary: true, confidence: 1, by: "user" }]);
});

test("later corrections win, undone ones are ignored, and the result is capped and deterministic", () => {
  const back = buildCorrectionState([
    corr({ kind: "move", passageId: "p", fromTopicId: "a", toTopicId: "b" }),
    corr({ kind: "move", passageId: "p", fromTopicId: "b", toTopicId: "a" }),
  ]);
  assert.deepEqual(applyCorrections("p", [ai("b", 0.9, true)], back), [{ topicId: "a", primary: true, confidence: 1, by: "user" }]);

  const undone = buildCorrectionState([corr({ kind: "remove", passageId: "p", topicId: "a", undoneAt: 99 })]);
  assert.deepEqual(applyCorrections("p", [ai("a", 0.5, true)], undone), [{ topicId: "a", primary: true, confidence: 0.5, by: "ai" }]);

  const none = buildCorrectionState([]);
  assert.deepEqual(applyCorrections("p", [ai("c", 0.5), ai("a", 0.5), ai("d", 0.2), ai("b", 0.9)], none).map((t) => [t.topicId, t.primary]), [
    ["b", true], ["a", false], ["c", false],
  ]);
  assert.deepEqual(applyCorrections("p", [], none), []);
});

test("buildCorrectionState: locked titles, order-independent version", () => {
  const list = [
    corr({ kind: "rename", topicId: "t", title: "First" }),
    corr({ kind: "rename", topicId: "t", title: "Second" }),
  ];
  const state = buildCorrectionState([...list].reverse());
  assert.equal(state.lockedTitles.get("t"), "Second");
  assert.equal(state.version, buildCorrectionState(list).version);
  assert.notEqual(state.version, buildCorrectionState(list.slice(0, 1)).version);
  assert.notEqual(buildCorrectionState([{ ...list[0], undoneAt: 5 }]).version, buildCorrectionState(list.slice(0, 1)).version);
});

// ---------------------------------------------------------------------------------------------
// Cache keys and masking

test("topicInputHash ignores passage order and changes with every input", () => {
  const base = {
    topicId: "t", title: "Acme", correctionsVersion: "v1", promptVersion: "1", model: "gemini-3.5-flash-lite",
    passages: [{ id: "b", textHash: "h2" }, { id: "a", textHash: "h1" }],
  };
  const h = topicInputHash(base);
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.equal(topicInputHash({ ...base, passages: [...base.passages].reverse() }), h);
  for (const changed of [
    { ...base, title: "Acme Co" }, { ...base, model: "gemini-3.8-flash" }, { ...base, promptVersion: "2" },
    { ...base, correctionsVersion: "v2" }, { ...base, topicId: "u" },
    { ...base, passages: [{ id: "a", textHash: "h1x" }, { id: "b", textHash: "h2" }] },
  ]) assert.notEqual(topicInputHash(changed), h);
});

test("maskSensitiveNumbers masks valid card numbers, IBANs and SSNs only", () => {
  assert.equal(maskSensitiveNumbers("card 4111 1111 1111 1111 exp 12/27"), "card [card number] exp 12/27");
  assert.equal(maskSensitiveNumbers("pay 5500-0000-0000-0004 now"), "pay [card number] now");
  assert.equal(maskSensitiveNumbers("order 4111-1111-1111-1112"), "order 4111-1111-1111-1112");
  assert.equal(maskSensitiveNumbers("to GB82 WEST 1234 5698 7654 32 OK"), "to [IBAN] OK");
  assert.equal(maskSensitiveNumbers("DE89370400440532013000"), "[IBAN]");
  assert.equal(maskSensitiveNumbers("iban gb82 west 1234 5698 7654 32."), "iban [IBAN].");
  assert.equal(maskSensitiveNumbers("GB82WEST12345698765432X"), "GB82WEST12345698765432X");
  assert.equal(maskSensitiveNumbers("GB82 WEST 1234 5698 7654 33"), "GB82 WEST 1234 5698 7654 33");
  assert.equal(maskSensitiveNumbers("ssn 123-45-6789."), "ssn [SSN].");
  assert.equal(maskSensitiveNumbers("on 2026-12-20 call 555-123-4567"), "on 2026-12-20 call 555-123-4567");
});

// ---------------------------------------------------------------------------------------------
// Invariants over generated notes

function generatedNote(seed: number): string {
  let s = seed;
  const next = (n: number) => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s % n; };
  const pieces = [
    () => `# Heading ${next(100)}`,
    () => Array.from({ length: 1 + next(40) }, () => ["word", "Anna", "budget", "2026-12-20", "#acme", "done.", "why?", "ok!"][next(8)]).join(" "),
    () => Array.from({ length: 1 + next(5) }, (_, i) => `${["-", "*", "1."][next(3)]} item ${i}${next(3) === 0 ? "\n  more" : ""}`).join("\n"),
    () => "```\ncode " + next(9) + "\n\nline\n```",
    () => "",
    () => "   ",
  ];
  return Array.from({ length: 1 + next(25) }, () => pieces[next(pieces.length)]()).join(next(2) ? "\n" : "\n\n");
}

test("blocks are ordered, disjoint, inside the note, never blank, and cover every non-blank line", () => {
  for (let seed = 1; seed <= 300; seed++) {
    const content = generatedNote(seed);
    for (const maxTokens of [300, 8]) {
      const blocks = splitBlocks(content, { maxTokens });
      let previousEnd = 0;
      for (const b of blocks) {
        assert.ok(b.start >= previousEnd && b.end > b.start && b.end <= content.length, `seed ${seed}`);
        assert.ok(b.text.trim().length > 0, `seed ${seed}: blank block`);
        assert.ok(!/^\s|\s$/.test(b.text) || b.kind === "list" || b.kind === "code", `seed ${seed}: ${JSON.stringify(b.text)}`);
        previousEnd = b.end;
      }
      let pos = 0;
      for (const lineText of content.split("\n")) {
        const firstChar = pos + lineText.search(/\S/);
        if (lineText.trim() !== "") assert.ok(blocks.some((b) => b.start <= firstChar && firstChar < b.end), `seed ${seed}: line ${JSON.stringify(lineText)} not covered`);
        pos += lineText.length + 1;
      }
    }
  }
});

test("every passage of an unchanged note resolves exactly, and a big note resolves quickly", () => {
  for (let seed = 1; seed <= 100; seed++) {
    const content = generatedNote(seed);
    const blocks = splitBlocks(content);
    if (blocks.length === 0) continue;
    const groups = blocks.map((b) => ({ first: b.index, last: b.index, subject: "s" }));
    for (const p of buildPassages("n", content, blocks, groups)) {
      assert.deepEqual(resolveAnchor(content, makeAnchor(content, p.start, p.end)), { start: p.start, end: p.end, method: "exact" });
    }
  }
  const big = Array.from({ length: 4000 }, (_, i) => `Line ${i} of a long running note with some words.`).join("\n");
  const anchor = makeAnchor(big, 100000, 100400);
  const started = performance.now();
  const typos = resolveAnchor(`${"z".repeat(10)}${big.replace(/o/g, "0")}`, anchor);
  assert.equal(typos?.method, "fuzzy");
  assert.ok(Math.abs(typos!.start - 100010) <= 2 && Math.abs(typos!.end - 100410) <= 2, JSON.stringify(typos));
  assert.equal(resolveAnchor("q".repeat(200000), anchor), null);
  assert.ok(performance.now() - started < 1000, "fuzzy search over 200 KB notes stays under a second");
});

test("chunk windows need not start at zero, and tokens shed trailing punctuation", () => {
  assert.equal(validateChunkGroups([{ blocks: [5, 7], subject: "x" }], { first: 5, last: 7 }).ok, true);
  assert.deepEqual(extractExactTokens("ping @leo. then [x](https://a.io/p)) and #Tag,"), ["@leo", "https://a.io/p", "#Tag"]);
});
