#!/usr/bin/env bash
# 把参照仓库 ai-pose-gallery-zh 的三库图片同步到宿主机，供 web 容器的 /gallery/ 直出。
#
# 用法：scripts/sync-gallery-assets.sh [源仓库路径] [目标目录]
#   默认源：../ai-pose-gallery-zh      默认目标：./gallery（compose 的 GALLERY_ASSETS_DIR 默认值）
#
# 同步什么：
#   thumbs/  79 MB / 6,011 张 —— 浏览台网格用，必需
#   img/     1.1 GB          —— 选中的图转成生成参考图时用，可选
# 只同步 thumbs 也能用：materialize 拿不到原图会退回缩略图（画质差一些）。
#
# 幂等：rsync 增量同步，重复跑只传变化的部分。
set -euo pipefail

SRC="${1:-../ai-pose-gallery-zh}"
DST="${2:-./gallery}"

if [ ! -d "$SRC/thumbs" ]; then
  echo "源目录没有 thumbs/：$SRC" >&2
  echo "用法：$0 [ai-pose-gallery-zh 路径] [目标目录]" >&2
  exit 1
fi

mkdir -p "$DST"
echo "同步缩略图 → $DST/thumbs"
rsync -a --info=progress2 "$SRC/thumbs/" "$DST/thumbs/"

if [ -d "$SRC/img" ]; then
  echo
  echo "同步原图 → $DST/img（1.1 GB，可中断后重跑）"
  rsync -a --info=progress2 "$SRC/img/" "$DST/img/"
fi

echo
echo "完成。宿主机目录：$(cd "$DST" && pwd)"
echo "compose 里 web 容器把它挂在 /usr/share/nginx/html/gallery，"
echo "后端通过 GALLERY_CDN_BASE（默认 http://web/gallery/）取图。"
