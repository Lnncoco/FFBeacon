# ADR-008：开源 FFmpeg 工具的实现经验

- 状态：提议（2026-11-19 评审：奇数尺寸改为偶数修正；错误形状统一为 `code/message/hint/details`；Windows 取消采用 `q` + `taskkill /T /F`。以 [`../interface.md`](../interface.md) 为准，正文保留来源记录）
- 日期：2026-11-19
- 背景：ADR-004 已定"命令行是唯一执行面"，ADR-005/006 已定移植 `ffmpeg-skill` 的四个脚本。本 ADR 补齐两者之间的空白：**别人是怎么把 ffmpeg 封装成可靠工具的**，哪些模式直接采纳、哪些只借设计、哪些明确禁用。
- 证据：14 个仓库，2026-11-19 快照。标"读源码"的路径来自仓库文件（未经逐行复核）；标"抽查"的是本轮直接 `curl` 核对过的。

## 1. 结论

1. **封装 ffmpeg 的难点不在命令构造，在四件"事后"的事**：拿进度、杀进程、清半成品、说清失败原因。成熟项目的差距几乎都在这里，而不是参数表。
2. **进度只有一种正确做法**：`-progress pipe:<n>` 的键值流。最流行的 GUI（LosslessCut）至今在解析 stderr 人性行，是可借鉴的架构、不该借鉴的细节。
3. **AI 工具面的经验与图形界面相反**：暴露面越小越好，工具越粗越好，闸门越硬越好。206 个工具的项目被作者自己砍到 18 个默认暴露，这是实测样本不是观点。
4. **我们的 Plan = `pending_confirmation` 设计，在 OpenChatCut 的审批闸门上得到了独立验证**：草稿会话、参数摘要绑定、一次性消费、人工为默认。这条不用改。

## 2. 调研对象与判定

| 项目                           | 类别         | 关键事实                                                                                      | 判定                              |
| ------------------------------ | ------------ | --------------------------------------------------------------------------------------------- | --------------------------------- |
| `mifi/lossless-cut`            | Electron GUI | execa **argv 数组**；stderr 解析进度；每任务 AbortController；SIGTERM→5s→SIGKILL；自带 ffmpeg | 架构采纳，进度细节不采            |
| `HandBrake/HandBrake`          | 桌面编码器   | 不走 CLI，直链 libhb；预设 JSON 编译进二进制，导入时校验编码器×容器                           | 执行方式不适用，预设校验采纳      |
| `paulpacifico/shutter-encoder` | Java GUI     | 拼 shell 字符串再正则拆引号；202 个硬编码 case；stderr 关键词判错                             | **反面教材**                      |
| `VERT-sh/VERT`                 | 浏览器 wasm  | `ffmpeg.wasm` worker；无本地二进制                                                            | 不作本地方案，尺寸修复技巧采纳    |
| `codeforreal1/compressO`       | Rust/Tauri   | `-progress - -nostats -loglevel error`；硬件编码器启动试编一帧并缓存；目标体积多轮候选择优    | **最贴近我们的实现**，多项采纳    |
| `HaveAGitGat/Tdarr`            | 服务端队列   | 扫描即入队；Job Report 默认末 200 行；启动清理残留任务                                        | 日志与启动清理采纳，Worker 池不采 |
| `Unmanic/unmanic`              | 服务端队列   | `pending/in_progress/processed`；暂停用进程树 SIGSTOP 并扣时；实时只推末 39 行                | 日志尾部策略采纳，全量入库不采    |
| `FFmate`                       | 服务端队列   | QUEUED→…→CANCELED；retry 一等字段；preset 用 UUID；写进度前查是否已取消                       | 多项采纳                          |
| `ffxpy`                        | 服务端编排   | 纯内存 job 态，重启即失；每 flow 一个 Semaphore                                               | **反面教材**（无持久化）          |
| `kajisho5/ffmpeg-skill`        | AI 工具      | 42 脚本派生 MCP、默认只广告 12；`ERROR_REASONS` 稳定码 + hint；拒绝 output==input             | 已是基础（ADR-005）               |
| `KyaniteLabs/kinocut`          | AI 工具      | 206 op，默认暴露 18，schema 22 KB vs 全量 178 KB；路径防护、参数夹取、错误不回显调用方值      | 工具面设计采纳                    |
| `mcp-video-editor`             | AI 工具      | 60 个平铺工具 + 手写 schema + 恒 `-y` + 原始 stderr                                           | **反面教材**                      |
| `ff-toolkit`                   | AI 工具      | 双份手写 schema；`extra_args` 让模型直接注入任意参数                                          | **反面教材**                      |
| `0xsline/OpenChatCut`          | 对话式编辑器 | 编辑先入草稿会话；审批绑定 args digest、一次性消费、默认人工；启动只露 9 个工具               | **我们的 Plan 闸门的外部验证**    |

## 3. 直接采纳

### 3.1 执行与进程

| 模式                                                                                  | 证据                                                       | 落到哪里                |
| ------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ----------------------- |
| argv 数组是唯一真源；人类可读的转义串只用于展示/复制，永不回灌执行                    | LosslessCut `src/main/ffmpeg.ts`（读源码）                 | Plan→argv 编译器        |
| 进程句柄集中登记，应用退出/窗口销毁时统一收割，不散落在各调用点                       | LosslessCut、compressO `media_process.rs`                  | Job runner              |
| 终止序列 SIGTERM → 等待（约 5s）→ SIGKILL；Windows 按**进程树**杀，不能只杀直接子进程 | LosslessCut（读源码，注释明确禁用 `process.kill`）         | Job runner              |
| 取消或失败后删除半成品输出，但先保留尾部 stderr                                       | compressO `ffmpeg.rs`                                      | Job runner + Diagnostic |
| 启动时把残留 `RUNNING/in_progress` 标为中断，不留幽灵任务                             | Tdarr `cleanupProcessor`、Unmanic `clear_tasks_on_startup` | Job store               |

### 3.2 进度与日志

| 模式                                                                                       | 证据                                           | 落到哪里                |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------- | ----------------------- |
| 用 `-progress pipe:1`（或 `pipe:2`）的键值流，不解析 `frame=... time=...`                  | compressO `core/ffmpeg.rs`；FFmate `ffmpeg.go` | 进度解析器              |
| 解析必须显式容错：负时间、`time=N/A`、>100%、缺 expected_size 一律忽略，不抛错             | LosslessCut `progress.ts`                      | 进度解析器              |
| 写进度前先查任务是否已被取消，是则立即 abort，避免"取消后又写回 RUNNING"的竞态             | FFmate `task.go`                               | Job runner              |
| 实时只推日志尾部（40–200 行），完整日志走文件/独立接口，不整包推                           | Tdarr（200 行）、Unmanic（39 行）              | `get_job_logs` 游标分页 |
| `-movflags +faststart` 在结束时重写 moov，进度会"卡在 100%"——UI 要区分"编码完成"和"收尾中" | LosslessCut `docs/troubleshooting.md`          | 进度状态机              |

### 3.3 能力与预设

| 模式                                                                  | 证据                              | 落到哪里                       |
| --------------------------------------------------------------------- | --------------------------------- | ------------------------------ |
| 硬件编码器能力靠**真编一帧**验证并缓存结果，不能只看 `-encoders` 列表 | compressO `hardware_encoder.rs`   | Capability Snapshot / `doctor` |
| 预设导入时校验编码器×容器组合，不信任文件内容                         | HandBrake `preset.c`              | Preset 校验                    |
| 预设用稳定 ID 引用，改名不破坏已有任务/计划                           | FFmate `preset.go`                | Preset store                   |
| 目标体积不是算出来就完事：多轮编码 + 候选文件择优保留                 | compressO `ffmpeg.rs`             | `export --max-mb`              |
| 奇数尺寸统一修 `trunc(iw*sar/2)*2`，在编译期而非失败后补救            | VERT `utils/ffmpeg.ts`、compressO | 编译器                         |

### 3.4 错误与防护

| 模式                                                                                  | 证据                                                                  | 落到哪里          |
| ------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ----------------- |
| 错误对象固定四段：`kind / code / reason / hint`，`hint` 只给"改哪个参数"，不给散文    | ffmpeg-skill `scripts/_contract.py:427+`（**抽查**）                  | Diagnostic 契约   |
| 拒绝 `output == input`；无显式 `overwrite` 时拒绝已存在路径                           | ffmpeg-skill `ERROR_REASONS`（**抽查**）、kinocut `ffmpeg_helpers.py` | 编译器 + 写入策略 |
| 错误消息**不回显调用方传入的值**（路径、编码器名），并设长度上限                      | kinocut `errors.py`                                                   | Diagnostic 序列化 |
| retry 是任务的一等字段（次数、下次入队时间），不是外层循环                            | FFmate `task.go`                                                      | Job 模型          |
| 每个工具声明自己的验证阶段（`verify: ["probe"]`）；没有视觉能力时必须明说"未检查像素" | ffmpeg-skill contract                                                 | Verification      |

### 3.5 AI 工具面

| 模式                                                                                                 | 证据                                                          | 落到哪里         |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ---------------- |
| 默认暴露面要小；全量工具用闭集 `operation` 收进家族工具                                              | kinocut 206→18；ffmpeg-skill 42→12                            | MCP `tools/list` |
| 工作流级工具自带 `--dry-run` 与**逐项** results（ok / verified / error / skipped），不是只回一个总结 | ffmpeg-skill `render.py` / `batch.py`                         | `run_experiment` |
| 审批绑定 `sessionId + runId + tool + argsDigest`，一次性消费，历史批准不复活，默认人工               | OpenChatCut `external-approval-gate.ts`                       | Plan 确认闸门    |
| tool schema 从代码派生并配防漂移测试；客户端传来的 schema 与规范值逐字段比对，不一致即拒             | ffmpeg-skill `test_contract.py`；OpenChatCut `tool-policy.ts` | MCP 适配层       |

## 4. 只借设计，不照抄

这些选择的成因是多机/多用户，单人本地工具照抄只会增加表面积。

| 做法                                              | 出处      | 为什么不全抄                                                               |
| ------------------------------------------------- | --------- | -------------------------------------------------------------------------- |
| CPU/GPU 四类 Worker 池、节点标签路由              | Tdarr     | 本机一个并发上限 + 一条队列足够；资源仲裁交给 Trial/Render 两类            |
| worker group、定时事件、库/标签过滤               | Unmanic   | 单人场景没有"库"这一层                                                     |
| Postgres `LISTEN/NOTIFY` 集群广播、离线客户端清账 | FFmate    | 单进程 Bun + SQLite，无集群                                                |
| 整份日志入库并提供下载接口                        | Unmanic   | 本地用磁盘日志文件，"打开完整日志"更直接                                   |
| 暂停 = 对进程树 SIGSTOP                           | Unmanic   | Windows 无 SIGSTOP；本产品暂停语义定为"任务边界暂停"，长任务只能取消后重跑 |
| 直链 libhb 而非 CLI                               | HandBrake | 我们用 CLI 作为唯一执行面（ADR-004），换来版本无关与可观测                 |

## 5. 明确禁用

| 禁用项                                | 出处                          | 后果                              |
| ------------------------------------- | ----------------------------- | --------------------------------- |
| 拼 shell 字符串再正则拆引号           | Shutter Encoder               | Windows 引号/管道必炸             |
| 按本地化 UI 名称做编码器分支          | Shutter Encoder               | 改一次翻译就崩                    |
| 用 stderr 关键词表判定错误类型        | Shutter Encoder               | ffmpeg 版本一变即失效             |
| 无条件 `-y`                           | mcp-video-editor、ff-toolkit  | 覆盖源文件无提示                  |
| 把模型给的 `extra_args` 原样拼进 argv | ff-toolkit                    | 有工具无边界，等于开放任意 ffmpeg |
| 几十到几百个平铺工具 + 手写 schema    | mcp-video-editor、ff-toolkit  | 上下文爆炸 + schema 必然漂移      |
| 错误里回显调用方原值                  | kinocut（其自身作为反例修复） | 注入面 + 上下文放大               |
| 只靠提示词要求"先确认"                | 多数项目                      | 模型换个说法即绕过                |
| 纯内存任务状态                        | ffxpy                         | 重启即失，无法复盘                |
| ffmpeg.wasm 承载长时 4K 任务          | VERT                          | 性能不可接受，仅作降级演示        |

## 6. 对我们四个核心件的具体要求

1. **编译器**：纯函数 `Plan → argv[]`；`output == input`、奇数尺寸、容器×编码器不兼容在编译期拒绝；转义串仅作展示。
2. **Runner**：一个进程登记表；`-progress pipe:1` 读流；SIGTERM→超时→SIGKILL（Windows 进程树）；取消/失败删半成品、留尾部日志；启动清理残留 RUNNING。
3. **Diagnostic**：`kind/code/reason/hint` 四段 + 命中规则 + `repair_plan`；hint 只给类型化补救；不回显调用方值；日志按游标分页取。
4. **工具面**：`run_experiment` 仿 `render.py`——一次调用跑一批，逐项 results，支持 dry-run；Plan 闸门沿用 args digest + 一次性消费 + 默认人工。

## 7. 待验证（并入 ADR-006 的 spike）

1. **Windows 进程树终止**：`Bun.spawn` 拿到 pid 后，`taskkill /T /F` 是否足以覆盖 ffmpeg 的硬件加速子进程；POSIX 侧验证进程组 kill。
2. **试编一帧的成本与可靠性**：NVENC/QSV/VAAPI 各跑一次单帧试编需要多久，缓存键应该包含什么（驱动版本？）。
3. **faststart 收尾期**：确认 `-progress` 在 moov 重写阶段是否还有输出，以此决定 UI 的"收尾中"状态如何触发。

## 8. 与既有 ADR 的关系

| 文档         | 影响                                                         |
| ------------ | ------------------------------------------------------------ |
| ADR-004      | 不改变"CLI 是唯一执行面"，补上执行面的具体工程约束           |
| ADR-005      | 不改变移植范围；错误契约与 verify 语义以本 ADR §3.4 为准细化 |
| ADR-006      | 新增 §7 的三条 spike                                         |
| ADR-007      | 无影响                                                       |
| ADR-003 §3.4 | 本 ADR §3.5 的闸门证据是该节的独立验证                       |
