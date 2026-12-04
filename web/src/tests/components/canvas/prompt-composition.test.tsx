import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { useEffect, useState, useSyncExternalStore, type ComponentType } from "react";
import type { Editor } from "@tiptap/core";

import { installDom, type DomEnv } from "@/tests/helpers/dom";
import type { PromptEditor as PromptEditorComponent } from "@/components/canvas/prompt-mention";
import type { CollaborationBatch, CollaborationResult } from "@/api/canvas/collaboration";
import type { CanvasGraphDto } from "@/api/canvas/type";
import { useCanvasCollaboration } from "@/hooks/use-canvas-collaboration";
import service from "@/utils/requests/service";

let dom: DomEnv;
let PromptEditor: ComponentType<React.ComponentProps<typeof PromptEditorComponent>>;

beforeAll(async () => {
  dom = await installDom();
  ({ PromptEditor } = await import("@/components/canvas/prompt-mention"));
});

afterAll(() => dom.restore());

test.each([
  [false, "abcdefghijklmnop", "abcdefghijklmnXX", [4, 7]],
  [true, "abcdefghijklmnop", "新的abcdefghijklmnop", [6, 9]],
] as const)(
  "提示词远端更新映射现有选区（大编辑框 %s）",
  async (large, initial, remote, selection) => {
    let receive = (_value: string) => {};
    const changes: string[] = [];
    function Harness() {
      const [value, setValue] = useState<string>(initial);
      useEffect(() => {
        receive = setValue;
      }, []);
      return (
        <PromptEditor
          large={large}
          value={value}
          onValueChange={(next) => changes.push(next)}
          onSubmit={() => {}}
          placeholder="提示词"
        />
      );
    }
    const mounted = await dom.mount(<Harness />);
    try {
      const field = mounted.container.querySelector('[role="textbox"]') as HTMLElement & {
        editor: Editor;
      };
      await dom.act(async () => {
        field.focus();
        field.editor.commands.setTextSelection({ from: 4, to: 7 });
      });
      field.scrollTop = 37;
      await dom.act(async () => receive(remote));
      expect(field.textContent).toBe(remote);
      expect(dom.win.document.activeElement).toBe(field);
      expect(field.scrollTop).toBe(37);
      expect([field.editor.state.selection.from, field.editor.state.selection.to]).toEqual(
        selection,
      );
      expect(changes).toEqual([]);
    } finally {
      await mounted.unmount();
      await dom.flush();
    }
  },
);

test.each([
  ["确认后才回传", "共同起点 中", ["共同起点 中"], "共同起点 中"],
  ["取消后应用远端值", "共同起点", [], "远端已提交"],
] as const)("提示词组字 %s", async (_label, confirmed, expected, visible) => {
  const emitted: string[] = [];
  let receive = (_value: string) => {};
  function Harness() {
    const [value, setValue] = useState("共同起点");
    useEffect(() => {
      receive = setValue;
    }, []);
    return (
      <PromptEditor
        value={value}
        onValueChange={(next) => {
          emitted.push(next);
          setValue(next);
        }}
        onSubmit={() => {}}
        placeholder="提示词"
      />
    );
  }
  const mounted = await dom.mount(<Harness />);
  try {
    const field = mounted.container.querySelector('[role="textbox"]') as HTMLElement & {
      editor: Editor;
    };
    await dom.act(async () => {
      field.dispatchEvent(new dom.win.CompositionEvent("compositionstart", { bubbles: true }));
      field.editor.commands.setContent("共同起点 zhong");
    });
    expect(emitted).toEqual([]);
    await dom.act(async () => receive("远端已提交"));
    expect(field.textContent).toBe("共同起点 zhong");
    await dom.act(async () => {
      field.editor.commands.setContent(confirmed);
      field.dispatchEvent(new dom.win.CompositionEvent("compositionend", { bubbles: true }));
    });
    await dom.flush(30);
    expect(emitted).toEqual(expected);
    expect(field.textContent).toBe(visible);
  } finally {
    await mounted.unmount();
    await dom.flush();
  }
});

test("远端冲突收据不会重置节点提示词、光标和滚动，另一节点能提交生成输入", async () => {
  const original = "开头与结尾";
  const initial: CanvasGraphDto = {
    nodes: [
      {
        id: "photo",
        type: "canvas",
        position: { x: 0, y: 0 },
        data: { kind: "image", label: "图片", prompt: original },
      },
      {
        id: "motion",
        type: "canvas",
        position: { x: 20, y: 20 },
        data: { kind: "video", label: "视频" },
      },
    ],
    edges: [],
    viewport: { x: 0, y: 0, zoom: 1 },
  };
  const submitted = Promise.withResolvers<CollaborationBatch>();
  const receipt = Promise.withResolvers<CollaborationResult>();
  const remote = [
    {
      kind: "node" as const,
      id: "photo",
      fields: { "data.prompt": "远端正文", position: { x: 42, y: 9 } },
    },
  ];
  const get = spyOn(service, "get").mockResolvedValue({
    epoch: 1,
    role: "owner",
    revision: 9,
    cursor: 9,
    events: [{ epoch: 1, revision: 9, changes: remote }],
  });
  const post = spyOn(service, "post").mockImplementation((_path, body) => {
    const batch = body as CollaborationBatch;
    if (batch.changes[0].id === "photo") {
      submitted.resolve(batch);
      return receipt.promise as ReturnType<typeof service.post>;
    }
    return Promise.resolve({
      epoch: 1,
      revision: 10,
      opId: batch.opId,
      changes: batch.changes,
    }) as ReturnType<typeof service.post>;
  });
  const snapshot = {
    epoch: 1,
    role: "owner" as const,
    canvas: {
      id: "prompt-collaboration",
      title: "提示词",
      description: null,
      version: 8,
      graph: initial,
      createdAt: "",
      updatedAt: "",
    },
  };
  let collaboration: ReturnType<typeof useCanvasCollaboration> | undefined;
  function Workspace() {
    const current = useCanvasCollaboration(snapshot);
    const prompt = current.graph.promptEditing!;
    const value = useSyncExternalStore(prompt.subscribe, () => prompt.read("photo") ?? "");
    useEffect(() => {
      collaboration = current;
    }, [current]);
    return (
      <PromptEditor
        value={value}
        placeholder="提示词"
        onValueChange={(next) => prompt.write("photo", next)}
        onSubmit={() => {}}
      />
    );
  }
  const mounted = await dom.mount(<Workspace />);
  try {
    const field = mounted.container.querySelector('[role="textbox"]') as HTMLElement & {
      editor: Editor;
    };
    await dom.act(async () => {
      field.editor.chain().setTextSelection(3).insertContent("新稿").run();
    });
    const expected = "开头新稿与结尾";
    const caret = field.editor.state.selection.from;
    field.scrollTop = 37;
    const saving = collaboration!.graph.flush();
    const batch = await submitted.promise;
    await dom.act(async () => {
      receipt.resolve({
        epoch: 1,
        revision: 9,
        opId: batch.opId,
        conflicts: [
          { kind: "node", id: "photo", field: "data.prompt", revision: 9, value: "远端正文" },
        ],
      });
      expect(await saving).toBe(false);
    });
    expect(field.textContent).toBe(expected);
    expect(field.editor.state.selection.from).toBe(caret);
    expect(field.scrollTop).toBe(37);
    expect(collaboration!.graph.read()?.nodes[0].position).toEqual({ x: 42, y: 9 });
    await dom.act(async () => {
      field.editor.commands.insertContent("继续");
    });
    expect(field.textContent).toBe("开头新稿继续与结尾");
    await dom.act(async () => {
      expect(
        await collaboration!.confirmGeneration("photo", "image-v1", { prompt: expected }),
      ).toBeNull();
      expect(
        await collaboration!.confirmGeneration("motion", "video-v1", { prompt: "确认的独立输入" }),
      ).toBe(10);
    });
    const generated = post.mock.calls.at(-1)?.[1] as CollaborationBatch | undefined;
    expect(generated?.changes[0]).toEqual({
      kind: "node",
      id: "motion",
      fields: {
        "data.generationInput": { model: "video-v1", input: { prompt: "确认的独立输入" } },
      },
    });
  } finally {
    await mounted.unmount();
    await dom.flush();
    get.mockRestore();
    post.mockRestore();
  }
});
