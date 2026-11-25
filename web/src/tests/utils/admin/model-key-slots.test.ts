import { describe, expect, test } from "bun:test";

import { readModelKeySlots, withModelKeySlots } from "@/utils/admin/model-key-slots";

const body = {
  key: "agnes-image",
  kind: "image",
  channels: [{ channel: "agnes", upstream_model: "agnes-image-2.5-flash" }],
};

describe("模型 key_slots 纯函数", () => {
  test("缺省与空数组都读成空白名单", () => {
    expect(readModelKeySlots(body)).toEqual([]);
    expect(readModelKeySlots({ channels: [{ key_slots: [] }] })).toEqual([]);
    expect(readModelKeySlots(null)).toEqual([]);
  });

  test("读槽位时过滤非法值，保持顺序", () => {
    expect(readModelKeySlots({ channels: [{ key_slots: [2, 1, 0, -3, 2.5, "x", 3] }] })).toEqual([
      2, 1, 3,
    ]);
  });

  test("写白名单：空数组删字段，回到渠道全部 Key", () => {
    const withSlots = withModelKeySlots(
      { ...body, channels: [{ ...body.channels[0], key_slots: [1, 3] }] },
      [],
    );
    expect(withSlots?.channels).toEqual([
      { channel: "agnes", upstream_model: "agnes-image-2.5-flash" },
    ]);
  });

  test("写白名单：排序去重，只留正整数，其余键顺序不变", () => {
    const next = withModelKeySlots(body, [3, 1, 3, -1, 0]);
    expect(next?.channels).toEqual([
      { channel: "agnes", upstream_model: "agnes-image-2.5-flash", key_slots: [1, 3] },
    ]);
    expect(next && Object.keys(next)).toEqual(Object.keys(body));
  });

  test("没有 channels 时不凭空新增；正文不是对象返回 null", () => {
    expect(withModelKeySlots({ key: "x" }, [1])).toEqual({ key: "x" });
    expect(withModelKeySlots(null, [1])).toBeNull();
  });
});
