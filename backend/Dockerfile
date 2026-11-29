# syntax=docker/dockerfile:1
# 构建上下文是仓库根目录：docker build -f backend/Dockerfile .
# 画布 Agent 是独立的服务（agent/Dockerfile，镜像 video-canvas-agent），这个镜像里没有 Node。

FROM --platform=$BUILDPLATFORM golang:1.27-bookworm AS build

# 模块源：默认官方代理；国内构建传 --build-arg GOPROXY=https://goproxy.cn,direct，
# 否则 proxy.golang.org 不通时会卡在 go mod download（表现为构建长时间无输出）
ARG GOPROXY=https://proxy.golang.org,direct
ENV GOPROXY=${GOPROXY}

WORKDIR /src

COPY backend/go.mod backend/go.sum ./
RUN go mod download

COPY backend/ .

ARG VERSION=dev
ARG COMMIT=unknown
ARG BUILDTIME=unknown
ARG TARGETOS
ARG TARGETARCH
RUN CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} \
    go build -trimpath -ldflags "-s -w -X video-canvas/pkg/version.Version=${VERSION} -X video-canvas/pkg/version.GitCommit=${COMMIT} -X video-canvas/pkg/version.BuildTime=${BUILDTIME}" \
    -o /out/server ./cmd/server

FROM alpine:3.22

# Alpine 源：默认官方 CDN；国内构建传 --build-arg APK_MIRROR=mirrors.aliyun.com
# 官方 CDN 在国内经常连不上，apk 会静默卡在 “Installing …” 上很久
ARG APK_MIRROR=dl-cdn.alpinelinux.org

WORKDIR /app
# 画布 Agent 看视频、截帧需要 ffmpeg / ffprobe（抽帧由 backend 做，Agent 服务不联网也不碰素材）。
# 成片合成把字幕烧进画面：ffmpeg 的 ass 滤镜（libass，已随 ffmpeg 依赖装好）按名字「Noto Sans CJK SC」找字体，镜像里没有 CJK 字体中文会显示成方块。
RUN sed -i "s|dl-cdn.alpinelinux.org|${APK_MIRROR}|g" /etc/apk/repositories \
    && apk add --no-cache ffmpeg font-noto-cjk && addgroup -S app && adduser -S -G app app
COPY --from=build /out/server /app/server
COPY --from=build /src/configs/config.yaml /app/configs/config.yaml
# /run/plugin-runner 是 backend 与 plugin-runner 容器共享 Unix socket 的卷挂载点，首次挂载时命名卷继承这里的属主
# /app/logs 预先建好并交给 app 用户：命名卷首次挂载时继承这个属主，否则日志写不进去
RUN mkdir -p /app/data/assets /app/logs /run/plugin-runner && chown -R app:app /app /run/plugin-runner

USER app:app
EXPOSE 8080
ENTRYPOINT ["/app/server", "-c", "/app/configs/config.yaml"]
