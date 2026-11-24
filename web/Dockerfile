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
RUN bun run build

FROM nginx:1.29-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html

EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
