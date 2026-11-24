# syntax=docker/dockerfile:1

FROM --platform=$BUILDPLATFORM oven/bun:1.3 AS build

WORKDIR /app
COPY package.json bun.lock ./
# 包源：默认官方 registry；国内构建传 --build-arg NPM_REGISTRY=https://registry.npmmirror.com
ARG NPM_REGISTRY=https://registry.npmjs.org
# 额外的安装参数：默认空（与本地开发一致）。国内构建可传 --ignore-scripts，
# 绕开 fabric 的可选依赖 canvas 的 install 脚本——它要下 GitHub 上的预编译包，
# 下不到就退回 node-gyp 现场编译，构建机上既没编译工具也会卡很久；浏览器构建用不到它
ARG BUN_INSTALL_FLAGS=
RUN bun install --frozen-lockfile --registry "${NPM_REGISTRY}" ${BUN_INSTALL_FLAGS}

COPY . .
ARG VITE_API_BASE_URL=/api/v1
ENV VITE_API_BASE_URL=${VITE_API_BASE_URL}
# 直接调用 tsc / vite 的真实入口，而不是 package.json 的 build 脚本。
# 原因：Bun 1.3.14 起执行 node_modules/.bin/* 符号链接时，会以「链接所在的路径」解析
# 入口文件的相对 require，于是报 `Cannot find module '../lib/tsc.js' from
# '/app/node_modules/.bin/tsc'`（vite 同理报 '../dist/node/cli.js'）。
# 这里与 `tsc -b && vite build` 完全等价，只是绕开 .bin 符号链接层。
RUN bun node_modules/typescript/bin/tsc -b && bun node_modules/vite/bin/vite.js build

FROM nginx:1.29-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html

EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
