/** 只在本页保留输入正文。附件文件由上传托盘管理。 */
export type ChatDraft = {
  /** 含行内引用的正文 */
  text: string;
};

/** 一条草稿一个编辑器身份。输入时不更新整个画布，切会话才切换身份。 */
function createDraft(key: number) {
  let value: ChatDraft = { text: "" };
  return {
    key,
    read: () => value,
    save: (next: ChatDraft) => {
      value = next;
    },
  };
}

/** 页面级草稿簿。第一条消息创建会话时保留编辑器，删除会话即清除草稿。 */
export function createDraftBook() {
  const entries = new Map<string, ReturnType<typeof createDraft>>();
  let counter = 0;
  const key = (canvas: string, id: string | null) => JSON.stringify([canvas, id]);
  function get(canvas: string, id: string | null) {
    const k = key(canvas, id);
    let entry = entries.get(k);
    if (!entry) {
      entry = createDraft(++counter);
      entries.set(k, entry);
    }
    return entry;
  }
  return {
    get,
    created(canvas: string, id: string) {
      entries.set(key(canvas, id), get(canvas, null));
      entries.delete(key(canvas, null));
    },
    remove(canvas: string, id: string) {
      entries.delete(key(canvas, id));
    },
  };
}
