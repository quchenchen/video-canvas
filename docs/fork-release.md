# 分支与发行说明

本仓库基于 [zaylora/video-canvas](https://github.com/zaylora/video-canvas) 开发。首个 Fork 版本以 v0.8.5 为版本基线，包含上游截至 [0ef794f4](https://github.com/zaylora/video-canvas/commit/0ef794f4) 的后续改动。

| 分支 | 用途 |
| --- | --- |
| master | 仅从上游 master 快进同步。向上游贡献时从这里切独立分支，单独验收。 |
| codex/integration | 合入上游变更及待集成的公开功能，检查已被上游采纳的实现和迁移是否重复，解决冲突后做联调。 |
| main | 默认分支。接收已验证的集成结果，从这里标记版本。 |

## 版本和升级

- 正式版示例为 `v0.8.5-fork.1`，同一上游版本下修订号逐次加一。升级上游版本基线后从 `fork.1` 重新计数。每次发版都在更新日志中记录确切的上游提交。
- 候选版示例为 `v0.8.5-fork.1-rc.1`，对应 GitHub 预发布及镜像别名 `testing`。正式版对应 GitHub 最新发行版及镜像别名 `latest`。两者均提供去掉 v 的固定镜像标签。部署时使用固定标签，让后端、Web、Agent 和升级器保持同版。
- Fork 的正式版由本仓库的发布渠道判定。通用 SemVer 工具可能把带有 `-fork.N` 的版本视为预发布版。CLI 独立计版，安装与更新读取本仓库最新正式发行版的清单。
- 上游迁移沿用四位数字，Fork 独立使用 f001 起的编号。保留已发布 SQL 和校验和。若上游实现了相同的数据变更，先在已有库和新库分别验证，必要时新增兼容迁移。私有分支需另行核对迁移记录。

## 发版步骤

1. 在集成分支更新 VERSION 和 CHANGELOG.md，两者都写正式目标版本（例如 `0.8.5-fork.1`）。运行 `bash scripts/test-fork-release.sh` 及 `bash scripts/check.sh`，核对 CI 和公开文件范围。
2. 将验收结果合入 main，在指定提交创建带注释的候选标签并只推送该标签。检查 [发布工作流](https://github.com/quchenchen/video-canvas/actions/workflows/release-docker.yml)、两种架构的四个镜像、CLI 清单和校验和。
3. 在隔离环境备份数据库、Agent 数据、素材及配置。用候选固定标签从上游基线升级，核对历史数据、重复迁移和服务健康。失败时修复并增加候选号，保留原有标签。
4. 验收通过后在同一提交创建并推送带注释的正式标签。核实 GitHub 最新版本、镜像别名和安装包。生产部署单独安排。数据库结构变动后回退时需同时评估恢复备份。
