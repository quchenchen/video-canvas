#!/usr/bin/env bash
# 服务器本地构建并上线：镜像只存在于本机，不推任何镜像仓库。
#
#   scripts/deploy-local.sh                         # 构建当前检出并上线
#   scripts/deploy-local.sh --branch local/0.7.2    # 先切到指定分支
#   scripts/deploy-local.sh --no-backup             # 跳过数据库备份（不推荐）
#
# 流程：更新源码 → 打 tag（日期+短哈希）→ 构建 backend/web/agent → 备份数据库
#      → 改 .env 的 IMAGE_TAG → compose 重建 → 等健康 → 失败自动退回上一版
#
# 约定：部署目录里必须有 .env 与 docker-compose.override.yml（override 把镜像指向本地构建，
#      并把 web 绑到 127.0.0.1 交给宿主 nginx）。
set -euo pipefail

SRC="${VC_SRC:-/zjdata/dk_project/dk_app/video-canvas-src}"
DIR="${VC_DIR:-/zjdata/dk_project/dk_app/video-canvas}"
BRANCH="local/0.7.2"
BACKUP=true
KEEP_TAGS=3
TIMEOUT=420
# 构建时的包源：国内服务器默认走镜像，官方源经常拉不动（proxy.golang.org 直接超时）
GOPROXY="${VC_GOPROXY:-https://goproxy.cn,direct}"
NPM_REGISTRY="${VC_NPM_REGISTRY:-https://registry.npmmirror.com}"
APK_MIRROR="${VC_APK_MIRROR:-mirrors.aliyun.com}"
# web 安装参数：--ignore-scripts 绕开可选依赖 canvas 的 GitHub 预编译包下载（国内下不到）
BUN_FLAGS="${VC_BUN_FLAGS---ignore-scripts}"

while [ $# -gt 0 ]; do
  case "$1" in
    --branch) BRANCH="${2:?--branch 需要参数}"; shift 2 ;;
    --dir)    DIR="${2:?--dir 需要参数}"; shift 2 ;;
    --src)    SRC="${2:?--src 需要参数}"; shift 2 ;;
    --no-backup) BACKUP=false; shift ;;
    --keep-tags) KEEP_TAGS="${2:?--keep-tags 需要参数}"; shift 2 ;;
    --timeout) TIMEOUT="${2:?--timeout 需要参数}"; shift 2 ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "[错误] 不支持的参数：$1" >&2; exit 2 ;;
  esac
done

say() { echo "==> $*"; }
fail() { echo "[错误] $*" >&2; exit 1; }

[ -f "$DIR/.env" ] || fail "部署目录缺 .env：$DIR"
[ -f "$DIR/docker-compose.yml" ] || fail "部署目录缺 docker-compose.yml：$DIR"
[ -d "$SRC/.git" ] || fail "源码目录不是 git 仓库：$SRC"
command -v docker >/dev/null || fail "未找到 docker"

# .env 里没有这个键时返回空串而不是非零（set -e 会因此静默退出）
env_value() { grep -E "^$1=" "$DIR/.env" | head -1 | cut -d= -f2- || true; }

# ---------- 1. 更新源码 ----------
say "更新源码 $SRC（$BRANCH）"
git -C "$SRC" fetch --all --prune --quiet
git -C "$SRC" checkout --quiet "$BRANCH"
git -C "$SRC" reset --hard --quiet "origin/${BRANCH}"
COMMIT="$(git -C "$SRC" rev-parse --short HEAD)"
VERSION="$(tr -d '[:space:]' < "$SRC/VERSION")"
NEW_TAG="${VERSION}-$(date +%Y%m%d%H%M)-${COMMIT}"
OLD_TAG="$(env_value IMAGE_TAG)"; OLD_TAG="${OLD_TAG:-latest}"
say "提交 $COMMIT，新 tag $NEW_TAG（当前 $OLD_TAG）"

# ---------- 2. 构建 ----------
build() {
  local tag="$1"
  local mirrors=(--build-arg "GOPROXY=$GOPROXY" --build-arg "NPM_REGISTRY=$NPM_REGISTRY" --build-arg "APK_MIRROR=$APK_MIRROR" --build-arg "BUN_INSTALL_FLAGS=$BUN_FLAGS")
  ( cd "$SRC"
    say "构建 backend:$tag（GOPROXY=$GOPROXY apk=$APK_MIRROR）"
    # backend 的 Dockerfile 读 backend/ 下的 go.mod，上下文是仓库根
    docker build -f backend/Dockerfile -t "video-canvas-backend:$tag" \
      --build-arg VERSION="$VERSION" --build-arg COMMIT="$COMMIT" \
      --build-arg BUILDTIME="$(date -u +%FT%TZ)" "${mirrors[@]}" . >/dev/null || return 1
    say "构建 web:$tag（registry=$NPM_REGISTRY）"
    # web / agent 的 Dockerfile 从上下文根读 package.json，上下文各自是子目录
    docker build -f web/Dockerfile -t "video-canvas-web:$tag" "${mirrors[@]}" web >/dev/null || return 1
    say "构建 agent:$tag（registry=$NPM_REGISTRY）"
    docker build -f agent/Dockerfile -t "video-canvas-agent:$tag" "${mirrors[@]}" agent >/dev/null || return 1
  )
}
build "$NEW_TAG" || fail "镜像构建失败，线上仍是 $OLD_TAG，未做任何切换"

# ---------- 3. 备份数据库 ----------
if $BACKUP; then
  PG_USER="$(env_value POSTGRES_USER)"; PG_USER="${PG_USER:-postgres}"
  PG_DB="$(env_value POSTGRES_DB)"; PG_DB="${PG_DB:-video_canvas}"
  STAMP="$(date +%Y%m%d_%H%M%S)"
  mkdir -p "$DIR/backups"
  say "备份数据库到 backups/pre-$VERSION-$STAMP.dump"
  ( cd "$DIR" && docker compose exec -T postgres pg_dump -U "$PG_USER" -d "$PG_DB" --no-owner ) \
    > "$DIR/backups/pre-$VERSION-$STAMP.dump" \
    || fail "数据库备份失败，已中止（线上未改动）"
fi

# ---------- 4. 切 tag 并重建 ----------
set_tag() {
  if grep -qE '^IMAGE_TAG=' "$DIR/.env"; then
    sed -i "s|^IMAGE_TAG=.*|IMAGE_TAG=$1|" "$DIR/.env"
  else
    printf 'IMAGE_TAG=%s\n' "$1" >> "$DIR/.env"
  fi
}
set_tag "$NEW_TAG"
say "重建容器"
( cd "$DIR" && docker compose up -d --remove-orphans >/dev/null )

# ---------- 5. 等健康 ----------
healthy() {
  local waited=0
  while [ "$waited" -lt "$TIMEOUT" ]; do
    if ( cd "$DIR" && docker compose ps --format '{{.Service}} {{.Health}}' \
         | awk '$2 != "" && $2 != "healthy" {bad=1} END {exit bad} ' ) \
       && ( cd "$DIR" && docker compose ps --status running --services | grep -qx web ); then
      return 0
    fi
    sleep 5
    waited=$((waited + 5))
  done
  return 1
}

rollback() {
  say "回退到 $OLD_TAG"
  set_tag "$OLD_TAG"
  ( cd "$DIR" && docker compose up -d --remove-orphans >/dev/null ) || true
  echo "[错误] $NEW_TAG 未就绪，已退回 $OLD_TAG。排查：cd $DIR && docker compose logs --tail=200 backend agent" >&2
  exit 1
}

if ! healthy; then
  ( cd "$DIR" && docker compose ps >&2 )
  rollback
fi

say "上线完成：$NEW_TAG（https://ai.zuojias.com.cn）"

# ---------- 6. 清理过旧镜像 ----------
# tag 形如 <版本>-<日期>-<短哈希>，按字符串倒序就是新的在前
mapfile -t OLD < <(docker images --format '{{.Repository}}:{{.Tag}}' \
  | grep -E '^video-canvas-(backend|web|agent):' | sed 's|.*:||' | sort -ru | tail -n +$((KEEP_TAGS + 1)))
for t in "${OLD[@]:-}"; do
  [ -n "$t" ] || continue
  [ "$t" = "$NEW_TAG" ] && continue
  for repo in backend web agent; do
    docker image rm "video-canvas-$repo:$t" >/dev/null 2>&1 || true
  done
done
say "已清理旧镜像：${#OLD[@]} 个 tag" 2>/dev/null || true
