# AGENTS.md

## Subagent 模型选型

- **代码编写与调研研究**：`gemini-4-neon-high`
- **监控、命令执行、测试执行、构建与部署等简单场景**：`gemini-4-hydrogen-high`

## 工程与协作准则

1. 线性优于嵌套。
2. 高内聚低耦合。
3. 代码优于注释：让代码自解释，不写冗余注释和文档，只保留必要的 why 注释。
4. lint 优于约定：改动必须通过 `bun run check:fast`（`tsc -b`、`oxlint --deny-warnings`、`lint-ratchet`、`fmt:check` 等）。
5. 暴露优于隐藏，仅用户接口才需要默认值。
6. 不进行 Mock 方式的单测，只编写集成测试风格的单测（允许启动辅助服务）。
7. 进行完整的文档驱动方式 E2E 测试。
8. 全部使用中文回复和发送消息。

## 分支与自托管发版规范

- `dev` 仅做 `upstream/dev` 的 `--ff-only` 镜像，所有自托管改动、上游合并与发版均在 `main` 分支执行。
- 同步上游、6 项强制安全/外联审计及 `v1.0.48+`（`1.0.x`）发版流程严格遵循 `.agents/skills/sync-upstream-release/SKILL.md`。
