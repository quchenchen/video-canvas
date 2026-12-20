import {
  compareCanvasVersions,
  maxCanvasVersion,
  nextCanvasVersion,
  type CanvasVersion,
} from "@/utils/canvas/collaboration-version";

import type { CollaborationBatch, CollaborationResult } from "@/api/canvas/collaboration";
import type { CanvasGraphDto } from "@/api/canvas/type";
import {
  applyCollaborationChanges,
  canonicalStructuredValue,
  collaborationFieldValue,
  collaborationPreviewChanges,
  diffCollaborationGraph,
  type CollaborationChange,
} from "./collaboration-graph";

export type PendingEdit = {
  batch: CollaborationBatch;
  createdAt: number;
  dependencies: string[];
  sent: boolean;
  expired?: boolean;
  /** 服务端明确拒绝过该批次，等待成员处理。 */
  rejected?: boolean;
  origins?: Record<string, Record<string, unknown>>;
  conflict?: CollaborationResult["conflicts"];
};

export type ConflictReview = PendingEdit & {
  reviewRevision: CanvasVersion;
  draftValues?: Record<string, Record<string, unknown>>;
};

/** 拖动起点和提交边界，在整个手势内保持固定。 */
export type CollaborationGesture = {
  revision: CanvasVersion;
  position: CanvasGraphDto["nodes"][number]["position"];
  active: boolean;
};

/** 粒度较长的编辑手势持有的字段起点。 */
export type CollaborationTextOrigin = {
  /** 待提交的字段。 */
  field: "data.prompt" | "data.text" | "data.scene" | "data.stage3d";
  /** 开始时的确认版本。 */
  revision: CanvasVersion;
  /** 开始时显示的内容。 */
  value: unknown;
  /** 用户确认的内容。 */
  confirmed: unknown;
};

const draftLifetime = 24 * 60 * 60 * 1000;
const draftRetention = 7 * draftLifetime;
const generationFields = new Set([
  "data.prompt",
  "data.model",
  "data.params",
  "data.manualReferences",
  "data.filedImageRefs",
  "data.character",
  "data.generationInput",
]);
const referenceInputFields = new Set([
  "data.text",
  "data.assetId",
  "data.activeOutputId",
  "data.character",
  "data.status",
]);

/** 草稿按当前标签页、账号、画布和协作代数隔离。 */
export function canvasCollaborationDraftKey(
  account: string | null,
  id: string,
  epoch: CanvasVersion,
) {
  return JSON.stringify(["canvas-collaboration", account, id, epoch]);
}

export type CollaborationTextDraft = { base: string; text: string; review: boolean };

export function readCollaborationTextDraft(key?: string): CollaborationTextDraft | null {
  if (!key) return null;
  try {
    const draft = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (
      typeof draft?.base === "string" &&
      typeof draft.text === "string" &&
      draft.expires > Date.now()
    )
      return { base: draft.base, text: draft.text, review: true };
    sessionStorage.removeItem(key);
  } catch {
    return null;
  }
  return null;
}

export function writeCollaborationTextDraft(
  key: string | undefined,
  draft: CollaborationTextDraft | null,
) {
  if (!key) return;
  try {
    if (draft && draft.base !== draft.text) {
      sessionStorage.setItem(
        key,
        JSON.stringify({ ...draft, expires: Date.now() + draftRetention }),
      );
    } else sessionStorage.removeItem(key);
  } catch {
    return;
  }
}

/** 只清理当前账号在同一画布上的失效草稿。 */
export function pruneCanvasCollaborationDrafts(
  account: string | null,
  id: string,
  keep?: CanvasVersion,
) {
  const prefix = `${JSON.stringify(["canvas-collaboration", account, id]).slice(0, -1)},`;
  const retained = keep === undefined ? null : canvasCollaborationDraftKey(account, id, keep);
  try {
    for (let index = sessionStorage.length - 1; index >= 0; index--) {
      const key = sessionStorage.key(index);
      if (
        key?.startsWith(prefix) &&
        key !== retained &&
        !(retained && key.startsWith(`${retained}:`))
      )
        sessionStorage.removeItem(key);
    }
  } catch {
    return;
  }
}

/** Holds the acknowledged graph separately from local optimistic edits. */
export class CanvasCollaborationSession {
  readonly epoch: CanvasVersion;
  confirmed: CanvasGraphDto;
  revision: CanvasVersion;
  private pending: PendingEdit[] = [];
  private pendingUndo: { opId: string; createdAt: number; redo?: boolean } | null = null;
  private localPreviews = new WeakMap<PendingEdit, CollaborationChange[]>();
  private localCreations = new Map<string, CanvasVersion>();
  private reviewHistoryStart: CanvasVersion;
  private reviewChanges = new Map<string, Map<string, CanvasVersion>>();
  private optimisticCache: CanvasGraphDto | null = null;
  private optimisticCacheVersion = 0;
  private optimisticCacheBuiltVersion = -1;

  constructor(epoch: CanvasVersion, revision: CanvasVersion, graph: CanvasGraphDto) {
    this.epoch = epoch;
    this.revision = revision;
    this.confirmed = graph;
    this.reviewHistoryStart = revision;
  }

  get optimistic() {
    if (this.optimisticCache && this.optimisticCacheBuiltVersion === this.optimisticCacheVersion)
      return this.optimisticCache;
    const paused = this.pausedIds();
    const graph = this.pending.reduce(
      (graph, edit) =>
        paused.has(edit.batch.opId)
          ? graph
          : applyCollaborationChanges(graph, this.localPreviews.get(edit) ?? edit.batch.changes),
      this.confirmed,
    );
    this.optimisticCache = graph;
    this.optimisticCacheBuiltVersion = this.optimisticCacheVersion;
    return graph;
  }

  private invalidateOptimistic() {
    this.optimisticCacheVersion++;
  }

  get conflicts() {
    const paused = this.pausedIds();
    return this.pending.filter((edit) => paused.has(edit.batch.opId));
  }

  get reviewConflicts(): ConflictReview[] {
    const nodes = new Map(this.confirmed.nodes.map((node) => [node.id, node]));
    return this.conflicts
      .filter((edit) => edit.expired || edit.rejected || edit.conflict?.length)
      .map((edit) => {
        const draftValues: NonNullable<ConflictReview["draftValues"]> = {};
        const conflict = edit.conflict?.map((item) => {
          if (!item.field || !nodes.has(item.id)) return item;
          if (item.field === "data.prompt") {
            (draftValues[item.id] ??= {})[item.field] = this.promptValue(item.id);
          }
          return { ...item, value: collaborationFieldValue(nodes.get(item.id)!, item.field) };
        });
        return { ...edit, conflict, draftValues, reviewRevision: this.revision };
      });
  }

  get unsaved() {
    return this.pending.length > 0;
  }

  get pendingCount() {
    return this.pending.length + Number(this.pendingUndo !== null);
  }

  hasPendingField(id: string, field: string) {
    return this.pending.some(({ batch }) =>
      batch.changes.some(
        (change) =>
          change.id === id && change.kind === "node" && Object.hasOwn(change.fields ?? {}, field),
      ),
    );
  }

  hasPendingGenerationInputs(id: string) {
    const edges = [...this.confirmed.edges, ...this.optimistic.edges].filter(
      (edge) => edge.target === id,
    );
    const sources = new Set(edges.map((edge) => edge.source));
    const edgeIds = new Set(edges.map((edge) => edge.id));
    return this.pending.some(({ batch }) =>
      batch.changes.some((change) => {
        if (change.kind === "edge") return edgeIds.has(change.id) || change.value?.target === id;
        const fields =
          change.id === id
            ? generationFields
            : sources.has(change.id)
              ? referenceInputFields
              : null;
        return (
          fields !== null &&
          (Boolean(change.action) ||
            Object.keys(change.fields ?? {}).some((field) => fields.has(field)))
        );
      }),
    );
  }

  generationInputsSignature(id: string) {
    const graph = this.optimistic;
    const target = graph.nodes.find((node) => node.id === id);
    if (!target || target.type !== "canvas") return null;
    const incoming = graph.edges.filter((edge) => edge.target === id);
    const sources = new Set(incoming.map((edge) => edge.source));
    return JSON.stringify(
      canonicalStructuredValue({
        target: [
          target.data.kind,
          this.promptValue(id),
          ...[...generationFields]
            .filter((field) => field !== "data.prompt" && field !== "data.generationInput")
            .map((field) => collaborationFieldValue(target, field)),
        ],
        connections: incoming.map(({ id, source, sourceHandle, targetHandle }) => [
          id,
          source,
          sourceHandle ?? null,
          targetHandle ?? null,
        ]),
        sources: graph.nodes
          .flatMap((node) =>
            node.type === "canvas" && sources.has(node.id)
              ? [
                  [
                    node.id,
                    node.data.kind,
                    ...[...referenceInputFields].map((field) =>
                      collaborationFieldValue(node, field),
                    ),
                  ],
                ]
              : [],
          )
          .sort(([first], [second]) => String(first).localeCompare(String(second))),
      }),
    );
  }

  promptValue(id: string): string | undefined {
    const node = this.optimistic.nodes.find((candidate) => candidate.id === id);
    if (!node || node.type !== "canvas") return undefined;
    for (const edit of this.pending.toReversed()) {
      const value = edit.batch.changes.find((change) => change.id === id)?.fields?.["data.prompt"];
      if (typeof value === "string") return value;
    }
    const value = collaborationFieldValue(node, "data.prompt");
    return typeof value === "string" ? value : "";
  }

  stagePrompt(id: string, value: string, revision: CanvasVersion, origin: string): boolean {
    const current = this.promptValue(id);
    if (current === undefined || current === value) return false;
    const latest = this.pending.findLast((edit) =>
      edit.batch.changes.some(
        (change) =>
          change.id === id &&
          change.kind === "node" &&
          (change.action || Object.hasOwn(change.fields ?? {}, "data.prompt")),
      ),
    );
    const existing = latest?.batch.changes[0];
    if (
      latest &&
      !latest.sent &&
      !latest.conflict &&
      !latest.rejected &&
      !latest.expired &&
      latest.batch.changes.length === 1 &&
      existing?.fields &&
      Object.keys(existing.fields).length === 1 &&
      Object.hasOwn(existing.fields, "data.prompt")
    ) {
      existing.fields["data.prompt"] = value;
      this.localPreviews.delete(latest);
      this.invalidateOptimistic();
    } else {
      this.enqueue(
        [
          {
            kind: "node",
            id,
            fields: { "data.prompt": value },
            fieldBases: { "data.prompt": revision },
          },
        ],
        { [id]: { "data.prompt": origin } },
        revision,
      );
    }
    return true;
  }

  get undoId() {
    const undo = this.pendingUndo;
    if (!undo || Date.now() - undo.createdAt >= draftLifetime) return null;
    return undo.opId;
  }

  get redoPending() {
    return !!this.pendingUndo?.redo;
  }

  startUndo(redo = false) {
    this.pendingUndo = { opId: crypto.randomUUID(), createdAt: Date.now(), redo };
  }

  finishUndo() {
    this.pendingUndo = null;
  }

  restore(key: string) {
    try {
      const stored = sessionStorage.getItem(key);
      if (!stored) return;
      const draft = JSON.parse(stored) as {
        pending: PendingEdit[];
        undo?: { opId: string; createdAt: number; redo?: boolean };
      };
      if (!Array.isArray(draft.pending)) {
        sessionStorage.removeItem(key);
        return;
      }
      this.pending = draft.pending.filter((edit) => edit.batch.epoch === this.epoch);
      this.invalidateOptimistic();
      if (typeof draft.undo?.opId === "string" && Number.isFinite(draft.undo.createdAt)) {
        this.pendingUndo = draft.undo;
      }
      this.store(key);
    } catch {
      this.pending = [];
      this.finishUndo();
      this.invalidateOptimistic();
      this.store(key);
    }
  }

  store(key: string) {
    this.refreshDrafts();
    if (!this.undoId) this.finishUndo();
    try {
      if (this.pending.length === 0 && !this.pendingUndo) sessionStorage.removeItem(key);
      else
        sessionStorage.setItem(
          key,
          JSON.stringify({ pending: this.pending, undo: this.pendingUndo }),
        );
    } catch {
      return;
    }
  }

  private refreshDrafts() {
    const now = Date.now();
    const removed = new Set<string>();
    let changed = false;
    this.pending = this.pending.filter((edit) => {
      const age = now - edit.createdAt;
      if (
        !Number.isFinite(age) ||
        age >= draftRetention ||
        edit.dependencies.some((id) => removed.has(id))
      ) {
        removed.add(edit.batch.opId);
        changed = true;
        return false;
      }
      if (age >= draftLifetime && !edit.expired) {
        edit.expired = true;
        changed = true;
      }
      return true;
    });
    if (changed) this.invalidateOptimistic();
  }

  clear(key: string) {
    this.pending = [];
    this.localCreations.clear();
    this.finishUndo();
    this.invalidateOptimistic();
    this.store(key);
  }

  /** 清除未确认的生成请求，已确认的图和其他编辑不受影响。 */
  discardGeneration() {
    const previousLength = this.pending.length;
    this.pending = this.pending.filter(
      (edit) =>
        !edit.batch.changes.some((change) =>
          Object.hasOwn(change.fields ?? {}, "data.generationInput"),
        ),
    );
    if (this.pending.length !== previousLength) this.invalidateOptimistic();
  }

  createGenerationBatch(
    id: string,
    model: string,
    input: Record<string, unknown>,
  ): CollaborationBatch {
    return {
      opId: crypto.randomUUID(),
      epoch: this.epoch,
      baseRevision: this.revision,
      guardGenerationInputs: true,
      changes: [{ kind: "node", id, fields: { "data.generationInput": { model, input } } }],
    };
  }

  capture(
    before: CanvasGraphDto,
    after: CanvasGraphDto,
    gestures?: Map<string, CollaborationGesture>,
    textOrigins?: Map<string, CollaborationTextOrigin>,
    baseRevision = this.revision,
  ): boolean {
    const changes = diffCollaborationGraph(before, after);
    if (changes.length === 0) return false;
    const previous = new Map(before.nodes.map((node) => [node.id, node]));
    const origins = Object.fromEntries(
      changes
        .filter((change) => change.fields)
        .map((change) => {
          const node = previous.get(change.id);
          const values: Record<string, unknown> = Object.fromEntries(
            Object.keys(change.fields ?? {}).map((field) => [
              field,
              node ? (collaborationFieldValue(node, field) ?? null) : null,
            ]),
          );
          const gesture = gestures?.get(change.id);
          if (gesture && !gesture.active && change.fields?.position) {
            /** 新建节点可以在创建确认前被拖动，松手时要包含自己的创建版本。 */
            const revision = maxCanvasVersion(
              gesture.revision,
              this.localCreations.get(change.id) ?? 0,
            );
            change.fieldBases = {
              ...change.fieldBases,
              position: revision,
              ...(change.fields.parentId !== undefined ? { parentId: revision } : {}),
            };
            values.position = gesture.position;
          }
          const text = textOrigins?.get(change.id);
          if (
            text &&
            JSON.stringify(change.fields?.[text.field]) === JSON.stringify(text.confirmed)
          ) {
            change.fieldBases = { ...change.fieldBases, [text.field]: text.revision };
            values[text.field] = text.value;
            textOrigins?.delete(change.id);
          }
          return [change.id, values];
        }),
    );
    const afterNodes = new Map(after.nodes.map((node) => [node.id, node]));
    for (const batch of isolatePromptChanges(changes)) {
      this.enqueue(batch, origins, baseRevision, collaborationPreviewChanges(batch, afterNodes));
    }
    return true;
  }

  private enqueue(
    changes: CollaborationChange[],
    origins: NonNullable<PendingEdit["origins"]>,
    baseRevision: CanvasVersion,
    preview?: CollaborationChange[],
  ) {
    const dependencies = this.pending.filter((edit) =>
      edit.batch.changes.some((earlier) => changes.some((later) => dependsOn(later, earlier))),
    );
    const pending: PendingEdit = {
      batch: { opId: crypto.randomUUID(), epoch: this.epoch, baseRevision, changes },
      createdAt: Date.now(),
      dependencies: dependencies.map((edit) => edit.batch.opId),
      sent: false,
      origins: Object.fromEntries(
        changes
          .filter(({ fields }) => fields)
          .map(({ id, fields }) => [
            id,
            Object.fromEntries(
              Object.keys(fields ?? {}).map((field) => [field, origins[id]?.[field]]),
            ),
          ]),
      ),
    };
    if (preview) this.localPreviews.set(pending, preview);
    this.pending.push(pending);
    this.invalidateOptimistic();
  }

  next() {
    this.refreshDrafts();
    const paused = this.pausedIds();
    const edit = this.pending.find(
      (entry) => !paused.has(entry.batch.opId) && entry.dependencies.length === 0,
    );
    if (!edit) return null;
    edit.sent = true;
    return edit.batch;
  }

  reject(opId: string) {
    const edit = this.pending.find((entry) => entry.batch.opId === opId);
    if (edit && !edit.rejected) {
      edit.rejected = true;
      this.invalidateOptimistic();
    }
  }

  apply(result: CollaborationResult, source: "receipt" | "replay" = "receipt") {
    if (
      result.epoch !== this.epoch ||
      compareCanvasVersions(result.revision, nextCanvasVersion(this.revision)) > 0
    )
      return false;
    if (result.conflicts?.length) {
      if (compareCanvasVersions(result.revision, this.revision) > 0) return false;
      const edit = this.pending.find((entry) => entry.batch.opId === result.opId);
      if (edit) {
        edit.conflict = result.conflicts;
        this.invalidateOptimistic();
      }
      return true;
    }
    if (
      result.revision === nextCanvasVersion(this.revision) &&
      (source === "replay" || result.changes?.length)
    ) {
      const local = this.pending.find((edit) => edit.batch.opId === result.opId);
      for (const change of result.changes ?? []) {
        this.trackReviewChange(change, result.revision);
        if (change.kind === "edge" || !change.action) continue;
        this.localCreations.delete(change.id);
        if (
          change.action === "create" &&
          local?.batch.changes.some(
            (requested) => requested.action === "create" && sameRecord(requested, change),
          )
        ) {
          this.localCreations.set(change.id, result.revision);
        }
      }
      this.confirmed = applyCollaborationChanges(this.confirmed, result.changes ?? []);
      this.revision = result.revision;
      this.invalidateOptimistic();
    }
    if (compareCanvasVersions(result.revision, this.revision) <= 0 && result.opId)
      this.acknowledge(result);
    return compareCanvasVersions(result.revision, this.revision) <= 0;
  }

  replace(revision: CanvasVersion, graph: CanvasGraphDto) {
    if (compareCanvasVersions(revision, this.revision) < 0) return;
    this.localCreations.clear();
    this.reviewHistoryStart = revision;
    this.reviewChanges.clear();
    this.revision = revision;
    this.confirmed = { ...graph, viewport: this.confirmed.viewport };
    this.invalidateOptimistic();
  }

  resolve(opId: string, applyDraft: boolean, reviewRevision?: CanvasVersion) {
    const paused = new Set([opId]);
    for (const edit of this.pending) {
      if (edit.dependencies.some((id) => paused.has(id))) paused.add(edit.batch.opId);
    }
    const removed = this.pending.filter((edit) => paused.has(edit.batch.opId));
    if (!removed.some((edit) => edit.batch.opId === opId)) return false;
    if (
      applyDraft &&
      reviewRevision !== undefined &&
      !this.isReviewCurrent(removed, reviewRevision)
    )
      return false;
    this.pending = this.pending.filter((edit) => !paused.has(edit.batch.opId));
    this.invalidateOptimistic();
    if (!applyDraft) return true;
    const before = this.optimistic;
    const after = removed.reduce(
      (graph, edit) =>
        applyCollaborationChanges(
          graph,
          (this.localPreviews.get(edit) ?? edit.batch.changes).filter(
            (change) => !hasEquivalentConflictingEdge(graph, edit, change),
          ),
        ),
      before,
    );
    this.capture(before, after, undefined, undefined, reviewRevision);
    return true;
  }

  private trackReviewChange(change: CollaborationChange, revision: CanvasVersion) {
    if (this.reviewChanges.size >= 5_000) {
      this.reviewHistoryStart = revision;
      this.reviewChanges.clear();
    }
    const key = `${change.kind}:${change.id}`;
    if (change.action) {
      this.reviewChanges.set(key, new Map([["$identity", revision]]));
      return;
    }
    const versions = this.reviewChanges.get(key) ?? new Map<string, CanvasVersion>();
    for (const field of Object.keys(change.fields ?? {})) versions.set(field, revision);
    this.reviewChanges.set(key, versions);
  }

  private isReviewCurrent(edits: PendingEdit[], revision: CanvasVersion) {
    if (
      compareCanvasVersions(revision, this.reviewHistoryStart) < 0 ||
      compareCanvasVersions(revision, this.revision) > 0
    )
      return false;
    return edits.every(({ batch }) =>
      batch.changes.every((change) => {
        const versions = this.reviewChanges.get(`${change.kind}:${change.id}`);
        if (!versions) return true;
        const fields = change.action
          ? versions.keys()
          : ["$identity", ...Object.keys(change.fields ?? {})];
        for (const field of fields) {
          const changedAt = versions.get(field);
          if (changedAt !== undefined && compareCanvasVersions(changedAt, revision) > 0)
            return false;
        }
        return true;
      }),
    );
  }

  private acknowledge({ opId, revision, changes = [] }: CollaborationResult) {
    if (!this.pending.some((edit) => edit.batch.opId === opId)) return;
    this.pending = this.pending.filter((edit) => edit.batch.opId !== opId);
    this.invalidateOptimistic();
    for (const edit of this.pending) {
      if (!edit.dependencies.includes(opId)) continue;
      edit.dependencies = edit.dependencies.filter((id) => id !== opId);
      if (edit.sent) continue;
      for (const pending of edit.batch.changes) {
        const confirmed = changes.find((change) => sameRecord(pending, change));
        if (!confirmed) continue;
        if (pending.action === "delete") {
          advanceDeleteBase(pending, confirmed, revision, edit.batch.baseRevision);
          continue;
        }
        if (!pending.fields) continue;
        for (const field of Object.keys(pending.fields)) {
          if (confirmed.action !== "create" && !Object.hasOwn(confirmed.fields ?? {}, field))
            continue;
          const bases = (pending.fieldBases ??= {});
          bases[field] = maxCanvasVersion(bases[field] ?? 0, revision);
        }
      }
    }
  }

  private pausedIds() {
    const paused = new Set<string>();
    for (const edit of this.pending) {
      if (
        edit.expired ||
        edit.conflict ||
        edit.rejected ||
        edit.dependencies.some((id) => paused.has(id))
      )
        paused.add(edit.batch.opId);
    }
    return paused;
  }
}

function isolatePromptChanges(changes: CollaborationChange[]): CollaborationChange[][] {
  const rest: CollaborationChange[] = [];
  const prompts: CollaborationChange[][] = [];
  for (const change of changes) {
    if (
      !change.fields ||
      !Object.hasOwn(change.fields, "data.prompt") ||
      Object.hasOwn(change.fields, "data.model") ||
      Object.hasOwn(change.fields, "data.params") ||
      Object.hasOwn(change.fields, "data.manualReferences") ||
      Object.hasOwn(change.fields, "data.filedImageRefs")
    ) {
      rest.push(change);
      continue;
    }
    const { "data.prompt": prompt, ...fields } = change.fields;
    const { "data.prompt": base, ...bases } = change.fieldBases ?? {};
    prompts.push([
      {
        kind: change.kind,
        id: change.id,
        fields: { "data.prompt": prompt },
        ...(base === undefined ? {} : { fieldBases: { "data.prompt": base } }),
      },
    ]);
    if (Object.keys(fields).length)
      rest.push({ ...change, fields, fieldBases: Object.keys(bases).length ? bases : undefined });
  }
  return rest.length ? [...prompts, rest] : prompts;
}

function hasEquivalentConflictingEdge(
  graph: CanvasGraphDto,
  edit: PendingEdit,
  change: CollaborationChange,
) {
  if (change.kind !== "edge" || change.action !== "create" || !change.value) return false;
  const value = change.value;
  return edit.conflict?.some(
    (conflict) =>
      conflict.kind === "edge" &&
      graph.edges.some(
        (edge) =>
          edge.id === conflict.id &&
          edge.source === value.source &&
          edge.target === value.target &&
          (edge.sourceHandle ?? null) === (value.sourceHandle ?? null) &&
          (edge.targetHandle ?? null) === (value.targetHandle ?? null),
      ),
  );
}

function advanceDeleteBase(
  pending: CollaborationChange,
  confirmed: CollaborationChange,
  revision: CanvasVersion,
  batchBase: CanvasVersion,
) {
  const base = maxCanvasVersion(batchBase, pending.recordBase ?? 0);
  const previous = confirmed.previousRevision;
  if (confirmed.action === "create" || (previous && compareCanvasVersions(previous, base) <= 0)) {
    pending.recordBase = maxCanvasVersion(base, revision);
  }
}

function sameRecord(first: CollaborationChange, second: CollaborationChange) {
  return first.kind === second.kind && first.id === second.id;
}

function dependsOn(later: CollaborationChange, earlier: CollaborationChange) {
  if (sameRecord(later, earlier)) {
    if (later.action || earlier.action) return true;
    return Object.keys(later.fields ?? {}).some((field) =>
      Object.hasOwn(earlier.fields ?? {}, field),
    );
  }
  if (earlier.kind === "edge" || !earlier.action) return false;
  const references = [
    later.value?.source,
    later.value?.target,
    later.value?.parentId,
    later.fields?.parentId,
  ];
  return references.includes(earlier.id);
}
