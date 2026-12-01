# 上游 PR 拆分计划

> 基线：`upstream/master` = `1722e6fb`（迁移到 **0078**，含协作画布、成片合成）。
> 本地 `feature/drama-i18n` 领先 105 个提交、落后 38 个。
> 结论先放前面：**做 3 条线、7 个 PR**（看门狗 / 画风分类 / 中英双语四拆 + 零散修复）；硬前置是迁移编号重排（本地 0068–0071 与上游 0068–0071 撞车）。
> **MCP（PR #106）与成片合成（PR #103）按用户 2026-12-01 的决定放弃上游跟进**：不催、不 rebase、不重复提交，本地实现只留在这条分支上。

## 一、上游到底缺什么（实测，不是推断）

| 能力 | 上游状态 | 本地 | 证据 |
|---|---|---|---|
| 短剧成片语言 / 逐句外语 | **没有** | 有 | 上游 `model/drama.go` 无 `language`；`drama/` 下无 `language.go`、无 `prompts/body/` |
| 提示词正文分语言 + 后台维护 | **没有** | 有 | 上游 `prompts/body/` 目录不存在 |
| 画风分类（live/3d/2d/art） | **没有** | 有 | 上游 `styles.json` 19 条，`category` 字段 0 条 |
| 画风 / 题材数量 | 19 / 12 | 61 / 28 | 双份 `styles.json` 集合差：+42 画风、+16 题材 |
| llm 正文停滞 / 首事件看门狗 | **没有** | 有 | 上游 `llmgateway/gateway.go` 无 `watchdog`/`stall` |
| MCP 接入 | **没有**，且**放弃跟进** | 有 | 上游无 `handler/mcp`、无 mcp 迁移；PR #106 零 review，用户已决定不再提交 |
| 短剧预设后台、CLI、成片合成、分镜代码 | 已有 | 与上游同 | 上游 0045–0078 与 `admin/drama-presets` 页面均存在 |

## 二、明确不上游（不要混进 patch）

- `a7370e09` ScriptNow 品牌、`2319373a` 合并提交
- 部署与 CI 全线：`3f113a3f`、`ff22a197`、`5d060c2e`、`d79e383b`、`f76e6cc1`、`4ea29cc5`、`5e20fc40`、`ce8c9054`、`787c3c5a`、`d75805e3`/`d4831d74`/`6e1d822f`、`d1a690c9`、`542cf5d9`、`ae97da6b`、`bf37f52a`、`148b6c45`、`40f1df5a`、`27c82ff8`、`9494c7a3`、`.gitea/*`、`deploy-prod.yml`
- 渠道多 Key 轮转系列（`3a9c3ee2`、`df3be6e0`、`f161b9df`、`65a2cb37`、`be8e6d42`、`b2ac6a0e`）——净效果是「回到上游单 Key」，整体跳过
- `55f45df5` 模型单价上限（本地运营值）、`b82e6525` 人物捏合下线、`59f00c51`/`b92afbcd` 与 `docs/ops/infra-topology.md`（本机拓扑）
- **MCP 全套**（`8fd65405`、`7448c881`、`dd6f19bd`、`ce5d9ec2`、`ee25710a`、`639bf12f`、`19b2d3f4`、`86d2052e`、`93b40550`、`dc3b875b`、`018f96b5`，及迁移 0047–0050）——PR #106 已挂两周零 review，**放弃**，不重复提交
- **成片合成 / 素材打包**（`2ca6d479`、`df24c1fa`、`40818716`、`2f650204`、`e180844a`，PR #103）——同上，**放弃**

## 三、PR 序列

顺序即依赖顺序。每个 PR 都从当时最新的 `upstream/master` 切分支，用 `git diff <base> HEAD -- <paths> > patch` + `git apply --3way` 只搬该主题的文件，**不整目录搬**。

### PR ①：llm 网关看门狗（正文停滞 + 首事件 + 结束帧宽限）

- 提交：`293d1945`、`1c9accfc`
- 文件：`internal/llmgateway/{gateway,stream,types,gemini_response}.go`、`llmlog/`、`provider/modelcfg/{types,validate}.go`、`provider/snapshot.go`、`handler/agent/common.go`、`service/agent/billing.go`、`tests/llmgateway/watchdog_test.go`
- 迁移：无
- 依赖：无
- **写进 PR 描述的关键一句**：agent 服务自己不直连模型（`agent/src/model-provider.ts` 无超时实现，走 Go 平台 API），所以这套超时对 agent 与短剧两条链路同时生效——不是只修短剧。
- 风险：`gateway.go` 是本主题最大的冲突面（+229 行），上游协作画布也在改网关，`--3way` 大概率手工合。

### PR ②：画风 / 题材扩充与分类

- 内容：`59587451` 的非双语部分（42 画风 + 16 题材 + `category` 列）、`d25c7a65`（42 张配图 + 回填迁移）
- **不要再搬** `746cb07e`、`aae4044c`、`0cef40ac`：`feat/drama-styles-upstream` 那条 **PR #129 已于 2026-11-27 合入**，上游 `0055_drama_presets_expand_styles.sql` 里的 7 条（`cinematic_cg_anime`、`wuxia_film`、`ink_wash`…）就是它。
- 迁移：新增「加 category 列 + 42/16 条 INSERT」+「回填 preview_url」
- 依赖：无
- 两个必须一起的决定：① `styles.json` 与迁移种子要逐条对齐（`TestSeedMatchesBuiltin` 会拦）；② 42 张 webp 共 2.5MB，要维护者点头，否则改成只留占位、图走后续 PR。

### PR ③：短剧中英双语（建议内部再拆 4 个）

这一条是用户说的「开拍设置增加英文 + 提示词重构与迁移 + 工作流重构」，混在一个 PR 里没法评审，按层拆：

| 子 PR | 提交 | 迁移（重排后） | 说明 |
|---|---|---|---|
| ③a 语言三角色与检测 | `85b8c0a4` 的语言部分、`34a6c3eb` | 0079 | `drama_projects/episodes/script_elements.language`、`DetectLanguage`、`DecodeOutputLang`、预检编码（BOM/UTF-16） |
| ③b 英文剧本方言与逐句外语 | `85b8c0a4` 的 `script/english.go`、`parse.go` 拆分 | 无（复用 0079 的列） | `# Episode` / `INT.` / `**NAME** (in Chinese, low)` 方言、`splitTags` 返回 `(ext, lang, paren)` |
| ③c 提示词正文分离 + 后台双语 | `fefb72e5`、`277a81fa` | 0080 | `prompts/body/*.zh|en.md`、`drama_prompt_presets.language`、分组主键改动 |
| ③d 前端与工作流 | `5b3073c8`、`4ec1ac42`、`a6fecc62`、`e3fbf61c`、`d13eab1f`、`a0235d21`、`8f77ee2f` | 0081（预览图回填，若 PR② 未合） | 开拍语言胶囊、选择器分组、集/场标题、建剧请求体 `language`、写画布前按语言校验 |

③d 里 `e3fbf61c`（`toCreateDramaBody` 补 `language`）**绝不能单独漏掉**：漏了就是「选英文 → 后端按中文建剧 → 提示词语言不符」，线上复现过两次。

### PR ④：零散修复（按价值排队，可单独提）

| 提交 | 内容 | 价值 |
|---|---|---|
| `09e007d0` | 任务终态由服务端写回节点 | 高：刷新后状态不回退 |
| `f7bde0ac` | 素材真正删除 | 高：用户能感知 |
| `800acfca` | 旧画布资产名引用兼容 | 中：老项目不炸 |
| `732e8226` / `7377411f` / `c64db353` / `b1a5303d` / `fb1e2cb7` | 分镜提示词优化、时长内容驱动、归段、时间轴连排、台词不替换 | 中高：成片质量 |
| `46157c78` | 分镜重文件测试换 jsdom | 低但维护者会喜欢 |

## 四、容易漏的硬点（照这个核对）

1. **迁移编号必须重排**：本地 `0068`–`0071` 与上游 `0068`–`0071`（协作画布系列）撞号，直接搬会让 `schema_migrations` 主键冲突、`tests/migration/schema_test.go` 报序号不连续。起点是 **0079**，且要保证每个 PR 合入时连续。
2. **`drama_presets` 表结构以上游为准**：上游 `0050_drama_preset_preview` 多了 `preview_key` / `preview_storage_id`，本地的 i18n 迁移是在老结构上写的，`INSERT` 列数与 `UPDATE ... FROM (VALUES)` 都要按上游重核。
3. **`0070` 改的是 `drama_prompt_preset_groups` 主键**：回滚必须连库恢复，PR 描述里要写给运维看的一句话，否则维护者回滚会踩。
4. **守护测试必须随 PR**：`TestChineseRenderUnchanged`（中文渲染逐字不变）、`TestEnglishPromptKeepsProtocol`（协议段唯一）、`TestSeedMatchesBuiltin`（种子与内置一致）、`TestAssetTextLimit*`（500/3000 口径）。没有这些，维护者没法验证「不影响中文」。
5. **前端与后端同 PR**：`language` 字段横跨 `web/src/api/drama/index.ts` 与 `model.CreateDramaReq`，拆开必炸。
6. **按 pathspec 搬，不按目录搬**：`backend/internal/service`、`web/src/pages` 里混着品牌与本地定制，整目录 `--3way` 会把 ScriptNow 字样带上去。（已核查：`backend/internal/drama/` 内没有品牌字符串，这部分可以整目录。）
7. **上游 38 个新提交的冲突面**：协作画布改了 `drama_canvas.go`、`service/*`、`ws/*`，③a 的 `ValidateLang` 与 ③d 的 `ApplyBreakdown` 都要在这个新基底上重打；rebase 后必须重跑 `internal/tests/{drama,service,handler,migration}`。
8. **CHANGELOG 不改**：按 `CONTRIBUTING.md`，发版时才整理；PR 描述写「用户能感受到的变化」+ 四段式正文。
9. **已知缺口要主动写进 PR 描述**：`adapt_h3.md` / `adapt_generic.md` 仍是中文（片场转写只重排、不规定口径）；格式段英文模板不含 `## Prompt body` 之外的协议翻译（前置说明保持中文一份，这是项目既有契约）。

## 五、建议的第一步

先做 **PR ①（看门狗）**：无迁移、无前端、与短剧解耦，最容易先合，也能立刻验证「上游是否接受这个方向」。

第二步做 **PR ②**：它给 ③ 铺路（画风 61 条与 category 是双语的显示基础），且迁移少。

③ 的三次返工（67015 / 67008 两次）都出在「语言口径分叉」，进 PR 前建议在 rebase 后的上游基座上把 `internal/tests/drama` 全量跑一遍再提。

搬 patch 时的排除清单固定为：MCP、成片合成、品牌、部署 / CI、渠道多 Key、模型单价上限、人物捏合。
