# Round 03：领域知识库剥离、薄映射参数与全景诊断体系定稿

- 时间：2026-12-03
- 关联决策：[ADR-003 FFmpeg 领域知识库与薄映射直通](../decisions/ADR-003-ffmpeg-knowledge-and-thin-mapping.md)
- 前置轮次：[r02-architecture-redesign.md](r02-architecture-redesign.md)

## 1. 本轮解决的三个核心痛点

1. **知识先于工具（内置通用知识库免搜索）**：
   - 将调研知识库（`01`–`08`）与 FFmpeg 原生机制提炼成独立的 [../../ffmpeg-knowledge.md](../../ffmpeg-knowledge.md)，并通过 [../../../scripts/build-embed.ts](../../../scripts/build-embed.ts) 实时生成 `apps/core/embed/knowledge/*.md`（8 个专题切片 + `index.json`）；
   - 规划 M11 暴露 `ffbeacon knowledge` / `GET /api/knowledge` / MCP `knowledge`，与软件自身操作文档（[../../usage.md](../../usage.md)）和编译映射规范（[../../ffmpeg.md](../../ffmpeg.md)）形成清晰三层。
2. **精简转换层级（便捷层 + 受控原生透传）**：
   - 取消 `contract` 与 `ffmpeg` 之间的第二份编码器/容器字典冗余；
   - 在常用扁平快捷参数之外开放 `native_flags` 受控直通，遇到原生 FFmpeg 参数需求时不再跨四层增加转换字段。
3. **可调试性与错误跨层零丢失**：
   - 确立 `compile_trace`（编译器每条 flag 推导理由透明化）与 `DiagnosticBundle`（`stage`、`exit_code`、`command`、去噪 `stderr_excerpt` ≤ 4 KiB、`log_path`、`reproduce_command`），要求跨层传递保留原始诊断细节，彻底可调试。

## 2. 本轮实作成果

- 新增 [docs/ffmpeg-knowledge.md](../../ffmpeg-knowledge.md) 并已通过 [scripts/build-embed.ts](../../../scripts/build-embed.ts) 验证全量切片产出；
- 完成 `scripts/` 目录动词-对象统一命名（`start-dev.ts`、`build-embed.ts`、`run-smoke.ts`）；
- 补充 Windows UNC / SMB NAS 共享路径（如 `\\nas\share\...\影视[2024]\...\视频合集\`）专项规约：禁用未转义 Glob（防 `[...]` 误判）、UNC 探测并发限制为 2、本机先完成 `.partial` / `faststart` 再跨卷提交、及 SMB 只读/凭据错误前置校验与提示；
- 同步更新 `docs/README.md`、`docs/design.md`、`docs/spec.md`、`docs/ffmpeg.md`、`docs/development.md` 及 `docs/dev/roadmap.md`、`status.md`。
