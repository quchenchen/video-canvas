/** 对话只携带舞台标识。小镜用服务端工具读取实际内容，不随消息传素材和场景 JSON。 */
const PREFIX = "【当前 3D 导演台】nodeId=";
const RULE = "请先读取舞台，只修改当前导演台，保留无关对象、轨道和快照，不新建导演台或生成媒体。";
type Target = { nodeId: string; cameraId?: string; selectedId?: string | null };

export function directorMessage({ nodeId, cameraId, selectedId }: Target, text: string) {
  const fields = [PREFIX + JSON.stringify(nodeId)];
  if (cameraId) fields.push("activeCameraId=" + JSON.stringify(cameraId));
  if (selectedId) fields.push("selectedId=" + JSON.stringify(selectedId));
  const body = readDirectorMessage(text)?.text ?? text;
  return [fields.join(" "), RULE, body.trim()].join("\n");
}

/** 仅拆解由导演台构造的消息。用户原话中的普通标记原样显示。 */
export function readDirectorMessage(message: string) {
  if (!message.startsWith(PREFIX)) return null;
  const end = message.indexOf("\n");
  if (end < 0 || !message.startsWith(RULE + "\n", end + 1)) return null;
  const target = message
    .slice(PREFIX.length, end)
    .match(
      /^("(?:[^"\\]|\\.)*")(?: activeCameraId="(?:[^"\\]|\\.)*")?(?: selectedId="(?:[^"\\]|\\.)*")?$/,
    );
  if (!target) return null;
  try {
    const nodeId: unknown = JSON.parse(target[1]);
    return typeof nodeId === "string" && nodeId
      ? { nodeId, text: message.slice(end + RULE.length + 2) }
      : null;
  } catch {
    return null;
  }
}
