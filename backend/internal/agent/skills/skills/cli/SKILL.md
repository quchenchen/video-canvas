---
name: cli
title: CLI 命令行驱动
description: 为终端用户提供连镜 CLI 的命令示例，核对登录、模型与画布权限，区分临时生成、节点回填、协作拼接和任务查询。
tags: [CLI, 命令行, vc, 终端, 自动化, 生成, 画布, 画布提效, 工作流]
---

# 连镜 CLI 技能（`vc` / `video-canvas-cli`）

只有用户明确要求命令行帮助、选择本技能或在终端使用时才提供这些步骤。独立对话中的普通搭建请求优先通过回复下方的站内入口继续，不要求用户安装 CLI。

小镜可以解释参数和结果，不能代替用户运行终端命令。以下命令由用户或获授权的终端助手在安装了 CLI 的环境中执行。浏览器登录授权、终端确认与积分审批都由用户决定。

## 0. 安装与就绪检查

- 命令名：安装包提供 `video-canvas-cli` 和别名 `vc`；下文统一写 `vc`。
- 先检查是否已安装：`command -v vc || command -v video-canvas-cli`。
- 未安装时按站点指引安装。用 `vc login --base <站点>` 发起设备授权，让用户自行核对浏览器与终端的用户码。不要索取密码或令牌。
- 按需检查版本、登录、环境和访问范围。

```bash
vc whoami          # 查看当前身份；未登录会提示先登录
vc status          # CLI 版本、接口地址、登录态、账号与积分的只读汇总（不含站点健康与节点）
vc doctor          # 逐项自检 CLI、凭据、接口地址、站点健康、账号与 ffmpeg/ffprobe
vc skill check [画布编号] [--model <模型key>]   # 只读检测本机依赖、画布权限/模式与模型能力，缺失时给出降级提示
vc canvas status <画布编号>             # 只查画布权限与版本，不返回节点
vc version         # CLI 版本（与站点版本独立）
```

- 自动化命令可用 `--json` 解析 `ok`、`data` 或 `error`。`canvas watch --jsonl` 持续输出事件。需要终端确认的操作不接受 `--json` 或非交互输入。不要模拟终端代用户确认。
- 退出码：`0` 成功、`1` 业务或网络错误、`2` 用法错误、`3` 等待超时（`--wait` / `task wait`）、`4` 新建项目或节点级修改被取消。
- `--base URL` 或 `VC_API_BASE` 指向其他站点时需重新登录；非 https 远程地址会警告，令牌明文传输。

## 1. 查模型与余额（先做）

生成前先查当前可用模型、参数和参考素材能力，不要硬编码模型 key：

```bash
vc model list --kind image
vc model list --kind video
vc model list --kind audio
vc model show <模型key>        # 看参数、可选值、参考素材开关与各生成方式有效参考类型
vc credits                     # 余额 / 冻结 / 可用积分
```

## 2. 临时生成与节点回填

省略 `--canvas` 和 `--node` 时创建临时任务，不回填画布。要将产物写回已有节点，两个参数必须一起提供。协作生成还需有生成权限，并指定用户同意的 `--max-credits N`。直接提交可能冻结积分，先核对预算，不要等小镜的审批卡。

```bash
# 临时任务
vc generate image --model <模型key> --prompt "雨夜赛博长安小巷，35mm 电影感" --wait

# 写回指定节点。下例用于个人画布
vc generate image --model <模型key> --canvas <画布编号> --node <图片节点id> --prompt "雨夜街巷" --wait

# 以下均为临时任务。视频模型须支持相应模式及参考素材数量
vc generate video --model <模型key> --prompt "镜头缓推，主角转向镜头" --first-frame <素材ID> --wait
vc generate video --model <模型key> --prompt "一镜到底转场" --first-frame <素材ID> --last-frame <素材ID> --wait

# 多参全能参考，先确认模型支持 omni 和两张参考图
vc generate video --model <模型key> --param op=omni --prompt "角色走进集市" --ref-image <素材ID> --ref-image <素材ID2> --wait

# 音频：配音、配乐或音效（以模型参数为准）
vc generate audio --model <模型key> --prompt "你以为这就是结局？" --wait

# 文本
vc generate text --model <模型key> --prompt "写一段竖屏短剧开场" --wait
```

- 首尾帧不使用故事版。按起点、动作、终点设计提示词。多参全能参考可以按需添加故事版作为构图参考。`--last-frame` 必须与 `--first-frame` 配套，两者不能混用 `--ref-image`、`--ref-video` 或 `--ref-audio`。
- 选择 `--wait` 等待，或用 `vc task get <id>` / `vc task wait <id>` 查询生成任务。传入 `--canvas <画布> --epoch E` 时查询的是协作成片任务。
- 模型参数用 `--param 名=值` 传入，参数名和取值先看 `vc model show <模型key>`。
- 幂等：结果不确定时带同一个 `--idempotency-key` 重试，不会重复扣费。
- 先用 `vc asset upload <文件>` 上传并取得素材 ID。用 `vc asset download <素材ID> -o <新文件>` 下载，画布素材需附 `--canvas <画布编号>`。

## 3. 画布读写与节点级编辑

```bash
vc canvas list --scope all             # 个人和共享画布，默认只列个人画布
vc canvas get <画布编号> --json         # 查看节点与连线
vc canvas graph <画布编号> -o graph.json  # 编辑用，记下输出中的 revision
vc canvas export <画布编号> -o backup.json # 备份文档只给 canvas import 用
vc canvas create --title "短剧第一集"      # 需终端确认；--payload 只收 canvas graph 形态
vc canvas status <画布编号>                # 协作权限、代数和版本（不含节点）
vc canvas node list <画布编号>             # 查实际节点（或 canvas graph、node get）
vc canvas save <画布编号> --payload graph.json --revision N   # 仅个人画布，N 取自原图版本

# node add/set/rm 在终端核对并确认。edge add/rm 只支持协作画布，要求当前代数和版本
vc canvas node add <画布编号> --kind script --label 剧本 --text "..."
vc canvas node add <画布编号> --kind image --prompt "..." --model <模型key> --at 440,80
vc canvas node set <画布编号> <节点id> --prompt "..." --model <模型key>
vc canvas node rm <画布编号> <节点id>
vc canvas edge add <画布编号> <连线ID> <来源节点> <目标节点> --epoch E --revision N   # 仅协作画布
vc canvas edge rm <画布编号> <连线ID> --epoch E --revision N                        # 仅协作画布，需终端确认
```

- `canvas node add` 可建文本、图片、视频和音频节点。需要角色卡或分镜表时用 `vc canvas workflow build <画布> --input <文件|-> --dry-run` 预览，核对后去掉 `--dry-run` 在终端确认提交。每批节点、连线与分组合计不超过 30 项。
- 例如，将下方内容保存为 JSON 文件即可预览角色卡、镜头和引用连线。提示词中若需 `@[素材名](节点id)`，请在创建成功后使用实际节点 id 更新。

```json
{"nodes":[{"key":"actor","kind":"character","character":{"name":"阿宁"}},{"key":"shot","kind":"image","prompt":"阿宁推开木门"}],"edges":[{"source":"actor","target":"shot"}],"groups":[{"key":"cast","label":"角色","members":["actor"]}]}
```

- 活跃协作画布可用 `vc canvas storyboard split <画布> <节点> --script-file <文件> --mode append --max-credits N` 拆镜。用 `vc canvas storyboard status <画布> <任务>` 查进度。角色主图或音色用 `vc canvas character generate`，参数和额度以本机帮助为准。
- 导演台请在网页画布中添加，或从技能广场的「3D 导演台布景」选择画布。`vc canvas director scene get|apply` 和 `vc canvas director get|set` 仅操作协作画布的旧版 `data.scene`，不支持新版 `data.stage3d`。新版请进入 3D 导演台或使用其中的小镜。
- `vc canvas media inspect <画布> <节点>` 或 `vc canvas media inspect --asset <素材ID> [--canvas <画布>]` 使用本机 `ffprobe` 检查尺寸、时长、帧率、编码和音轨。`playable` 是依据媒体流作出的初判，仍需实际播放核验。

### 画布布局与分组（当前能力）

- 先用 `vc canvas status <画布>` 查权限与版本，再用 `vc canvas node list <画布>` 或 `vc canvas graph <画布>` 核对节点和分组。普通详情读取可能触发旧短剧画布同步。短剧项目维护的画布不接受 CLI 节点编辑。
- 可按剧本与分镜表、角色卡与必要的场景参考、关键帧、视频、音频从左到右分列。建议列间距 120、行间距 80。用 `node add --at x,y` 或工作流里的 `position` 指定位置。省略时，新增节点落在已有内容右侧，工作流按连线依赖分列。
- 只在有明确用途时建组，例如同一角色或 A/B 对照。工作流可用 `groups` 定义分组。单独调整用 `vc canvas group add|set|rm <画布> <分组ID>`。删除组框会保留成员并要求终端确认。
- 终端不调用画布工具 `canvas_arrange`。用 `vc canvas node arrange <画布> <节点...> --mode row|column|grid|auto` 排列成员，`auto` 按依赖分列，不移动组框或自动建组。挪组或移节点用 `vc canvas node move <画布> <节点> --at x,y [--group <分组ID|none>]`。
- `vc canvas node duplicate <画布> <节点> [--at x,y]` 复制文本、图片、视频或音频节点的配置、有效备案勾选、手选参考与入边，排除任务和产物。
- `vc canvas node refs <画布> <节点>` 查看连线和手选参考。`--input 文件` 会替换全部手选参考，例如 `{"images":[{"assetId":"123"}]}` 仅保留这张手选图片。写入前核对素材归属和类型。
- 上述分组、移动、排列、复制和参考写入操作在个人画布需要终端确认，协作画布需编辑权限与 `--epoch E --revision R`。仅查看成员不能写入。遇到版本冲突先重新读取并核对差异。

## 4. 成片合成、任务与 Agent

```bash
# 仅供声明 compose 能力的协作画布使用。按顺序拼接 1–24 段视频
vc canvas compose <画布编号> --nodes <视频节点1,视频节点2> --epoch E --revision N --op-id <操作ID> --wait
vc canvas compose-status <画布编号> --job <任务ID> --epoch E
vc canvas compose-cancel <画布编号> --job <任务ID> --epoch E

vc task get <任务ID>
vc task wait <任务ID> --timeout 600 --interval 3
vc task cancel <任务ID>

# 把任务交给画布小镜，展示审批内容并由用户决定
vc agent run <画布编号> --message "请核对 S03 的参考图，列出重做为 10 秒视频的方案，暂不生成" --watch
vc agent sessions <画布编号>
vc agent events <会话编号>
vc agent approve <审批编号> --session <会话编号> [--items 0,1] [--reject] [--answer 文本]
```

- `node add` 和 `workflow build` 都不新建 `compose` 节点。个人画布或未开放协作拼接的画布，直接在剪辑台按时间线编排导出。
- `canvas compose` 只做顺序拼接。配乐、音效与字幕在剪辑台处理，超出其能力时再使用外部剪辑软件。
- 先用 `vc agent events` 核对审批条目。获得用户明确选择后才提交决定。`--items` 只批指定条目，省略可能整批批准，拒绝用 `--reject`。
- 短剧项目可用 `vc drama list`、`vc drama get <短剧编号>`、`vc drama jobs <短剧编号>` 查询。取消指定任务用 `vc drama job-cancel <短剧编号> --job <任务ID>`。

## 5. 技能安装到终端助手

```bash
vc skill path                       # 打印 CLI 随包技能目录
vc skill install                    # 装进本机 Claude Code（已装 Codex 的也一并装）
vc skill install --to <技能目录>    # 指定安装目录
vc skill check [画布编号] [--model <模型key>]   # 只读能力检测：本机 ffmpeg/ffprobe、登录与画布权限/模式、指定模型能力；有缺失项时输出降级提示
```

## 6. Agent 纪律

- 先 `vc whoami` 确认登录态；未登录时引导 `vc login`，不要在聊天里索要或填写密钥。
- 生成前先 `vc model list` / `vc model show` 查可用模型与参数能力；参数不确定时不要猜。
- 批量或长任务前先向用户报告模型与预计积分，并确认范围；使用 `--json` 解析结果，失败时读错误码与提示定位原因。
- 任务未结束时用 `vc task get` / `vc task wait` 对账，不要重复提交；结果不确定时带同一个 `--idempotency-key` 重试。
- 写画布时先 `vc canvas graph` 拿当前 revision，再修改；遇到 revision 冲突重新读取后重试。
- 操作结束告知用户画布编号 / 节点 id、产物状态以及仍需在网页或外部剪辑完成的事项。
