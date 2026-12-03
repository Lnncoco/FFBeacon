# 开发路线图（M10–M13）

本文件保留**当前待实施的里程碑任务包**。目标规范以 [../spec.md](../spec.md)、[../design.md](../design.md)、[../ffmpeg.md](../ffmpeg.md) 与 [decisions/](decisions/) 为准；每个里程碑闭环验收后，结项记录写入 `rounds/` 并从下表核销。

> **当前代码基线**：已完成单文件探测/试编码/审查/交付主闭环（契约 v4 / DB v5）及 `infra/`、`pages/`、`hooks/` 目录分层整理。

> **执行 AI 版本门禁与不可跨步协议**：
> 1. 每次只认领**单一里程碑批次**（按 `M10-A → B → C → D → E → M11-0 → M11-1..6 → M12 → M13` 顺序），严禁在同一个改码批次里跨阶段混改；
> 2. **M10 严格冻结契约与存储**：保持 `PARAMS_CONTRACT = 4`（含 `audio.channels = 'stereo'` 默认）与 `DB_SCHEMA_VERSION = 5`，不得提前删库或切换 `audio.channels = 'source'`，否则现有哈希单测会失真；
> 3. **M11-0 必须独立闭环**：先切换 `StateStore` + `presets.json` 并跑通全量现有 core 测试，再开启 M11-1~6；
> 4. **M12-1 统一切换 `PARAMS_CONTRACT = 5`**：同步切换 `audio.channels = 'source'`、`trim.duration_ms` 与容器默认 `faststart`。

---

## M10：P0/P1 缺陷清零与架构边界收敛（优先）

目标：基于现有 SQLite v5 基线，不引入破坏性存储变更，优先清零全仓审查定位的正确性 Bug、安全竞态与分层越界（含全部 FFmpeg 命令收口进 `packages/ffmpeg`）。逐条整改位置见 [review.md](review.md)。

| 批次  | 范围              | 核心内容                                                                                                                                                                                                                                                                                                                                                                                                                         | 验收标准                                                                                       |
| ----- | ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| M10-A | FFmpeg / Contract | `probe.ts` 修复 `nv12`/`nv16` 位深误判；`compiler.ts` 修复 SAR `-2` 畸变、双 `scale` 并为 MP4 HEVC 补齐 `-tag:v hvc1`；`params.ts` 修复 copy 音轨 bps→kbps 换算、选中音轨、无音轨扣码率与裁剪时长；补全 `advanced` 按编码器校验；**将 `metrics`/`thumbnail`/`doctor` 的 FFmpeg 命令拼装统一收口进 `packages/ffmpeg`，补齐 `contract ↔ ffmpeg` 映射防漂移单测**                                                                   | 编译器/契约单测全覆盖；`nv12` 返回 8-bit；SAR 4:3 输出 960×480；`apps/core` 零手写 FFmpeg flag |
| M10-B | Server / Runner   | 修复 `tmp.ts` `.partial` 前导点误删与盲区；`runner.ts` 改为 CAS 后 `commitOutput`、度量落库 `child_pid`、Pass 1 进度与日志分离、passlog `finally` 清理、10s `unreleased`；修复 `metrics.ts` HDR 单侧 tonemap 与跨分辨率跳过；修复 `verify.ts` 复用 `output_media_id` 与 HDR `none` 10-bit；修复 `suggest.ts` 死锁 `libx264`；修复 `doctor.ts` `256x144` 与错误归因；新增 `scripts/build-exe.ts` 统一前端打包与编译期 commit 注入 | 取消不留输出；HDR 度量无二次失真；`ffbeacon.exe` `commit` 非空                                 |
| M10-C | 服务端架构边界    | 将 `routes/events`/`pin`/`presets`/`ffmpeg-install` 与 `app.ts` `infoHandler` 下沉 `service/`；`pin` 触发 SSE；`app.ts` 按 `(method,path)` 绑鉴权；`presets` 写库更新 `seq`；`db.ts` 建表成功后再写 `schema_version`                                                                                                                                                                                                             | 路由零 `db`/`repo` 导入；鉴权不依赖路由顺序                                                    |
| M10-D | CLI / MCP         | 修复 `commander.ts` 参数顺序与 `start` 别名；`config path` 守信封与 `--portable`；根命令禁多余参数；`request.ts` 区分 `timeout`；拒绝负超时与显式空串；修复 `mcp/server.ts` 会话关闭泄漏与 `cancel` 信封                                                                                                                                                                                                                         | `config bogus` 报错；`start` 可用；MCP 无泄漏且返回统一信封                                    |
| M10-E | Web Bugs 与收敛   | 修复 `source-panel` 过时 HDR 文案、`TaskQueue` SSIM 死代码、`RunPanel` 并发计数写死 1、`paramsDraft` 漏 `target_size_mb`/`hwaccel`/`tonemap`、`.stage` 深色白边、`SourcePicker` 换行溢出；组件取数/提交收拢至 `hooks/`，统一状态字典与格式化                                                                                                                                                                                     | 队列正确显示 SSIM 与并发数；导入 JSON 不丢字段；展示组件无直接 `api.ts` 调用                   |

---

## M11：彻底去 SQL 化（`StateStore` + `presets.json`）与 Agent-First 工具链

目标：按 [ADR-001](decisions/ADR-001-file-store-over-sqlite.md) 率先卸下 SQLite 与 SQL 迁移包袱，建立纯文件 + 内存索引 `StateStore`，随后按 [ADR-002](decisions/ADR-002-agent-first-cli.md) 落地 Vercel/Poehnelt 风格的 AI 优先 CLI、目录选片与探测/切片工具链（规范见 `spec.md` §3.1、§3.4、§5.1–§5.2、§5.9）。

| #   | 工作项                              | 验收标准                                                                                                                                                                                                                                                                                      | 触点                                                                                                             |
| --- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| 0   | **去 SQL 化与旧库自动迁出**         | 用 `server/store/`（内存 `Map` 索引 + `writeJsonAtomic` 分片 `tasks/<id>.json` / `media.json` / `meta.json` + 进度 3s 节流快照 + Windows 重命名重试）及外部 `presets.json` 彻底替换 `db.ts` / `repo/`；启动自动无损迁出旧 `db/ffbeacon.db`；可选引入纯 JS `p-limit` 管控探测并发              | `infra/fs-json.ts`、`infra/presets-store.ts`、`server/store/*`、`server/serve.ts`                                |
| 1   | 独立领域知识库、`schema` 与诊断包   | 内置独立通用知识库接口 `knowledge`（`embed/knowledge/*.md`，`/api/knowledge` + CLI + MCP）；用 Zod 4 `z.toJSONSchema()` 输出 `schema --brief`；补齐 `guide --json`、`explain`、编译轨迹 `compile_trace` 与全阶段去噪 `DiagnosticBundle`（`stage`+`stderr_excerpt`+`command`）                 | `docs/ffmpeg-knowledge.md`、`scripts/build-embed.ts`、`contract/schema.ts`、`cli/actions.ts`、`server/runner.ts` |
| 2   | 薄映射 CLI、原生透传与三权分离      | 支持位置参数、`--crf`/`--res`/`--hw`/`--slice` 快捷参数、`--preset` + JSON/stdin 叠加、受控原生透传 `--ffmpeg-args`/`native_flags`、`--dry-run`、四问摘要、`--fields` 裁剪、示例优先 `--help`、防幻觉校验与非 TTY 禁阻塞                                                                      | `contract/params.ts`、`contract/command.ts`、`packages/ffmpeg/src/compiler.ts`、`cli/actions.ts`                 |
| 3   | `scan` 与精确选片 `probe`（含 SMB） | 新增 `scan` 命令与 `/api/scan`（含 `bpp` 压缩价值初筛 `compress_advice` 与聚类）；`probe`/`trial` 支持 `--dir` + `--files` 精确选中目录子集文件；补全视频流码率/profile/字幕/章节字段；**全面验证 UNC/SMB 共享路径（含 `[...]` 方括号、空格、中文、并发降至 2、`60s` 超时与防 Glob 误解析）** | `contract/media.ts`、`service/fs.ts`、`service/probe.ts`、`ffmpeg/probe.ts`                                      |
| 4   | `inspect` 深度诊断                  | 新增 `--section keyframes,bitrate,crop,loudness`（I 帧 GOP、1s 码率分布、`cropdetect` 有效画面、`ebur128` 响度/真峰）；`inspect` 强制校验绝对路径                                                                                                                                             | `contract/inspect.ts`、`service/inspect.ts`、`packages/ffmpeg`                                                   |
| 5   | 多点切片试编与抽帧对比              | 新增 `TrialSlice`（支持 `--slice 3x10s` 多点采样、不入 `params_hash`）；切片度量源侧 `-ss` 成品从 0 读且记录 `ssim_min`/`psnr_min`；新增 `GET /api/tasks/:id/frames`（`hstack` 并排图）；`--auto` 联动                                                                                        | `contract/trial.ts`、`ffmpeg/compiler.ts`、`service/metrics.ts`、`runner.ts`                                     |
| 6   | `raw` 与 MCP 对齐                   | `rawDataSchema` 内联返回有界 `stdout`（256 KiB）；MCP 补齐 `info`/`guide`/`explain`/`presets`/`scan`/`inspect` 与缺失参数，全量过防漂移测试                                                                                                                                                   | `contract/raw.ts`、`contract/mcp.ts`、`mcp/server.ts`                                                            |

---

## M12：目标文件夹批处理与批量交付流（契约 v5）

目标：在免 SQL 迁移的 `StateStore` 上直接增加 `batch_id`/`slice` 实体字段，打通文件夹级批量生成草稿、队列防撞、以及人类一键批量确认/驳回的后端闭环（规范见 `spec.md` §3.5–§3.7、§4）。

| #   | 工作项             | 验收标准                                                                                                                                                                                                                                        | 触点                                                           |
| --- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| 1   | 契约 v5 语义落地   | 递增 `PARAMS_CONTRACT = 5`：落地 `audio.channels='source'`、`trim.duration_ms`、`faststart` 按容器自动默认；`StateStore` 支持 `batch_id` 与 `slice` 内存索引及原子持久化                                                                        | `contract/constants.ts`、`contract/params.ts`、`server/store/` |
| 2   | 批量 `render` 草稿 | 新增 `POST /api/render/batch` 与 CLI `render --dir [--files] / --files / --from-trials / --batch-file`；共享 `batch_id`；`from-trial` 剥离 `slice` 交付全片；批内与跨任务路径防撞；**支持 SMB 源本地临时编码 + CAS 后跨卷提交及共享写权限预检** | `contract/render.ts`、`service/render.ts`、`server/runner.ts`  |
| 3   | 批量确认与驳回     | 新增 `POST /api/tasks/batch/confirm` 与 `POST /api/tasks/batch/reject`（`human_only`，UI cookie 单写队列原子校验）                                                                                                                              | `contract/render.ts`、`service/review.ts`、`routes/review.ts`  |
| 4   | 原子批量取消与筛选 | 新增 `POST /api/tasks/cancel` 原子取消；`status` 支持 `--status` 与 `--batch`；`wait` 改用单次 `GET /api/tasks?ids=...`                                                                                                                         | `service/cancel.ts`、`service/tasks.ts`、`cli/wait.ts`         |

---

## M13：人类控制台审阅与交互升级

目标：让人在网页控制台直观审阅整批文件夹推荐方案、一键批量确认、随时切片试看并优雅预览各类封装格式（规范见 `design.md` §7）。

| #   | 工作项                   | 验收标准                                                                                                                                                                                                                     | 触点                                                                                     |
| --- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| 1   | 队列批方案审阅与一键确认 | `TaskQueue` 选中 `draft` 时显示「批量确认」「批量驳回」；新增按 `batch_id` 聚合的批方案审阅卡/确认弹窗（源总大小→预计输出总大小、目录/覆盖冲突、参数摘要、代表切片预览）                                                     | `components/task-queue.tsx`、新批量审阅弹窗                                              |
| 2   | `TaskDialog` 审阅增强    | 展示 `detail.media` 源事实、`describeExpanded` 参数表、`derived_from_task_id` 跳转与同组预览、运行中进度条/速度/ETA、目录选择器、确认/驳回后「下一条待确认」流转                                                             | `components/task-dialog.tsx`、`components/source-picker.tsx`                             |
| 3   | 对照、抽帧图与 MKV 回退  | `CompareDialog` 增加「原片」基准列、节省比与并排抽帧图（`/api/tasks/:id/frames`）；非 mp4/webm 或 `<video onError>` 自动回退缩略图 + `POST /api/*/open`「打开文件/打开目录」按钮                                             | `components/compare-dialog.tsx`、`components/source-panel.tsx`、`server/routes/media.ts` |
| 4   | 新建页双分支与快速切片   | `NewView` / `TrialForm` 显式区分「智能压缩」与「无损直通」双模式；主区提供「快速切片试编（10s/15s/当前位置）」默认开启切片 SSIM 与外推全片体积展示；`BatchMediaView` 支持点击行预览单文件与推荐；`guide` 改 SPA 内跳转保草稿 | `pages/new-page.tsx`、`components/trial-form.tsx`、`components/source-panel.tsx`         |
| 5   | 响应式与中文错误收口     | 390/768/1440 三档零横向滚动（修复队列/批表最小宽与 768 双栏断点）；`fs` 与队列错误码全部中文短语化                                                                                                                           | `task-queue.tsx`、`source-panel.tsx`、`lib/fieldIssues.ts`                               |
