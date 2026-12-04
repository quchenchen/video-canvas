import { expect, test } from "bun:test";
import { ReactFlowProvider, useReactFlow, useStoreApi } from "@xyflow/react";
import { useEffect } from "react";

import { NodeExtensionsProvider } from "@/components/canvas-editor/extensions";
import { useDirectorSync } from "@/components/director/use-director-sync";
import { useDirectorStore } from "@/store/director";
import { installDom } from "@/tests/helpers/dom";
import type { CanvasNode, DirectorScene } from "@/types";
import { createDefaultScene } from "@/utils/director/scene";

test("远端场景在手势结束前不重置选择或手势起点", async () => {
  const dom = await installDom();
  const initial = createDefaultScene();
  const remote = { ...initial, duration: initial.duration + 1 };
  let receive: (scene: DirectorScene) => void = () => {};
  function Editor() {
    const store = useStoreApi<CanvasNode>();
    if (!store.getState().hasDefaultNodes) store.setState({ hasDefaultNodes: true });
    const { updateNodeData } = useReactFlow<CanvasNode>();
    useEffect(() => {
      receive = (scene) => updateNodeData("director", { scene });
    }, [updateNodeData]);
    useDirectorSync("director");
    return null;
  }
  useDirectorStore.getState().open("director", initial);
  try {
    const view = await dom.mount(
      <ReactFlowProvider
        initialNodes={[
          {
            id: "director",
            position: { x: 0, y: 0 },
            data: { kind: "director", label: "导演台", scene: initial },
          },
        ]}
      >
        <NodeExtensionsProvider value={{ beginSceneEdit: () => () => {} }}>
          <Editor />
        </NodeExtensionsProvider>
      </ReactFlowProvider>,
    );
    try {
      await dom.act(async () => {
        useDirectorStore.getState().select(initial.characters[0].id);
        useDirectorStore.getState().startGesture();
        receive(remote);
      });
      expect(useDirectorStore.getState().gestureBase).toBe(initial);
      expect(useDirectorStore.getState().selectedId).toBe(initial.characters[0].id);
      await dom.act(async () => useDirectorStore.getState().endGesture());
      expect(useDirectorStore.getState().scene).toEqual(remote);
      expect(useDirectorStore.getState().selectedId).toBe(initial.characters[0].id);
    } finally {
      await view.unmount();
    }
  } finally {
    useDirectorStore.getState().close();
    dom.restore();
  }
});
