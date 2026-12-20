import { expect, spyOn, test } from "bun:test";
import { installDom } from "@/tests/helpers/dom";
import { authorizeCanvasPlan, cancelCanvasPlan, claimCanvasPlan } from "@/store/canvas-plan";
import { acknowledgeSkillDelivery, deliverSkillTo, readSkillDelivery } from "@/store/skill-mount";
import { setToken } from "@/utils/storage/token";

test("只有本次导航到目标画布能接续一次。操作过期、取消、换账号和普通预填永远不会自动发送", async () => {
  const dom = await installDom();
  const login = (user_id: number) => setToken("x." + btoa(JSON.stringify({ user_id })) + ".x", 0);
  const plan = { skills: [], text: "小镜方案" };
  const now = Date.now();
  const time = spyOn(Date, "now").mockReturnValue(now);
  try {
    login(11);
    const target = "board";
    const issue = () => authorizeCanvasPlan(target, plan).canvasPlan;
    const claim = (ticket: string) => claimCanvasPlan(target, ticket, ticket);
    expect(claim(deliverSkillTo(target, plan))).toBe(false);
    const valid = issue();
    expect(claim(valid)).toBe(true);
    expect(claim(valid)).toBe(false);
    const manual = issue();
    expect(claimCanvasPlan(target, manual, undefined)).toBe(false);
    expect(claim(manual)).toBe(false);
    const wrong = issue();
    expect(claimCanvasPlan("other", wrong, wrong)).toBe(false);
    const owner = issue();
    login(12);
    expect(claim(owner)).toBe(false);
    login(11);
    const previous = issue();
    const current = issue();
    expect(claim(previous)).toBe(false);
    cancelCanvasPlan(previous);
    expect(claim(current)).toBe(true);
    const failed = issue();
    cancelCanvasPlan(failed);
    expect(claim(failed)).toBe(false);
    const expired = issue();
    time.mockReturnValue(now + 61_000);
    expect(claim(expired)).toBe(false);
    expect(readSkillDelivery(target)?.delivery).toEqual(plan);
    expect(() => authorizeCanvasPlan("personal", plan)).toThrow();
    expect(() => authorizeCanvasPlan(target, { ...plan, text: "字".repeat(20_001) })).toThrow(
      "超过",
    );
    expect(() => authorizeCanvasPlan(target, { ...plan, directorNodeId: "stage" })).toThrow();
    expect(readSkillDelivery(target)?.id).toBe(expired);
  } finally {
    const transfer = readSkillDelivery("board");
    if (transfer) acknowledgeSkillDelivery(transfer);
    time.mockRestore();
    dom.restore();
  }
});
