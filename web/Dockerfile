# syntax=docker/dockerfile:1

FROM --platform=$BUILDPLATFORM oven/bun:1.3 AS build

WORKDIR /app
COPY package.json bun.lock ./
# 包源：默认官方 registry；国内构建传 --build-arg NPM_REGISTRY=https://registry.npmmirror.com
ARG NPM_REGISTRY=https://registry.npmjs.org
RUN bun install --frozen-lockfile --registry "${NPM_REGISTRY}"

COPY . .
ARG VITE_API_BASE_URL=/api/v1
ENV VITE_API_BASE_URL=${VITE_API_BASE_URL}
RUN bun run build

FROM nginx:1.29-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html

EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
