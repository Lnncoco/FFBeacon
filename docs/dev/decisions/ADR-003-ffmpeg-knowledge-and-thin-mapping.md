# ADR-003：独立 FFmpeg 领域知识库、薄映射原生直通与全阶段诊断包

- 状态：Accepted（2026-12-03 / Round 3 修订）
- 关联里程碑：M11-1 ~ M11-2

## 1. 背景与问题

1. **领域知识与软件说明书混杂**：原 `docs/ffmpeg.md` 同时承担“FFBeacon 参数映射规则”与“少量编码小贴士”。外部 AI 若不了解 CRF 物理意义、`bpp` 评估方法、x264 vs x265 差异、`hvc1` 标签、多点采样与 `ebur128` 等多媒体与 FFmpeg 原生知识，仅靠接口说明仍会做出错误决策或被迫额外上网检索。
2. **多层转换叠加带来的调试灾难**：`Draft -> ParamsInput -> ExpandedParams -> CompileParams -> Compiler -> argv` 存在多处枚举字典重复（`contract` 与 `ffmpeg` 各抄一份），且一旦用户或 AI 需要一个未列在 6 键 `advanced` 白名单内的 FFmpeg 原生参数（如 `open-gop=0`、`aq-mode=2`），就会被中间层拒之门外；同时，错误收集与 `stderr` 提炼过于粗糙（只匹配 7 条正则表达式，不携带 `compile_trace` 与关键 `stderr_excerpt`），难以快速定位问题根因。

## 2. 决策

1. **知识库独立与内置化（免搜索接入）**：
   - 新增独立纯领域文档 [docs/ffmpeg-knowledge.md](../../ffmpeg-knowledge.md)（零工具私有词汇，专注视频压缩、编码器特性、硬件机制、容器元数据、色彩 HDR、音频响度、采样度量与场景基线）；
   - 由 [scripts/build-embed.ts](../../../scripts/build-embed.ts) 自动切片打包到 `apps/core/embed/knowledge/`，并通过 CLI（`ffbeacon knowledge`）、REST（`GET /api/knowledge`）与 MCP（`knowledge`）暴露，**让 AI 在下决策前先读懂音视频知识，无需外部检索**；
   - [docs/ffmpeg.md](../../ffmpeg.md) 回归纯粹的「软件便捷参数 ↔ FFmpeg 原生命令编译规约与错误收集规范」。
2. **薄映射两层模型 + 受控原生透传（`native_flags`）**：
   - 收口跨包重复字典：`packages/ffmpeg` 为编码器能力与映射唯一真源，`contract` 不再手写第二套平行映射；
   - 保持 80% 高频便捷参数（`codec` / `crf` / `bitrate` / `target_size_mb` / `speed` / `resolution` / `slice`）的同时，开放受控原生直通 `video.native_flags` / `audio.native_flags`（仅拦截 `-i`、输出覆盖、`-f`、`-filter_complex` 等破坏路径安全与容器隔离的旗标），让精细参数原生透传，避免无意义的多层抽象扩张。
3. **透明编译追踪与全景诊断收集（`compile_trace` + `DiagnosticBundle`）**：
   - `compileTrial` 输出 `compile_trace`（记录每条派生 flag 与滤镜的生成理由），在 `--dry-run`、预览页与 `show` 中原样展示；
   - 所有跨层失败与异常严禁吞没根因，`details.diagnostic` 携带 `stage`（`probe | compile | preflight | pass1 | encode | measure | verify | commit`）、`exit_code`、`signal`、`command`（实际执行 argv）、`matched_rule`、剔除进度噪声后的 `stderr_excerpt`（≤ 4 KiB）、`log_path` 与 `reproduce_command`。

## 3. 系统不变量

- `docs/ffmpeg-knowledge.md` 必须保持纯领域中立，不得把特定内部实现细节写成通用 FFmpeg 规律；
- `native_flags` 严禁绕过 `output_is_input`、`output_exists` 或源文件只读约束（所有输入输出文件与容器格式仍由编译器锁定）。
