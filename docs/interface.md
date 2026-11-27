# V1 接口与状态规格（AI 优先）

- 状态：设计定稿，Phase 0 骨架已落地
- 日期：2026-11-19
- 当前事实以此文件与 [design.md](design.md) 为准；机制说明见 [knowledge/ffmpeg-model.md](knowledge/ffmpeg-model.md)

## 1. 设计原则

1. **机器接口是第一公民**：每个能力先有稳定的 JSON 形态，界面是它的消费者之一。
2. **无交互**：命令不读 stdin、不等待按键；所有输入走参数。AI 卡在提示符上等于失效。
3. **输出可解析**：固定信封、固定键、枚举用机器名、错误有码。中文只出现在界面层。
4. **长任务异步**：创建即返回 id；`wait` 只是封装轮询的便利命令，不改变模型。
5. **人的审查是机器可读的信号**：确认与拒绝都落库，拒绝必须带原因，AI 随后可读。
6. **可穿透**：编译后的 argv 与原始 stderr 永久保留，任何问题都能绕开工具复现。
7. **自描述**：新 agent 拿到二进制后，靠 `schema` 和 `info` 就能自举，不需要读文档。
8. **人机同源**：REST、CLI、SSE 共用同一套 `TaskSummary` / `TaskDetail` 与参数契约，不做 AI 专用形状。
9. **本地文件可用**：界面通过服务端文件选择器或路径输入拿到绝对路径；不要求普通人手输路径，trial 结果必须可看画面。
10. **深度按需**：`probe` 只给决策摘要；`inspect` 按 section 取技术档案，避免整份 ffprobe JSON 进入 AI 上下文。

## 2. 状态机

```
                 ┌──────── reject(note) ──────> rejected
                 │
draft ───────────┼──────── confirm ───────────> queued ──> running ──> done
  │              │                                 │           │
  │              └──────── cancel ────> canceled   │           ├──> failed
  └── cancel ──────────────────────────────────────┘           └──> canceled
```

- `draft`：仅 `render` 产生，等人审查。
- `rejected`：人拒绝的草稿，终态；`review_note` 必填，作为给 AI 的反馈。
- `trial` 创建即 `queued`，无草稿态；人工确认只约束交付产物，不约束临时产物。
- `probe` 不是任务：同步执行，只写 `media`，不落 `tasks`。
- **终态迁移用 CAS**：`UPDATE … WHERE id=? AND status IN (...)`；`changes != 1` 即冲突，返回 `state_conflict`。
- **全局 `seq`**：每次写入在同一事务内递增 `meta.seq`，任何行变更都取一个新值。`seq` 用于 UI 收敛、`status --since` 和 SSE 事件 id；行内不再有 `rev`。
- `group_id` 把同一源、同一轮比较的 trial 与最终 render 关联起来；任务之间不建父子层级。
- `derived_from_task_id` 记录“这个 render 草稿来自哪个 trial”，用于 UI 的“用这个 trial 创建交付”和审计。
- 服务启动时，残留 `running` 一律置 `failed`，`error_code=interrupted`，并清理半成品。

## 3. 数据模型

```
media(
  id, seq, path, real_path, size, mtime_ms, fingerprint_sha256,
  facts_json, probed_at, created_at
)

tasks(
  id, seq, kind, status,
  group_id, media_id, preset_id, preset_name,
  source_path_snapshot, output_path, overwrite,
  params_json, params_hash, params_contract,
  compile_meta_json, argv_json, derived_from_task_id,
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

- `kind`：`trial | render`
- `status`：`draft | rejected | queued | running | done | failed | canceled`
- `phase`：`probing | encoding | muxing | verifying | finalizing`
- `created_by`：`user | cli | mcp:<client>`，仅审计，不作为权限判据。
- `media_id` 必填：trial 与 render 必须关联一次 probe 结果。
- `group_id`：同源比较组；同一组可包含多个 trial 和一个由 trial 派生的 render。
- `preset_id` / `preset_name`：创建时固定；预设之后被修改或删除，不影响已创建任务。
- `params_json`：服务端展开默认值后的完整参数；`params_hash` 针对这份展开值计算。
- `params_contract`：参数语义与编译器映射的版本；与 `params_hash` 一起参与确认与去重。
- `compile_meta_json`：`{compiled, compiler_version, ffmpeg_path, ffmpeg_version, capability_digest, warnings}`。
- `source_path_snapshot`：创建时的源路径，供审计与展示；真实读取以 `media.path` 为准。
- `warnings_json`：`[{code,message}]`，编译期与 probe 期的非致命问题；无值写 `[]`。
- `error_json`：统一错误形状；`error_code` 单独保留用于列表过滤。
- `log_path`：任务 stdout/stderr 合并日志；raw 日志单独放 `data/logs/raw/`。

**媒体指纹**

- `fingerprint_sha256` 是源文件全量 SHA-256，probe 时计算一次。
- `path + size + mtime_ms` 只用于判断“是否需要重算哈希”，不作为复用 trial 的依据。
- 文件变化、哈希失败或无法确认同一性时，一律按新源处理（fail-open），禁止复用已有 trial。
- 大文件哈希是 probe 的一次性成本；开始编码前若 `path + size + mtime_ms` 变化，必须重新 probe 或返回 `media_changed`。

**去重键**

```text
media.fingerprint_sha256
+ params_hash
+ params_contract
+ ffmpeg_build
+ capability_digest
+ measure_ctx
```

`measure_ctx` 含 sample_ranges 与 reference_chain；只复用 `done` 且已有 metrics 的行。

**指标**

- trial 完成后记录 `output_bytes`、`bitrate_kbps`、`ssim`、`psnr` 与 `reference`。
- `reference` 由源解码后套用与该 trial 相同的 scale/fps/pix_fmt 生成，不重新编码；只比较输出几何相同的两张图。
- 跨分辨率不产出 SSIM/PSNR 结论，`metrics.ssim` / `metrics.psnr` 写 `null`；界面改用体积/码率并提示人工看画面。
- `reference` 形状：`{measure_ctx:{version,sample_ranges:[{start_ms,end_ms}],reference_chain}}`；去重时与本次编译出的链逐项比较，`version` 或链不一致即不复用。
- 测量有独立 300s 超时；失败原因写 `reference.reason`（`measure_spawn_failed`、`measure_timeout`、`measure_failed`、`no_metrics`、`source_missing`），指标写 `null`，任务照常记为 `done`。
- 取消任务会同时终止测量进程；测量成功时 `measured_at` 为该次测量时间。

## 4. 通用约定

### 4.1 输出信封

```json
{"schema":1,"ok":true,"data":{},"warnings":[],"error":null}
{"schema":1,"ok":false,"data":null,"warnings":[],
 "error":{"code":"...","message":"...","hint":"...","details":{}}}
```

- `schema` 为信封契约版本；破坏性变更才递增，新增字段不算。
- `params_contract` 是参数语义版本，独立于 `schema`。
- `--json` 显式开启；**非 TTY 时默认 JSON**，TTY 下默认表格。管道给 agent 时无需加参数。
- 错误只有一种形状：`{code, message, hint, details}`，CLI、REST、SSE、日志共用。
- `message` 不回显调用方传入的值；`hint` 只给类型化补救；`details` 放结构化补充（ffmpeg exit code、stderr 尾部路径、字段名），不放原始输入。

### 4.2 退出码

| 码  | 含义                                                                                                        |
| --- | ----------------------------------------------------------------------------------------------------------- |
| 0   | 命令执行成功；任务进入 `failed`/`canceled`/`rejected` 属于数据，不是命令失败                                |
| 1   | 用法、参数、鉴权或状态冲突类错误（`parameter_invalid`、`unauthorized`、`port_in_use`、`state_conflict` 等） |
| 2   | 资源不存在                                                                                                  |
| 3   | 服务不可达                                                                                                  |
| 4   | `wait` 超时                                                                                                 |
| 5   | 服务端内部错误                                                                                              |

### 4.3 服务发现、单实例与鉴权

`serve` 启动后在数据目录写 `server.json`：

```json
{
  "schema": 1,
  "port": 7701,
  "token": "...",
  "pid": 1234,
  "boot_id": "...",
  "started_at": "...",
  "version": "...",
  "params_contract": 1
}
```

- **端口**：默认 `config.server.port=7701`。未显式传 `--port` 且端口被占用时，自动绑定 `port 0`，把实际端口写回 `server.json`；显式 `--port` 被占用返回 `port_in_use`。
- **单实例**：数据目录下 `server.lock` 独占锁。启动时若锁被持有，读 `server.json` 并请求 `GET /api/info` 校验 `boot_id` 与 pid：存活则只打开浏览器，进程已死则接管。
- **CLI 鉴权**：`Authorization: Bearer <token>`。
- **UI 鉴权**：`GET /` 在本地同源请求上下发 `HttpOnly; SameSite=Strict` 会话 cookie；页面内的受保护 REST 与 SSE 都用 cookie。`GET /api/info` 的公开最小形状不需要凭据，`?full=1` 需要 Bearer 或 UI cookie；UI 首屏只读公开形状。token 不进 URL。服务重启后旧 cookie 失效，前端收到 401 自动刷新一次。
- **Origin/Host**：请求带 `Origin` 时必须等于 `http://127.0.0.1:<port>`，否则 403；`Host` 同样限定本地地址。CLI 无 Origin，凭 token。
- **数据目录**：默认 `%LOCALAPPDATA%\FFBeacon`；仅当显式 `--portable` 或可执行文件旁存在 `portable.marker` 时才用旁边的 `data/`，避免写进 UAC 虚拟化目录。
- **CLI 查找顺序**：`FFBEACON_SERVER` 环境变量 → 逐个候选 `server.json`（默认数据目录与可执行文件旁的 portable 目录；`--portable` 或 `portable.marker` 时 portable 优先）→ 默认端口 `7701`。候选必须用公开 `GET /api/info` 探活并与文件中的 `boot_id` 和 pid 完全匹配后才采用其 token；全部不活返回 `server_unreachable`，实例活着但没有匹配的 `server.json` 返回 `unauthorized`。陈旧文件不会遮蔽活实例，也不会把 token 发给别的进程。

### 4.4 并发与上限

- 默认并发 `render=1`、`trial=2`，由人在设置里修改；超出排队，不拒绝。
- **两条独立队列**：render 有独立槽位，不被两个长 trial 长时间占满；trial 槽位空闲时 render 可立即启动。
- 临时磁盘默认 `5 GiB` 或可用空间 10%，取小值；上限同时计入 `data/tmp` 已有文件、排队 trial 的源大小预留与本次内容；超限时新 trial 返回 `disk_full`。
- 单任务墙钟：trial 15 min，render 2 h；超时按 `timeout` 失败并清理半成品。
- `status` 默认 `--limit 200`；不带 `--since` 时返回**最新的** 200 行（页内仍按 `seq` 升序），`next_seq` 取页内最大 `seq`，`has_more` 表示还有更早的行；带 `--since` 时仍是向前翻页。`log` 单次最多 1 MiB；SSE 不推送完整日志。

### 4.5 agent 调用约定

- `info` 与 `schema` 每次会话各调一次即可，不要每条命令前重复 `info`。
- 非 TTY 默认 JSON，agent 不需要追加 `--json`；该标志只用于在 TTY 下强制机器输出。
- 命令自动发现服务（按 §4.3 逐个候选探活并校验 `boot_id`/pid）；连不上时返回 `server_unreachable` 与启动提示，不需要先跑 `info` 探活。
- 批量任务用 `wait` 收口；长批次再配合 `status --since`，不要高频轮询 `status`。
- `schema` 只随版本变化，不需要每次任务重取。
- 复杂参数写文件后用 `--params-file`；不要在内联参数里塞长 JSON。
- 深度技术信息用 `inspect --section` 取所需部分；不要无脑 `--section all`。
- 人选完 trial 后，用 `render --from-trial <id>` 创建交付草稿，不要重新拼参数。
- 任务失败先看 `show` 的 `error` 与 `hint`，需要区分工具问题时再用 `raw --from-task`。

### 4.6 配置文件

`<数据目录>/config.json` 是全局设置的唯一持久层；首次启动生成，UTF-8 JSON（容忍 BOM）。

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

- 优先级：CLI 参数（如 `serve --port`、`--no-open`）> `config.json` > 内置默认。环境变量只用于服务发现，不覆盖配置。
- 读取：启动时读一次。界面修改立即生效并原子写回；手工编辑后需重启，运行中手改不会生效，且下次界面写回会覆盖。
- 容错：文件损坏、版本未知或字段非法时仍以默认值启动，`info.data.config.warnings` 列出问题；不静默忽略，也不自动覆盖坏文件。
- 写回：只合并已知键，未知键保留；先写临时文件再 rename，避免半写。
- `ffprobe_path` 为空时，按 `ffmpeg.path` 同目录查找，再回退 `PATH`。
- `documents.ffmpeg_download` 是界面 ffmpeg 缺失横幅的“前往下载”入口，必须是 `http(s)` URL；设为 `null` 时按钮禁用。FFBeacon 只提供链接，不代下载、不自动写入 `bin/`。
- 令牌不在 `config.json`；服务 token 只在 `server.json`，每次启动生成。
- CLI 只读：`ffbeacon config path` 与 `ffbeacon config get`；不提供 `config set`，修改只走界面或人工编辑，防止 AI 绕过权限矩阵。

### 4.7 任务形状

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
- `terminal` 由 status 派生，但显式返回，方便 agent 不做状态表推断。
- `status` 只回摘要：不含完整路径、参数或日志，体积随行数线性增长；完整信息只走 `TaskDetail`。

**TaskDetail**（`show`）：

```json
{
  "summary": {"…TaskSummary…"},
  "media": {"media_id":"m_...","path":"D:\\v\\a.mp4","fingerprint_sha256":"...", "facts":{}},
  "params": {"…展开后的嵌套参数…"},
  "params_hash": "...", "params_contract": 1,
  "compiled": {"encoder":"libx264","quality_option":"-crf","quality_value":23,
                "speed_option":"-preset","speed_value":"medium",
                "derived_flags":[], "advanced_flags":[],
                "compiler_version":1, "ffmpeg_path":"...",
                "ffmpeg_version":"...", "capability_digest":"..."},
  "argv": ["-hide_banner","-y","..."],
  "metrics": {"output_bytes":0,"bitrate_kbps":0,"ssim":null,"psnr":null,
               "reference":{},"measured_at":null},
  "warnings": [{"code":"dimensions_adjusted","message":"..."}],
  "error": null,
  "review": {"note":null,"reviewed_at":null,"confirmed_at":null},
  "log_tail": ["..."], "log_path": "...",
  "source_path": "D:\\v\\a.mp4", "output_path": "D:\\v\\a.ffbeacon.mp4",
  "overwrite": false, "derived_from_task_id": null
}
```

- `TaskDetail` 是唯一全量形状；REST、CLI、UI 共用。
- `show.data.summary` 仍是同一份 `TaskSummary`，不另造状态字段。

## 5. 命令契约

命令注册表是唯一来源：同一份 `CommandSpec` 生成参数解析、`--help`、`schema`、REST 路由与校验，四者不漂移。

### 5.1 `--params` 参数契约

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
    "advanced": {}
  },
  "audio": {
    "mode": "encode",
    "codec": "aac",
    "bitrate": 128000
  },
  "container": "mp4",
  "faststart": true,
  "subtitles": "none",
  "trim": { "start_ms": 0, "end_ms": null }
}
```

| 字段                 | 类型                                           | 默认          | 校验                                                                           |
| -------------------- | ---------------------------------------------- | ------------- | ------------------------------------------------------------------------------ |
| `video.codec`        | `h264 \| hevc \| av1 \| vp9`                   | `h264`        | 与 `container`、`hwaccel` 兼容                                                 |
| `video.hwaccel`      | `none \| nvenc \| qsv \| amf \| videotoolbox`  | `none`        | `doctor` 单帧试编通过才接受                                                    |
| `video.quality`      | integer \| null                                | 按编码器      | 0–63；实际范围按编码器；与 `bitrate` 互斥；越低越好                            |
| `video.bitrate`      | integer \| null                                | null          | 单位 bps；与 `quality` 互斥                                                    |
| `video.speed`        | `fastest \| fast \| medium \| slow \| slowest` | `medium`      | 按编码器映射；不跨编码器比数值                                                 |
| `video.resolution`   | `source \| 720p \| 1080p \| 1440p \| 2160p`    | `source`      | 短边语义；默认不放大；按显示几何修正 rotation                                  |
| `video.fps`          | number \| null                                 | null          | 0.1–240；null 表示跟随源；VFR 见 §5.6                                          |
| `video.pixel_format` | `yuv420p \| yuv420p10le`                       | `yuv420p`     | 8-bit 是兼容性底线；10-bit 需编码器支持                                        |
| `video.advanced`     | object                                         | `{}`          | 仅白名单键：`profile`、`level`、`tune`、`gop`、`bframes`、`refs`；按编码器校验 |
| `audio.mode`         | `encode \| copy \| none`                       | `encode`      | `copy` 仅容器兼容时                                                            |
| `audio.codec`        | `aac \| opus \| null`                          | `aac`         | `encode` 时必填；`copy`/`none` 时必须 null                                     |
| `audio.bitrate`      | integer \| null                                | 128000        | 单位 bps；`encode` 时可用；`copy`/`none` 时必须 null                           |
| `container`          | `mp4 \| mkv \| webm`                           | `mp4`         | 与编码器/音频兼容                                                              |
| `faststart`          | boolean                                        | mp4 为 `true` | 仅 mp4 生效；其他容器忽略                                                      |
| `subtitles`          | `none \| copy`                                 | `none`        | `copy` 仅 mkv 或兼容 mp4；不支持的轨显式拒绝                                   |
| `trim.start_ms`      | integer                                        | 0             | ≥ 0                                                                            |
| `trim.end_ms`        | integer \| null                                | null          | > start；≤ 源时长                                                              |

- 未知字段直接拒绝，不静默忽略。
- 校验失败一次返回全部问题：`parameter_invalid`，`details.fields=[{field,reason}]`。
- 输入可以省略字段；服务端先补默认值、展开 preset，再算 `params_hash`；`params_json` 存展开后的完整对象。
- `quality`/`bitrate` 展开后必须且只能有一个非空；`quality=null` 时用编码器默认值。
- `--params <json>` 只收内联 JSON；对象即单条，数组即批量。复杂参数用 `--params-file <path>`。
- 数组只用于 `trial` 批量；`render` 只接受单个对象。
- `--params-file` 与 `--params` 互斥；文件为 UTF-8（容忍 BOM），最大 1 MiB，内容同上（对象或数组）；相对路径按当前工作目录解析。
- 不使用 `@file` 后缀：`@` 在 PowerShell 有特殊含义，且路径字符串本身是合法 JSON，容易产生歧义。
- 不提供整份 job 文件：除参数外的标志都很短，再包一层会引入第二套优先级与校验。
- **规范化**：补默认值 → 键排序 → 数字转最简形式 → 拼上 `params_contract` → SHA-256，得到 `params_hash`。确认、去重、草稿绑定都用这个值。
- **快捷入口**：`--preset <name>` 与 `--params`、`--params-file` 互斥。服务端把预设展开成完整参数后再算 `params_hash`；任务同时保存预设名与展开后的 `params_json`。之后修改预设不影响已创建任务。
- **从 trial 复用**：`render --from-trial <id>` 复制 trial 的 `media_id`、展开参数与 `group_id`，重新按当前 `params_contract` 校验并计算哈希；不允许再同时传 `--params`/`--preset`。

### 5.2 命令表

| 命令      | 写         | 用途                                   |
| --------- | ---------- | -------------------------------------- |
| `serve`   | —          | 启动服务，打印 URL 与 token            |
| `info`    | —          | 版本、服务状态、ffmpeg、任务计数       |
| `schema`  | —          | 机器可读的命令契约                     |
| `config`  | —          | 配置路径与当前生效值（只读）           |
| `doctor`  | —          | 编码器/滤镜/硬件能力                   |
| `probe`   | 写 `media` | 媒体事实                               |
| `inspect` | —          | 深度技术信息（只读）                   |
| `presets` | —          | 列出人类预设（含种子预设，只读）       |
| `trial`   | 写         | 批量创建试编码                         |
| `status`  | —          | 任务列表（可过滤、可增量）             |
| `show`    | —          | 单任务全量信息                         |
| `log`     | —          | 游标分页读日志                         |
| `render`  | 写         | 创建 `draft`，不执行                   |
| `cancel`  | 写         | 取消任务                               |
| `wait`    | —          | 阻塞至终态、草稿或超时                 |
| `guide`   | —          | 输出机制说明                           |
| `raw`     | —          | 原版 ffmpeg/ffprobe 透传诊断，不建任务 |

### 5.3 常用命令细节

**`info`（自举）**

```
ffbeacon info --json
→ data: {version, schema, params_contract, seq,
         server:{url, port, pid, boot_id, uptime},
         ffmpeg:{path, version, ffprobe, hardware},
         capabilities:{digest, verified_at},
         counts:{queued, running, drafts},
         config:{path, warnings}, data_dir}
```

公开 `GET /api/info` 只返回 `{version, schema, params_contract, server, counts, ffmpeg:{present, version}, config:{warnings, documents}}`，不含 `seq`、本地路径或 `data_dir`；`?full=1` 需要 Bearer 或 UI cookie，返回上面的完整形状。Phase 0 骨架暂未返回 `ffmpeg.hardware` 与 `capabilities`，doctor 落地后补齐。

**`schema`（自描述）**

```
ffbeacon schema [--command <name>]
→ data: {schema, params_contract, commands:[…]}
```

- 每个命令带 `writes`、`executes`、`requires_confirmation`、`human_only`、`dangerous`。
- `render` 标记 `executes:false`、`requires_confirmation:true`；`confirm`/`reject` 标记 `human_only:true`；`raw` 标记 `dangerous:true`、`token_only:true`。
- `schema` 本地执行，不需要服务在线。

**`config`（只读）**

```
ffbeacon config path
ffbeacon config get
→ data: {path, config, warnings}
```

**`doctor`（能力矩阵）**

```
ffbeacon doctor [--refresh]
→ data: {ffmpeg:{path,version}, capability_digest, verified_at,
         encoders:[{name, present, verified, quality_option,
                    quality_range, speed_map, containers,
                    hwaccel, error}]}
```

- 以单帧试编验证编码器，不只看 `-encoders`。
- 结果带 TTL 缓存；`--refresh` 强制重建。缓存键含 ffmpeg path、版本、mtime 与 OS。
- `show.compiled` 的 `capability_digest` 必须能在 `doctor` 结果里找到来源。

**`probe`（媒体事实）**

```
ffbeacon probe <path> [--refresh]
→ data: {media_id, cached:true|false,
         facts:{duration_ms, width, height, display_width, display_height,
                rotation, sar, dar, fps, avg_fps, vfr, pix_fmt, bit_depth,
                hdr, color, video_codec, audio:[{codec,channels,sample_rate,language}],
                subtitle_count, container, bitrate, size}}
```

- 同步命令，不创建任务行；结果按全量指纹缓存。
- HTTP 契约要求绝对路径；CLI 把相对路径按调用方 cwd 解析后再提交。
- 同一路径内容变化时写入新的 `media` 行，旧任务继续引用旧事实；`--refresh` 内容不变时保留 `media_id`。
- `display_width/display_height` 已考虑 rotation；编译分辨率以此为准。
- `trial`/`render` 只给 `--source` 时，服务端自动同步 probe。

**`inspect`（深度技术信息，只读）**

```
ffbeacon inspect (<path> | --media <id>)
  [--section streams,format,chapters,hdr | --section all]
→ data: {media_id|null, path, sections:[...],
         streams:[...], format:{...}, chapters:[...], hdr:{...}, warnings:[]}
```

- 默认 `sections=["streams","format","hdr"]`；`chapters` 只在显式请求或 `all` 时返回，避免长章节列表灌进 AI 上下文。
- 只读：不写 `media`、不建任务、不算全量哈希；路径输入不会顺带 probe。
- `--media` 用已 probe 的 `media.path`；路径输入直接交给当前配置的 ffprobe。二者互斥，缺失返回 `parameter_invalid`。
- `--media` 发现 `path+size+mtime` 与 probe 记录不一致时，仍展示当前文件并给 `media_changed` warning；不自动重算哈希或改写 `media`。
- `streams[]` 至少含 `index,type,codec,profile,level,width,height,display_width,display_height,pix_fmt,bit_depth,chroma,fps,avg_fps,bitrate,channels,channel_layout,sample_rate,language,title,default,forced,tags,writing_library`；不适用的字段为 `null`。
- `format` 含 `name,long_name,duration_ms,bitrate,size,tags,encoder,chapters_count`。
- `chapters[]` 含 `start_ms,end_ms,title`。
- `hdr` 含 `is_hdr,transfer,primaries,matrix,mastering_display,max_cll,max_fall,dolby_vision`；`mastering_display` 保留 ffprobe side_data 字段，缺失为 `null`；`dolby_vision` 含 `profile,level,rpu_present,el_present,bl_present,bl_compatibility_id`。
- ffprobe 没报的字段写 `null`，不猜；HDR10+ 动态元数据与 x264 `Encoding settings` 不保证可读，需要时用 `raw --tool ffprobe`。
- 未知 section 返回 `parameter_invalid`；`--media` 不存在返回 `not_found`；路径不可读返回 `input_unreadable`。

**`presets`（只读）**

```
ffbeacon presets
→ data: {presets:[{id,name,description,builtin,params}]}
```

- 种子预设：`web-1080p`、`small-720p`、`high-quality-1080p`；人可在界面另存自己的预设。
- CLI 只读；预设的写入只走界面，避免 AI 改变人类默认选项。
- 界面选择预设会把 `params` 展开并填入参数编辑器（可见、可继续修改），不保留隐式的预设状态；提交的始终是编辑器里的参数。

**`trial`（粗粒度批量）**

```
ffbeacon trial (--media <id> | --source <path>)
  (--params <json> | --params-file <path> | --preset <name>)
  [--group <id>] [--dedupe|--no-dedupe] [--as <client>]
→ data: {media_id, group_id, tasks:[{id,status,reused_from}]}
```

- 只给 `--source` 时，服务端先同步 probe，再创建任务；响应回带 `media_id`。
- 默认 `--dedupe`。去重键见 §3；只复用 `done` 且已有 metrics 的行。
- 创建即返回，不等待执行。
- 同一组 trial 共享 `group_id`；未传时服务端生成。

**`status`（紧凑、增量）**

```
ffbeacon status [--group <id>] [--ids a,b] [--kind trial|render]
  [--since <seq>] [--limit 200]
→ data: {next_seq, has_more, tasks:[TaskSummary]}
```

- 列表只回 `TaskSummary`；细节走 `show`。
- 不带 `--since`：返回最新的 `--limit` 行，页内按 `seq` 升序；`next_seq` 取页内最大 `seq`，`has_more` 表示还有更早的行。界面把首屏当成全量状态，返回最旧的一页会让超过 `--limit` 的新任务永远不出现。
- 界面首屏载入 200 行；「加载更早」按同一个最新窗口把 `--limit` 每次扩大 200，最多 1000 行（`MAX_TASK_LIMIT`），达到上限后提示更早的任务未显示。轮询与刷新沿用当前窗口宽度，不会把已载入的更早行丢掉。
- `--since <seq>`：只回 `seq` 更大的行；`next_seq` 取本页最大 `seq`，`has_more` 表示还有下一页。用 `next_seq` 作为下一次的 `--since`，不会漏行。
- 空页时 `next_seq` 保持调用方传入的 `since`（不带 `since` 时为 `0`）。

**`show`（全量）**

```
ffbeacon show <id>
→ data: TaskDetail
```

- `summary`、`media`、`params`、`compiled`、`argv`、`metrics`、`warnings`、`error`、`review`、`log_tail`、`log_path` 一次给全。
- `compiled` 是调试面：显示编码器、质量选项与值、速度选项与值、派生标志、高级标志、编译器版本、ffmpeg 路径/版本、能力摘要。

**`log`**

```
ffbeacon log <id> [--tail 50] [--cursor <opaque>]
→ data: {lines:[...], cursor, eof}
```

- 默认只回尾部；`cursor` 支持连续跟随；单次输出上限 1 MiB。

**`render`**

```
ffbeacon render (--media <id> | --source <path> | --from-trial <id>)
  [--params <json> | --params-file <path> | --preset <name>]
  [--output <abs path>] [--group <id>] [--overwrite] [--as <client>]
→ data: {id, status:"draft", media_id, group_id,
         params_hash, params_contract, output, derived_from}
```

- **默认输出**：源文件同目录，`<stem>.ffbeacon.<ext>`；已存在则依次 `ffbeacon-2`、`ffbeacon-3`。
- 输出永远不得等于源路径（`output_is_input`）。
- 已存在且未传 `--overwrite`：`output_exists`，`details.suggested_output` 给出一个可用路径（`<name>-2<ext>`）。`--overwrite` 只允许替换非源文件。
- `--from-trial` 与 `--media`/`--source`/`--params`/`--preset`/`--params-file` 互斥；它复制 trial 的媒体、参数和 group，`derived_from_task_id` 指向该 trial。
- 草稿创建时固定 `params_hash` 与 `params_contract`；确认时必须回传同一个值。
- 创建只产生 `draft`，不执行。

**`cancel`**

```
ffbeacon cancel <id...>
→ data: {tasks:[{id,status}]}
```

- 允许 `draft`、`queued`、`running`；终态返回 `state_conflict`。
- 取消分两步：先把行 CAS 到 `canceled`，再杀进程树。ffmpeg 以 `stdin: 'ignore'` 启动且 argv 带 `-nostdin`（不读 stdin，收不到 `q`），因此立即强杀：Windows 直接 `taskkill /PID <pid> /T /F`，`taskkill` 失败时回退 `proc.kill()`；POSIX 先给进程组 `SIGTERM`，等 5 秒再 `SIGKILL` 进程组。运行器不写任务状态。
- 杀完 15 秒仍未退出：再补一次 `SIGKILL`；又过 10 秒仍活着则释放 trial 槽位（避免卡死的子进程永久占用并发）并在服务端控制台留一条诊断。
- 取消后删除半成品；状态与 SSE 一致。

**`wait`**

```
ffbeacon wait <id...> [--timeout 300] [--interval 1]
→ data: {pending_review:boolean,
         tasks:[{…TaskSummary…, terminal, next_action}]}
```

- 终态任务返回 `terminal:true`、`next_action:null`，命令退出码 0（任务失败也是数据）。
- 任一任务是 `draft` 时立即返回，`pending_review:true`、`next_action:"confirm"`，不等到超时。
- 超时退出码 4；服务不可达 3；内部错误 5。
- `wait` 只轮询 `GET /api/tasks/:id`，不依赖 SSE。

**`guide`**

```
ffbeacon guide [--section <name>]
→ data: {sections:[{name,title,body}]}
```

- 本地执行；内容随二进制嵌入，不依赖服务与外部文档。

**`raw`（诊断透传）**

```
ffbeacon raw -- <argv...>
ffbeacon raw --argv '["-i","D:\\v\\a.mp4","-f","null","-"]
  [--tool ffmpeg|ffprobe]
  [--from-task <id>] [--dry-run]
  [--ffmpeg <path> | --current-ffmpeg]
  [--timeout 600]
→ data: {raw_id, tool, argv, exit_code, duration_ms, log_path}
```

- 只收 token 数组：`--` 后的每个 token 原样进入 argv；`--argv` 必须是 JSON 字符串数组；不按空格拆字符串，不经过 shell。
- `--from-task <id>` 从该任务的 `compile_meta`/`argv` 重建命令；与 `--`/`--argv` 互斥。
- `--dry-run` 只返回 argv，不执行。
- `--ffmpeg` 显式指定二进制；`--current-ffmpeg` 使用当前配置；都不传时用当前配置。
- 不建任务、不写 `tasks`；日志写 `data/logs/raw/<raw_id>.log`。
- ffmpeg 非零退出是数据：`ok:true`、`exit_code` 非零；只有服务无法启动进程才返回错误信封。
- `raw` 只在 CLI 暴露，需要 Bearer token；界面不提供入口。

### 5.4 人工审查（只有 REST）

```
POST /api/tasks/:id/confirm
  {params_hash, params_contract, output?, overwrite?}
POST /api/tasks/:id/reject   {note}
POST /api/tasks/:id/cancel
```

- confirm 必须带 `params_hash` 与 `params_contract`；与草稿当前值不一致返回 `params_changed`。
- confirm 可选改 `output`/`overwrite`；服务端重新校验 `output_is_input`、`output_exists`、目录可写，再在同一事务内 CAS `draft -> queued`。
- 确认只消费一次；重复确认返回 `state_conflict`。
- reject 的 `note` 必填，写 `review_note` 并置 `rejected`。
- confirm/reject 仅接受 UI 会话 cookie；Bearer token 返回 `human_only`。

### 5.5 文件选择与预览

**`GET /api/fs?path=&mode=files|dirs`**

```json
{
  "path": "D:\\v",
  "parent": "D:\\",
  "roots": [{ "name": "C:", "path": "C:\\" }, { "name": "D:", "path": "D:\\" }],
  "entries": [
    {
      "name": "a.mp4",
      "path": "D:\\v\\a.mp4",
      "kind": "file",
      "size": 123,
      "mtime_ms": 0,
      "ext": ".mp4"
    },
    { "name": "out", "path": "D:\\v\\out", "kind": "dir", "size": null, "mtime_ms": 0, "ext": null }
  ],
  "truncated": false
}
```

- 单次最多返回 1000 条（`FS_ENTRY_LIMIT`，目录在前、同类按名称）；还有更多条目时 `truncated` 为 `true`，界面提示用户用路径输入进入子目录。

- 只读；不写入、不删除、不重命名。
- `mode=files` 返回目录 + 常见视频扩展名；`mode=dirs` 只返回目录。
- `path` 为空时从用户主目录开始；Windows 同时返回盘符 `roots`。
- 路径不存在返回 `fs_path_invalid`；对文件使用 `dirs` 模式返回 `fs_not_directory`。
- 需要 UI cookie 或 Bearer token；不允许跨源页面调用。

**`GET /api/media/:id/file`、`GET /api/tasks/:id/file`**

- 返回源/产物文件，支持 `Range`，供 `<video>` 拖动播放与下载（`HEAD` 只回头部）。
- 只允许 `media.path` 或该任务 `output_path`；不接受任意路径参数。任务不存在返回 `not_found`（`details.reason=task_not_found`）。
- trial 产物已清理或该行没有 `output_path` 时返回 404：文件端点用普通 404 信封（`not_found`，`details.reason=output_missing`），缩略图端点同样返回 `not_found`，只有抽帧真的失败才给 `thumbnail_failed`。UI 显示“已清理”，不报服务错误。
- 凭据与 `/api/fs` 相同：UI cookie 或 Bearer token；不允许跨源页面调用。
- trial 产物留存（`data/tmp/trials`）：每个 group 保留最近一次 `done`；其余 `done` 保留 24 h 供同批比较；被 render 草稿 `derived_from_task_id` 引用时 pin 到草稿终态；`queued`/`running` 与 render 交付物不动；失败/取消的半成品与无任务行的孤儿文件直接删除。服务启动、每个 trial 成功后以及手动清理都会执行这套留存规则。
- 删除任务记录不在 V1 范围；释放空间用下面的手动清理。

**`POST /api/tmp/cleanup`**

```json
// 请求
{ "mode": "retention" }
// 响应 data
{
  "mode": "retention",
  "removed_files": 3,
  "freed_bytes": 1048576,
  "kept_files": 5,
  "used_bytes": 2097152,
  "limit_bytes": 5368709120
}
```

- `mode` 默认 `retention`：按上面的留存规则清理；`mode=all` 额外放弃 24 h 宽限与“每组最新”，只保留 pin、`queued`/`running` 与 render 交付物，用于磁盘告急时的手动释放。
- 两种模式都不删除 pin 的产物与正在运行任务的输出；`used_bytes` 是 `data/tmp` 当前总量，`limit_bytes` 与 §4.4 的容量上限同源。
- 凭据与 `/api/fs` 相同：UI cookie 或 Bearer token；界面在任务队列提供入口，带范围选择。

**`GET /api/media/:id/thumbnail?at_ms=`、`GET /api/tasks/:id/thumbnail?at_ms=`**

- 用当前 ffmpeg 抽一帧 JPEG；`at_ms` 默认时长的 10%（产物缩略图用其 media 行的时长，缺失按 0），不能超出时长。
- 缓存到 `data/tmp/thumbs/`；缓存键含源标识（media id + 指纹，或任务 id + `output_path` + 体积 + mtime）与时间点，产物被重新生成后不会命中旧帧。失败返回 `thumbnail_failed`，UI 显示占位图，不影响任务状态。
- 所有容器都走 ffmpeg 抽帧；mkv 等浏览器不能直接播的格式，至少能看到画面。

### 5.6 源特征策略

编译器和 probe 必须显式处理以下事实，不能把“参数能传”当成“结果正确”：

| 源特征                | 策略                                                    | 警告/错误                      |
| --------------------- | ------------------------------------------------------- | ------------------------------ |
| rotation              | 按 `display_width/display_height` 缩放，默认 autorotate | 无（信息）                     |
| HDR（PQ/HLG/BT.2020） | V1 不做 tonemap；直接转 SDR 发灰，因此拒绝              | `hdr_unsupported` + hint       |
| VFR                   | 未指定 `fps` 时按 `avg_fps` 转 CFR；指定则用指定值      | `vfr_converted` warning        |
| 奇数宽高 / 非方形像素 | `trunc(iw*sar/2)*2` 修正；默认不放大                    | `dimensions_adjusted` warning  |
| 10-bit / 4:2:2        | 默认输出 `yuv420p`；显式 `pixel_format` 才保留 10-bit   | `bit_depth_reduced` warning    |
| 多音轨                | 默认第一条，`audio.mode` 可 copy/encode/none            | `audio_tracks_dropped` warning |
| 字幕                  | 默认丢弃；`subtitles: copy` 仅兼容容器                  | `subtitles_dropped` warning    |
| 分辨率                | 短边语义；竖屏 1080p 仍是短边 1080；不放大              | 无（信息）                     |
| trim                  | 毫秒；`-ss` 在 `-i` 前并启用精确 seek                   | 无（信息）                     |

## 6. 错误码

与 UI、日志共用同一套。所有错误都走 `{code, message, hint, details}`。

| code                     | 含义                               | hint 指向                 |
| ------------------------ | ---------------------------------- | ------------------------- |
| `ffmpeg_missing`         | 找不到 ffmpeg/ffprobe              | 选文件或放进 `bin/`       |
| `ffmpeg_unsupported`     | 版本低于 6.1                       | 升级                      |
| `input_unreadable`       | ffprobe 读不了                     | 检查文件完整性            |
| `input_incomplete`       | moov 缺失                          | 重新导出源                |
| `encoder_missing`        | 构建缺少编码器或硬件不可用         | `doctor`                  |
| `filter_missing`         | 缺少滤镜                           | `doctor`                  |
| `container_incompatible` | 编码器×容器不兼容                  | 换容器或编码器            |
| `hdr_unsupported`        | HDR 源需要 tonemap，V1 不支持      | 先转 SDR 或用 `raw` 验证  |
| `parameter_invalid`      | 参数越界或组合冲突                 | `details.fields`          |
| `params_file_unreadable` | 参数文件不存在或读不了             | 检查路径与编码            |
| `params_file_invalid`    | 参数文件不是合法 JSON 或超过 1 MiB | 用 `schema` 校验          |
| `not_found`              | 指定的 media/task 不存在           | 检查 id 或重新 `status`   |
| `config_invalid`         | 配置文件无法加载，已用默认值       | 看 `info.config.warnings` |
| `output_exists`          | 未允许覆盖                         | 换路径或 `--overwrite`    |
| `output_is_input`        | 输出等于输入                       | 换路径                    |
| `output_not_writable`    | 输出目录不可写                     | 换目录或检查权限          |
| `media_changed`          | probe 后源文件变化                 | 重新 `probe`              |
| `state_conflict`         | 当前状态不允许该动作               | 重新 `show`               |
| `params_changed`         | 确认的哈希/契约与草稿不一致        | 重新读取草稿              |
| `human_only`             | 该动作只允许 UI 会话               | 在界面操作                |
| `unauthorized`           | 缺少/过期 token 或 cookie          | 重新打开界面或 `serve`    |
| `port_in_use`            | 显式端口被占用                     | 换端口或去掉 `--port`     |
| `fs_path_invalid`        | 文件选择路径不存在                 | 重新选择                  |
| `fs_not_directory`       | 期望目录但给了文件                 | 重新选择                  |
| `thumbnail_failed`       | 抽帧失败                           | 看日志或换时间点          |
| `disk_full`              | 临时空间不足                       | 清理 `data/tmp`           |
| `resource_exhausted`     | 硬件编码器会话失败                 | 退回软编                  |
| `ffmpeg_failed`          | 编码进程启动后非零退出且未归类     | 看任务日志 `log`          |
| `timeout`                | 任务超时                           | 提高上限或缩小范围        |
| `interrupted`            | 服务重启时任务仍处于运行态         | 重新创建任务              |
| `server_unreachable`     | CLI 找不到或连不上本地服务         | 运行 `ffbeacon serve`     |
| `unknown`                | 未归类                             | 附 stderr 尾部            |

- 编码进程启动后非零退出时，服务端按 stderr 归类：`Unknown encoder` / `Encoder … not found` → `encoder_missing`；`No such filter` / `Error initializing filter` / `Failed to configure filter` → `filter_missing`；`No space left on device` → `disk_full`；写输出时 `Permission denied` → `output_not_writable`；其余才是 `ffmpeg_failed`。这些错误的 `details` 都带 `exit_code` 与 `stderr_tail`，任务日志另有完整 stderr。
- 任务日志无法打开（目录不可写）是 `output_not_writable`，`details.reason=log_open_failed`，不会被误报成 `ffmpeg_failed`。

## 7. 权限矩阵

| 动作                                                                  | AI（CLI/MCP）         | 人（界面）                |
| --------------------------------------------------------------------- | --------------------- | ------------------------- |
| probe / inspect / doctor / presets 读取 / status / show / log / guide | ✅                    | ✅                        |
| 创建 trial                                                            | ✅                    | ✅                        |
| 创建 render 草稿                                                      | ✅                    | ✅                        |
| 确认 / 拒绝草稿                                                       | ❌                    | ✅（仅浏览器会话）        |
| 取消任务                                                              | ✅（含他人发起）      | ✅                        |
| 读取配置（`config get` / `info`）                                     | ✅                    | ✅                        |
| 修改全局设置（写 `config.json`）                                      | ❌                    | ✅                        |
| 预设定稿（创建/修改/删除）                                            | ❌                    | ✅                        |
| `raw` 诊断透传                                                        | ✅（仅 Bearer token） | ❌（界面不提供）          |
| 文件选择 / 源与产物预览（`/api/fs`、`/api/*/file`、缩略图）           | ✅（Bearer token）    | ✅（UI cookie，主要入口） |
| 清理 trial 临时产物                                                   | ✅（REST，无 CLI 命令） | ✅（队列按钮）          |
| 删除任务记录                                                          | ❌                    | ❌（V1 不做）             |

`created_by` 只用于审计，不参与授权；取消是可恢复操作，因此不按发起人限制。文件选择与预览是只读端点，§5.5 是权威描述：Bearer token 与 UI cookie 都能读，界面是预期入口，但 agent 也可以直接取源文件、产物与缩略图。

## 8. REST 与 SSE

| 方法                        | 路径                                         | 用途                                                                       |
| --------------------------- | -------------------------------------------- | -------------------------------------------------------------------------- |
| GET                         | `/api/info`                                  | 最小公开信息；`?full=1` 需 Bearer 或 UI cookie                             |
| GET                         | `/api/tasks?since=&limit=&group=&kind=&ids=` | `TaskSummary` 列表，按 `seq` 增量                                          |
| GET                         | `/api/tasks/:id`                             | `TaskDetail`                                                               |
| POST                        | `/api/probe`                                 | `{path, refresh?}`                                                         |
| GET                         | `/api/inspect`                               | `?media_id=&path=&section=`，深度技术信息，只读                            |
| POST                        | `/api/trial`                                 | `{media_id \| source, params \| preset, group?, dedupe?}`                  |
| POST                        | `/api/render`                                | `{media_id \| source \| from_trial, params?, output?, group?, overwrite?}` |
| POST                        | `/api/tasks/:id/confirm`                     | `{params_hash, params_contract, output?, overwrite?}`，仅 cookie           |
| POST                        | `/api/tasks/:id/reject`                      | `{note}`，仅 cookie                                                        |
| POST                        | `/api/tasks/:id/cancel`                      | 取消                                                                       |
| POST                        | `/api/tmp/cleanup`                           | `{mode?: "retention" \| "all"}`，手动清理 trial 临时产物                   |
| GET                         | `/api/tasks/:id/log?tail=&cursor=`           | 日志分页                                                                   |
| GET                         | `/api/events`                                | SSE，仅 cookie                                                             |
| GET / PATCH                 | `/api/settings`                              | 读取/修改全局设置；PATCH 仅 cookie                                         |
| GET / POST / PATCH / DELETE | `/api/presets`                               | 读取；写入仅 cookie                                                        |
| GET                         | `/api/doctor?refresh=`                       | 能力矩阵                                                                   |
| POST                        | `/api/raw`                                   | 诊断透传，仅 Bearer                                                        |
| GET                         | `/api/fs?path=&mode=`                        | 本地文件/目录浏览，只读                                                    |
| GET                         | `/api/media/:id/file`                        | 源文件，支持 Range                                                         |
| GET                         | `/api/tasks/:id/file`                        | 任务产物，支持 Range                                                       |
| GET                         | `/api/media/:id/thumbnail`                   | 源缩略图                                                                   |
| GET                         | `/api/tasks/:id/thumbnail`                   | 产物缩略图                                                                 |

- 除 SSE 与文件流端点（`/api/*/file`、缩略图）外全部返回 §4.1 信封；`/api/info` 的公开最小形状也走信封，`?full=1` 需凭据。
- 未知 `/api` 路径返回 `not_found` 信封，不回退 HTML；未知非 API 路径在带扩展名时返回 404，无扩展名时回退 `index.html`。
- `/api/inspect` 只读：`media_id` 与 `path` 二选一，`section` 逗号分隔，默认 `streams,format,hdr`；不写 `media`。
- 列表与 SSE 返回 `TaskSummary`；`GET /api/tasks/:id` 返回 `TaskDetail`。两者由同一 service 产出。
- `PATCH /api/settings` 只合并已知键，返回生效值与 warnings；写盘原子；手工改 `config.json` 需重启。
- SSE 事件：

```
id: 123
event: task
data: {"seq":123,"task":{…TaskSummary…}}
```

- 重连：`Last-Event-ID` 或 `?since=<seq>`；服务端从 `seq+1` 补发。缺口超出保留范围、客户端游标比库里的最大 `seq` 还大（数据库被恢复或回滚），或保留行不足时发一次 `event: snapshot`，携带 `tasks:[TaskSummary]` 与 `next_seq`；快照只含最近的 5000 行，更早的行不再补发，客户端以快照重建列表。
- 快照的 `next_seq` 就是下一次连接要作为 `since` 发送的值：客户端**不要**再减 1，直接用快照里的 `next_seq` 续连即可（否则会把快照本身重复一遍或永久静默）。
- 客户端正常 `cancel` 流时服务端同样释放订阅与心跳定时器，与连接中断、服务关闭一致。
- 心跳：每 15 s 发 `event: ping`，避免代理与浏览器断开。
- EventSource 不能带自定义头，因此 UI 用 cookie 鉴权；CLI 不用 SSE，改用 `status`/`wait` 轮询。
- 静态页面与资源由同一服务从嵌入的 `web/` 目录提供；HTML 响应（含 `/index.html`、别名与深链）统一下发会话 cookie 与 `no-store`；无扩展名的未知路径回退 `index.html`，带扩展名的未知资源返回 404。

## 9. 典型 agent 一轮

```bash
# 以下命令省略 --json：agent 在非 TTY 下默认输出 JSON
ffbeacon info                                  # 每次会话一次：服务、ffmpeg、配置告警
ffbeacon schema --command trial                # 需要精确字段时再看一次
ffbeacon probe "/v/a.mp4"                      # → media_id
ffbeacon trial --media m_1a2b --preset web-1080p --group g_demo
ffbeacon status --group g_demo                 # 读 3 个 trial 的 size/ssim
ffbeacon show t_1a2b                           # 看 compiled 与 metrics
ffbeacon render --from-trial t_1a2b --output "D:\\v\\a-web.mp4"
# 人在界面确认；若被拒，AI 在 status/show 里读到 review.note
ffbeacon wait r_9 --timeout 1800
```

- 不要再把 `info` 当作每条命令的前置探活；命令自身会发现服务，失败时返回 `server_unreachable`。
- 需要确认“是工具问题还是 ffmpeg 问题”时：

```bash
ffbeacon show t_1a2b --json
ffbeacon raw --from-task t_1a2b --dry-run
ffbeacon raw --from-task t_1a2b
ffbeacon doctor --refresh
```

## 10. 契约验收（AI 优先属性）

1. `schema --json` 能解析且覆盖全部命令，与参数解析器同源。
2. 干净环境里只靠一次 `info` + 一次 `schema` 能完成 probe → trial → render，无需读文档。
3. 界面取消任务后 1 秒内，`status --json` 返回 `canceled`。
4. 界面拒绝草稿并写原因后，`show` 能读到 `review.note`。
5. 每条失败都有 `code` 与 `hint`，不存在只给 stderr 的错误。
6. 50 个任务的 `status` 输出不含完整路径、参数或日志，且单条摘要不携带绝对路径。
7. 任一任务的 `argv` 复制到终端可直接复现同一结果（除输出路径）。
8. 新建任务后立刻用旧 `next_seq` 轮询，能读到新行；`has_more` 与分页不丢行。
9. 同一草稿确认两次，第二次返回 `state_conflict`，不会重复入队。
10. 跨源页面调用 API 被 403；无 cookie 的 confirm 被拒绝；Bearer 调 confirm 返回 `human_only`。
11. trial/render 都能在 `show` 里看到 `media_id` 与 probe 事实。
12. 取消 Windows 任务后，进程列表无 ffmpeg 子进程，临时目录无半成品。
13. `--preset` 与展开后的 `--params` 生成相同 `params_hash`，任务行为一致。
14. `--params-file` 的对象/数组与内联 JSON 生成相同 `params_hash`。
15. 手工改坏 `config.json` 后重启，服务仍以默认值启动，`info.config.warnings` 可读。
16. 文件选择器返回绝对路径；手动输入路径与选择器结果一致；输出目录同样可选。
17. trial 有缩略图与可播放预览（mp4/webm）；mkv 不可播时能打开文件/目录。
18. `render --from-trial` 保留原 `params_hash` 与 `group_id`，并记录 `derived_from_task_id`。
19. 默认端口被占用时自动改用随机端口，二次启动只打开浏览器；显式 `--port` 冲突返回 `port_in_use`。
20. HDR/VFR/rotation/奇数尺寸都有可见 warning 或明确错误，不静默产出坏结果。
21. `raw --from-task --dry-run` 的 argv 与 `show.argv` 一致；`raw` 非零退出仍返回 `ok:true` 与 `exit_code`。
22. `inspect` 默认返回 `streams/format/hdr`；`--section all` 才含 `chapters`；不写 `media`、不建任务；未知 section 返回 `parameter_invalid`，不存在的 media 返回 `not_found`。
23. V1 运行依赖只有 ffmpeg/ffprobe；不安装 MediaInfo 也能拿到决策字段与主要技术档案。
