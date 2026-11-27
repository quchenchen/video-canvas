# asset-sync：本地资产目录 → 个人资产库

第一期只做一件事：**把团队在外部梳理好的角色图、场景图、道具图，按目录结构灌进个人资产库，并且能反复执行不产生重复条目。**

不碰画布、不碰剧本、不触发生成。

## 为什么分两条通道

| 环节 | 通道 | 依据 |
|---|---|---|
| 上传、建文件夹、归类、改名 | HTTP API（本脚本） | 浏览器自动化**没有设置 file input 的能力**，`<input type=file>` 必然弹系统原生对话框，点不到 |
| 把素材库的图挂到角色卡 | 浏览器（人操作或 BrowserSkill） | 角色卡写主图要同时更新 `assetId/src/mediaType/outputs/activeOutputId`（`web/src/utils/characters/node-character.ts`），走 UI 才不会漏字段 |

所以「仓库」交给脚本，「上架」交给浏览器。别指望一条通道全包。

## 目录约定

一级子目录 = 素材库文件夹名，文件名去扩展名 = 库内名称。

```
assets/
  角色/
    林川·常服.png      → 文件夹「角色」/ 名称「林川·常服」
    林川·雨夜.png
  场景/
    升压站·夜.png      → 文件夹「场景」
  loose.png            → 根目录 / 名称「loose」
```

**文件名就是命名规范。** 想让库里显示成什么，就在本地把文件命名成什么 —— 这样就不用在项目里再维护一份名字映射表。

## 用法

```bash
# 只出计划，不写（默认）
node scripts/asset-sync/sync.mjs --dir ./assets

# 有漂移就退出码 1，可挂进流程做门禁
node scripts/asset-sync/sync.mjs --dir ./assets --check

# 执行
node scripts/asset-sync/sync.mjs --dir ./assets --apply

# 只处理某个文件夹
node scripts/asset-sync/sync.mjs --dir ./assets --only 角色
```

凭据与 CLI 共用 `~/.config/video-canvas/credentials.json`（先跑一次 `vc login`）。

## 对账规则

远端素材没有 sha256（`model/asset.go:42` 的 `AssetView` 只有 `byte_size`），所以同一份文件用 **原始文件名 + 字节数** 认：

| 情况 | 动作 |
|---|---|
| 远端没有这个「文件名 + 大小」 | 上传，加入库，放进对应文件夹 |
| 有，但文件夹不对 | 移动 |
| 有，但库内名称不是文件名的规范形式 | 改名 |
| 本地没有、库里有 | **只列出，不删** |

删除永远不做。库里多出来的东西可能是别处正在用的资产，脚本没有权限替人判断。

执行完再跑一次，应该显示「无需写入」—— 这是幂等的验收标准。

## 生产拦截

`ai.zuojias.com.cn` 是生产环境，`--apply` 会被直接拒绝（`assertWritableTarget`）。要写生产必须显式加 `--allow-production`。

按项目约定：**先在 2.88 验证，再上生产。**

## 已知限制

1. **大文件走内存**：单个文件超过 64MB 直接报错。视频素材应该用直传（`POST /assets/upload-intents`），本脚本没实现。
2. **同名同大小会被当成同一份**：不同内容的两个文件只要文件名和字节数都一样，就认不出来。命名时避免这种巧合。
3. **文件夹上限 100**（服务端限制），脚本会在计划里提示。
4. **不传画布**：角色卡挂图仍需在网页里做。

## 二期接口

第一期跑顺之后，这些才值得做：

- `vc asset upload` 已随 CLI 0.6.4 提供，脚本里的上传可以退役换成它；
- 给 CLI 补 `vc asset folder` / `vc asset move` / `vc asset rename`，脚本整体可以删；
- 片段与剧本的同步（`scripts/showpack-sync/` 覆盖的那部分）等自动化工作流成熟后再进。
