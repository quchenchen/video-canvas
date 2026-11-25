/**
 * 模型 channels[0].key_slots 的纯函数：这个模型在该渠道下用哪几把 Key 轮转。
 * 空白名单（字段缺失或空数组）表示不挑，用渠道全部启用的 Key；写回时排序去重，其余键顺序不动。
 */

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const firstChannel = (body: unknown): Record<string, unknown> | null => {
  if (!isRecord(body) || !Array.isArray(body.channels)) return null;
  return isRecord(body.channels[0]) ? body.channels[0] : null;
};

/** 读白名单槽位：只留正整数并按原顺序返回；缺失或非法都按空白名单处理 */
export function readModelKeySlots(body: unknown): number[] {
  const first = firstChannel(body);
  if (!first || !Array.isArray(first.key_slots)) return [];
  return first.key_slots.filter(
    (slot): slot is number => typeof slot === "number" && Number.isInteger(slot) && slot > 0,
  );
}

/**
 * 写白名单：传空数组删除字段（回到渠道全部 Key）；没有 channels 时原样返回，正文不是对象返回 null。
 * 槽位排序去重，避免保存时因为勾选顺序产生无意义的 revision。
 */
export function withModelKeySlots(body: unknown, slots: number[]): Record<string, unknown> | null {
  if (!isRecord(body)) return null;
  const channels = Array.isArray(body.channels) ? [...body.channels] : [];
  if (!isRecord(channels[0])) return body;
  const first = { ...channels[0] };
  const clean = [...new Set(slots.filter((s) => Number.isInteger(s) && s > 0))].sort(
    (a, b) => a - b,
  );
  if (clean.length === 0) delete first.key_slots;
  else first.key_slots = clean;
  channels[0] = first;
  if (!("channels" in body)) return body;
  return Object.fromEntries(
    Object.entries(body).map(([key, value]) => [key, key === "channels" ? channels : value]),
  );
}
