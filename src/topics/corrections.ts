import { sha256Hex } from "./hash.ts";

// User corrections are applied in code after every model call, so no rebuild, model change or prompt
// change can undo them. See docs/specs/topics.md.

interface CorrectionBase {
  readonly id: string;
  readonly by: "user" | "ai";
  readonly createdAt: number;
  readonly undoneAt?: number | null;
}

export type TopicCorrection =
  | (CorrectionBase & { readonly kind: "move"; readonly passageId: string; readonly fromTopicId: string; readonly toTopicId: string })
  | (CorrectionBase & { readonly kind: "remove"; readonly passageId: string; readonly topicId: string })
  | (CorrectionBase & { readonly kind: "merge"; readonly topicId: string; readonly toTopicId: string })
  | (CorrectionBase & { readonly kind: "rename"; readonly topicId: string; readonly title: string })
  | (CorrectionBase & { readonly kind: "dismiss"; readonly topicId: string; readonly title?: string });

export interface TopicAssignment {
  readonly topicId: string;
  readonly primary: boolean;
  readonly confidence: number;
  readonly by: "ai" | "user";
}

export interface CorrectionState {
  /** Merged topic id → the topic it was merged into (one step; use resolveTopicId). */
  readonly aliases: ReadonlyMap<string, string>;
  readonly lockedTitles: ReadonlyMap<string, string>;
  readonly dismissed: ReadonlySet<string>;
  readonly dismissedTitles: readonly string[];
  /** Passage id → topics the user moved it to, oldest first (the last is its primary). */
  readonly forced: ReadonlyMap<string, readonly string[]>;
  /** Passage id → topics the user took it out of. */
  readonly blocked: ReadonlyMap<string, ReadonlySet<string>>;
  /** Hash of the replayed correction ids, for topicInputHash. */
  readonly version: string;
}

export const MAX_TOPICS_PER_PASSAGE = 3;

export function buildCorrectionState(corrections: readonly TopicCorrection[]): CorrectionState {
  const active = corrections
    .filter((c) => c.undoneAt == null)
    .sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const aliases = new Map<string, string>();
  const lockedTitles = new Map<string, string>();
  const dismissed = new Set<string>();
  const dismissedTitles: string[] = [];
  const forced = new Map<string, string[]>();
  const blocked = new Map<string, Set<string>>();
  const forcedOf = (p: string) => forced.get(p) ?? (forced.set(p, []), forced.get(p)!);
  const blockedOf = (p: string) => blocked.get(p) ?? (blocked.set(p, new Set()), blocked.get(p)!);
  const unforce = (p: string, t: string) => { const list = forcedOf(p); const i = list.indexOf(t); if (i !== -1) list.splice(i, 1); };

  for (const c of active) {
    switch (c.kind) {
      case "move":
        blockedOf(c.passageId).add(c.fromTopicId);
        unforce(c.passageId, c.fromTopicId);
        blockedOf(c.passageId).delete(c.toTopicId);
        unforce(c.passageId, c.toTopicId);
        forcedOf(c.passageId).push(c.toTopicId);
        break;
      case "remove":
        blockedOf(c.passageId).add(c.topicId);
        unforce(c.passageId, c.topicId);
        break;
      case "merge":
        if (c.topicId !== c.toTopicId) aliases.set(c.topicId, c.toTopicId);
        break;
      case "rename":
        lockedTitles.set(c.topicId, c.title);
        break;
      case "dismiss":
        dismissed.add(c.topicId);
        if (c.title && !dismissedTitles.includes(c.title)) dismissedTitles.push(c.title);
        break;
    }
  }
  return { aliases, lockedTitles, dismissed, dismissedTitles, forced, blocked, version: sha256Hex(active.map((c) => c.id).join("\u0000")) };
}

/** Follows merges to the surviving topic; a cycle stops at the first topic seen twice. */
export function resolveTopicId(topicId: string, aliases: ReadonlyMap<string, string>): string {
  const seen = new Set<string>([topicId]);
  let current = topicId;
  for (let next = aliases.get(current); next !== undefined && !seen.has(next); next = aliases.get(current)) {
    seen.add(next);
    current = next;
  }
  return current;
}

/** The model's assignments for one passage, after the user's corrections. */
export function applyCorrections(passageId: string, assignments: readonly TopicAssignment[], state: CorrectionState): TopicAssignment[] {
  const resolve = (id: string) => resolveTopicId(id, state.aliases);
  const blocked = new Set([...(state.blocked.get(passageId) ?? [])].map(resolve));
  const dismissed = (id: string) => state.dismissed.has(id);

  const byTopic = new Map<string, { confidence: number; primary: boolean }>();
  for (const a of assignments) {
    const topicId = resolve(a.topicId);
    const prior = byTopic.get(topicId);
    byTopic.set(topicId, {
      confidence: Math.max(prior?.confidence ?? -Infinity, a.confidence),
      primary: (prior?.primary ?? false) || a.primary,
    });
  }
  const forced = [...new Set((state.forced.get(passageId) ?? []).map(resolve))].filter((t) => !dismissed(t) && !blocked.has(t));
  const fromModel = [...byTopic]
    .filter(([t]) => !dismissed(t) && !blocked.has(t) && !forced.includes(t))
    .map(([topicId, v]) => ({ topicId, ...v }))
    .sort((a, b) => b.confidence - a.confidence || (a.topicId < b.topicId ? -1 : a.topicId > b.topicId ? 1 : 0));

  const userOnes = [...forced].reverse().map((topicId) => ({ topicId, confidence: 1, primary: false, by: "user" as const }));
  const result: { topicId: string; confidence: number; primary: boolean; by: "ai" | "user" }[] = [
    ...userOnes,
    ...fromModel.map((a) => ({ ...a, by: "ai" as const })),
  ].slice(0, MAX_TOPICS_PER_PASSAGE);
  if (result.length === 0) return [];

  const primaryIndex = userOnes.length > 0 ? 0 : Math.max(0, result.findIndex((a) => a.primary));
  return result.map((a, i) => ({ topicId: a.topicId, primary: i === primaryIndex, confidence: a.confidence, by: a.by }));
}
