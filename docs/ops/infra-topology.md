# 网络拓扑与 Git 维护机制

> 本文是**单一事实来源**（single source of truth），描述「本地开发 ↔ 内网 gitea ↔ 内网 registry ↔ 各环境服务器」的真实拓扑和 Git 维护规则。
> 每次新增服务器、改 frp 隧道、改 registry、改 CI 部署流程后，**必须同步更新本文**，并把改动记入文末的变更日志。
> 与上游通用部署文档 `docs/docker-production.md`（GHCR 标准流程）不同：本文描述的是本仓库实际采用的内网自建拓扑。

---

## 1. 环境清单

| 环境 | 服务器 | 角色 | 访问方式 | 部署目录 | 当前状态 |
|---|---|---|---|---|---|
| **本地开发** | 本机 Intel Mac | 开发、提交 | — | 仓库 `~/Documents/github/video-canvas-master` | 活跃 |
| **测试** | `192.168.2.88`（内网，SSH 端口 2201） | gitea + CI 构建 + 测试部署 | `ssh lan88` | `/opt/video-canvas` | 活跃 |
| **生产** | `8.130.91.8`（阿里云公网） | 生产部署 | `ssh ady` | `/zjdata/dk_project/dk_app/video-canvas` | 暂不可用（待恢复） |

> SSH 别名定义在 `~/.ssh/config`：`lan88`（192.168.2.88:2201）、`ady`（8.130.91.8:22）。

---

## 2. 网络拓扑（标准形态）

```
                        公网
   ┌──────────────────────────────────────────────────────┐
   │  frps 服务器  39.98.114.52（阿里云）                 │
   │  · frps 监听 7000，token 认证                         │
   │  · nginx 把 *.igeewa.com 按 subdomain 路由到对应隧道  │
   │    git.igeewa.com     → ci-git 隧道                  │
   │    registry.igeewa.com → ci-registry 隧道（⚠ 见 §3） │
   │    lj.igeewa.com      → lj 隧道（测试 web）           │
   └───────────────────────┬──────────────────────────────┘
                           │ frp 隧道（token 60d8...）
   ┌───────────────────────┴──────────────────────────────┐
   │  内网  192.168.2.88（测试 + CI）                     │
   │                                                      │
   │  frpc（唯一，见 §4）                                  │
   │    容器 frpc_pzcz-frpc_PzCZ-1                         │
   │    配置 /www/dk_project/dk_app/frpc/frpc_PzCZ/data/frpc.toml │
   │                                                      │
   │  ┌─ CI ─────────────────────────────────────────┐    │
   │  │ ci-gitea    (127.0.0.1:3001 → subdomain git) │    │
   │  │ ci-runner   (act_runner, ci_default 网络)    │    │
   │  │ ci-registry (127.0.0.1:5005, 无认证)         │    │
   │  └──────────────────────────────────────────────┘    │
   │                                                      │
   │  ┌─ 测试部署 ───────────────────────────────────┐    │
   │  │ /opt/video-canvas（compose）                  │    │
   │  │   web:10800 → subdomain lj.igeewa.com         │    │
   │  │   backend / agent / plugin-runner             │    │
   │  │   postgres / redis                            │    │
   │  └──────────────────────────────────────────────┘    │
   └───────────────────────────────────────────────────────┘
```

**核心原则（消除错配的根源）**

1. **一台机器只跑一个 frpc**。隧道配置只在 `frpc.toml` 一个文件里，改任何隧道都只改这一处。
2. **registry 认证只在需要外网访问时才配**。内网 CI 和部署都走 `127.0.0.1:5005`（无认证），不绕公网。
3. **CI 构建和部署都在 2.88 内网完成**，公网 `*.igeewa.com` 只用于「外部浏览器访问」，不用于构建/部署的关键路径。

---

## 3. Registry 拓扑（关键，刚修复）

### 3.1 现状

- **内网 registry**：2.88 上的 `ci-registry` 容器（`registry:2`），映射 `127.0.0.1:5005`，**无认证**。
  - 这是 CI 构建推送、测试部署拉取的**唯一目标**。
  - 镜像命名空间：`127.0.0.1:5005/video-canvas/{backend,web,agent}:<tag>`。
- **公网 `registry.igeewa.com`**：经 frps 到 `ci-registry` 隧道（subdomain `registry`），但 **frps 侧 nginx 未给 `/v2/` 配路由**，返回 404。**已弃用**，不再作为构建/部署路径。

### 3.2 教训（为什么之前一直 403/404）

- 2026-11-24 做「CI 从 39.98 迁到 2.88」时，2.88 侧 frpc 加了 `ci-git`/`ci-registry` 穿透，但 **frps 侧 nginx 只配了 `git` 没配 `registry`**，导致 registry 半迁移、半坏。
- CI 的 `build.yml` 曾写 `REGISTRY: registry.igeewa.com`（公网），构建时 docker login 收到 frps nginx 的 403/404，整个构建 job 失败。

### 3.3 正确做法（已落地）

- CI `build.yml` 的 `REGISTRY` 改为 `127.0.0.1:5005`，**删除 docker login 步骤**（内网无认证）。
- CI 构建容器经挂载的宿主机 `docker.sock` 执行 `docker push 127.0.0.1:5005/...`，dockerd 对回环 http registry 默认放行，**无需 insecure-registries 配置、无需重启 dockerd**。
- 部署侧 `docker-compose.filing.yml` 的镜像地址从 `registry.igeewa.com` 改为 `127.0.0.1:5005`。

---

## 4. frpc 管理（唯一实例）

### 4.1 唯一 frpc

- **只有一个 frpc**：容器 `frpc_pzcz-frpc_PzCZ-1`（`snowdreamtech/frpc`）。
- 配置文件：`/www/dk_project/dk_app/frpc/frpc_PzCZ/data/frpc.toml`（容器内挂载为 `/etc/frp/frpc.toml`）。
- frps 服务器：`39.98.114.52:7000`，token `60d8a83c544e6168db`。

### 4.2 常见误判（务必记住）

- 宿主机根目录的 `/etc/frp/frpc.toml` 是**僵尸文件**（历史遗留，含旧的 `hw`/`cut`/`ssh2-22` 隧道），**没有任何进程在用**。不要改它、不要被它误导。
- 判断「几个 frpc」的正确方法：`docker ps -a | grep frpc`（看容器）+ `ps aux | grep frpc`（看进程，容器内的进程会以宿主机 PID 显示，父进程是 `containerd-shim`）。
- 隧道清单以 `frpc.toml` 为准，日志 `docker logs frpc_pzcz-frpc_PzCZ-1` 看 `start proxy success`。

### 4.3 当前隧道清单

| 隧道名 | 类型 | localIP:localPort | subdomain/remotePort | 用途 |
|---|---|---|---|---|
| ssh2 | tcp | 127.0.0.1:2201 | 2289 | SSH 穿透 |
| bt-panel | tcp | 192.168.2.88:26352 | 26352 | 宝塔面板 |
| web810 | https | 26352 | bt | 宝塔 HTTPS |
| web890 | http | 8081 | gpt | GPT 服务 |
| web825 | http | 3000 | ola | OLA 服务 |
| sv-panel | https | 26352 | sv | 宝塔 HTTPS |
| weknora-web | http | 18080 | we | WeKnora |
| la | https | 18089 | la | la 网关 |
| lumenx | http | 18090 | lx | lumenx |
| lumenx-core | http | 18091 | lxc | lumenx-core |
| lj | http | 10800 | lj | 测试 web（video-canvas）|
| ci-git | http | 3001 | git | gitea |
| ci-registry | http | 5005 | registry | ⚠ frps 侧未配 /v2/，见 §3 |

---

## 5. Git 维护机制

### 5.1 Remote 全景（单一事实来源）

| remote | URL | 用途 | 是否必需 |
|---|---|---|---|
| `upstream` | `github.com/zaylora/video-canvas` | 上游官方，拉取同步 | 是（只读）|
| `origin` | `github.com/quchenchen/video-canvas` | GitHub 公开 fork | 是 |
| `private` | `github.com/quchenchen/video-canvas-local` | GitHub 私有备份 | 是（备份）|
| `gitea` | `git.igeewa.com/quchenchen/video-canvas` | 内网 CI 触发源 | 是（CI）|

> **关键**：内网 gitea 的 `local/0.8.0` 分支是 **CI 触发分支**（`build.yml` 的 `on.push.branches` 只监听这一个），推它会触发镜像构建。
> 不必为触发构建切分支：`git push gitea feat/asset-sync:local/0.8.0` 把开发线头部推成它即可（同一条历史，快进）。
> 其余分支（含已停用的 `local/0.7.5`）都不触发，要构建只能 `workflow_dispatch` 指定 ref。

### 5.2 分支模型

```
upstream/master ──同步──> local/0.8.0（本地主线，对应部署版本）
                              │
                              ├── feat/*（功能分支，从 local/0.8.0 切出）
                              │        │
                              │        └── 合并回 local/0.8.0 → push gitea → CI 构建
                              │
                              └── fix/* / review/* / backup/*
```

**规则**

1. **功能开发**：从 `local/0.8.0` 切 `feat/<name>`，开发 + 本地测试通过后合并回 `local/0.8.0`。
2. **触发测试部署**：合并后 `git push gitea local/0.8.0`（或 `git push gitea feat/asset-sync:local/0.8.0`）→ CI 在 2.88 构建镜像 → 部署。
3. **生产部署**：只在测试验证通过后，才把对应版本部署到 8.130（用 `deploy-pull.sh` 或 `deploy-local.sh`）。
4. **上游同步**：定期 `git fetch upstream && git merge upstream/master` 到 `local/0.8.0`，解决冲突后再推。
5. **备份分支**：破坏性操作前先打 `backup/<name>-<date>` 分支（已有惯例）。

### 5.3 提交规范

- 格式：`<type>(<scope>): <中文描述>`，type ∈ `feat` / `fix` / `docs` / `ci` / `refactor` / `perf` / `chore`。
- 一个提交只做一件事；后端、前端、文档分开提交。
- 提交前跑 `scripts/check.sh`（格式 + lint + 测试）。
- **不要提交 `.workbuddy/`**（项目记忆，CI 的 `paths-ignore` 也已忽略）。

### 5.4 凭据红线

- gitea token、registry 凭据、frps token 等**一律不进 git**，只放 secrets（gitea Actions secrets）或服务器 `.env`/`.registry.env`（600 权限）。
- 当前 gitea Actions secrets：`GITEA_TOKEN`、`REGISTRY_USER`、`REGISTRY_PASSWORD`（后两个已因 §3 改动不再使用，可保留备用）。

---

## 6. 部署流程（测试环境 2.88）

### 6.1 从提交到测试上线

```
本地 feat 分支 → 合并 local/0.8.0 → git push gitea local/0.8.0
   → gitea CI（act_runner on 2.88）构建三镜像 → push 127.0.0.1:5005
   → 改 /opt/video-canvas/docker-compose.filing.yml 的镜像 tag
   → cd /opt/video-canvas && docker compose up -d --force-recreate
```

### 6.2 关键命令

```bash
# 触发 CI 构建（本地；不必切分支）
git push gitea feat/asset-sync:local/0.8.0

# 查 CI 状态（本地）
curl -s -H "Authorization: token <GITEA_TOKEN>" \
  "https://git.igeewa.com/api/v1/repos/quchenchen/video-canvas/commits/<sha>/status"

# 2.88 上部署新 tag（替换 <tag>）
# ⚠ 必须显式 -f 加载 filing.yml，否则 compose 只读 docker-compose.yml + .env（IMAGE_TAG=0.6.17）会回退到旧版本！
ssh lan88 "cd /opt/video-canvas && \
  cp docker-compose.filing.yml docker-compose.filing.yml.bak-\$(date +%Y%m%d-%H%M) && \
  sed -i 's|127.0.0.1:5005/video-canvas/.*:.*|127.0.0.1:5005/video-canvas/|<tag>|g; s|:0.7.3-beta.1-.*|:<tag>|g' docker-compose.filing.yml && \
  docker compose -f docker-compose.yml -f docker-compose.filing.yml up -d"
```

> ⚠ **踩坑记录**：`/opt/video-canvas` 的 override 文件叫 `docker-compose.filing.yml`，不是 compose 默认加载的 `docker-compose.override.yml`。任何 `docker compose` 命令都必须显式 `-f docker-compose.yml -f docker-compose.filing.yml`，否则会回退到 `.env` 里的 `IMAGE_TAG=0.6.17`。

> ⚠ **不在 192.168.2.x 网段时**：`ssh lan88`（直连 192.168.2.88）不可达，改走 §4.3 的 `ssh2` 隧道 —— `ssh -p 2289 -i ~/.ssh/lan_192_168_2_88_ed25519 root@39.98.114.52`，登录后即为 2.88 本机。

### 6.3 回滚

```bash
# filing.yml 里的镜像地址改回上一个 tag，然后
ssh lan88 "cd /opt/video-canvas && docker compose up -d --force-recreate"
# 数据库迁移只向前，回退前先备份（见 docker-production.md §升级与数据库迁移）
```

---

## 7. 定期维护清单（每项后打勾 + 记变更日志）

- [ ] frpc 隧道清单与 frpc.toml 核对（§4.3）
- [ ] registry 镜像 tag 清理（`docker exec ci-registry ...`，registry:2 无删除 API，需配合 GC）
- [ ] CI secrets 有效期核对（GITEA_TOKEN / REGISTRY_USER / REGISTRY_PASSWORD）
- [ ] 8.130 生产状态核对（可用后补全部署目录/凭据）
- [ ] 上游同步（`git fetch upstream`，评估是否需要 merge）
- [ ] 各环境磁盘/卷用量（`agent_data` 只增不减，见 docker-production.md）

---

## 8. 变更日志

| 日期 | 变更 | 说明 |
|---|---|---|
| 2026-11-25 | 2.88 测试环境部署 `0.7.3-beta.1-202611251045-f7bde0a` | 带素材删除能力（DELETE /assets/:id）+ 新画风「超写实3A级CG」；无新迁移，纯镜像替换；配置备份 `docker-compose.filing.yml.bak-20261125-1935` |
| 2026-11-25 | CI 镜像推送改走内网 `127.0.0.1:5005` | 绕开 frps 公网 nginx 的 registry `/v2/` 404/403；删 docker login |
| 2026-11-25 | 建立本文档 | 固化拓扑 + git 维护机制，作为单一事实来源 |
| 2026-11-24 | CI 从 39.98 迁到 2.88 | frpc 加 `ci-git`/`ci-registry` 穿透（registry 半迁移，frps 侧未配 /v2/）|
