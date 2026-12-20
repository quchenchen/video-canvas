import { expect, spyOn, test } from "bun:test";
import { useEffect } from "react";

import type { CollaborationBatch, CollaborationResult } from "@/api/canvas/collaboration";
import type { CanvasGraphDto } from "@/api/canvas/type";
import { useCanvasCollaboration } from "@/hooks/use-canvas-collaboration";
import { installDom } from "@/tests/helpers/dom";
import { applyCollaborationChanges } from "@/utils/canvas/collaboration-graph";
import { createDefaultScene } from "@/utils/director/scene";
import service from "@/utils/requests/service";
import { migrateDirectorScene } from "@/utils/stage3d/migrate";

test.each(["旧场景", "首次升级", "已升级"])(
  "导演台以实际写入的字段登记协作编辑起点与待确认状态（%s）",
  async (kind) => {
    const upgrade = kind !== "旧场景";
    const existing = kind === "已升级";
    const dom = await installDom();
    const scene = createDefaultScene();
    const base = migrateDirectorScene(scene);
    const graph: CanvasGraphDto = {
      nodes: [
        {
          id: "director",
          type: "canvas",
          position: { x: 0, y: 0 },
          data: {
            kind: "director",
            label: "导演台",
            scene,
            ...(existing ? { stage3d: base } : {}),
          },
        },
      ],
      edges: [],
      viewport: { x: 0, y: 0, zoom: 1 },
    };
    const snapshot = {
      role: "owner" as const,
      epoch: 1,
      canvas: {
        id: "stage-collaboration",
        title: "协作",
        description: null,
        version: 8,
        graph,
        createdAt: "",
        updatedAt: "",
      },
    };
    const started = Promise.withResolvers<CollaborationBatch>();
    const receipt = Promise.withResolvers<CollaborationResult>();
    const post = spyOn(service, "post").mockImplementation((_path, body) => {
      started.resolve(body as CollaborationBatch);
      return receipt.promise as ReturnType<typeof service.post>;
    });
    const get = spyOn(service, "get").mockResolvedValue({
      epoch: 1,
      role: "owner",
      revision: 8,
      cursor: 8,
      events: [],
    });
    let adapter!: ReturnType<typeof useCanvasCollaboration>["graph"];
    let graphAtEditor = graph;
    function Connection() {
      const { graph: current } = useCanvasCollaboration(snapshot);
      useEffect(() => {
        adapter = current;
      }, [current]);
      const { connect } = current;
      useEffect(
        () =>
          connect({
            read: () => graphAtEditor,
            render: (graph) => {
              graphAtEditor = graph;
            },
          }),
        [connect],
      );
      return null;
    }
    const view = await dom.mount(<Connection />);
    try {
      const nextScene = { ...scene, duration: 8 };
      const nextStage = { ...base, duration: 8 };
      const field = upgrade ? "data.stage3d" : "data.scene";
      const endEdit = adapter.beginSceneEdit?.("director", scene, existing ? base : undefined);
      endEdit?.(nextScene, upgrade ? nextStage : undefined);
      graphAtEditor = applyCollaborationChanges(graph, [
        {
          kind: "node",
          id: "director",
          fields: { [field]: upgrade ? nextStage : nextScene },
        },
      ]);
      let pending = false;
      const observed: boolean[] = [];
      const unsubscribe = adapter.sceneEditing?.subscribe(() => {
        observed.push(!!adapter.sceneEditing?.pending("director"));
      });
      let batch!: CollaborationBatch;
      await dom.act(async () => {
        const saving = adapter.flush();
        batch = await started.promise;
        pending = !!adapter.sceneEditing?.pending("director");
        receipt.resolve({ epoch: 1, revision: 9, opId: batch.opId, changes: batch.changes });
        expect(await saving).toBe(true);
      });
      expect(batch.changes[0].fieldBases).toEqual({ [field]: 8 });
      unsubscribe?.();
      expect(pending).toBe(true);
      expect(observed).toContain(true);
      expect(observed.at(-1)).toBe(false);
      expect(adapter.sceneEditing?.pending("director")).toBe(false);
    } finally {
      await view.unmount();
      get.mockRestore();
      post.mockRestore();
      dom.restore();
    }
  },
);
