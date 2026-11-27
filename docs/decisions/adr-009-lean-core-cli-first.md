# ADR-009：内核极简，AI 接入面以 JSON CLI 为主

- 状态：提议（取代 ADR-002 的实体模型、修订 ADR-003 的"MCP 为唯一 AI 接入面"；2026-11-19 评审修订见 §12）
- 日期：2026-11-19
- 背景：界面只为"查看情况 + 用户侧操作"；AI 只负责监控、处理、配置参数。内核不应包含任何 AI 逻辑与 AI 界面。

## 1. 结论

1. **实体折叠成一张 `tasks` 表**：`trial / render` 两种任务（`probe` 只写 `media`），7 个状态（含 `rejected`）。不再有 Plan / Experiment / Trial / Job 四层。
2. **内核零 AI**：没有 provider 适配、没有 agent loop、没有对话 UI、没有提示词存储。AI 能力 100% 在外部 agent。
3. **AI 接入面 = JSON CLI（V1）**，HTTP API 为其底层；MCP 作为同一服务的薄封装后置，不阻塞主线。
4. **临时产物免确认，交付产物必确认**：trial 写临时目录，同一 parent 组保留最近一次，组关闭或 24h 后清理；render 只能是 `draft`，由人在网页确认后入队。
5. 三个适配器共用一个 service 层：**Web UI / CLI / MCP**。任何一方都不直接写 SQLite。
6. **接口按 AI 优先设计**：契约自描述、输出稳定可解析、人的审查结果机器可读。具体字段与状态见 [`../interface.md`](../interface.md)。

## 2. 为什么 CLI 优先于 MCP

| 维度         | JSON CLI                                                          | MCP                                     |
| ------------ | ----------------------------------------------------------------- | --------------------------------------- |
| 能用的客户端 | 所有能执行 shell 的 agent（Claude Code、Cursor、Cline、自写脚本） | 仅 MCP 客户端，是前者的子集             |
| 实现风险     | 参数解析 + HTTP 调用，无协议依赖                                  | Bun 上的 SDK 行为需 spike（ADR-006 §6） |
| 调试         | 人可以直接跑同一条命令复现 AI 的操作                              | 需要协议层工具                          |
| 契约维护     | 一份 `--json` schema + 退出码                                     | schema + 协议握手 + 会话                |
| 增量成本     | 约 0.5 人日                                                       | 约 1 人日 + spike                       |

MCP 的收益（工具发现、结构化调用）在单机 7 个工具的场景里并不显著。**先把 CLI 做稳，MCP 只是在它上面套一层 200 行的协议适配。**

## 3. 数据模型

```
media(id, path, fingerprint, facts_json, probed_at)
tasks(id, seq, kind, status, source, source_fp, media_id, output,
      params_json, params_hash, argv_json, parent_id,
      progress, phase, metrics_json,
      error_code, error_message, error_details_json, log_path,
      created_by, created_at, started_at, finished_at)
```

- `kind`：`trial | render`；`probe` 同步执行，只写 `media`，不落 `tasks`
- `status`：`draft | rejected | queued | running | done | failed | canceled`
- `seq`：全局单调序列，代替行内 `rev`，供轮询、SSE 与 UI 收敛
- `media_id`：trial/render 必须关联一次 probe 结果
- `parent_id`：一次调参产生的多个 trial 归于同一组
- `created_by`：`user | cli | mcp:<client>`，用于审计

## 4. CLI 面（V1 的全部 AI 能力）

```
ffbeacon serve                          # 启动服务，打印 URL 与本地 token
ffbeacon doctor [--json]                # 编码器/滤镜/硬件可用性
ffbeacon probe <path> [--json]          # 媒体事实
ffbeacon presets [--json]               # 人类建的预设
ffbeacon guide [--topic <name>]         # 输出机制说明（即 docs/knowledge/ffmpeg-model.md）
ffbeacon trial --source <p> --params <json|@file> [--parent <id>] [--json]
                                        # 批量创建 trial，立即返回 id 列表
ffbeacon status [--parent <id> | --id <id>] [--json] [--watch]
ffbeacon log <id> [--tail N] [--json]
ffbeacon render --source <p> --params <json|@file> [--json]
                                        # 只创建 draft，不执行
ffbeacon cancel <id> [--json]
```

规则：

- **无参数运行等价于 `serve` 并打开默认浏览器**（双击即用）；已有实例在跑时只打开浏览器，不重复起内核；`--no-open` 供桌面壳与自动化使用。
- **没有 `confirm` 命令**。确认只在网页发生，命令行无法区分"人"和"AI"。
- CLI 是 HTTP 客户端，不直接操作数据库；服务未启动时报错并提示 `ffbeacon serve`。
- 统一 JSON 信封：`{ok, data, warnings, error: {code, message, hint}}`。
- 退出码：`0` 成功、`1` 用法错误、`2` 未找到、`3` 服务不可达、`4` `wait` 超时、`5` 服务端内部错误。
- 批量命令逐项返回结果，单项失败不中断整批。

### 4.1 参数面：不重命名，也不假装全覆盖

CLI 既不是 ffmpeg 的透传，也不是另一套 DSL。规则是：**参数名与取值沿用 ffmpeg，封装只增加"任务"这一层。**

| 层       | 内容                                                                                                                                                        | 处理                                     |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| 一等字段 | codec、crf/bitrate、preset、scale、fps、audio、container、faststart、trim                                                                                   | 类型化、校验、UI 可编辑                  |
| 逃生口   | `--arg <单个 argv token>`（可重复），只收白名单标志：`-x264-params`、`-x265-params`、`-tune`、`-profile`、`-level`、`-g`、`-pix_fmt`、`-movflags`、颜色标记 | 逐条记录、进入 argv、UI 显示为"高级参数" |
| 不支持   | 任意 filtergraph、多输入、网络协议、pipe                                                                                                                    | 编译期拒绝，错误 hint 指向可用字段       |

预期覆盖：单输入单输出压缩的绝大多数场景（含调 x264/x265 细参）在一等字段 + 逃生口内完成。

ADR-008 §5 禁止的是"未经校验、原样拼入的 `extra_args`"；这里的 `--arg` 是白名单、逐条、仍然进入任务模型与审计，不构成透传。

**可穿透保证**（排查不受封装影响）：

- 每个任务落库 `argv_json`（编译后的完整命令）与原始 stderr 日志文件。
- `ffbeacon show <id> --argv` 与界面"复制命令"输出可直接在终端复现。
- 错误分类只做归类，不替换原文；日志永远是 ffmpeg 原话。
- 疑难问题可以绕过我们，用同一条命令直接跑 ffmpeg 对比。

### 4.2 ffmpeg 从哪来：预留 `bin/`，不打包

查找顺序：

1. 配置项 `ffmpeg.path`（界面选文件，或 `ffbeacon config set`）
2. 可执行文件旁的 `bin/ffmpeg(.exe)` 与 `bin/ffprobe(.exe)`
3. 系统 `PATH`

约定：

- `ffmpeg` 与 `ffprobe` 必须来自同一构建（版本一致）；`doctor` 校验并显示两者版本。
- 找不到时服务照常启动，任务入口置灰并在界面顶部提示；不崩溃、不静默失败。
- 不打包二进制：产物小、避免 GPL 分发义务、复用用户已有的硬件加速构建、省去四平台更新负担。
- `doctor` 显示路径、版本、构建开关（`--enable-gpl`、`--enable-nvenc` 等）与缺失编码器，是"这台机器能做什么"的唯一事实来源。

目录形态：

```
FFBeacon/
  ffbeacon(.exe)
  bin/ffmpeg(.exe)  bin/ffprobe(.exe)   # 可选，优先于 PATH
  data/                                # 程序自建：db、logs、tmp
```

## 5. REST 面（UI 使用）

`POST /api/probe`、`GET /api/tasks`、`POST /api/tasks`、`POST /api/tasks/:id/confirm`、`POST /api/tasks/:id/cancel`、`GET /api/tasks/:id/log`、`GET /api/events`（SSE）、`GET /api/presets`、`GET /api/doctor`。

CLI 调用的就是同一组端点（除 `confirm` 外）。**service 层是唯一实现，CLI/MCP 都只是编解码。**

### 5.1 两侧看到的是同一行数据

一致性不靠"两边都实现一遍"，靠**只有一个实现**：

| 机制         | 做法                                                                             |
| ------------ | -------------------------------------------------------------------------------- |
| 单一写入方   | 只有服务进程写 SQLite；CLI/MCP 全部是 HTTP 客户端，没有任何本地状态              |
| 单一业务实现 | 每个动作只有一个 service 函数；适配器只负责解析入参与序列化，不含判断            |
| 单一视图模型 | `TaskView` DTO 同时是 REST 响应、`--json` 输出、SSE 事件载荷                     |
| 单调序列     | 每次写入在同一事务内分配全局 `seq`；SSE 事件携带 `seq`，UI 丢弃过期事件          |
| 同源审计     | `created_by`、原始 `params_json`、编译后的 `argv_json` 全部落库，UI 详情直接展示 |
| 一致性测试   | 同一动作分别走 REST 与 CLI，断言两边输出的 DTO 逐字段相等                        |

三条禁止：

- CLI **不得**自行计算进度或状态，只能读服务端返回值。
- UI **不得**维护与数据库不同的状态机；本地只做渲染缓存，按 `seq` 收敛。
- 校验**不得**写在适配器里，否则两端规则必然漂移。

因此用户不需要"处理 AI 做的事"：AI 创建的 trial 和用户自己创建的 render 出现在同一个队列里，只多一个来源标记；草稿出现在待确认区，等待的是同一个确认动作。用户在界面上取消某个 AI 发起的任务后，AI 下一次 `status` 读到的就是同一行的 `canceled`。

## 6. AI 的典型一轮（外部 agent 视角）

```
ffbeacon probe "/v/a.mp4" --json
ffbeacon trial --source "/v/a.mp4" \
  --params '[{"crf":20},{"crf":23},{"crf":26}]' --json
ffbeacon status --parent t_8f3a --json        # 轮询
ffbeacon render --source "/v/a.mp4" --params '{"crf":22}' --json
# 用户在 http://127.0.0.1:7701 点"确认"
ffbeacon status --id r_1c9e --json
```

"AI 监控"= 轮询 `status` + `log --tail`。没有推送需求，也不需要会话。

## 7. 内核仍然必须自带的（不属于 AI 逻辑）

- 能力快照（`doctor`）与 probe 归一化
- Plan→argv 编译器（纯函数）
- Runner：`Bun.spawn` 数组参数、`-progress pipe:1`、取消、清理
- 错误分类与 `Diagnostic`（`code/message/hint/details`）
- 确认闸门与审计字段 `created_by`
- SSE 进度推送

## 8. 明确不做（V1）

- 不做 LLM 调用、对话界面、会话持久化、提示词管理
- 不做 Experiment 实体、预算三件套、复杂度外推、EncoderLedger
- 不做 CLI 的 confirm、不做 MCP 的强制依赖
- 不做多用户、插件系统、集群调度

## 9. 工作量

| 项                                      | 估时      |
| --------------------------------------- | --------- |
| 骨架（serve + 静态页 + SQLite + tasks） | 0.5 d     |
| Runner（spawn / progress / SSE / 取消） | 1 d       |
| probe + doctor + presets + guide        | 0.5 d     |
| Web UI 三块                             | 1.5 d     |
| CLI（HTTP 客户端 + JSON 信封 + 退出码） | 0.5 d     |
| trial 指标（SSIM/PSNR/体积）+ 清理      | 1 d       |
| 打包与收尾                              | 0.5 d     |
| **合计**                                | **5.5 d** |

MCP 适配器（可选，0.5–1 d）在 CLI 稳定后追加。评审后 V1 重估约 8 人日，明细见 [design.md §9](../design.md)。

## 10. 与既有 ADR 的关系

| 文档    | 影响                                                                        |
| ------- | --------------------------------------------------------------------------- |
| ADR-002 | 实体模型（Experiment/Trial 一等）由本文档取代；"实验是领域工作"的判断仍成立 |
| ADR-003 | §4 工具面改为 CLI 命令；§3.2 轮询保留；§3.4 服务端强制保留                  |
| ADR-004 | 不变                                                                        |
| ADR-005 | 不变；移植范围照旧                                                          |
| ADR-006 | MCP SDK spike 降级为"MCP 适配器启动前再做"                                  |
| ADR-007 | 不变；`guide` 命令即机制文档的投递口                                        |
| ADR-008 | Runner 与工程约束继续适用；错误形状与奇数尺寸以 §12 为准                    |

## 11. 反转条件

- 若目标用户的 agent 客户端普遍不能执行 shell → 恢复 MCP 为第一接入面。
- 若 CLI 的轮询在真实任务上明显笨重（agent 每轮都超时）→ 增加 `status --watch --until done`，仍不引入会话。
- 若确认闸门被证明阻碍正常使用（用户希望 AI 直接交付）→ 不是去掉闸门，而是增加"预授权范围"（如仅限某目录/某预设），权限仍由服务端执行。

## 12. 评审修订（2026-11-19）

以下结论已与 [`interface.md`](../interface.md) 对齐，正文保留原样以便追溯：

| 项         | 原结论                  | 现结论                                          |
| ---------- | ----------------------- | ----------------------------------------------- |
| 状态数     | 6                       | 7（含 `rejected`）                              |
| 任务实体   | `probe` 也是 kind       | `probe` 只写 `media`；`kind = trial \| render`  |
| trial 产物 | 跑完即删                | 同一 parent 组保留最近一次，组关闭或 24h 后清理 |
| 版本字段   | 行内 `rev`              | 全局 `seq`                                      |
| 确认       | 仅网页、未绑定参数      | 网页 + `params_hash` 绑定 + 一次性消费          |
| 退出码     | 4 = 内部错误            | 4 = `wait` 超时，5 = 内部错误                   |
| 错误形状   | `kind/code/reason/hint` | `code/message/hint/details`                     |
| 探测闸门   | ADR-003 声明            | trial/render 必须落 `media_id`                  |
| 配置写入   | `ffbeacon config set`   | CLI 只读；界面写 `config.json`                  |
| 交付路径   | 未定义默认命名          | 默认 `.ffbeacon` 后缀；禁止 `output == input`   |
| 工时       | 5.5 d                   | 约 8 d（含契约收口与 Windows 取消）             |
