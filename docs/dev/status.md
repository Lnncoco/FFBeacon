# 当前开发状态（Status）

> 每次工作结束时**直接覆写**本文件，只保留当前最新真相与活跃指针。

更新时间：2026-12-03  
活跃轮次：[r03-knowledge-and-diagnostics.md](rounds/r03-knowledge-and-diagnostics.md)（领域知识库与薄映射调试定稿，执行接棒 [r01](rounds/r01-full-audit.md) 的 M10 清单）  
有效架构决策：[ADR-001 去 SQL 化文件存储](decisions/ADR-001-file-store-over-sqlite.md) · [ADR-002 Agent-First CLI](decisions/ADR-002-agent-first-cli.md) · [ADR-003 知识库与薄映射](decisions/ADR-003-ffmpeg-knowledge-and-thin-mapping.md)

## 1. 代码真实基线

- **版本状态**：参数契约 `PARAMS_CONTRACT = 4`、`DB_SCHEMA_VERSION = 5`（计划于 M11 迁出 SQLite 并转为 `STATE_SCHEMA_VERSION = 1`）、`COMPILER_VERSION = 4`、`SUGGEST_VERSION = 2`。
- **已可用基线功能**：单二进制打包、Hono 回环服务、SQLite 存储（现阶段）、单文件 `probe` / `inspect` / `doctor` / `suggest` / `trial` / `render`（单条草稿）/ `confirm` / `reject` / `verify` / `raw`、`video.mode=copy` 直通、10 个内置预设、Windows ffmpeg 一键获取、Edge/Chrome `--app` 窗口、MCP 11 工具初版、Web 基础队列/新建/对照界面。
- **已完成的结构整理与方案修订（r01–r02）**：
  - 文档分层重组与协同机制升级：外层文档只留最终真相（含 [../usage.md](../usage.md)），已清理旧 `STATE.md` 与 `docs/plan.md`；`docs/dev/` 建立 `decisions/`（ADR）+ `rounds/`（多轮存档）多版本协同体系。
  - Core / Web 目录收整：13 个平台模块迁入 `apps/core/src/infra/`；全部 React hooks 迁入 `apps/web/src/hooks/`；整页视图迁入 `apps/web/src/pages/`；`apps/web/src/lib/` 回归纯 TS。
  - 构建脚本体系整理：统一 `scripts/start-dev.ts`、`scripts/build-embed.ts`、`scripts/run-smoke.ts`（并规划 `scripts/build-exe.ts`），同步将独立领域知识库 [../ffmpeg-knowledge.md](../ffmpeg-knowledge.md) 切片嵌入 `apps/core/embed/knowledge/`。
  - 架构定稿（r02–r03）：确定 **M11 彻底去掉 SQLite（`StateStore` + `config.json`/`presets.json`）**、**Agent-First CLI**（对齐 Vercel CLI Guidelines 与 Poehnelt 模式）、**独立 FFmpeg 领域知识库 + 薄映射两层参数模型（`native_flags` 受控原生透传）+ 全阶段诊断包（`compile_trace` & 去噪 `stderr_excerpt`）**。
  - UI 交互与审美先期收口：基于现有 v4 接口直接升级了工作台导航（`App.tsx`）、`RunPanel` 真并发与待确认快捷入口、`TaskQueue` SSIM 死代码修复、`SourcePanel` 批表 `bpp` 潜力标签与点击行即时预览、`ParamsEditor` 双分支策略卡、`CompareDialog` 原片基准与相对体积变化、以及全站 `<video onError>` 缩略图降级与 `prefers-reduced-motion`，并已完整回写同步至 [../design.md](../design.md) §7 与 [review.md](review.md)。

## 2. 与目标契约（`docs/spec.md`）的差距

- 当前代码仍停留在契约 v4 / SQLite v5 基线；`docs/spec.md`、`docs/design.md`、`docs/ffmpeg.md` 已修订至 V5 目标态（去 SQL 化、AI 自举 CLI、目录选片、知识库辅助、多点切片与并排抽帧、Web 批量审阅）。
- 18 项 M10 P0/P1 修复与 M11–M13 升级均已列入 [review.md](review.md) 与 [roadmap.md](roadmap.md)，尚待执行 AI 逐步落地。

## 3. 最新验证记录

- `bun run format && bun run lint`：258 文件检查通过，0 错误（2026-12-03，将随本轮更新再次复跑确认）。
- `bun run typecheck`：4 个 `tsconfig.json` 全部通过。
- `bun run build:web`：前端构建 + `scripts/build-embed.ts`（嵌入 Web 资源并基于 `docs/ffmpeg.md` 生成 8 个 guide 分节）全部通过。
- 注意事项：在当前受限沙箱环境运行全量 `bun test` 时，涉及派生 CLI 子进程回环连接或 `taskkill` 的 3 组集成测试会因进程隔离报错，执行 AI 在宿主机终端改码时应运行全量 `bun test` 与 `bun run smoke`。

## 4. 下一棒起点（执行 AI 领取）

1. 先按 [review.md](review.md) 与 [roadmap.md](roadmap.md) 执行 **M10-A ~ M10-E**（不引入去 SQL 化，保持现有 SQLite v5 测试绿的同时清零 P0/P1 缺陷并把 FFmpeg 命令全量收口进 `packages/ffmpeg`）。
2. 进入 **M11-0** 时按 [ADR-001](decisions/ADR-001-file-store-over-sqlite.md) 一次性完成从 SQLite 到 `StateStore` + `presets.json` 的迁移与旧库自动导出，**避免为已淘汰的 SQLite 再写 DB v6 迁移代码**。
