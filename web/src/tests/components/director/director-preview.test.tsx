import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import { DirectorPreview } from "@/components/director/director-preview";
import { ViewModeSwitch } from "@/components/director/view-mode-switch";
import { useDirectorStore } from "@/store/director";
import { installStaticMotionDom, type DomEnv } from "@/tests/helpers/dom";
import * as renderer from "@/utils/director/render";
import { createDefaultScene } from "@/utils/director/scene";

let dom: DomEnv;
const store = useDirectorStore.getState;

beforeEach(async () => {
  dom = await installStaticMotionDom();
  store().reset();
  store().open("director-node", createDefaultScene());
  useDirectorStore.setState({ previewSplit: false });
}, 20000);

afterEach(() => {
  store().reset();
  dom?.restore();
});

function mockShot() {
  return spyOn(renderer, "createShotRenderer").mockImplementation(() => ({
    canvas: document.createElement("canvas"),
    renderPose: () => {},
    render: () => true,
    setSize: () => {},
    ready: async () => {},
    toBlob: async () => new Blob(),
    dispose: () => {},
  }));
}

describe("小镜展开时的机位预览", () => {
  test("紧凑视口只留展开入口，收起不会改变当前机位、试拍和分栏偏好", async () => {
    const shot = mockShot();
    const camera = store().scene!.cameras[0];
    store().setTempCapture({ url: "blob:preview", cameraId: camera.id, time: 0 });
    const view = await dom.mount(<DirectorPreview splitDisabled />);
    try {
      const find = (label: string) => view.container.querySelector(`button[aria-label="${label}"]`);
      expect(shot).toHaveBeenCalledTimes(0);
      expect(find("展开机位预览")).toBeTruthy();
      await dom.click(find("展开机位预览"));
      expect(find("临时试拍")).toBeTruthy();
      expect(find("清除临时试拍")).toBeTruthy();
      expect(shot).toHaveBeenCalledTimes(1);
      await dom.click(find("收起机位预览"));
      expect(find("展开机位预览")).toBeTruthy();
      expect(view.container.querySelector("canvas")).toBeNull();
      expect(store().scene!.activeCameraId).toBe(camera.id);
      expect(store().tempCapture?.url).toBe("blob:preview");
      expect(store().previewSplit).toBe(false);
    } finally {
      await view.unmount();
      shot.mockRestore();
    }
  });

  test("多机位时可直接选取当前预览，Esc 收起并把焦点交还展开按钮", async () => {
    const shot = mockShot();
    const first = store().scene!.cameras[0];
    store().addObject("camera");
    const view = await dom.mount(<DirectorPreview splitDisabled />);
    try {
      const trigger = () => view.container.querySelector('button[aria-label="展开机位预览"]');
      await dom.click(trigger());
      const select = view.container.querySelector<HTMLSelectElement>(
        'select[aria-label="预览机位"]',
      )!;
      expect(select.options).toHaveLength(2);
      await dom.act(async () => {
        select.value = first.id;
        select.dispatchEvent(new dom.win.Event("change", { bubbles: true }));
      });
      expect(store().scene!.activeCameraId).toBe(first.id);
      const collapse = view.container.querySelector<HTMLButtonElement>(
        'button[aria-label="收起机位预览"]',
      )!;
      expect(document.activeElement === collapse).toBe(true);
      await dom.act(async () => {
        collapse.dispatchEvent(
          new dom.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        );
      });
      expect(trigger()).toBeTruthy();
      expect(document.activeElement === trigger()).toBe(true);
    } finally {
      await view.unmount();
      shot.mockRestore();
    }
  });

  test("分栏仍保留画面与试拍，切回浮窗可收起", async () => {
    const shot = mockShot();
    useDirectorStore.setState({ previewSplit: true });
    const view = await dom.mount(<DirectorPreview />);
    try {
      const find = (label: string) => view.container.querySelector(`button[aria-label="${label}"]`);
      expect(find("临时试拍")).toBeTruthy();
      expect(find("收起机位预览")).toBeNull();
      await dom.click(find("收成浮窗"));
      expect(store().previewSplit).toBe(false);
      expect(find("收起机位预览")).toBeTruthy();
      expect(shot).toHaveBeenCalledTimes(1);
    } finally {
      await view.unmount();
      shot.mockRestore();
    }
  });

  test("切换视角的按钮和菜单都将键盘事件留给控件自己", async () => {
    const view = await dom.mount(<ViewModeSwitch />);
    try {
      const trigger = view.container.querySelector('button[title="切换视角"]');
      expect(trigger?.closest("[data-director-menu]")).toBeTruthy();
      await dom.click(trigger);
      const choices = view.container.querySelectorAll('[role="menuitemradio"]');
      expect(choices).toHaveLength(2);
      await dom.click(choices[1]);
      expect(store().viewMode).toBe("camera");
    } finally {
      await view.unmount();
    }
  });
});
