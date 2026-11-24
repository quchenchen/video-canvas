#!/usr/bin/env bash
# 上线：从自建 registry 拉镜像 → 备份数据库 → 切 IMAGE_TAG → 重建 → 健康检查 → 失败回退。
#
#   scripts/deploy-pull.sh --tag 0.7.2-202611241530-abc1234
#   scripts/deploy-pull.sh --tag 0.7.2-202611241530-abc1234 --no-backup
#
# 前提：部署目录有 .env 与 docker-compose.override.yml；override 里的 image 指向
#      ${VC_REGISTRY}/video-canvas/{backend,web,agent}:${IMAGE_TAG}。
# registry 凭据放 $DIR/.registry.env（REGISTRY_USER / REGISTRY_PASSWORD，600），没这个文件就跳过登录。
set -euo pipefail

DIR="${VC_DIR:-/zjdata/dk_project/dk_app/video-canvas}"
REGISTRY="${VC_REGISTRY:-registry.igeewa.com}"
PROJECT="${VC_PROJECT:-video-canvas}"
TAG=""
BACKUP=true
TIMEOUT=300

while [ $# -gt 0 ]; do
  case "$1" in
    --tag) TAG="${2:?--tag 需要参数}"; shift 2 ;;
    --dir) DIR="${2:?--dir 需要参数}"; shift 2 ;;
    --no-backup) BACKUP=false; shift ;;
    --timeout) TIMEOUT="${2:?--timeout 需要参数}"; shift 2 ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
    *) echo "[错误] 不支持的参数：$1" >&2; exit 2 ;;
  esac
done

say() { echo "==> $*"; }
fail() { echo "[错误] $*" >&2; exit 1; }

[ -n "$TAG" ] || fail "--tag 必填，例如 --tag 0.7.2-202611241530-abc1234"
[ -f "$DIR/.env" ] || fail "部署目录缺 .env：$DIR"
[ -f "$DIR/docker-compose.yml" ] || fail "部署目录缺 docker-compose.yml：$DIR"
[ -f "$DIR/docker-compose.override.yml" ] || fail "部署目录缺 docker-compose.override.yml：$DIR"

# .env 里没有这个键时返回空串而不是非零（set -e 会因此静默退出）
env_value() { grep -E "^$1=" "$DIR/.env" | head -1 | cut -d= -f2- || true; }

set_tag() {
  if grep -qE '^IMAGE_TAG=' "$DIR/.env"; then
    sed -i "s|^IMAGE_TAG=.*|IMAGE_TAG=$1|" "$DIR/.env"
  else
    printf 'IMAGE_TAG=%s\n' "$1" >> "$DIR/.env"
  fi
}

# ---------- 1. 登录 ----------
if [ -f "$DIR/.registry.env" ]; then
  # shellcheck disable=SC1091
  set -a; . "$DIR/.registry.env"; set +a
  say "登录 $REGISTRY"
  printf '%s' "${REGISTRY_PASSWORD:-}" | docker login "$REGISTRY" -u "${REGISTRY_USER:-}" --password-stdin >/dev/null \
    || fail "registry 登录失败，检查 $DIR/.registry.env"
fi

OLD_TAG="$(env_value IMAGE_TAG)"; OLD_TAG="${OLD_TAG:-latest}"
say "目标 tag $TAG（当前 $OLD_TAG）"

# ---------- 2. 备份数据库 ----------
# 全新部署（库还没起）没有东西可备份，不能因此中止；只有库在跑却没备份成功才算异常
if $BACKUP; then
  if ( cd "$DIR" && docker compose ps --status running --services 2>/dev/null | grep -qx postgres ); then
    PG_USER="$(env_value POSTGRES_USER)"; PG_USER="${PG_USER:-postgres}"
    PG_DB="$(env_value POSTGRES_DB)"; PG_DB="${PG_DB:-video_canvas}"
    STAMP="$(date +%Y%m%d_%H%M%S)"
    mkdir -p "$DIR/backups"
    say "备份数据库到 backups/pre-pull-$STAMP.dump"
    ( cd "$DIR" && docker compose exec -T postgres pg_dump -U "$PG_USER" -d "$PG_DB" --no-owner ) \
      > "$DIR/backups/pre-pull-$STAMP.dump" \
      || fail "数据库备份失败，已中止（线上未改动）"
  else
    say "postgres 未运行，视为全新部署，跳过备份"
  fi
fi

# ---------- 3. 拉镜像 ----------
say "拉取 $REGISTRY/$PROJECT/*:$TAG"
for svc in backend web agent; do
  docker pull "$REGISTRY/$PROJECT/$svc:$TAG" >/dev/null || fail "拉取 $svc:$TAG 失败，线上未改动"
done

# ---------- 4. 切 tag 并重建 ----------
set_tag "$TAG"
say "重建容器"
( cd "$DIR" && docker compose up -d --remove-orphans >/dev/null )

healthy() {
  local waited=0
  while [ "$waited" -lt "$TIMEOUT" ]; do
    if ( cd "$DIR" && docker compose ps --format '{{.Service}} {{.Health}}' \
         | awk '$2 != "" && $2 != "healthy" {bad=1} END {exit bad}' ) \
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
  echo "[错误] $TAG 未就绪，已退回 $OLD_TAG。排查：cd $DIR && docker compose logs --tail=200 backend web agent" >&2
  exit 1
}

if ! healthy; then
  ( cd "$DIR" && docker compose ps >&2 )
  rollback
fi

say "上线完成：$TAG"

# ---------- 5. 清理旧镜像（同服务保留最近 3 个 tag） ----------
for svc in backend web agent; do
  mapfile -t OLD < <(docker images --format '{{.Repository}}:{{.Tag}}' \
    | grep -E "^$REGISTRY/$PROJECT/$svc:" | sed 's|.*:||' | sort -ru | tail -n +4)
  for t in "${OLD[@]:-}"; do
    [ -n "$t" ] || continue
    [ "$t" = "$TAG" ] && continue
    docker image rm "$REGISTRY/$PROJECT/$svc:$t" >/dev/null 2>&1 || true
  done
done
