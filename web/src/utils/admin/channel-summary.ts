/**
 * 渠道列表项的一段摘要：模型数 + Key 把数。
 *
 * Key 数量直接放列表里，省得逐个点开渠道详情看同样的「API Key」区块；
 * 老后端没有 key_count 字段时按 0 显示，不影响旧的部署。
 */
export function channelSummary(modelCount: number, keyCount?: number): string {
  return `${modelCount} 个模型 · ${keyCount ?? 0} 把 Key`;
}
