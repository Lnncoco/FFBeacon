# FFBeacon 规范契约

- 状态：目标契约（2026-11-28）
- 本文是字段、状态、命令、端点、错误码的唯一定义处。`design.md` 只讲范围与理由，`plan.md` 只讲实现状态。

## 1. 通用约定

### 1.1 版本

| 版本字段            | 含义                         | 何时递增                   |
| ------------------- | ---------------------------- | -------------------------- |
| `schema`            | 信封契约版本                 | 信封结构破坏性变更         |
| `params_contract`   | 参数语义与编译器映射版本     | 字段语义、默认值、映射变化 |
| `compiler_version`  | argv 编译器版本              | 编译结果变化               |
| `capability_digest` | 本机能力快照摘要，不含时间戳 | 能力集合变化               |

新增字段不递增版本；删除、重命名、语义变化才递增。

### 1.2 输出信封

```json
{"schema":1,"ok":true,"data":{},"warnings":[],"error":null}
{"schema":1,"ok":false,"data":null,"warnings":[],
 "error":{"code":"...","message":"...","hint":"...","details":{}}}
```

- CLI 非 TTY 时默认 JSON；TTY 下默认表格。`--json` 只用于在 TTY 下强制机器输出。
- 错误只有一种形状：`{code, message, hint, details}`。CLI、REST、SSE、日志共用。
- `message` 不回显调用方传入的值；`hint` 只给类型化补救；`details` 放结构化补充（退出码、stderr 尾部路径、字段名），不放原始输入。
- 任务进入 `failed` / `canceled` / `rejected` 是数据，不是命令失败。

### 1.3 退出码

| 码  | 含义                                                                                                                                  |
| --- | ------------------------------------------------------------------------------------------------------------------------------------- |
| 0   | 命令执行成功；任务进入 `failed`/`canceled`/`rejected` 属于数据，不是命令失败；`wait` 遇到草稿也返回 0（响应带 `pending_review:true`） |
| 1   | 其余命令错误：用法、参数、鉴权、状态冲突、执行失败；`verify` 未通过                                                                   |
| 2   | `not_found`                                                                                                                           |
| 3   | `server_unreachable`                                                                                                                  |
| 4   | `timeout`（含 `wait` 超时）                                                                                                           |
| 5   | `unknown`（契约不匹配等内部错误）                                                                                                     |

### 1.4 权限矩阵

| 动作                                                                            | AI（CLI/MCP）           | 人（界面）                |
| ------------------------------------------------------------------------------- | ----------------------- | ------------------------- |
| probe / inspect / doctor / presets 读取 / suggest / status / show / log / guide | ✅                      | ✅                        |
| 创建 trial（含 `--auto`）                                                       | ✅                      | ✅                        |
| 创建 render 草稿                                                                | ✅                      | ✅                        |
| 确认 / 拒绝草稿                                                                 | ❌                      | ✅（仅浏览器会话）        |
| 取消任务                                                                        | ✅（含他人发起）        | ✅                        |
| 读取配置（`config get` / `info`）                                               | ✅                      | ✅                        |
| 修改全局设置（写 `config.json`）                                                | ❌                      | ✅                        |
| 预设定稿（创建/修改/删除）                                                      | ❌                      | ✅                        |
| 一键获取 ffmpeg（`/api/ffmpeg/install`）                                        | ❌                      | ✅（仅浏览器会话）        |
| `raw` 诊断透传                                                                  | ✅（仅 Bearer token）   | ❌（界面不提供）          |
| 文件选择 / 源与产物预览（`/api/fs`、`/api/*/file`、缩略图）                     | ✅（Bearer token）      | ✅（UI cookie，主要入口） |
| 清理 trial 临时产物                                                             | ✅（REST，无 CLI 命令） | ✅（队列按钮）            |
| 删除任务记录                                                                    | ❌                      | ❌                        |

`created_by` 只用于审计，不参与授权；取消是可恢复操作，因此不按发起人限制。

## 2. 运行时

### 2.1 发布与启动

- 发布物是单个 `ffbeacon.exe`，内嵌 Bun 运行时与 `embed/` 静态资源（构建时由 `apps/web/dist` 复制）。
- 无参数运行 = `serve` 并打开窗口；已有实例在跑时只打开窗口。
- 窗口优先用本机 Edge/Chrome 的 app 模式（`--app=<url>`，无地址栏的独立窗口）；检测不到或启动失败回退系统默认浏览器。`FFBEACON_OPEN=browser` 强制默认浏览器；`--no-open` 完全不打开，供自动化。
- 服务只监听 `127.0.0.1`。
- web 资产缺失（源码运行未构建）不阻塞启动：API、CLI、SSE 照常可用；`/` 与静态路径返回内置占位页（说明 headless 模式与构建方法），不自动打开窗口，启动日志给出警告。JSON 启动信封带 `web_assets: false`。打包后的 exe 始终内嵌资产，不会进入该状态。

### 2.2 单实例与服务发现

启动后写 `<数据目录>/server.json`：

```json
{
  "schema": 1,
  "port": 7701,
  "token": "...",
  "pid": 1234,
  "boot_id": "...",
  "started_at": "...",
  "version": "...",
  "params_contract": 4
}
```

- 数据目录下 `server.lock` 为独占锁。锁被持有时读 `server.json`，请求 `GET /api/info` 校验 `boot_id` 与 pid：存活则只打开窗口，进程已死则接管。
- CLI 查找顺序：`FFBEACON_SERVER` 环境变量 → 默认数据目录的 `server.json` → `--portable` 时可执行文件旁 `data/server.json` → 默认端口 `7701`。
- 候选必须用公开 `GET /api/info` 探活，并与文件中的 `boot_id` 和 pid 完全匹配后才采用其 token。
- 全部不活返回 `server_unreachable`；实例活着但没有匹配的 `server.json` 返回 `unauthorized`。陈旧文件不会遮蔽活实例，也不会把 token 发给别的进程。

### 2.3 端口

- 默认 `config.server.port = 7701`。
- 未显式传 `--port` 且端口被占用：绑定系统分配端口，把实际端口写回 `server.json`。
- 显式 `--port` 被占用：返回 `port_in_use`，不自动改端口。

### 2.4 鉴权

- **CLI**：`Authorization: Bearer <token>`。token 只存在于 `server.json`，每次启动重新生成。
- **UI**：`GET /` 在本地同源请求上下发 `HttpOnly; SameSite=Strict` 会话 cookie；受保护 REST 与 SSE 都用 cookie。token 不进 URL。
- `GET /api/info` 的公开最小形状不需要凭据；`?full=1` 需要 Bearer 或 UI cookie。
- 请求带 `Origin` 时必须等于 `http://127.0.0.1:<port>`，否则 403；`Host` 同样限定本地地址。
- confirm / reject 仅接受 UI 会话 cookie；Bearer 调用返回 `human_only`。
- 服务重启后旧 cookie 失效，前端收到 401 自动刷新一次。
- `server.json` 在 POSIX 上以 `0600` 写入；Windows 依赖数据目录的用户级 ACL；`--portable` 目录可能被共享，`info.config.warnings` 给出提示。

### 2.5 数据目录

| 场景              | 位置                                                 |
| ----------------- | ---------------------------------------------------- |
| 默认              | Windows `%LOCALAPPDATA%\FFBeacon`；其他平台 XDG 目录 |
| 显式 `--portable` | 可执行文件旁 `data/`                                 |

目录内包含：`ffbeacon.sqlite`、`config.json`、`server.json`、`server.lock`、`logs/`、`tmp/`、`doctor.json`、`ffmpeg/bin/`（一键获取的 ffmpeg 安装位置，含 `VERSION` 标记）。

### 2.6 配置文件

`<数据目录>/config.json` 是唯一持久配置；首次启动生成，UTF-8 JSON（容忍 BOM）。

```json
{
  "schema": 1,
  "ffmpeg": { "path": null, "ffprobe_path": null },
  "server": { "port": 7701, "open_browser": true },
  "execution": {
    "trial_concurrency": 2,
    "render_concurrency": 1,
    "trial_timeout_seconds": 900,
    "render_timeout_seconds": 7200,
    "max_temp_bytes": 5368709120
  },
  "output": { "default_dir": null },
  "documents": { "ffmpeg_download": "https://ffmpeg.org/download.html" }
}
```

- 优先级：CLI 参数 > `config.json` > 内置默认。环境变量只用于服务发现，不覆盖配置。
- 启动时读一次；界面修改立即生效并原子写回；手工编辑后需重启。
- 文件损坏、版本未知或字段非法时以默认值启动，问题写入 `info.config.warnings`；不静默忽略，也不自动覆盖坏文件。
- 写回只合并已知键，未知键保留；先写临时文件再 rename。
- `ffprobe_path` 为空时，按 `ffmpeg.path` 同目录查找，再回退 `PATH`。
- `documents.ffmpeg_download` 必须是 `http(s)` URL；为 `null` 时按钮禁用。FFBeacon 只提供链接。
- CLI 只读：`config path` 与 `config get`；写入只能走界面或人工编辑。

### 2.7 日志

- 任务日志：`data/logs/<task_id>.log`，stdout/stderr 合并。
- raw 日志：`data/logs/raw/<raw_id>.log`，与任务日志分开。
- 每次运行开头写 `===== FFBeacon <kind> <id> | iso =====`、`build <version>(<commit12>) | boot <boot_id> | ffmpeg <path>`、`source`、`output`、`argv`；结尾写退出码与备注。
- 正文保留前 4 MiB + 后 128 KiB；中段丢弃时写 `[log truncated: N bytes omitted; kept first 4 MiB and last 128 KiB]`。没有中段可丢时不写标记。
- 头部边写边落盘；尾部在运行结束时落盘。进程被强杀时头部仍在。
- 读取：`log` 用 base64url 字节游标增量读，单次最多 1 MiB，默认尾部 50 行。`TaskDetail.log_tail` 预留给后续内联尾部，当前恒为 `[]`；看日志用 `log`。
- 保留：trial 日志随产物清理；raw 日志保留 7 天；render 日志随任务长期保留。

### 2.8 构建标识

- 每个任务记录编译期 `{version, commit, boot_id}`（trial 创建、render 确认时各写一次）与执行期 `{version, commit, boot_id}`（实际运行该任务的进程）。
- `info` 公开形状与 `?full=1` 都带 `commit`；启动日志与每个任务日志头也写。
- 判断 created/runner 是否同一构建只比较 `version` 与 `commit`；`boot_id` 每次启动都不同，不作判据。
- 不一致时 `show` 与界面显式提示。

### 2.9 崩溃恢复与子进程收割

- `run_meta` 记录 `child_pid`。
- 启动时把残留 `running` 视为中断：先 CAS 置 `failed`（`error_code=interrupted`），再按 `child_pid` 终止进程树（Windows `taskkill /T /F`；POSIX 进程组 SIGTERM → 5 秒 → SIGKILL），最后删除半成品。先写状态可避免杀进程期间又有代码写回 `done`。
- 收割失败的进程记录 warning，不阻塞启动。
- 任务不自动重排队；重建由人或 AI 显式发起。

### 2.10 资源上限

- 临时磁盘默认 5 GiB 或可用空间 10%，取小值；上限计入 `data/tmp` 现有文件、排队 trial 的源大小预留与本次内容。超限时新 trial 返回 `disk_full`。
- 单任务墙钟：trial 15 分钟，render 2 小时；超时按 `timeout` 失败并清理半成品。
- 并发默认 `render=1`、`trial=2`，由人在设置里修改；超出排队，不拒绝。
- trial 与 render 使用两条独立队列；trial 槽位空闲时 render 可立即启动。

## 3. 任务

### 3.1 数据模型

```
media(
  id, seq, kind, path, real_path, size, mtime_ms, fingerprint_sha256,
  facts_json, probed_at, created_at
)

tasks(
  id, seq, kind, status,
  group_id, media_id, output_media_id, preset_id, preset_name,
  source_path_snapshot, output_path, overwrite,
  params_json, params_hash, params_contract,
  derived_from_task_id, derived_params_hash,
  compile_meta_json, run_meta_json, argv_json,
  output_bytes, progress, phase, speed, eta_seconds,
  metrics_json, error_code, error_json, warnings_json,
  review_note, reviewed_at, confirmed_at,
  log_path, created_by, created_at, started_at, finished_at
)

presets(
  id, seq, name, description, params_json,
  builtin, created_at, updated_at
)

meta(seq, schema_version, params_contract)
```

- `media.kind`：`source | output`。output 行在任务 `done` 后由服务端 probe 产物写入。
- `kind`：`trial | render`。`probe` 与 `inspect` 不是任务。
- `status`：`draft | rejected | queued | running | done | failed | canceled`。
- `phase`：`probing | encoding | measuring | muxing | verifying | finalizing`。
- `created_by`：`user | cli | mcp:<client>`，仅审计。
- `media_id` 必填：trial 与 render 必须关联一次 probe 结果。
- `output_media_id`：产物事实，`done` 后写入；probe 失败时为空并记 warning。
- `preset_id` / `preset_name`：创建时固定；预设之后修改或删除不影响已创建任务。
- `params_json`：服务端展开默认值后的完整参数；`params_hash` 针对这份展开值计算。
- `compile_meta_json`：`{compiled, compiler_version, ffmpeg_path, ffmpeg_version, capability_digest, warnings, build}`。
- `run_meta_json`：`{build, started_at, child_pid}`。
- `source_path_snapshot`：创建时的源路径，供审计；读取以 `media.path` 为准。
- `warnings_json`：`[{code,message}]`；无值写 `[]`。
- `error_json`：统一错误形状；`error_code` 单独保留用于过滤。
- 没有 `attempt` 字段：一个任务只运行一次；重启遗留的 `running` 置 `failed(interrupted)`，重建是新任务。

### 3.2 状态机

```
                 ┌──── reject(note) ─────> rejected
                 │
draft ───────────┼──── confirm ──────────> queued ──> running ──> done
  │              │                            │           │
  │              └──── cancel ───> canceled    │           ├──> failed
  └── cancel ──────────────────────────────────┘           └──> canceled
```

- `draft`：仅 `render` 产生，等人审查。
- `rejected`：终态；`review_note` 必填，作为给 AI 的反馈。
- `trial` 创建即 `queued`，无草稿态；人工确认只约束交付产物。
- 终态迁移用 CAS：`UPDATE … WHERE id=? AND status IN (...)`；`changes != 1` 返回 `state_conflict`。

### 3.3 全局 seq

- 每次写入在同一事务内递增 `meta.seq`，行变更取新值。
- `seq` 用于 UI 收敛、`status --since` 与 SSE 事件 id；行内不再有 `rev`。
- 新建任务后立刻用旧 `--since` 值轮询，必须能读到新行。

### 3.4 trial

```bash
ffbeacon trial (--media <id> | --source <path>)
  (--params <json> | --params-file <path> | --preset <name> | --auto)
  [--group <id>] [--dedupe|--no-dedupe] [--metrics] [--as <client>]
```

- 只给 `--source` 时先同步 probe，再创建任务；响应回带 `media_id`。
- `--params` 可以是对象或数组；数组即批量，每项一个 trial。`--auto` 由 `suggest` 的结果创建 2–3 个 trial。
- 默认 `--dedupe`；去重键见 §3.8。只复用 `done` 且指标匹配的行。
- 创建即返回，不等待执行。同一组 trial 共享 `group_id`；未传时服务端生成。
- 产物写 `data/tmp/trials`；同一 group 的 trial 可一起比较。

### 3.5 render

```bash
ffbeacon render (--media <id> | --source <path> | --from-trial <id>)
  [--params <json> | --params-file <path> | --preset <name>]
  [--output <abs path>] [--group <id>] [--overwrite] [--as <client>]
→ {id, status:"draft", media_id, group_id, params_hash, params_contract,
   output, derived_from|null, derived_params_hash|null}
```

- 只产生 `draft`，不执行。
- 默认输出：源文件同目录，`<stem>.ffbeacon.<ext>`；已存在则依次 `ffbeacon-2`、`ffbeacon-3`。
- 输出永远不得等于源路径（`output_is_input`）。
- 已存在且未传 `--overwrite`：`output_exists`，`details.suggested_output` 给出可用路径。
- 草稿创建时固定 `params_hash` 与 `params_contract`。
- 确认必须回传同一个 `params_hash` 与 `params_contract`；不一致返回 `params_changed`。确认只消费一次。
- 确认可选改 `output` / `overwrite`；服务端重新校验 `output_is_input`、`output_exists`、目录可写，再在同一事务内 CAS `draft → queued`。
- 拒绝：`POST /api/tasks/:id/reject {note}`，`note` 必填，写 `review_note` 并置 `rejected`。

### 3.6 from-trial

- `render --from-trial <id>` 与 `--media` / `--source` / `--params` / `--preset` / `--params-file` 互斥。
- 复制 trial 的 `media_id`、展开后的参数与 `group_id`。
- 按当前 `params_contract` 重新校验并计算 `params_hash`；原 trial 的哈希写入 `derived_params_hash` 供审计。
- `derived_from_task_id` 指向该 trial。
- 当前契约拒绝旧参数时返回 `parameter_invalid`，要求调用方显式修正参数。

### 3.7 group

- `group_id` 把同一源、同一轮比较的 trial 与最终 render 关联起来。
- 同一组可包含多个 trial 和一个由 trial 派生的 render；任务之间不建父子层级。
- `render --from-trial` 默认沿用 trial 的 group。

### 3.8 指纹与去重

- `fingerprint_sha256`：文件大小 + 头部、两处中间、尾部各 1 MiB 采样，再对样本做 SHA-256；不大于 4 MiB 的文件全量哈希。probe 时计算一次。
- `path + size + mtime_ms` 只用于判断是否需要重算哈希，不作为复用 trial 的依据。
- 文件变化、哈希失败或无法确认同一性时按新源处理（fail-open），禁止复用。
- 编码前若 `path + size + mtime_ms` 变化，必须重新 probe 或返回 `media_changed`。
- 去重键：

```text
media.fingerprint_sha256
+ params_hash
+ params_contract
+ ffmpeg_build
+ capability_digest
+ measure_ctx
```

`measure_ctx` 只在请求 `--metrics` 时参与（采样区间与 reference 链）；未请求指标时为空。只复用 `done` 且指标形状匹配的行。

### 3.9 指标

- 默认记录 `output_bytes` 与 `bitrate_kbps`，不测量 SSIM/PSNR。
- `--metrics` 额外记录 `ssim`、`psnr` 与 `reference`：源解码后套用与该 trial 相同的 scale/fps/pix_fmt 生成对照，不重新编码。
- 只比较输出几何相同的两张图；跨分辨率时 `metrics.ssim` / `metrics.psnr` 写 `null`，界面改用体积/码率并提示人工看画面。
- `reference` 形状：`{measure_ctx:{version,sample_ranges:[{start_ms,end_ms}],reference_chain}}`。
- 测量有独立 300 秒超时；失败原因写 `reference.reason`，指标写 `null`，任务仍记 `done`。
- 取消任务同时终止测量进程。

### 3.10 产物事实

- 任务 `done` 后，服务端 probe 输出文件，写 `media(kind=output)`，并更新 `output_media_id`。
- probe 失败记 warning `output_unprobed`，任务仍为 `done`。
- `verify` 优先使用已记录的产物事实；`path + size + mtime_ms` 不一致时重新 probe 并使用新事实。

### 3.11 任务形状

**TaskSummary**（列表、SSE、`status`、`wait`）：

```json
{
  "id": "t_...",
  "seq": 123,
  "kind": "trial",
  "status": "running",
  "terminal": false,
  "next_action": "wait",
  "group_id": "g_...",
  "source_name": "a.mp4",
  "output_name": "a.ffbeacon.mp4",
  "params_label": "H.264 · CRF 23",
  "progress": 0.42,
  "phase": "encoding",
  "speed": 2.1,
  "eta_seconds": 95,
  "output_bytes": null,
  "ssim": null,
  "error_code": null,
  "created_by": "cli",
  "created_at": "...",
  "finished_at": null
}
```

- `next_action`：`confirm`（draft 等人确认）、`wait`（queued/running）、`null`（终态）。
- `terminal` 由 status 派生，但显式返回。
- `params_label` 是服务端生成的参数摘要短语（如 `H.264 · CRF 23`、`H.265 · 目标 500MB`、`H.264 · 码率 8M`、无码控字段时为 `H.264 · 默认画质`、直通时为 `直通 · MP4`），读时从已存展开参数派生（旧行与手写 JSON 同规则）；列表行、详情页、对照页共用，AI 与人读到同一短语。
- 列表不含完整路径、参数或日志；完整信息只走 `TaskDetail`。

**TaskDetail**（`show`）：

```json
{
  "summary": {"…TaskSummary…"},
  "media": {"media_id":"m_...","path":"D:\\v\\a.mp4","fingerprint_sha256":"...","facts":{}},
  "output_media": {"media_id":"m_...","path":"D:\\v\\a.ffbeacon.mp4","facts":{}} | null,
  "params": {"…展开后的嵌套参数…"},
  "params_hash": "...", "params_contract": 4, "derived_params_hash": null,
  "build": {"created": {"version":"0.2.0","commit":"e2205f4","boot_id":"..."},
            "runner": {"version":"0.2.0","commit":"e2205f4","boot_id":"..."} | null},
  "compiled": {"encoder":"libx264","quality_option":"-crf","quality_value":23,
                "speed_option":"-preset","speed_value":"medium",
                "derived_flags":[], "advanced_flags":[],
                "compiler_version":3, "ffmpeg_path":"...",
                "ffmpeg_version":"...", "capability_digest":"..."},
  "argv": ["-hide_banner","-y","..."],
  "metrics": {"output_bytes":0,"bitrate_kbps":0,"ssim":null,"psnr":null,
               "reference":{},"measured_at":null,"target_hit":null},
  "warnings": [{"code":"dimensions_adjusted","message":"..."}],
  "error": null,
  "review": {"note":null,"reviewed_at":null,"confirmed_at":null},
  "log_tail": [], "log_path": "...",
  "source_path": "D:\\v\\a.mp4", "output_path": "D:\\v\\a.ffbeacon.mp4",
  "overwrite": false, "derived_from_task_id": null
}
```

- `TaskDetail` 是唯一全量形状；REST、CLI、UI 共用。
- `metrics.target_hit` 仅当参数含 `target_size_mb` 时有值。

## 4. 参数

### 4.1 结构

```json
{
  "video": {
    "codec": "h264",
    "hwaccel": "none",
    "quality": 23,
    "bitrate": null,
    "speed": "medium",
    "resolution": "1080p",
    "fps": null,
    "pixel_format": "yuv420p",
    "tonemap": "auto",
    "advanced": {}
  },
  "audio": { "mode": "encode", "codec": "aac", "bitrate": 128000 },
  "container": "mp4",
  "faststart": true,
  "subtitles": "none",
  "trim": { "start_ms": 0, "end_ms": null },
  "target_size_mb": null
}
```

### 4.2 字段

| 字段                 | 类型                                           | 默认            | 校验                                                                                                                                                                                                       |
| -------------------- | ---------------------------------------------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `video.mode`         | `encode \| copy`                               | `encode`        | `copy` 直通：不重编码；与 `quality`、`bitrate`、`target_size_mb`、非 source 的 `resolution`、`fps`、`advanced`、非 auto/none 的 `tonemap`、10-bit 互斥（`not_applicable_when_copy`）；容器按源视频编码校验 |
| `video.codec`        | `h264 \| hevc \| av1 \| vp9`                   | `h264`          | 与 `container`、`hwaccel` 兼容                                                                                                                                                                             |
| `video.hwaccel`      | `none \| nvenc \| qsv \| amf \| videotoolbox`  | `none`          | `doctor` 单帧试编通过才接受；平台不支持时枚举仍可解析但试编拒绝                                                                                                                                            |
| `video.quality`      | integer \| null                                | 按编码器        | UI 范围 0–63，实际范围按编码器；越低越好；与 `bitrate`、`target_size_mb` 互斥                                                                                                                              |
| `video.bitrate`      | integer \| null                                | null            | bps；与 `quality`、`target_size_mb` 互斥                                                                                                                                                                   |
| `video.speed`        | `fastest \| fast \| medium \| slow \| slowest` | `medium`        | 按编码器映射；不跨编码器比数值                                                                                                                                                                             |
| `video.resolution`   | `source \| 720p \| 1080p \| 1440p \| 2160p`    | `source`        | 短边语义；默认不放大；按显示几何修正 rotation                                                                                                                                                              |
| `video.fps`          | number \| null                                 | null            | 0.1–240；null 跟随源；VFR 见 §4.7                                                                                                                                                                          |
| `video.pixel_format` | `yuv420p \| yuv420p10le`                       | `yuv420p`       | 8-bit 是兼容性底线；10-bit 需编码器支持                                                                                                                                                                    |
| `video.tonemap`      | `auto \| none \| bt2390 \| hable`              | `auto`          | 只影响 HDR 源；见 §4.3                                                                                                                                                                                     |
| `video.advanced`     | object                                         | `{}`            | 仅白名单键，见 §4.4                                                                                                                                                                                        |
| `audio.mode`         | `encode \| copy \| none`                       | `encode`        | `copy` 仅容器兼容时                                                                                                                                                                                        |
| `audio.codec`        | `aac \| opus \| null`                          | `aac`           | `encode` 时必填；`copy`/`none` 时必须 null                                                                                                                                                                 |
| `audio.channels`     | `source \| mono \| stereo`                     | `stereo`        | 仅 `encode`；`source` 不加 `-ac` 保持源声道；`mono`→`-ac 1`，`stereo`→`-ac 2`                                                                                                                              |
| `audio.sample_rate`  | integer \| null                                | null            | 仅 `encode`；8000–192000 Hz；null 跟随源（不加 `-ar`）                                                                                                                                                     |
| `audio.track`        | integer \| null                                | null（第 1 条） | 0-based 音轨序号，0–63；`audio.mode=none` 时不允许；越界在编译期报 `parameter_invalid`                                                                                                                     |
| `audio.bitrate`      | integer \| null                                | 128000          | bps；`copy`/`none` 时必须 null                                                                                                                                                                             |
| `container`          | `mp4 \| mkv \| webm`                           | `mp4`           | 与编码器/音频兼容                                                                                                                                                                                          |
| `faststart`          | boolean                                        | mp4 为 `true`   | 仅 mp4 生效                                                                                                                                                                                                |
| `subtitles`          | `none \| copy`                                 | `none`          | `copy` 仅兼容容器；不支持的轨显式拒绝                                                                                                                                                                      |
| `trim.start_ms`      | integer                                        | 0               | ≥ 0                                                                                                                                                                                                        |
| `trim.end_ms`        | integer \| null                                | null            | > start；≤ 源时长                                                                                                                                                                                          |
| `target_size_mb`     | number \| null                                 | null            | 1–102400；与 `quality`、`bitrate` 互斥；见 §4.5                                                                                                                                                            |

- 未知字段直接拒绝，不静默忽略。
- 校验失败一次返回全部问题：`parameter_invalid`，`details.fields=[{field,reason,limit?}]`；`limit` 仅用于边界错误（低于最小值/高于最大值），供界面显示具体数值。
- 输入可以省略字段；服务端先补默认值、展开 preset，再算 `params_hash`；`params_json` 存展开后的完整对象。
- `quality` / `bitrate` / `target_size_mb` 三者最多一个非空；全空时使用编码器默认质量。
- `video.mode: copy` 时视频流原样复制（`-c:v copy`），不生成滤镜；音频与裁剪照常应用；容器由源视频编码决定兼容性。界面新建页默认即直通，用户显式切到重编码才会压缩。

### 4.3 HDR 与 tonemap

- 检测到 PQ / HLG，或 BT.2020 且位深 ≥ 10 时视为 HDR 源。
- `auto`（默认）：滤镜可用则自动 tonemap 到 SDR；滤镜缺失返回 `filter_missing`，hint 指向安装完整构建或显式 `--tonemap none`。
- `bt2390` / `hable`：指定算法；对应滤镜缺失返回 `filter_missing`。
- `none`：不 tonemap，输出可能发灰；记 warning `hdr_tonemap_disabled`，必须由调用方显式选择。目标编码器/容器无法携带 HDR 元数据时返回 `hdr_unsupported`。
- tonemap 成功记 warning `hdr_tonemapped`；输出色彩标记为 BT.709。
- SDR 源忽略该字段。

### 4.4 advanced 白名单

只接受：`profile`、`level`、`tune`、`gop`、`bframes`、`refs`。每个键按编码器校验，不支持就拒绝；不跨编码器翻译。白名单之外的参数用 `raw`，不得塞进 `advanced`。

### 4.5 目标体积

- `target_size_mb` 按 `(target_bytes × 8 / duration) − audio_bitrate` 计算视频码率。
- 软件编码器使用两遍码控：第一遍分析、第二遍编码；第一遍产物丢弃。
- 硬件编码器或容器不支持两遍时，降为单遍目标码率并记 warning `two_pass_unsupported`，体积精度较低。
- 完成后 `metrics.target_hit` 表示 `|output_bytes − target_bytes| / target_bytes ≤ 5%`；超出记 warning `target_missed`。
- 目标不可达（码率低于编码器下限或高于合理范围）时返回 `parameter_invalid`。

### 4.6 规范化与哈希

补默认值 → 展开 preset → 键排序 → 数字转最简形式 → 拼上 `params_contract` → SHA-256，得到 `params_hash`。确认、去重、草稿绑定都用这个值。

### 4.7 源特征策略

| 源特征                             | 策略                                                             | 警告/错误                                                     |
| ---------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------- |
| rotation                           | 按 `display_width/display_height` 缩放，默认 autorotate          | 无                                                            |
| HDR（PQ/HLG，或 BT.2020 + 10-bit） | 默认 tonemap 到 SDR；`none` 需显式                               | `hdr_tonemapped` / `hdr_tonemap_disabled` / `hdr_unsupported` |
| VFR                                | 未指定 `fps` 时按 `avg_fps` 转 CFR；指定则用指定值               | `vfr_converted`                                               |
| 奇数宽高 / 非方形像素              | `trunc(iw*sar/2)*2` 修正；默认不放大                             | `dimensions_adjusted`                                         |
| 10-bit / 4:2:2                     | 默认输出 `yuv420p`；显式 `pixel_format` 才保留 10-bit            | `bit_depth_reduced`                                           |
| 多音轨                             | 默认第一条，`audio.track` 选择，`audio.mode` 可 copy/encode/none | `audio_tracks_dropped`（注明保留第几条）                      |
| 字幕                               | 默认丢弃；`subtitles: copy` 仅兼容容器                           | `subtitles_dropped`                                           |
| 分辨率                             | 短边语义；竖屏 1080p 仍是短边 1080；不放大                       | 无                                                            |
| trim                               | 毫秒；`-ss` 默认在 `-i` 前（快速定位，误差 ≤ 1 秒）              | 无                                                            |

### 4.8 preset

- 种子预设：`web-1080p`、`small-720p`、`high-quality-1080p`、`web-1080p-hevc`、`wechat-720p`、`mobile-720p`、`tutorial-1080p`、`keep-quality-hevc`、`archive-4k`、`remux-mkv`。每次启动补齐缺失的内置预设并刷新其定义；用户改过的行不覆盖。
- `--preset` 与 `--params`、`--params-file`、`--auto` 互斥。
- 服务端把预设展开成完整参数后再算 `params_hash`；`--preset` 与等价的 `--params` 必须得到相同哈希。
- 任务保存预设名与展开后的参数；之后修改预设不影响已创建任务。
- 预设写入只走界面；内置预设不可改删，名称不区分大小写唯一。

### 4.9 params-file

- `--params-file` 与 `--params` 互斥；UTF-8（容忍 BOM），最大 1 MiB。
- 内容为对象（单条）或数组（仅 trial 批量）。
- 相对路径按调用方当前工作目录解析。
- 文件不存在或不可读：`params_file_unreadable`；非法 JSON 或超限：`params_file_invalid`。
- 不使用 `@file` 后缀（PowerShell 语义冲突）。

## 5. 命令与端点

### 5.1 命令表

| 分组   | 命令      | 写入       | 用途                                 |
| ------ | --------- | ---------- | ------------------------------------ |
| 运行   | `serve`   | —          | 启动服务，打印 URL 与 token          |
| 元信息 | `info`    | —          | 版本、服务状态、ffmpeg、任务计数     |
| 元信息 | `schema`  | —          | 机器可读的命令契约                   |
| 元信息 | `config`  | —          | 配置路径与生效值（只读）             |
| 元信息 | `doctor`  | —          | 编码器 / 滤镜 / 硬件能力             |
| 元信息 | `guide`   | —          | 输出机制说明（嵌入资源）             |
| 媒体   | `probe`   | `media` 表 | 媒体事实                             |
| 媒体   | `inspect` | —          | 深度技术信息（只读）                 |
| 候选   | `presets` | —          | 列出预设（只读）                     |
| 候选   | `suggest` | —          | 返回 2–3 档候选参数与预估（只读）    |
| 任务   | `trial`   | 任务       | 批量创建试编码                       |
| 任务   | `status`  | —          | 任务列表（可过滤、可增量）           |
| 任务   | `show`    | —          | 单任务全量信息                       |
| 任务   | `log`     | —          | 游标分页读日志                       |
| 任务   | `render`  | 任务       | 创建 `draft`，不执行                 |
| 任务   | `cancel`  | 任务       | 取消试编码                           |
| 任务   | `wait`    | —          | 阻塞至终态、草稿或超时               |
| 诊断   | `verify`  | —          | 成品核验（只读）                     |
| 诊断   | `raw`     | 日志       | 原版 ffmpeg / ffprobe 透传，不建任务 |

`start` 注册为 `serve` 的别名，不单独计数。

### 5.2 命令细节

**`serve`**

```bash
ffbeacon serve [--port <n>] [--no-open] [--portable]
```

无参数运行等价于 `serve` 并打开窗口（app 模式优先）。启动、单实例、端口与认证见 §2.1–§2.3。

**`info`**

```bash
ffbeacon info
```

返回版本与运行时事实，不触碰任务表以外的数据：

```json
{
  "version": "0.3.0",
  "commit": "e2205f4",
  "schema": 1,
  "params_contract": 4,
  "seq": 412,
  "web_assets": true,
  "server": {
    "url": "http://127.0.0.1:7701",
    "port": 7701,
    "pid": 21884,
    "boot_id": "…",
    "uptime": 812
  },
  "ffmpeg": { "path": "…", "version": "8.0.1", "ffprobe": "8.0.1" },
  "counts": { "drafts": 2, "queued": 1, "running": 1 },
  "config": { "path": "…", "warnings": [], "documents": { "ffmpeg_download": "…" } },
  "data_dir": "…"
}
```

**`schema`**（本地，不连服务）

输出全部命令及其参数、权限标记（`writes` / `executes` / `requires_confirmation` / `human_only` / `dangerous` / `token_only`）与 JSON 输出形状。契约测试逐字段比对，防止与实现漂移。

**`config`**（`path` 本地；`get` 连服务）

`ffbeacon config path` 输出配置目录；`ffbeacon config get` 输出 `SettingsView`（`path`、`schema`、`ffmpeg`、`execution`、`output`、`warnings`），不是原始 `config.json`。写配置只走界面。

**`doctor`**

```bash
ffbeacon doctor [--refresh]
```

输出 `{ffmpeg:{path,version}, os, capability_digest, verified_at, expires_at, cached, hwaccels, encoders, filters}`。编码器条目含 `name`、`codec`、`hwaccel`、`present`、`verified`、`quality_option`、`quality_range`、`speed_map`、`containers`、`error`。可用性由试编一帧判定，结果缓存 24 小时；缓存键含路径、版本、文件 mtime 与 OS。`--refresh` 强制重测。`capability_digest` 是对可用能力的稳定哈希，任务创建时记录，用于解释"当时可用的东西"。

**`probe`**

```bash
ffbeacon probe <path> [--refresh] [--json]
```

输出 `media` 事实（§3.1）：时长、分辨率、SAR/DAR、旋转、帧率与 VFR 标记、像素格式与位深、色彩元数据、HDR（`transfer`、`primaries`、`mastering_display` 摘要）、音轨、字幕、章节。按路径与 mtime 缓存；文件变化自动重探。

**`inspect`**

```bash
ffbeacon inspect <path> [--section streams|format|chapters|hdr]… [--json]
```

只读深度视图，直接来自 `ffprobe` 原始字段；默认全部小节。与 `probe` 的分工：`probe` 是归一化事实，`inspect` 是排查用的原始细节。不写 `media` 表。

**`presets`**

```bash
ffbeacon presets [--json]
```

列出 `builtin` 与用户预设：`id`、`name`、`description`、`builtin`、`params`。新增、修改、删除只走界面。

**`suggest`**

```bash
ffbeacon suggest (--media <id> | --source <path>) [--target-size-mb <n>] [--preset <name>]
```

返回 2–3 档候选（`quality` / `balanced` / `small`），每档含完整参数、预估输出体积、预估耗时与理由。理由拆为两个不可变字段：`reason_code`（受控枚举，如 `crf_quality`、`balanced_default`、`size_tradeoff`、`target_size`，供界面映射中文）与 `reason`（英文原句，供 AI 与调试）。规则来自 §4.7 的源特征表与编码器矩阵，不调用 AI、不写任务表。`--target-size-mb` 给出时改为按目标体积分档（两遍）。预估是近似值，响应中标记 `estimated: true`。`trial --auto` 使用同一候选集；`reason_code` 进入 `SUGGEST_VERSION` 的取值范围，新增或改动 code 时递增。

**`trial`**

```bash
ffbeacon trial (--media <id> | --source <path>)
  (--params <json> | --params-file <path> | --preset <name> | --auto)
  [--group <g>] [--dedupe|--no-dedupe] [--metrics] [--as <client>]
```

参数形态、去重、并发与超时见 §3.4。`--auto` 与显式参数、预设互斥。返回 `{media_id, group_id, tasks:[{id, status, reused_from}]}`；`reused_from` 非空表示复用了已有 `done` 行。

**`status`**

```bash
ffbeacon status [--group <g>] [--ids <a,b>] [--kind trial|render] [--since <seq>] [--limit <n>]
```

默认 200 条，上限 1000。按 `seq` 升序。`--since` 只返回更大的 `seq`。输出 `{tasks: TaskSummary[], next_seq}`；`next_seq` 原样作为下一次 `--since`（§3.11）。

**`show`**

```bash
ffbeacon show <id>
```

输出 `TaskDetail`：参数、编译后的 `argv`（展示串）、媒体事实、进度、`Diagnostic`、`verify` 结果、日志游标、`params_hash` 与 `derived_params_hash`。

**`log`**

```bash
ffbeacon log <id> [--cursor <opaque>] [--tail <n>]
```

无游标时返回最后 `tail` 行（默认 50）；有游标时从该字节位置向后读，单次最多 1 MiB。返回 `{lines, cursor, eof}`；`cursor` 原样传回即可续读。日志写入规则见 §2.7。

**`render`**

```bash
ffbeacon render (--media <id> | --source <path> | --from-trial <id>)
  [--params <json> | --params-file <path> | --preset <name>]
  [--output <path>] [--group <g>] [--overwrite] [--as <client>]
```

创建 `draft`，不执行，**没有任何确认开关**。确认 / 拒绝只能由界面会话完成（§5.5）。`--from-trial` 的重算与审计规则见 §3.6。

**`cancel`**

```bash
ffbeacon cancel <id>
```

仅对 `queued` 与 `running` 有效；其余状态返回 `state_conflict`。

**`wait`**

```bash
ffbeacon wait <id>… [--timeout <s>] [--interval <s>]
```

默认超时 300 秒、轮询 1 秒。到达 `done` / `failed` / `canceled` 返回 0；遇到草稿也返回 0，响应带 `pending_review: true`；超时返回 4，响应带 `timed_out: true`。多 id 时全部满足才返回 0。

**`verify`**

```bash
ffbeacon verify <id>
```

只对 `done` 的任务有效；其余状态返回 `state_conflict`。检查项：编码器、像素格式、容器、`faststart`（trial 输出不适用时为 `null`）、时长偏差（≤1.5 秒或 2%）、文件可读、体积比、若设置 `target_size_mb` 则含目标偏差（±5%）。输出逐项 `pass` / `warn` / `fail` / `ok:null` 与汇总；任何 `fail` 使命令退出 1，但响应仍是正常数据。

**`guide`**

```bash
ffbeacon guide [--section codecs|quality|speed|containers|hdr|audio|subtitles|troubleshooting]
```

嵌入在二进制内的说明文本，与 `docs/ffmpeg.md` 同源生成。

**`raw`**

```bash
ffbeacon raw (--tool ffmpeg|ffprobe) -- <args…> [--timeout <s>] [--json]
ffbeacon raw --from-task <id> [--dry-run] [--timeout <s>]
```

只有 Bearer 身份可用，界面不暴露入口。argv 直传、不经过 shell；不建任务、不写 `media`、不占用队列。`--from-task` 用任务的编译结果替换输出路径后执行。每次调用写审计日志（参数、耗时、退出码），保留 7 天。非零退出码如实返回，不转成产品错误码。

### 5.3 REST

| 方法   | 路径                       | 身份          | 说明                                      |
| ------ | -------------------------- | ------------- | ----------------------------------------- |
| GET    | `/api/info`                | 任意          | 同 `info`；`?full=1` 需要凭据             |
| GET    | `/api/settings`            | 任意          | 配置安全视图                              |
| PATCH  | `/api/settings`            | **cookie**    | 写白名单键，返回 `restart_required`       |
| GET    | `/api/doctor`              | 任意          | `?refresh=1` 强制重测                     |
| POST   | `/api/ffmpeg/install`      | **cookie**    | 一键获取 ffmpeg（下载→校验→解压→落盘）    |
| GET    | `/api/ffmpeg/install`      | 任意          | 安装状态与进度（轮询）                    |
| POST   | `/api/probe`               | 任意          | `{path, refresh?}`，写 `media` 并返回事实 |
| GET    | `/api/fs`                  | 任意          | `?path=` 列目录，最多 1000 项             |
| GET    | `/api/inspect`             | 任意          | `?path=&section=` 深度信息，不写库        |
| GET    | `/api/presets`             | 任意          | 预设列表                                  |
| POST   | `/api/presets`             | cookie        | 新建预设                                  |
| PATCH  | `/api/presets/:id`         | cookie        | 修改用户预设                              |
| DELETE | `/api/presets/:id`         | cookie        | 删除用户预设                              |
| POST   | `/api/suggest`             | 任意          | 候选与预估                                |
| POST   | `/api/trial`               | 任意          | 创建 trial（同 CLI）                      |
| POST   | `/api/trial/preview`       | 任意          | 只编译不入队，供确认页展示命令            |
| POST   | `/api/render`              | 任意          | 创建 render 草稿（同 CLI）                |
| GET    | `/api/tasks`               | 任意          | 列表，参数同 `status`                     |
| GET    | `/api/tasks/:id`           | 任意          | 详情                                      |
| GET    | `/api/tasks/:id/log`       | 任意          | 日志分页                                  |
| POST   | `/api/tasks/:id/confirm`   | **仅 cookie** | 草稿入队，绑定 `params_hash`              |
| POST   | `/api/tasks/:id/reject`    | **仅 cookie** | 拒绝草稿                                  |
| POST   | `/api/tasks/:id/cancel`    | 任意          | 取消                                      |
| GET    | `/api/tasks/:id/verify`    | 任意          | 核验结果                                  |
| GET    | `/api/tasks/:id/file`      | 任意          | 输出文件，支持 `Range`                    |
| GET    | `/api/tasks/:id/thumbnail` | 任意          | 产物缩略图                                |
| GET    | `/api/media/:id/file`      | 任意          | 源文件，支持 `Range`                      |
| GET    | `/api/media/:id/thumbnail` | 任意          | 源缩略图                                  |
| POST   | `/api/raw`                 | **仅 Bearer** | 透传 ffmpeg / ffprobe，审计               |
| GET    | `/api/tmp`                 | 任意          | 临时占用与上限（只读）                    |
| POST   | `/api/tmp/cleanup`         | 任意          | 清理临时文件                              |
| GET    | `/api/events`              | cookie        | SSE                                       |
| ALL    | `/mcp`                     | **仅 Bearer** | MCP Streamable HTTP（§5.9）               |

约定：

- 请求与响应均为 JSON，错误体为统一 envelope（§1.2）。写请求要求 `Content-Type: application/json`。
- `PATCH /api/settings` 只接受白名单键（端口、数据目录、并发、超时、清理、ffmpeg 路径、日志级别）；未知键返回 `parameter_invalid`。`restart_required` 为真时界面提示手动重启；服务不自动重启。
- 界面能做的全部操作都在 REST 内；不存在只有内部 RPC 才有的能力。

### 5.4 SSE

```
GET /api/events[?since=<seq>]
Last-Event-ID: <seq>
```

- 每条事件 `id:` 为全局 `seq`；`event: task`；`data:` 为 `{seq, task}`，`task` 是 `TaskSummary`。
- `snapshot` 不是每次连接都发：首次连接没有游标时由客户端先 `GET /api/tasks` 取列表；只有游标超前（数据库被回滚）、早于最早行或重放条数超过 5000 时，服务端才发一次 `event: snapshot`，`data` 为 `{tasks, next_seq}`。其余情况只补发 `since` 之后的 `task` 事件。
- 断线重连由 EventSource 自动带 `Last-Event-ID`；服务端从该 `seq` 之后继续。
- 无事件时每 15 秒发 `event: ping`。`seq` 跳号视为正常（非任务事件也占号）。
- 仅 cookie 身份；Bearer 不支持 SSE。
- 服务端不保存历史事件流，重放窗口来自任务表本身——`seq` 是任务表字段，不是内存缓冲。

### 5.5 文件、预览与清理

- `GET /api/media/:id/thumbnail`：从源文件首帧（章节起点优先）生成 320px JPEG，缓存到 `data/cache/thumbs/<media_id>-<mtime>.jpg`；生成失败返回占位符并记 `thumbnail_failed` 警告，不阻塞列表。
- `GET /api/tasks/:id/file`：仅 `done` 的 trial / render 可用，内容为输出文件，支持 `Range`，同时作为播放源与下载（下载时加 `Content-Disposition`）；文件已被清理返回 404 + `output_missing`。
- 确认 / 拒绝必须来自界面会话：cookie + `Origin` 校验；Bearer 调用返回 `human_only`，这是 §1.4 权限矩阵的强制点。
- `GET /api/tmp` 只读返回 `{used_bytes, limit_bytes}`，供清理弹窗先展示当前占用。
- `GET /api/fs` 的 `roots`：Windows 先给桌面/文档/视频/下载/图片（同时探测 `Desktop` 与 `OneDrive\Desktop` 等重定向位置），再给存在的盘符；`entries` 目录优先、按数字感知 + 中文拼音自然序。文件夹探测结果由界面逐文件勾选（默认全选，可全不选），未勾选文件不进入试编码与“本次任务”。
- `POST /api/tmp/cleanup` 请求体 `{mode: "retention" | "all"}`，默认 `retention`：每组保留最新一条 `done` trial，删除其余超过 24 小时的非 pin 条目、缺失对应任务的孤儿日志、已取消任务的半成品；`all` 额外删除 retention 会保留的条目，但被未完成 render 草稿引用的产物仍然保留。`running` / `queued` 的文件与 render 输出永不触碰。同一函数在启动与正常关闭时执行。

### 5.6 给人看的确认流

1. 界面打开草稿详情：展示源事实、参数摘要、编译后的完整命令、预估体积、输出路径冲突提示。
2. 确认时提交 `params_hash`；服务端比对当前草稿，不一致返回 `params_changed`，要求重新加载。
3. 通过后 `draft → queued`，同时记录 `confirmed_at` 与 `confirmed_via: ui`。
4. 一次性：再次确认返回 `state_conflict`；历史确认不复活。
5. `--overwrite` 未设置且输出已存在时，确认阶段再次校验，返回 `output_exists`。

### 5.7 agent 闭环（无内置 AI）

外部 agent 的可达面就是 REST 与 CLI；典型闭环：

```
probe → suggest → trial → status/wait → show（含 verify）
→ render --from-trial → 人确认 → wait → verify
```

每一步都是粗粒度调用，长任务立即返回 id。服务端不假设调用方会遵守顺序：未探测的源在 `trial` 阶段自动探测；未确认的草稿不会被队列拾取；`verify` 对不存在的结果直接报错而不是返回空表。

### 5.8 ffmpeg 获取（一键安装）

- 触发：界面设置 FFmpeg 组或 doctor 卡片在 `ffmpeg_missing` 时显示"获取 ffmpeg"；`POST /api/ffmpeg/install` 仅 cookie（人操作），返回 202 与初始状态；同一时间只允许一个安装（并发请求返回 `state_conflict`）。当前实现仅 Windows（gyan.dev essentials 主源 + BtbN GitHub 备用源）。
- 流程：按平台选官方发布构建（Windows 用 gyan.dev essentials zip）→ 下载 zip 与官方 `.sha256` → 本地校验，不符则删除临时包并报 `ffmpeg_install_failed`（details.stage=`checksum`）→ 解压出 `ffmpeg.exe` 与 `ffprobe.exe` 写入 `<数据目录>/ffmpeg/bin/`（先 `.download` 临时名再原子 rename，替换旧版本时旧文件改名 `.old` 后删除）→ 写 `VERSION` 标记 → 自动清空设置中被占用的 ffmpeg 路径并强制重测 doctor。
- 进度：`GET /api/ffmpeg/install`（鉴权后可读）返回 `{stage: idle|downloading|verifying|extracting|done|error, percent, version, error, updated_at}`，前端 500ms 轮询；同一状态也可从 doctor 视图推断。`version` 在 `done` 后为安装的构建版本。
- 源可达性失败（主源与镜像都失败）报 `ffmpeg_install_failed`（details.stage=`download`，含各源错误）；sha256 校验文件缺失按 `checksum` 处理。安装过程不阻塞其他 API。
- 成功后 ffmpeg 解析顺序中的"数据目录 `ffmpeg/bin/`"立即生效（无需重启，`ffmpeg-path.ts` 每次解析）：运行中的实例原地更新路径、清空指向已不存在文件的配置路径，并强制重测 doctor。BYO 语义不变：配置路径优先，一键获取只是让"没有 ffmpeg 的机器"变成可用。
- 不做后台自动更新；已有安装时 doctor 只显示版本与"重新检测"，更新提示作为后续可选项。

### 5.9 MCP

- 端点：`POST/GET/DELETE /mcp`，MCP Streamable HTTP（JSON-RPC 2.0），只接受 `server.json` 的 Bearer token；会话通过 `mcp-session-id` 头延续，客户端可正常 `initialize → tools/list → tools/call`。
- 工具（与 CLI 同名，能力注册表在 `packages/contract/src/mcp.ts`，防漂移测试逐项比对）：`probe`、`doctor`、`suggest`、`trial`、`status`、`show`、`log`、`verify`、`render`（仅建草稿）、`cancel`、`schema`。
- 闸门：工具里没有 confirm / reject / pin / settings / ffmpeg 安装；`render` 只产生草稿，人必须在界面确认。工具描述只做说明，不承担强制。
- 长任务立即返回 task id；轮询用 `status`/`show`，日志与校验复用同一条 REST 路径。返回体即 §1.2 的 envelope（`structuredContent` 同值）。
- 审计：每次调用追加一行到 `<数据目录>/logs/mcp-audit.log`（时间、工具、客户端名、是否成功、错误码；不含路径与参数）。
- 客户端配置示例（Claude Desktop / Qoder 等支持 Streamable HTTP 的客户端）：

```json
{
  "mcpServers": {
    "ffbeacon": {
      "type": "streamableHttp",
      "url": "http://127.0.0.1:7701/mcp",
      "headers": { "Authorization": "Bearer <server.json 中的 token>" }
    }
  }
}
```

- 无 AI 基线不变：MCP 与 CLI 只是入口，不装任何客户端也能完成全部人机流程。

## 6. 执行

### 6.1 编译器

纯函数 `compile(params, media, caps, paths) → {argv, warnings}`，无 IO、无时钟、可单测。

| 规则     | 行为                                                                                                                                                                             |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 输出路径 | `output == input` 直接拒绝；未显式 `overwrite` 时目标存在即拒绝                                                                                                                  |
| 尺寸     | 奇数宽高按 `trunc(w*sar/2)*2` 修正并记 `dimensions_adjusted`                                                                                                                     |
| 旋转     | 显示旋转 90°/270° 时交换目标宽高，并插入 `-autorotate` 默认行为说明                                                                                                              |
| 时间     | `trim.start_ms` / `trim.end_ms` 换算为输入侧 `-ss` / `-t`，不重编码前段                                                                                                          |
| 视频     | 编码器、`-preset`、质量参数由能力快照决定；不支持的组合在编译期拒绝                                                                                                              |
| 位深     | 目标 10-bit 而编码器不支持时降到 8-bit 并记 `bit_depth_reduced`                                                                                                                  |
| 色彩     | HDR 源且 `tonemap != none` 时插入 §4.3 滤镜链；否则透传元数据                                                                                                                    |
| 音频     | 默认重编码为容器默认音频（mp4→aac，webm→opus）；`audio.mode=copy` 才复制；`audio.track` 选择音轨，`channels/sample_rate` 控制 `-ac/-ar`；超出轨道丢弃并记 `audio_tracks_dropped` |
| 字幕     | `copy` / `none`；`copy` 仅 mkv                                                                                                                                                   |
| 容器     | `faststart` 只对 mp4 加 `-movflags +faststart`                                                                                                                                   |
| 目标体积 | 两遍：先 1080p/短样本估码率，再全片按目标码率编；容器不支持时降单遍                                                                                                              |
| 路径     | 所有路径按 argv 数组直传，从不过 shell                                                                                                                                           |

`argv[0]` 取自已解析的 `ffmpeg_path`，不是字面量 `"ffmpeg"`。展示用转义串只用于 UI 与 `show`，永不回灌执行。

### 6.2 Runner

- 两条独立队列：trial 与 render 各一个槽位，互不占位。
- 拾取用 CAS：`queued → running` 同时写 `started_at`、`run_meta {build, started_at, child_pid}`；`child_pid` 在 spawn 成功后立即落库。
- 进度只读 `-progress pipe:1 -nostats`：`frame/fps/bitrate/total_size/out_time_us/speed`。负时间、`N/A`、`>100%` 一律忽略，不抛错。
- `-movflags +faststart` 的收尾期进度可能停在 100%：状态仍为 `running`，界面显示"收尾中"，直到进程退出。
- stdout 只承载进度；stderr 进日志。日志首 4 MiB + 末 128 KiB，按游标读取。
- 终态转换用 CAS：只有 `running` 能转 `done` / `failed` / `canceled`；写终态前先检查是否已取消，避免"取消后写回 done"。
- 失败分类见 §7；`Diagnostic` 由 stderr 尾部 + 退出码 + 规则表生成，原始尾部保留在日志中。
- 不自动重试。重启后残留的 `running` 一律标 `failed(interrupted)`，不重新入队。

### 6.3 取消与进程树

1. 先 CAS 写 `canceled` 与 `canceled_at`，再发信号；顺序反过来会产生"已杀进程但仍 running"的窗口。
2. Windows：`taskkill /T /F /PID <pid>`；POSIX：`kill(-pgid, SIGTERM)`，5 秒后 `SIGKILL`。
3. 进程退出后删除半成品输出与 `data/tmp` 中该任务的临时文件，保留日志。
4. 10 秒内进程未消失：槽位标记 `unreleased`，界面提示手动结束；不阻塞队列，但同一时刻只允许一个 `unreleased` 槽位。
5. 取消已终态任务返回 `state_conflict`，不重复发信号。

### 6.4 超时

trial 单任务 15 分钟，render 2 小时；超时等同取消，终态为 `failed`，`Diagnostic.code = "timeout"`。超时不重排。

### 6.5 清理

| 触发         | 范围                                                                   |
| ------------ | ---------------------------------------------------------------------- |
| 启动         | 残留 `running` → `failed(interrupted)`；孤儿临时文件按 24 小时清理     |
| retention    | 每组保留最新一条 `done` trial；其余超过 24 小时的非 pin 条目删除       |
| 正常关闭     | 与启动同一函数                                                         |
| 手动         | `POST /api/tmp/cleanup`，`retention` 或 `all`                          |
| 永不自动清理 | `running` / `queued` 的文件、render 输出、被未完成草稿引用的产物、日志 |

pin 有两个来源：被未完成 render 草稿引用的产物自动 pin；界面可手动 pin（字段 `pinned`，目标能力）。pin 的 trial 不参与自动清理，仍可手动删。

### 6.6 度量

`--metrics` 时在 `done` 之后、写终态之前跑 SSIM/PSNR：

- 参考为源文件，按目标分辨率缩放比较；逐帧值写 stats 文件，池化取均值与最小值。
- 总预算 300 秒；超时则 `metrics` 记 `unavailable`，不影响任务终态。
- 源或输出含 HDR 时先做同一 tonemap 再比，`measure_ctx` 记录该事实。
- 结果写入 `metrics_json`，并计入指纹（§3.8）；未开启时不请求、不计入。

### 6.7 缩略图

首帧或首个章节起点抽 1 帧，缩到宽 320，JPEG 质量 70。缓存键 `media_id + mtime + size`。失败不重试、不阻塞，返回占位图并记警告。

## 7. 错误与警告

### 7.1 错误码

| code                     | 退出码 | HTTP | 含义                                                              |
| ------------------------ | ------ | ---- | ----------------------------------------------------------------- |
| `parameter_invalid`      | 1      | 400  | 参数取值不合法或组合冲突                                          |
| `params_file_invalid`    | 1      | 400  | 参数文件非法                                                      |
| `params_file_unreadable` | 1      | 400  | 参数文件不可读                                                    |
| `input_unreadable`       | 1      | 400  | 源文件不存在、不可读或不是文件                                    |
| `input_incomplete`       | 1      | 400  | 源缺少视频流或关键字段                                            |
| `output_exists`          | 1      | 409  | 未开启覆盖且目标已存在                                            |
| `output_is_input`        | 1      | 400  | 输出等于输入                                                      |
| `output_not_writable`    | 1      | 400  | 输出目录不存在或不可写                                            |
| `not_found`              | 2      | 404  | 任务 / 媒体 / 预设 / 文件不存在                                   |
| `state_conflict`         | 1      | 409  | 当前状态不允许该操作                                              |
| `params_changed`         | 1      | 409  | 确认时哈希与草稿不一致                                            |
| `media_changed`          | 1      | 409  | 源在任务创建后变化                                                |
| `human_only`             | 1      | 403  | 该操作只能由界面完成                                              |
| `unauthorized`           | 1      | 401  | 缺少或错误的 token / cookie，或 Origin 不符                       |
| `encoder_missing`        | 1      | 409  | 能力快照中编码器不可用                                            |
| `container_incompatible` | 1      | 400  | 容器不支持该编码或参数                                            |
| `filter_missing`         | 1      | 409  | 所需滤镜不可用（含 tonemap 链）                                   |
| `hdr_unsupported`        | 1      | 400  | HDR 源在目标组合下无法保留也无法转码                              |
| `ffmpeg_missing`         | 1      | 409  | ffmpeg / ffprobe 缺失或不是同一构建                               |
| `ffmpeg_install_failed`  | 1      | 502  | 一键获取失败（details.stage: download/checksum/extract/activate） |
| `ffmpeg_unsupported`     | 1      | 409  | ffmpeg 版本过低或缺少必需能力                                     |
| `disk_full`              | 1      | 507  | 磁盘或临时空间不足                                                |
| `resource_exhausted`     | 1      | 503  | 并发或槽位不可用                                                  |
| `ffmpeg_failed`          | 1      | 500  | ffmpeg 非零退出且未命中细分规则                                   |
| `timeout`                | 4      | 504  | 超出时间预算（任务侧记为失败数据）                                |
| `interrupted`            | 1      | 409  | 服务重启导致中断                                                  |
| `server_unreachable`     | 3      | 503  | CLI 连不上本机服务                                                |
| `port_in_use`            | 1      | 409  | 显式端口被占用                                                    |
| `config_invalid`         | 1      | 409  | 配置文件不合法；启动时降级为警告                                  |
| `fs_path_invalid`        | 1      | 400  | 路径不合法或越权                                                  |
| `fs_not_directory`       | 1      | 400  | 目标不是目录                                                      |
| `thumbnail_failed`       | 1      | 500  | 缩略图生成失败（列表场景降级为警告）                              |
| `unknown`                | 5      | 500  | 未分类内部错误或契约不匹配                                        |

退出码：`0` 成功；`1` 其余命令错误；`2` `not_found`；`3` `server_unreachable`；`4` `timeout`；`5` `unknown`。

- 任务进入 `failed` / `canceled` / `rejected` 是数据，不是命令失败。`timeout` 作为任务失败原因时，查询命令仍返回 0，只有 `wait` 超时才以 4 退出。
- `verify` 未通过时命令退出 1，但响应仍是正常数据（`ok:true`），不是错误信封。
- 被清理的产物按 `not_found` 返回；不用单独的错误码。

### 7.2 警告

| code                         | 触发                                               |
| ---------------------------- | -------------------------------------------------- |
| `hdr_tonemapped`             | HDR 源自动转 SDR                                   |
| `hdr_tonemap_disabled`       | 显式 `tonemap:none`，HDR 元数据保留但显示可能异常  |
| `dimensions_adjusted`        | 奇数尺寸修正                                       |
| `bit_depth_reduced`          | 10-bit 请求降到 8-bit                              |
| `two_pass_unsupported`       | 目标体积降为单遍（硬件编码器或容器不支持两遍）     |
| `target_missed`              | 实际体积偏离目标超过 ±5%                           |
| `output_unprobed`            | 产物探测失败，任务仍为 `done`                      |
| `vfr_converted`              | VFR 源改为恒定帧率                                 |
| `audio_missing`              | 源没有音轨，交付为纯视频                           |
| `audio_tracks_dropped`       | 音轨超出容器或策略上限被丢弃                       |
| `subtitles_dropped`          | 字幕未被复制或烧录                                 |
| `metrics_unavailable`        | 度量超时或滤镜缺失                                 |
| `config_invalid`             | 配置被忽略或回退                                   |
| `retried_after_interruption` | 旧版本遗留：重启后自动重试过；当前只展示，不再产生 |

警告不改变终态；`done` + 警告是正常结果。界面与 `show` 必须显示全部警告，不静默吞掉。
