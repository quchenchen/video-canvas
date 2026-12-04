import { afterAll, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import { useEffect } from "react";

import { installDom, type DomEnv } from "@/tests/helpers/dom";
import service from "@/utils/requests/service";
import type { CanvasGraphDto } from "@/api/canvas/type";
import type { useDramaAssets as HookType } from "@/hooks/use-drama-assets";
import type { publishCanvasPatch as PublishType } from "@/utils/agent/patch-bus";
import { trackPendingSave } from "@/utils/canvas/pending-save";

/** 片场读短剧画布：后端改了画布（故事板出图、写节点）推 canvas.patch 时重读，故事板跟着更新 */

let reads = 0;
let boardSrc: string | null = null;
let extraNodes: CanvasGraphDto["nodes"] = [];
// bun 的 mock.module 对整个测试进程生效：带上真模块的其他导出，只换 getCanvas，别的测试文件不受影响
const realCanvasApi = { ...(await import("@/api/canvas")) };
mock.module("@/api/canvas", () => ({
  ...realCanvasApi,
  getCanvas: async () => {
    reads += 1;
    return {
      graph: {
        nodes: [
          ...extraNodes,
          {
            id: "b1",
            type: "canvas",
            data: {
              kind: "image",
              src: boardSrc,
              assetId: boardSrc ? "31" : undefined,
              status: boardSrc ? "done" : "running",
              drama: { episodes: [1], board: { segmentId: "s1", sourceHash: "h1" } },
            },
          },
        ],
        edges: [],
      },
    };
  },
}));

let dom: DomEnv;
let useDramaAssets: typeof HookType;
let publishCanvasPatch: typeof PublishType;
beforeAll(async () => {
  dom = await installDom();
  useDramaAssets = (await import("@/hooks/use-drama-assets")).useDramaAssets;
  publishCanvasPatch = (await import("@/utils/agent/patch-bus")).publishCanvasPatch;
});
afterAll(() => dom.restore());

test("片场刷新音色可用性失败时，持续标记已知失效的引用直到重新查询成功", async () => {
  const post = spyOn(service, "post");
  post
    .mockResolvedValueOnce({ unavailable_ids: [7001] })
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ unavailable_ids: [] });
  extraNodes = [
    {
      id: "audio",
      type: "canvas",
      position: { x: 0, y: 0 },
      data: { kind: "audio", label: "旁白", assetId: "7001", src: "/files/voice.mp3" },
    },
  ];
  const handle: { reload?: ReturnType<typeof HookType>["reload"] } = {};
  function Probe() {
    const { assets, reload } = useDramaAssets("voice-test");
    useEffect(() => {
      handle.reload = reload;
    }, [reload]);
    return <span>{assets[0]?.audioUnavailable ? "失效" : "可用"}</span>;
  }
  const mounted = await dom.mount(<Probe />);
  try {
    await dom.flush();
    expect(mounted.container.textContent).toBe("失效");
    await dom.act(async () => {
      const assets = await handle.reload!();
      expect(assets?.[0]?.audioUnavailable).toBe(true);
    });
    expect(mounted.container.textContent).toBe("失效");
    await dom.act(async () => {
      await handle.reload!();
    });
    expect(mounted.container.textContent).toBe("可用");
  } finally {
    await mounted.unmount();
    extraNodes = [];
    post.mockRestore();
  }
});

test("片场提交前重读时遇到画布保存，使用刚保存的当前版本", async () => {
  const handle: Partial<ReturnType<typeof HookType>> = {};
  function Probe() {
    const state = useDramaAssets("version-race");
    useEffect(() => {
      handle.reload = state.reload;
      handle.applyGraph = state.applyGraph;
    }, [state.reload, state.applyGraph]);
    return null;
  }
  const mounted = await dom.mount(<Probe />);
  try {
    await dom.flush();
    await dom.act(async () => {
      const reloading = handle.reload!();
      handle.applyGraph!([
        {
          id: "scene",
          type: "canvas",
          position: { x: 0, y: 0 },
          data: {
            kind: "image",
            label: "场景",
            drama: { type: "scene" },
            src: "/files/new.png",
            assetId: "7002",
          },
        },
      ]);
      expect(await reloading).toMatchObject([{ id: "scene", assetId: "7002" }]);
    });
  } finally {
    await mounted.unmount();
  }
});

const patch = (canvasId: string) =>
  ({ canvas_id: canvasId, revision_before: 1, revision_after: 2, changes: [] }) as never;

describe("useDramaAssets：后端改画布时重读", () => {
  test("本画布的 canvas.patch 触发重读，故事板换成新状态；别的画布不理", async () => {
    function Probe() {
      const { boards } = useDramaAssets("c1");
      const board = boards.get("s1");
      return (
        <span data-testid="state">{board ? `${board.status}:${board.src ?? ""}` : "none"}</span>
      );
    }
    const m = await dom.mount(<Probe />);
    await dom.flush();
    const state = () => m.container.querySelector("[data-testid=state]")?.textContent;
    expect(state()).toBe("running:");
    const before = reads;
    publishCanvasPatch(patch("other"));
    await dom.flush();
    expect(reads).toBe(before);
    boardSrc = "https://cdn/31.png";
    await dom.act(async () => publishCanvasPatch(patch("c1")));
    await dom.flush();
    expect(reads).toBe(before + 1);
    expect(state()).toBe("done:https://cdn/31.png");
    await m.unmount();
  });
});

describe("useDramaAssets：片场里的画布编辑器存盘后直接用存下的画布", () => {
  test("applyGraph 换上存下的故事板节点（在画布里点了生成 → 生成中），不再读一次画布", async () => {
    boardSrc = "https://cdn/31.png";
    const handle: { apply?: (nodes: never[]) => void } = {};
    function Probe() {
      const { boards, applyGraph } = useDramaAssets("c2");
      useEffect(() => {
        handle.apply = applyGraph as never;
      }, [applyGraph]);
      const board = boards.get("s1");
      return (
        <span data-testid="state">{board ? `${board.status}:${board.taskId ?? ""}` : "none"}</span>
      );
    }
    const m = await dom.mount(<Probe />);
    await dom.flush();
    const state = () => m.container.querySelector("[data-testid=state]")?.textContent;
    expect(state()).toBe("done:");
    const before = reads;
    await dom.act(async () =>
      handle.apply?.([
        {
          id: "b1",
          type: "canvas",
          data: {
            kind: "image",
            src: "https://cdn/31.png",
            assetId: "31",
            status: "running",
            taskId: "t9",
            drama: { episodes: [1], board: { segmentId: "s1", sourceHash: "h1" } },
          },
        },
      ] as never[]),
    );
    expect(state()).toBe("running:t9");
    expect(reads).toBe(before);
    await m.unmount();
  });
});

describe("useDramaAssets：别处的画布刚卸载、补存还没落地", () => {
  test("先等补存落地再读画布（资产管理里点了生成，马上切到片场）", async () => {
    boardSrc = "https://cdn/31.png";
    let finish!: (ok: boolean) => void;
    trackPendingSave("c3", new Promise<boolean>((resolve) => (finish = resolve)));
    const before = reads;
    function Probe() {
      useDramaAssets("c3");
      return null;
    }
    const m = await dom.mount(<Probe />);
    await dom.flush();
    expect(reads).toBe(before);
    await dom.act(async () => finish(true));
    await dom.flush();
    expect(reads).toBe(before + 1);
    await m.unmount();
  });
});
