import { expect, test, spyOn } from "bun:test";
import { installDom } from "@/tests/helpers/dom";
import { setToken } from "@/utils/storage/token";
import {
  deliverSkillTo,
  readSkillDelivery,
  updateDirectorDelivery,
  acknowledgeSkillDelivery,
  openSkillsForEditor,
  getSkillOrigin,
  returnSkillToOrigin,
} from "@/store/skill-mount";

const login = (id: number) => setToken("x." + btoa(JSON.stringify({ user_id: id })) + ".x", 0);
const skill = { name: "director", title: "总导演" };
const delivery = { skills: [skill], text: "先梳理镜头" };

test("技能只交给指定账号和目标，插入确认不清掉后选的技能", async () => {
  const dom = await installDom();
  try {
    login(1);
    deliverSkillTo("abc", { skills: [skill, skill], text: delivery.text });
    expect(readSkillDelivery("personal")).toBeNull();
    const first = readSkillDelivery("abc")!;
    expect(first.delivery).toEqual(delivery);
    deliverSkillTo("abc", { skills: [skill], text: "第二次" });
    acknowledgeSkillDelivery(first);
    const second = readSkillDelivery("abc")!;
    expect(second.delivery.text).toBe("第二次");
    acknowledgeSkillDelivery(second);
    expect(readSkillDelivery("abc")).toBeNull();
    deliverSkillTo("personal", delivery);
    login(2);
    expect(readSkillDelivery("personal")).toBeNull();
  } finally {
    dom.restore();
  }
});

test("跨标签交接只写入目标窗口，丢失和过期都不误投", async () => {
  const dom = await installDom();
  const { JSDOM } = await import("jsdom");
  const tab = new JSDOM("", { url: "http://localhost/" }).window;
  try {
    login(1);
    deliverSkillTo("abc", delivery, tab as unknown as Window);
    expect(tab.sessionStorage.length).toBe(1);
    expect(readSkillDelivery("abc")).toBeNull();
    const key = tab.sessionStorage.key(0)!;
    sessionStorage.setItem(key, tab.sessionStorage.getItem(key)!);
    expect(readSkillDelivery("abc")?.delivery).toEqual(delivery);
    const now = Date.now();
    const spy = spyOn(Date, "now").mockReturnValue(now + 3600000);
    try {
      expect(readSkillDelivery("abc")).toBeNull();
    } finally {
      spy.mockRestore();
    }
    expect(() =>
      deliverSkillTo("abc", delivery, {
        get sessionStorage() {
          throw Error("禁用");
        },
      } as unknown as Window),
    ).toThrow();
  } finally {
    tab.close();
    dom.restore();
  }
});

test("广场只回传给发起选择的输入框并确认插入", async () => {
  const dom = await installDom();
  const tab = {
    opener: dom.win,
    sessionStorage: dom.win.sessionStorage,
    location: { href: "" },
    close: () => {},
  };
  const open = spyOn(dom.win, "open").mockReturnValue(tab as unknown as Window);
  const close = spyOn(dom.win, "close").mockImplementation(() => {});
  const seen: unknown[] = [];
  try {
    login(1);
    const cancel = openSkillsForEditor({ kind: "editor", label: "短剧助手" }, (d) => {
      seen.push(d);
      return true;
    });
    expect(tab.opener).toBeNull();
    expect(tab.location.href).toBe("/skills");
    expect(getSkillOrigin()).toEqual({ kind: "editor", label: "短剧助手" });
    await returnSkillToOrigin(delivery);
    expect(seen).toEqual([delivery]);
    expect(close).toHaveBeenCalledTimes(1);
    expect(getSkillOrigin()).toBeNull();
    cancel();
  } finally {
    close.mockRestore();
    open.mockRestore();
    dom.restore();
  }
});

test("新标签的建台授权仅可用一次，保存确认不能改投其他节点或覆盖下一次选择", async () => {
  const dom = await installDom();
  const target = "test-stage";
  const tab = { sessionStorage: dom.win.sessionStorage } as Window;
  const create = {
    directorNodeId: "reserved",
    createDirectorIfMissing: true,
    skills: [{ name: "sculta-3d", title: "场景白模" }],
  };
  try {
    login(118);
    deliverSkillTo(target, create, tab);
    const first = readSkillDelivery(target)!;
    expect(first.delivery).toEqual(create);
    expect(updateDirectorDelivery(first, "creating")).toBe(true);
    expect(readSkillDelivery(target)?.creationStarted).toBe(true);
    expect(updateDirectorDelivery(first, "creating")).toBe(false);
    expect(updateDirectorDelivery(first, { nodeId: "wrong" })).toBe(false);
    deliverSkillTo(target, create, tab);
    expect(updateDirectorDelivery(first, { nodeId: "reserved" })).toBe(false);
    const second = readSkillDelivery(target)!;
    expect(updateDirectorDelivery(second, { nodeId: "real" })).toBe(true);
    expect(readSkillDelivery(target)?.delivery).toEqual({
      directorNodeId: "real",
      skills: create.skills,
    });
    expect(updateDirectorDelivery(second, "creating")).toBe(false);
  } finally {
    const transfer = readSkillDelivery(target);
    if (transfer) acknowledgeSkillDelivery(transfer);
    dom.restore();
  }
});

test("独立方案可带到指定画布，拒绝空白、独立对话、后台、导演台及跨页回复", async () => {
  const dom = await installDom();
  const tab = {
    opener: dom.win,
    sessionStorage: dom.win.sessionStorage,
    location: { href: "" },
    close: () => {},
  };
  const open = spyOn(dom.win, "open").mockReturnValue(tab as unknown as Window);
  const plan = { skills: [], text: "第一镜用中景。\n第二镜向右跟拍。" };
  try {
    login(817);
    const firstId = deliverSkillTo("canvas-one", plan);
    expect(firstId).toBe(readSkillDelivery("canvas-one")?.id);
    expect(readSkillDelivery("canvas-one")?.delivery).toEqual(plan);
    expect(readSkillDelivery("personal")).toBeNull();
    for (const target of ["personal", "0", " ", ""])
      expect(() => deliverSkillTo(target, plan)).toThrow();
    for (const text of ["", " \n ", undefined])
      expect(() => deliverSkillTo("canvas-one", { skills: [], text })).toThrow();
    expect(() => deliverSkillTo("canvas-one", { ...plan, directorNodeId: "stage-A" })).toThrow();
    expect(() =>
      deliverSkillTo("canvas-one", {
        ...plan,
        directorNodeId: "stage-A",
        createDirectorIfMissing: true,
      }),
    ).toThrow();
    expect(readSkillDelivery("canvas-one")?.delivery).toEqual(plan);
    const cancel = openSkillsForEditor({ kind: "personal", label: "小镜" }, () => true);
    try {
      await expect(returnSkillToOrigin(plan)).rejects.toThrow("技能选择无效");
    } finally {
      cancel();
    }
    const accepted = readSkillDelivery("canvas-one");
    if (accepted) acknowledgeSkillDelivery(accepted);
    const secondId = deliverSkillTo("canvas-two", plan, tab as unknown as Window);
    expect(secondId).toBe(readSkillDelivery("canvas-two")?.id);
    expect(secondId).not.toBe(firstId);
    expect(readSkillDelivery("canvas-two")?.delivery).toEqual(plan);
  } finally {
    for (const target of ["canvas-one", "canvas-two"]) {
      const transfer = readSkillDelivery(target);
      if (transfer) acknowledgeSkillDelivery(transfer);
    }
    open.mockRestore();
    dom.restore();
  }
});
