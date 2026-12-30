# 分镜叙事 · 图片模板

- 25宫格连贯分镜（`storyboard_25_grid`）
- 剧情推演四宫格（`story_pitch_four_grid`）
- 画面推演-3秒后（`image_projection_after_3s`）
- 画面推演-5秒前（`image_projection_before_5s`）

直接读取 [manifest.json](manifest.json) 中的 `templates` 数组，按 `id` 取用 `prompt`。本包仅含只读资源，可离线使用，无需宿主或 SDK。此目录未打包为可安装的 ZIP。

在本目录执行 `node --test story.test.mjs` 验证内容。

来源为连镜 [TEMPLATE_PRESETS](https://github.com/zaylora/video-canvas/blob/812bc82a26a06fb639db9a8981f948a80edb479a/web/src/constants/presets.ts#L720)，沿用仓库根目录的 MIT 许可。
