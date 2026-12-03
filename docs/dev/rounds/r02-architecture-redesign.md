# Round 02：面向场景与轻量化原则的架构再评估与契约升级

- 时间：2026-12-03
- 触发：基于“AI 友好工具链、目录+精确文件勾选目标、内置 FFmpeg 知识库、完全去 SQL 化、Vercel CLI 准则、成熟库选型与多轮 `docs/dev` 留痕”的再评估结论。
- 关联决策：[ADR-001 去 SQL 化文件存储](../decisions/ADR-001-file-store-over-sqlite.md) · [ADR-002 Agent-First CLI](../decisions/ADR-002-agent-first-cli.md)

## 1. 本轮相对于 Round 01 的关键方案演进

| 议题            | 原基线 / Round 01 思路                       | Round 02 修订定稿                                                                                                                                               |
| --------------- | -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 存储体系        | 预设外置到 `presets.json`，保留 SQLite v6    | **M11 彻底去掉 SQLite**，全面升级为外置 `config.json`/`presets.json` + 内存索引 + 分片原子 JSON `StateStore`（并免写 DB v6 迁移）                               |
| 目标选择粒度    | 偏重单文件或整个目录                         | 确立**目录为单位 + 支持精确勾选子集文件（`--dir` + `--files`）**作为最终转换目标                                                                                |
| CLI 参数与体验  | 偏重 `--params` 嵌套 JSON 与初步扁平参数规划 | 对齐 **Vercel CLI 指南 + Poehnelt 模式**：四问输出、三权分离、位置/扁平/预设/stdin 三层输入、`--dry-run`、`--fields`、示例优先 `--help`                         |
| FFmpeg 辅助     | 基础 `guide`（8 个章节）与 `compiler.ts`     | 全部 FFmpeg 命令拼装收口 `packages/ffmpeg`（补充 `-tag:v hvc1`、3x10s 多点采样、`ssim_min`、`hstack`、`crop`/`loudness`、选档与 `bpp` 初筛、`explain` 工具）    |
| 成熟库选型      | 尽量零额外依赖                               | 坚守零原生 C++ 插件防破 `bun build --compile`；复用现有 `hono`/`commander`/`zod`（`z.toJSONSchema()`），允许纯 JS `p-limit`/`p-queue`；明令禁用 `fluent-ffmpeg` |
| `docs/dev` 体系 | 单层 4 文件覆盖写，不保留演进脉络            | 建立 `status.md`（快照）+ `review.md`（活跃核销）+ `decisions/`（ADR）+ `rounds/`（多轮存档）结构                                                               |

## 2. 对 M10–M13 落地顺序的影响

- **M10-A 增补两项**：在修现有 P0 时同步补齐 `mp4 + hevc` 的 `-tag:v hvc1`，以及把 `metrics`/`thumbnail`/`doctor` 的 FFmpeg 命令拼装收口至 `packages/ffmpeg`。
- **M11-0 前置去 SQL**：M10 继续在现有 SQLite v5 下稳定清零 Bug；进入 M11 第一步即切换 `StateStore` 并自动迁出旧库，之后 M11–M12 新字段（`batch_id`、`slice`、`media` 扩展字段）全部直接在纯 TS/JSON 实体上落地。
