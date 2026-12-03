# FFBeacon 规范契约

- 状态：目标契约（2026-12-03 审查修订；V5 目标契约含 M10–M13 升级）
- 本文是字段、状态、命令、端点、错误码的唯一定义处。`design.md` 只讲范围与架构，`dev/roadmap.md` 只讲开发任务包。

## 1. 通用约定

### 1.1 版本

| 版本字段            | 含义                         | 何时递增                   |
| ------------------- | ---------------------------- | -------------------------- |
| `schema`            | 信封契约版本                 | 信封结构破坏性变更         |
| `params_contract`   | 参数语义与编译器映射版本     | 字段语义、默认值、映射变化 |
| `compiler_version`  | argv 编译器版本              | 编译结果变化               |
| `capability_digest` | 本机能力快照摘要，不含时间戳 | 能力集合变化               |

新增字段不递增版本；删除、重命名、语义变化才递增。**版本门禁约束**：M10 阶段严格冻结 `PARAMS_CONTRACT = 4`（`audio.channels` 默认保持 `'stereo'`）与 `DB_SCHEMA_VERSION = 5`；M11 先完成去 SQL 化再开放新增能力；M12 统一切换 `PARAMS_CONTRACT = 5`（启用 `audio.channels = 'source'`、`trim.duration_ms` 与容器默认 `faststart`）。

### 1.2 输出信封

```json
{"schema":1,"ok":true,"data":{},"warnings":[],"error":null}
{"schema":1,"ok":false,"data":null,"warnings":[],
 "error":{"code":"...","message":"...","hint":"...","details":{}}}
```

- CLI 非 TTY 时默认 JSON（包括 `config path` 等所有子命令）；TTY 下默认表格。`--json` 用于在 TTY 下强制机器输出。
- **交互、授权与格式三权分离（Agent-First 规范）**：非 TTY 或 `--json` 环境下**永久禁止启动交互式询问/向导**，缺参直接以 `parameter_invalid` 返回全部缺失字段以便 AI 自纠；`--json` 只选择结构化格式，绝不隐含授予确认权限（`human_only` 边界不变）；`--dry-run` 只做校验、参数展开与命令行编译预览，不写状态不入队。
- **命令四问自包含**：`trial`、`render`、`cancel` 与 `--dry-run` 响应统一回答四个问题——作用目标（resolved target/files）、将做变更/参数哈希与命令（changes/compiled）、执行结果（status/outcomes）与明确下一步（`next_action` / `next_command` 建议，如 `draft` 提示用户在界面审阅确认）。
- 非 JSON 模式下，服务端返回的 `warnings` 同样必须输出给用户（写至 `stderr` 或尾部提示），不得静默丢弃。
- 错误只有一种形状：`{code, message, hint, details}`。CLI、REST、SSE、MCP 工具返回体、日志共用。
- `message` 不回显调用方传入的值；`hint` 只给类型化补救；`details` 放结构化补充（退出码、stderr 尾部路径、字段校验 `fields: [{field, reason, limit?}]`；执行或编译链路出错时携带全景诊断包 `diagnostic: {stage, exit_code?, signal?, command?, matched_rule?, stderr_excerpt?, log_path?, reproduce_command?}`），不回显未校验原始用户输入。
- 跨层错误传递禁止静默降格或吞没：超时、JSON 解析失败与子进程崩溃必须保留原始归因与 `diagnostic`，严禁笼统落回 `server_unreachable` 或 `unknown`。
- 任务进入 `failed` / `canceled` / `rejected` 是数据，不是命令失败。

### 1.3 退出码

| 码  | 含义                                                                                                                                  |
| --- | ------------------------------------------------------------------------------------------------------------------------------------- |
| 0   | 命令执行成功；任务进入 `failed`/`canceled`/`rejected` 属于数据，不是命令失败；`wait` 遇到草稿也返回 0（响应带 `pending_review:true`） |
| 1   | 其余命令错误：用法、参数、鉴权、状态冲突、执行失败；`verify` 未通过                                                                   |
| 2   | `not_found`                                                                                                                           |
| 3   | `server_unreachable`                                                                                                                  |
| 4   | `timeout`（含 `wait` 超时与 HTTP 请求 `TimeoutError`）                                                                                |
| 5   | `unknown`（契约不匹配等内部错误）                                                                                                     |

### 1.4 权限矩阵

| 动作                                                                                         | AI（CLI/MCP）           | 人（界面）                |
| -------------------------------------------------------------------------------------------- | ----------------------- | ------------------------- |
| `scan` / `probe`（单条与批量） / `inspect` / `doctor` / `presets` 读取 / `suggest` / `guide` | ✅                      | ✅                        |
| `status` / `show` / `log` / `verify` / `info` / `schema`                                     | ✅                      | ✅                        |
| 创建 `trial`（含 `--auto` 与 `--slice`）                                                     | ✅                      | ✅                        |
| 创建 `render` 草稿（单条与批量 `batch`）                                                     | ✅                      | ✅                        |
| 确认 / 拒绝草稿（单条与批量 `batch/confirm` / `batch/reject`）                               | ❌                      | ✅（仅浏览器 cookie）     |
| 固定 / 取消固定任务（`pin`）                                                                 | ❌                      | ✅（仅浏览器 cookie）     |
| 取消任务（单条与批量，含他人发起）                                                           | ✅                      | ✅                        |
| 读取配置（`config get` / `config path` / `info`）                                            | ✅                      | ✅                        |
| 修改全局设置（写 `config.json`）                                                             | ❌                      | ✅（仅浏览器 cookie）     |
| 预设定稿（创建/修改/删除）                                                                   | ❌                      | ✅（仅浏览器 cookie）     |
| 一键获取 ffmpeg（`/api/ffmpeg/install`）                                                     | ❌                      | ✅（仅浏览器 cookie）     |
| 本地播放器 / 资源管理器打开已入库文件或目录（`/api/media/:id/open`、`/api/tasks/:id/open`）  | ❌                      | ✅（仅浏览器 cookie）     |
| `raw` 诊断透传                                                                               | ✅（仅 Bearer token）   | ❌（界面不提供）          |
| 文件选择 / 源与产物预览（`/api/fs`、`/api/*/file`、缩略图）                                  | ✅（Bearer token）      | ✅（UI cookie，主要入口） |
| 清理 trial 临时产物                                                                          | ✅（REST，无 CLI 命令） | ✅（队列按钮）            |
| 删除任务记录                                                                                 | ❌                      | ❌                        |

`created_by` 只用于审计，不参与授权；取消是可恢复操作，因此不按发起人限制。

## 2. 运行时

### 2.1 发布与启动

- 发布物是单个 `ffbeacon.exe`，内嵌 Bun 运行时与 `embed/` 静态资源（构建时由 `apps/web/dist` 复制）。
- 无参数运行 = `serve` 并打开窗口；已有实例在跑时只打开窗口。根命令同时接受 `--port` / `--no-open` / `--portable`，`start` 注册为 `serve` 别名；根命令禁用多余位置参数（`ffbeacon -- serve` 报错而非误启动服务）。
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
- 全部不活返回 `server_unreachable`（exit 3）；请求发出后触发超时的返回 `timeout`（exit 4）；实例活着但没有匹配的 `server.json` 返回 `unauthorized`（exit 1）。陈旧文件不会遮蔽活实例，也不会把 token 发给别的进程。

### 2.3 端口

- 默认 `config.server.port = 7701`。
- 未显式传 `--port` 且端口被占用：绑定系统分配端口，把实际端口写回 `server.json`。
- 显式 `--port` 被占用：返回 `port_in_use`，不自动改端口。

### 2.4 鉴权

- **CLI / MCP**：`Authorization: Bearer <token>`。token 只存在于 `server.json`，每次启动重新生成。
- **UI**：`GET /` 在本地同源请求上下发 `HttpOnly; SameSite=Strict` 会话 cookie；受保护 REST 与 SSE 都用 cookie。token 不进 URL。
- `GET /api/info` 的公开最小形状不需要凭据；`?full=1` 需要 Bearer 或 UI cookie。
- 请求带 `Origin` 时必须为同端口回环来源（`http://127.0.0.1:<port>`、`http://localhost:<port>`、`http://[::1]:<port>`），否则 403；`Host` 同样限定回环主机名。
- 路由鉴权中间件按 `(method, path)` 精确绑定，不得依赖跨方法注册顺序。
- confirm / reject（含批量）、pin、settings 写入、presets 写入、ffmpeg 安装、本地打开文件/目录仅接受 UI 会话 cookie；Bearer 调用返回 `human_only`。
- 服务重启后旧 cookie 失效，前端收到 401 自动刷新一次。
- `server.json` 在 POSIX 上以 `0600` 写入；Windows 依赖数据目录的用户级 ACL；`--portable` 目录可能被共享，`info.config.warnings` 给出提示。

### 2.5 数据目录

| 场景              | 位置                                                 |
| ----------------- | ---------------------------------------------------- |
| 默认              | Windows `%LOCALAPPDATA%\FFBeacon`；其他平台 XDG 目录 |
| 显式 `--portable` | 可执行文件旁 `data/`（或存在 `portable.marker`）     |

目录内包含：`config.json`、`presets.json`（外部明文配置与预设）、`state/`（`meta.json`、`media.json`、`tasks/<task_id>.json` 分片原子状态存储，替代旧 `db/ffbeacon.db`；首次检测到历史 SQLite 库时启动阶段自动无损导出至 `presets.json` + `state/`）、`server.json`、`server.lock`、`logs/`（含 `logs/raw/` 与 `logs/mcp-audit.log`）、`tmp/trials/`、`tmp/thumbs/`、`tmp/passlogs/`、`doctor.json`、`ffmpeg/bin/`（一键获取的 ffmpeg 安装位置，含 `VERSION` 标记）。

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
- `documents.ffmpeg_download` 必须是 `http(s)` URL；为 `null` 时按钮禁用。
- CLI 只读：`config path [--portable]`（遵守 `--json`/非 TTY 信封）与 `config get`；写入只能走界面或人工编辑。

### 2.7 日志

- 任务日志：`data/logs/<task_id>.log`，stdout/stderr 合并。**两遍编码 Pass 1 进度流不得写入任务日志**。
- raw 日志：`data/logs/raw/<raw_id>.log`，与任务日志分开。
- 每次运行开头写 `===== FFBeacon <kind> <id> | iso =====`、`build <version>(<commit12>) | boot <boot_id> | ffmpeg <path>`、`source`、`output`、`argv`；结尾写退出码与备注。
- 正文保留前 4 MiB + 后 128 KiB；中段丢弃时写 `[log truncated: N bytes omitted; kept first 4 MiB and last 128 KiB]`。没有中段可丢时不写标记。
- 头部边写边落盘；尾部在运行结束时落盘。进程被强杀时头部仍在。
- 读取：`log` 用 base64url 字节游标增量读，单次最多 1 MiB，默认尾部 50 行。`TaskDetail.log_tail` 预留给后续内联尾部，当前恒为 `[]`；看日志用 `log`。
- 保留：trial 日志随产物清理；raw 日志保留 7 天；render 日志随任务长期保留。

### 2.8 构建标识

- 每个任务记录编译期 `{version, commit, boot_id}`（trial 创建、render 确认时各写一次）与执行期 `{version, commit, boot_id}`（实际运行该任务的进程）。
- 编译发布的单二进制必须在构建命令中注入真实 `commit`（如通过 `--define` 或构建脚本传入 `FFBEACON_BUILD_COMMIT`），禁止发布包 `commit` 恒为 `null`。
- `info` 公开形状与 `?full=1` 都带 `commit`；启动日志与每个任务日志头也写。
- 判断 created/runner 是否同一构建只比较 `version` 与 `commit`；`boot_id` 每次启动都不同，不作判据。
- 不一致时 `show` 与界面显式提示。

### 2.9 崩溃恢复与子进程收割

- `run_meta` 记录 `child_pid`；**编码阶段与 `--metrics` 度量阶段启动子进程后都必须立即落库更新 `child_pid`**。
- 启动时把残留 `running` 视为中断：先 CAS 置 `failed`（`error_code=interrupted`），再按 `child_pid` 终止进程树（Windows 异步 `taskkill /T /F`；POSIX 进程组 SIGTERM → 5 秒 → SIGKILL），最后删除半成品与 passlog。先写状态可避免杀进程期间又有代码写回 `done`。
- 收割失败的进程记录 warning，不阻塞启动。
- 任务不自动重排队；重建由人或 AI 显式发起。

### 2.10 资源上限

- 临时磁盘默认 5 GiB 或可用空间 10%，取小值；上限计入 `data/tmp/trials` 现有文件、排队 trial 的保守预估预留与本次内容。超限时新 trial 返回 `disk_full`。
- 单任务墙钟：trial 15 分钟，render 2 小时；超时按 `timeout` 失败并清理半成品与 passlog。
- 并发默认 `render=1`、`trial=2`，由人在设置里修改；超出排队，不拒绝。
- trial 与 render 使用两条独立队列；trial 槽位空闲时 render 可立即启动。

### 2.11 Windows UNC / SMB 网络共享路径（NAS 场景规范）

针对 NAS / SMB 共享路径（示例 `\\nas\share\媒体\影视[2024]\视频\合集\`），全链路必须遵守以下规约：

1. **路径格式与特殊字符**：
   - 统一支持 `\\server\share\...`、`//server/share/...`（自动转正 `\\`）、带尾随 `\`、含中文与空格以及 **含方括号 `[...]`（如 `[2024]`）** 的 UNC 路径，并兼容粘贴/拖入时剥离前后引号及 `file://server/share/...` URI；
   - **禁止直接将路径传入 Glob/通配符匹配**（防止 `[2024]` 被误解析为正则字符集导致扫空目录），扫描目录必须基于 `readdir` 字面量遍历并用 `win32.resolve` 规范化；
   - **共享根边界**：仅输入主机名（`\\nas`）无共享名时在 Win32 `readdir`/`stat` 必失败，提示用户必须填写至共享名层级（`\\server\share`）；`GET /api/fs` 向上返回 `parent` 须止步于共享根（`\\server\share\`），不得回退到无效裸主机名。
2. **远程 I/O 并发与超时节流**：
   - 当源路径属于 UNC（`\\...`）时，`scan --probe` 与批量 `probe` 自动将探测并发上限压低至 **2**（本地盘为 6），防止高并发探针打满 NAS 磁盘寻道或 Wi-Fi 带宽；单次 `ffprobe` 超时固定放宽至 **60 秒**。
3. **本机中转防双倍跨网读写 & 只读共享前置检查**：
   - 运行期间（尤其开启 `-movflags +faststart` 重写 moov 时）所有 `.partial` 临时编码产物与 `tmp/trials` 优先写在本机 SSD（本地工作目录/临时目录），待 `finishTaskDone` CAS 成功后再原子移动或跨卷流式拷贝到最终输出路径，禁止把 `faststart` 两次重写过程直接压到 SMB 网络共享上；
   - 创建/确认 `render` 到 SMB 共享目录前（含默认与源同目录），先校验目标目录**实际可写权**，遇到只读 SMB 共享或登录凭据未保存时明确报 `output_not_writable`（带中文提示“请检查共享写入权限，或改为导出到本地输出目录”），不得等到压完几小时收尾才失败。
4. **长路径与凭据上下文**：
   - 对超过或接近 Windows `260` 字符长路径的嵌套 UNC 路径保持透传支持；复用当前 Windows 登录会话凭据，遇到 SMB 访问拒绝/离线时给出明确错误归因（引导先在文件资源管理器打开一次共享目录确认凭据有效）。

## 3. 任务

### 3.1 数据模型（去 SQL 化实体与存储契约）

由于服务层通过 `server.lock` 保证**单实例单进程拥有写权**、且业务仅依赖主键/序列/批次索引（零跨表复杂 JOIN），目标存储（M11）彻底移除 SQLite，采用 **内存索引 `Map` + 单写队列 + 分片原子 JSON（`StateStore`）**：

```text
<数据目录>/
  config.json             # 全局设置（外部明文 JSON）
  presets.json            # 全部内置与自定义预设（外部明文 JSON）
  state/
    meta.json             # { state_schema_version, params_contract, seq }
    media.json            # 全部 media 实体映射（id -> MediaRecord），启动建 path+size+mtime 索引
    tasks/<task_id>.json  # 每任务一份原子 JSON（约 1-3 KB），支持人类与 AI 直接文本排查
```

实体字段模型如下：

```text
media(
  id, seq, kind, path, real_path, size, mtime_ms, fingerprint_sha256,
  facts, probed_at, created_at
)

task(
  id, seq, kind, status,
  group_id, batch_id, media_id, output_media_id, preset_id, preset_name,
  source_path_snapshot, output_path, overwrite,
  params, params_hash, params_contract, slice,
  derived_from_task_id, derived_params_hash,
  compile_meta, run_meta, argv,
  output_bytes, progress, phase, speed, eta_seconds,
  metrics, error_code, error, warnings,
  review_note, reviewed_at, confirmed_at, pinned,
  log_path, created_by, created_at, started_at, finished_at
)

meta(seq, state_schema_version, params_contract)
```

> 历史兼容迁移：若检测到旧版 `db/ffbeacon.db` 且 `state/meta.json` 尚未初始化，启动阶段自动完成一次性无损导出（将自定义预设迁出至 `presets.json`，将 `media`/`tasks`/`meta.seq` 迁至 `state/`），完成后保留旧库只读归档或 `.migrated` 标记，彻底告别 SQL 迁移负担。

- **写策略与热冷分离**：状态跃迁（创建、`confirm`/`reject`/`cancel`/`done`/`failed`/`interrupted`、`pin`、`probe` 写入、`run_meta.child_pid` 登记）经单进程串行写队列同步调用带 Windows 重命名重试的 `writeJsonAtomic` 立即落盘；运行期高频进度心跳（`progress`、`speed`、`eta_seconds`）驻留内存并实时推送 SSE，按节流周期（如 3 秒或切换 `phase` 时）持久化一次，零写放大。
- **内存索引**：服务启动加载 `media.json` 与 `tasks/*.json` 后在内存建立 `byId`、`bySeq`、`byGroupId`、`byBatchId`、`byMediaCacheKey`（`lower(path)|size|mtime_ms`）索引，保证毫秒级过滤与游标分页。
- `media.kind`：`source | output`。output 行在任务 `done` 后由服务端 probe 产物写入。
- `media.facts`：除基础时长/几何/HDR/VFR 外，还包含视频流自身 `video_bitrate`、`profile`、`level`、`refs`、`has_b_frames`、`field_order`、`nb_frames`、以及 `subtitles[]`（`index`、`codec`、`language`、`title`）与 `chapters[]`（`start_ms`、`end_ms`、`title`）。
- `kind`：`trial | render`。`scan` / `probe` / `inspect` 不是任务。
- `status`：`draft | rejected | queued | running | done | failed | canceled`。
- `phase`：`probing | encoding | measuring | muxing | verifying | finalizing`。
- `created_by`：`user | cli | mcp:<client>`，仅审计。
- `media_id` 必填：trial 与 render 必须关联一次 probe 结果。
- `batch_id`：可空，关联同一轮文件夹批量交付的多条 `render` 草稿（`b_...`）。
- `slice`：仅 `trial` 使用的采样切片元数据（`TrialSlice`），`render` 恒为 `null`。
- `output_media_id`：产物事实，`done` 后写入；probe 失败时为空并记 warning。
- `preset_id` / `preset_name`：创建时固定；预设之后修改或删除不影响已创建任务。
- `params`：服务端展开默认值后的完整参数；`params_hash` 针对这份展开值计算。
- `compile_meta`：`{compiled, compiler_version, ffmpeg_path, ffmpeg_version, capability_digest, warnings, build}`。
- `run_meta`：`{build, started_at, child_pid}`。
- `source_path_snapshot`：创建时的源路径，供审计；读取以 `media.path` 为准。
- `warnings`：`[{code,message}]`；无值写 `[]`。
- `error`：统一错误形状；`error_code` 单独保留用于过滤。
- 版本保护：若现有 `state/meta.json` 的 `state_schema_version` 高于当前构建支持上限，拒绝启动并给出清晰报错（禁止静默降级覆盖）。

### 3.2 状态机

```text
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

- 每次写入在同一事务内递增 `meta.seq`，行变更取新值（包括 `presets` 更新与 `pin` 状态切换）。
- `seq` 用于 UI 收敛、`status --since` 与 SSE 事件 id；行内不再有 `rev`。
- 新建任务后立刻用旧 `--since` 值轮询，必须能读到新行。

### 3.4 trial 与快速切片试编

```bash
ffbeacon trial [source] (--media <id> | --source <path>... | --dir <path> [--files <p...>])
  (--params <json> | --params-file <path|-> | --preset <name> | --auto)
  [扁平参数覆盖] [--target-size-mb <n>] [--slice <spec>]
  [--group <id>] [--dedupe|--no-dedupe] [--metrics] [--dry-run] [--as <client>]
```

- 支持第一位置参数 `[source]` 简写，同时支持 `--dir <path>` 结合 `--files <p...>` / `--exclude <...>` 精准勾选目录下子集文件；只给路径/目录时先同步 probe（并发上限 6），再创建任务。
- `--dry-run`：执行完整的参数展开、能力校验与编译，返回 `{ params, params_hash, compiled, argv, warnings, estimated_outputs }`，**不写库、不入队**。
- `--params` 可以是对象或数组；数组即批量，每项一个 trial。`--auto` 由 `suggest` 的结果创建 2–3 个 trial，并支持与 `--target-size-mb` 和 `--slice` 组合。
- **叠加合并规则**：允许 `--preset <name>` + `--params` / `--params-file` + 扁平快捷参数同时传入；按 `默认 → 预设 → JSON/stdin → 扁平参数` 顺序合并覆盖，再统一交 `expandParams` 校验并计算 `params_hash`。
- **试编切片 `slice`**：
  - 形状：`{ mode: 'start' | 'mid' | 'at' | 'multi', start_ms?: number, duration_ms: number, count?: number, seek_mode?: 'fast' | 'accurate' }`。
  - CLI 简写：`--slice 10s`（默认 `mid`，10 秒中段采样）、`--slice 60s+15s`（从 60 秒起取 15 秒）、`--slice 3x10s`（`multi`，避开片头片尾均匀分布 3 段各 10 秒——**AI 推断推荐默认优先使用多点采样，规避单段码率波动偏差**）。
  - `slice` **不进入 `params_json` 与 `params_hash`**，而是存入 `tasks.slice_json` 并以 `slice_ctx` 参与 trial 去重（§3.8）。
  - 切片试编完成后，若源时长已知且 > 0，在 `metrics`（及响应摘要）中计算并标记 `estimated_full_bytes` 与 `estimated_full_seconds`（外推标识 `estimated: true`）。
- 默认 `--dedupe`；去重键见 §3.8。只复用 `done` 且指标、切片形状均匹配的行。
- 创建即返回，不等待执行。同一源同一轮比较的 trial 共享 `group_id`；未传时服务端生成。
- 产物写 `data/tmp/trials`。

### 3.5 render 与批量交付草稿

```bash
# 单条草稿
ffbeacon render [source] (--media <id> | --source <path> | --from-trial <id>)
  [--params <json> | --params-file <path|-> | --preset <name>] [扁平参数覆盖]
  [--output <abs path>] [--group <id>] [--batch <id>] [--overwrite] [--dry-run] [--as <client>]

# 批量草稿（以目录扫描或精确选定文件列表为目标）
ffbeacon render (--dir <path> [--files <p...>] | --files <p...> | --from-trials <id,...> | --batch-file <path|->)
  [--preset <name>] [--params <json> | --params-file <path|->] [扁平参数覆盖]
  [--output-dir <abs path>] [--batch <id>] [--overwrite] [--dry-run] [--as <client>]
```

- 只产生 `draft`，不执行，没有任何自动确认开关。
- 默认输出：源文件同目录（或 `--output-dir` 下），`<stem>.ffbeacon.<ext>`；已存在则依次 `ffbeacon-2`、`ffbeacon-3`。
- 输出碰撞校验同时检查**磁盘已有文件**与**状态存储中未终态（`draft | queued | running`）任务的 `output_path`**；批量生成默认输出路径时，按批内顺序自动顺延 `-2`、`-3`，避免多条草稿撞写同一文件。
- 输出永远不得等于源路径（`output_is_input`）。
- 显式指定 `--output` 已存在且未传 `--overwrite`：`output_exists`，`details.suggested_output` 给出可用路径。
- 草稿创建时固定 `params_hash` 与 `params_contract`。
- **单条确认**：`POST /api/tasks/:id/confirm {params_hash, params_contract, output?, overwrite?}`（仅 UI cookie）。确认必须回传同一个 `params_hash` 与 `params_contract`；不一致返回 `params_changed`。确认只消费一次。确认时重新校验 `output_is_input`、`output_exists`、目录可写及队列冲突，再在同一事务内 CAS `draft → queued`。
- **批量确认**：`POST /api/tasks/batch/confirm {items: [{id, params_hash, params_contract, output?, overwrite?}]}`（仅 UI cookie）。事务内逐项校验并原子 CAS 全部转入 `queued`，任一项冲突则返回冲突详情（或返回逐项结果由前端展示），保证一致审核结果。
- **拒绝**：`POST /api/tasks/:id/reject {note}` 与 `POST /api/tasks/batch/reject {ids, note}`（仅 UI cookie），`note` 必填，写 `review_note` 并置 `rejected`。

### 3.6 from-trial

- `render --from-trial <id>` 与 `--media` / `--source` / `--params` / `--preset` / `--params-file` 互斥。
- 复制 trial 的 `media_id`、展开后的 `params`（**自动剥离 `slice`，交付全片**）与 `group_id`。
- 按当前 `params_contract` 重新校验并计算 `params_hash`；原 trial 的哈希写入 `derived_params_hash` 供审计。
- `derived_from_task_id` 指向该 trial。
- 当前契约拒绝旧参数时返回 `parameter_invalid`，要求调用方显式修正参数。

### 3.7 group 与 batch

- `group_id`（`g_...`）：关联同一源、同一轮比较的 trial 与由其派生的 render。
- `batch_id`（`b_...`）：关联同一次文件夹批量生成的一批 render 草稿（或批量 trial）。
- `render --from-trial` 默认沿用 trial 的 `group_id`，若显式指定 `--batch` 则同时挂载 `batch_id`。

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
+ slice_ctx
```

`measure_ctx` 只在请求 `--metrics` 时参与；`slice_ctx` 只在启用切片试编时参与；未请求时对应上下文为空。只复用 `done` 且形状完全匹配的行。

### 3.9 指标

- 默认记录 `output_bytes` 与 `bitrate_kbps`，不测量 SSIM/PSNR。
- `--metrics` 额外记录 `ssim`、`psnr` 与 `reference`：源解码后套用与该 trial 相同的裁剪/切片时间窗、缩放、帧率、像素格式生成对照，不重新编码。
- **跨分辨率保护**：若输出几何尺寸不等于源显示几何尺寸（发生缩放），**禁止计算 SSIM/PSNR**，固定写入 `ssim: null, psnr: null` 与 `reference.reason: "cross_resolution"`，界面改用体积/码率并提示人工看画面。
- **HDR 参考链单侧规则**：当任务执行了 HDR → SDR tonemap 时，tonemap 滤镜链**只应用在源参考侧 `[0:v]`**，绝对不得再次应用在已是 SDR 的输出侧 `[1:v]`。
- `reference` 形状：`{measure_ctx:{version,sample_ranges:[{start_ms,end_ms}],reference_chain}, reason?}`。
- 测量有独立 300 秒超时；失败或超时时写 `reference.reason` 与 `metrics_unavailable` 警告，指标写 `null`，任务仍记 `done`。
- 取消任务同时终止测量进程。

### 3.10 产物事实

- 任务 `done` 后，服务端 probe 输出文件，写 `media(kind=output)`，并更新 `output_media_id`。
- probe 失败记 warning `output_unprobed`，任务仍为 `done`。
- `verify` 优先使用 `output_media_id` 已记录的产物事实；仅当缺失或 `path + size + mtime_ms` 不一致时才重新 probe。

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
  "batch_id": null,
  "source_name": "a.mp4",
  "output_name": "a.ffbeacon.mp4",
  "params_label": "H.264 · CRF 23",
  "has_slice": false,
  "pinned": false,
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
- `params_label` 是服务端生成的参数摘要短语（如 `H.264 · CRF 23`、`H.265 · 目标 500MB`、`H.264 · 码率 8M`、直通时为 `直通 · MP4`），读时从已存展开参数派生，列表/详情/对照共用。
- 列表不含完整路径、参数或日志；完整信息只走 `TaskDetail`。

**TaskDetail**（`show`）：

```json
{
  "summary": {"…TaskSummary…"},
  "media": {"media_id":"m_...","path":"D:\\v\\a.mp4","fingerprint_sha256":"...","facts":{}},
  "output_media": {"media_id":"m_...","path":"D:\\v\\a.ffbeacon.mp4","facts":{}} | null,
  "params": {"…展开后的嵌套参数…"},
  "params_hash": "...", "params_contract": 5, "derived_params_hash": null,
  "slice": {"mode":"mid","duration_ms":10000,"seek_mode":"fast"} | null,
  "build": {"created": {"version":"0.2.0","commit":"e2205f4","boot_id":"..."},
            "runner": {"version":"0.2.0","commit":"e2205f4","boot_id":"..."} | null},
  "compiled": {"encoder":"libx264","quality_option":"-crf","quality_value":23,
                "speed_option":"-preset","speed_value":"medium",
                "derived_flags":[], "advanced_flags":[], "native_flags":[],
                "compile_trace":[{"step":"tag:mp4_hevc","flags":[],"reason":"..."}],
                "compiler_version":4, "ffmpeg_path":"...",
                "ffmpeg_version":"...", "capability_digest":"..."},
  "argv": ["-hide_banner","-y","..."],
  "metrics": {"output_bytes":0,"bitrate_kbps":0,"ssim":null,"psnr":null,
               "reference":{},"measured_at":null,"target_hit":null,
               "estimated_full":{"bytes":0,"seconds":0} | null},
  "warnings": [{"code":"dimensions_adjusted","message":"..."}],
  "error": null,
  "review": {"note":null,"reviewed_at":null,"confirmed_at":null},
  "log_tail": [], "log_path": "...",
  "source_path": "D:\\v\\a.mp4", "output_path": "D:\\v\\a.ffbeacon.mp4",
  "overwrite": false, "derived_from_task_id": null
}
```

- `TaskDetail` 是唯一全量形状；REST、CLI、UI 共用。
- `metrics.target_hit` 仅当参数含 `target_size_mb` 时有值；`metrics.estimated_full` 仅当存在 `slice` 且源时长已知时有值。

## 4. 参数

### 4.1 结构

```json
{
  "video": {
    "mode": "encode",
    "codec": "h264",
    "hwaccel": "none",
    "quality": 23,
    "bitrate": null,
    "speed": "medium",
    "resolution": "1080p",
    "fps": null,
    "pixel_format": "yuv420p",
    "tonemap": "auto",
    "advanced": {},
    "native_flags": []
  },
  "audio": {
    "mode": "encode",
    "codec": "aac",
    "bitrate": 128000,
    "channels": "source",
    "sample_rate": null,
    "track": null,
    "native_flags": []
  },
  "container": "mp4",
  "faststart": true,
  "subtitles": "none",
  "trim": { "start_ms": 0, "end_ms": null, "duration_ms": null },
  "target_size_mb": null
}
```

### 4.2 字段

| 字段                 | 类型                                           | 默认                        | 校验                                                                                                                                                                                                       |
| -------------------- | ---------------------------------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `video.mode`         | `encode \| copy`                               | `encode`                    | `copy` 直通：不重编码；与 `quality`、`bitrate`、`target_size_mb`、非 source 的 `resolution`、`fps`、`advanced`、非 auto/none 的 `tonemap`、10-bit 互斥（`not_applicable_when_copy`）；容器按源视频编码校验 |
| `video.codec`        | `h264 \| hevc \| av1 \| vp9`                   | `h264`                      | 与 `container`、`hwaccel` 兼容                                                                                                                                                                             |
| `video.hwaccel`      | `none \| nvenc \| qsv \| amf \| videotoolbox`  | `none`                      | `doctor` 单帧试编通过才接受；平台不支持时枚举仍可解析但编译/试编拒绝                                                                                                                                       |
| `video.quality`      | integer \| null                                | 按编码器                    | 按所选编码器实际范围校验（h264/hevc 0–51，av1/vp9 0–63，QSV 等依能力快照）；越低越好；与 `bitrate`、`target_size_mb` 互斥                                                                                  |
| `video.bitrate`      | integer \| null                                | null                        | bps；与 `quality`、`target_size_mb` 互斥                                                                                                                                                                   |
| `video.speed`        | `fastest \| fast \| medium \| slow \| slowest` | `medium`                    | 按编码器映射；不跨编码器比数值                                                                                                                                                                             |
| `video.resolution`   | `source \| 720p \| 1080p \| 1440p \| 2160p`    | `source`                    | 短边语义；默认不放大；按显示几何修正 rotation                                                                                                                                                              |
| `video.fps`          | number \| null                                 | null                        | 0.1–240；null 跟随源；VFR 见 §4.7                                                                                                                                                                          |
| `video.pixel_format` | `yuv420p \| yuv420p10le`                       | `yuv420p`                   | 8-bit 是兼容性底线；10-bit 需编码器支持                                                                                                                                                                    |
| `video.tonemap`      | `auto \| none \| bt2390 \| hable`              | `auto`                      | 只影响 HDR 源；见 §4.3                                                                                                                                                                                     |
| `video.advanced`     | object                                         | `{}`                        | 仅白名单键，按编码器逐键校验，见 §4.4                                                                                                                                                                      |
| `audio.mode`         | `encode \| copy \| none`                       | `encode`                    | `copy` 仅容器兼容时                                                                                                                                                                                        |
| `audio.codec`        | `aac \| opus \| null`                          | `aac`                       | `encode` 时必填；`copy`/`none` 时必须 null                                                                                                                                                                 |
| `audio.channels`     | `source \| mono \| stereo`                     | `source`                    | 仅 `encode`；`source` 不加 `-ac` 保持源声道（防单声道人声被盲目翻倍为立体声）；`mono`→`-ac 1`，`stereo`→`-ac 2`                                                                                            |
| `audio.sample_rate`  | integer \| null                                | null                        | 仅 `encode`；8000–192000 Hz；null 跟随源（不加 `-ar`）                                                                                                                                                     |
| `audio.track`        | integer \| null                                | null（第 1 条）             | 0-based 音轨序号，0–63；`audio.mode=none` 时不允许；越界在编译期报 `parameter_invalid`                                                                                                                     |
| `audio.bitrate`      | integer \| null                                | 128000                      | bps；`copy`/`none` 时必须 null                                                                                                                                                                             |
| `container`          | `mp4 \| mkv \| webm`                           | `mp4`                       | 与编码器/音频兼容                                                                                                                                                                                          |
| `faststart`          | boolean                                        | mp4 为 `true`，其余 `false` | 仅 mp4 生效；非 mp4 显式传 `true` 时忽略或拒绝视容器规则                                                                                                                                                   |
| `subtitles`          | `none \| copy`                                 | `none`                      | `copy` 仅兼容容器；不支持的轨显式拒绝                                                                                                                                                                      |
| `trim.start_ms`      | integer                                        | 0                           | ≥ 0                                                                                                                                                                                                        |
| `trim.end_ms`        | integer \| null                                | null                        | > `start_ms`；≤ 源时长；与 `trim.duration_ms` 互斥                                                                                                                                                         |
| `trim.duration_ms`   | integer \| null                                | null                        | > 0；`start_ms + duration_ms` ≤ 源时长；与 `trim.end_ms` 互斥；展开期可折算为统一时长                                                                                                                      |
| `target_size_mb`     | number \| null                                 | null                        | 1–102400；与 `quality`、`bitrate` 互斥；见 §4.5                                                                                                                                                            |

- 未知字段直接拒绝，不静默忽略。
- 校验失败一次返回全部问题：`parameter_invalid`，`details.fields=[{field,reason,limit?}]`。
- 输入可以省略字段；服务端先补默认值、叠加预设与覆盖字段，再算 `params_hash`；`params_json` 存展开后的完整对象。
- `quality` / `bitrate` / `target_size_mb` 三者最多一个非空；全空时使用编码器默认质量。
- `video.mode: copy` 时视频流原样复制（`-c:v copy`），不生成滤镜；音频与裁剪照常应用；容器由源视频编码决定兼容性。界面新建页分成显式「智能压缩」与「无损直通」双分支。

### 4.3 HDR 与 tonemap

- 检测到 PQ / HLG，或 BT.2020 且位深 ≥ 10 时视为 HDR 源（8-bit `nv12`/`nv16` 禁止误判为 12/16-bit）。
- `auto`（默认）：滤镜可用则自动 tonemap 到 SDR；滤镜缺失返回 `filter_missing`，hint 指向安装完整构建或显式 `--tonemap none`。
- `bt2390` / `hable`：指定算法；对应滤镜缺失返回 `filter_missing`。
- `none`：不 tonemap，保留 HDR 元数据（10-bit 输出）；记 warning `hdr_tonemap_disabled`，必须由调用方显式选择。目标编码器/容器无法携带 HDR 元数据时返回 `hdr_unsupported`。
- tonemap 成功记 warning `hdr_tonemapped`；输出色彩标记为 BT.709。
- SDR 源忽略该字段。

### 4.4 advanced 与受控原生透传（`native_flags`）

- **薄映射原则**：日常参数通过顶层扁平/语义字段指定，避免无休止扩张深层嵌套转换与各包重复枚举；精细编码器参数（如 `-x265-params open-gop=0:aq-mode=2`、`-tune animation`、`-rc-lookahead 32`）优先通过 `video.native_flags` / `audio.native_flags` 字符串数组（或 CLI `--ffmpeg-args`）直接透传给 `ffmpeg`，不再强迫每次新增一个编码器 flag 都要修改 4 层代码。
- **结构安全拦截**：`native_flags` 在 `expandParams` / 编译前拒绝会破坏管线与路径隔离的危险旗标：`-i`、`-y`、`-n`、`-f`（由 `container` 控制）、`-filter_complex`/`-lavfi`、`passlogfile`/`-pass`、及无 `-` 前缀的独立输出路径位置参数（防止覆盖源文件或写到受限目录）。
- 兼容保留的 `advanced` 白名单：`profile`、`level`、`tune`、`gop`、`bframes`、`refs`，按具体编码器校验合法性；`raw` 用于脱离任务模型的完整透传诊断。

### 4.5 目标体积

- `target_size_mb` 按 `(target_bytes × 8 / trimmed_duration_s) − selected_audio_kbps − 容器开销` 计算视频码率。
  - **必须使用裁剪后的有效时长**（校验期与编译期口径一致）。
  - **当源无音轨（`facts.audio.length === 0`）或 `audio.mode === 'none'` 时，扣除音频码率为 0**。
  - **`audio.mode === 'copy'` 时，必须按所选 `audio.track` 的音轨码率并将 bps 除以 1000 换算为 kbps 后扣除**，禁止将 bps 直接当 kbps 使用。
- 软件编码器使用两遍码控：第一遍分析（全片或有效区间 `-pass 1`）、第二遍编码（`-pass 2`）；第一遍产物丢弃。
- 硬件编码器或容器不支持两遍时，降为单遍目标码率并记 warning `two_pass_unsupported`，体积精度较低。
- 完成后 `metrics.target_hit` 表示 `|output_bytes − target_bytes| / target_bytes ≤ 5%`；超出记 warning `target_missed`。
- 目标不可达（视频码率 ≤ 0 或低于下限）时返回 `parameter_invalid`。

### 4.6 规范化与哈希

补默认值 → 叠加预设与显式参数 → 键排序 → 数字转最简形式 → 拼上 `params_contract` → SHA-256，得到 `params_hash`。确认、去重、草稿绑定都用这个值（`trial.slice` 不参与此哈希）。

### 4.7 源特征策略

| 源特征                             | 策略                                                                                  | 警告/错误                                                     |
| ---------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| rotation                           | 按 `display_width/display_height` 缩放，默认 autorotate                               | 无                                                            |
| HDR（PQ/HLG，或 BT.2020 + 10-bit） | 默认 tonemap 到 SDR；`none` 需显式                                                    | `hdr_tonemapped` / `hdr_tonemap_disabled` / `hdr_unsupported` |
| VFR                                | 未指定 `fps` 时按 `avg_fps` 转 CFR；指定则用指定值                                    | `vfr_converted`                                               |
| 奇数宽高 / 非方形像素              | `scale=trunc(iw*sar/2)*2:trunc(ih/2)*2`（与分辨率缩放合并为单一 `scale`）；默认不放大 | `dimensions_adjusted`                                         |
| 10-bit / 4:2:2                     | 默认输出 `yuv420p`；显式 `pixel_format` 才保留 10-bit                                 | `bit_depth_reduced`                                           |
| 多音轨                             | 默认第一条，`audio.track` 选择，`audio.mode` 可 copy/encode/none                      | `audio_tracks_dropped`（注明保留第几条）                      |
| 字幕                               | 默认丢弃；`subtitles: copy` 仅兼容容器                                                | `subtitles_dropped`                                           |
| 分辨率                             | 短边语义；竖屏 1080p 仍是短边 1080；不放大                                            | 无                                                            |
| trim                               | 毫秒；默认输入侧 `-ss`（快速定位）+ `-t`；支持 `end_ms` 或 `duration_ms`              | 无                                                            |

### 4.8 preset

- 种子预设：`web-1080p`、`small-720p`、`high-quality-1080p`、`web-1080p-hevc`、`wechat-720p`、`mobile-720p`、`tutorial-1080p`、`keep-quality-hevc`、`archive-4k`、`remux-mkv`。每次启动补齐缺失的内置预设并刷新其定义；用户改过的行不覆盖。
- `--preset` 允许与 `--params` / `--params-file` / 扁平快捷参数叠加（预设作为底稿，显式字段覆盖）；与 `--auto` 互斥。
- 服务端展开合并后的完整参数后再算 `params_hash`；等效参数必须得到相同哈希。
- 任务保存预设名与展开后的参数；之后修改预设不影响已创建任务。
- 预设写入只走界面；内置预设不可改删，名称不区分大小写唯一（数据库与业务约束统一）。

### 4.9 params-file 与 stdin

- `--params-file` 与 `--params` 合并/互斥语义清晰；`--params-file -` 从 `stdin` 读取 UTF-8 JSON（消除 Windows/PowerShell 引号转义）。
- 文件读取 UTF-8（容忍 BOM），最大 1 MiB；相对路径按调用方当前工作目录解析。
- 文件不存在或不可读：`params_file_unreadable`；非法 JSON 或超限：`params_file_invalid`。
- 不使用 `@file` 语法（避免 PowerShell 展开冲突）。

## 5. 命令与端点

### 5.1 命令表

| 分组   | 命令        | 写入       | 用途                                                                |
| ------ | ----------- | ---------- | ------------------------------------------------------------------- |
| 运行   | `serve`     | —          | 启动服务，打印 URL 与 token（`start` 为别名）                       |
| 元信息 | `info`      | —          | 版本、服务状态、ffmpeg、任务计数                                    |
| 元信息 | `schema`    | —          | 自举机器可读命令与参数 JSON Schema 契约                             |
| 元信息 | `config`    | —          | 配置路径与生效值（只读）                                            |
| 元信息 | `doctor`    | —          | 编码器 / 滤镜 / 硬件能力                                            |
| 元信息 | `knowledge` | —          | 输出通用 FFmpeg/多媒体编码领域知识库（含检索与分专题，`--json`）    |
| 元信息 | `guide`     | —          | 输出 FFBeacon 参数映射机制指南（支持 `--json`）                     |
| 元信息 | `explain`   | —          | 解释指定参数/编码器真实 FFmpeg flag 映射与编译轨迹（只读，AI 辅助） |
| 媒体   | `scan`      | —          | 扫描目录视频列表，支持按特征聚类与 `bpp` 压缩价值评估               |
| 媒体   | `probe`     | `media` 表 | 单文件、精确文件列表或目录批量探测媒体事实                          |
| 媒体   | `inspect`   | —          | 深度技术信息（关键帧 GOP / 码率 / 黑边 / 响度，只读）               |
| 候选   | `presets`   | —          | 列出预设（只读）                                                    |
| 候选   | `suggest`   | —          | 返回 2–3 档候选参数与预估（只读）                                   |
| 任务   | `trial`     | 任务       | 创建试编码（支持批量参数/多源与快速切片 `--slice`）                 |
| 任务   | `status`    | —          | 任务列表（可按组/批/状态/类型过滤、可增量）                         |
| 任务   | `show`      | —          | 单任务全量信息                                                      |
| 任务   | `log`       | —          | 游标分页读日志                                                      |
| 任务   | `render`    | 任务       | 创建单条或批量 `draft`，不执行                                      |
| 任务   | `cancel`    | 任务       | 取消一个或多个任务                                                  |
| 任务   | `wait`      | —          | 阻塞至终态、草稿或超时                                              |
| 诊断   | `verify`    | —          | 成品核验（只读）                                                    |
| 诊断   | `raw`       | 日志       | 原版 ffmpeg / ffprobe 透传（含有限内联 stdout）                     |

### 5.2 命令细节与 AI 友好特性

**`schema`**（本地，不连服务）

- 默认输出完整 `SchemaData`：包含全部 `COMMAND_SPECS`、`GLOBAL_ARGS`、**通过 Zod 4 `z.toJSONSchema()` 导出的完整参数模型（`params_input`、`trial_request`、`render_request`、`trial_slice`、`task_summary`、`task_detail`）**、编码器/容器兼容矩阵、全部错误码与退出码语义表。
- `--command <name>` 只输出该命令及相关请求/响应 schema（消除 `--params` 循环指代）。
- `--brief` 输出精简的 AI 速查契约文本（或紧凑 JSON），供 agent 冷启动一次性理解全部规则。

**`scan`**（只读目录发现与压缩价值初筛）

```bash
ffbeacon scan <dir> [--recursive] [--ext <csv>] [--probe] [--limit <n>] [--json]
```

列出目录下视频文件；加 `--probe` 时顺带调用批量探测，响应结构 `ScanData`：

```json
{
  "dir": "D:\\Videos",
  "total_files": 12,
  "items": [
    {
      "path": "D:\\Videos\\a.mp4",
      "name": "a.mp4",
      "size": 104857600,
      "ext": ".mp4",
      "media_id": "m_...",
      "bpp": 0.142,
      "compress_advice": "high_gain",
      "facts": { "width": 1920, "height": 1080, "fps": 30, "video_codec": "h264", "hdr": false }
    }
  ],
  "clusters": [
    {
      "key": "h264|1080p|30fps|sdr",
      "count": 8,
      "total_bytes": 838860800,
      "files": ["D:\\Videos\\a.mp4"]
    }
  ],
  "failed": [{ "path": "...", "error": { "code": "...", "message": "..." } }]
}
```

`compress_advice` 受控枚举：`high_gain | moderate | already_compact | legacy_format | skip_suggested`（仅 `--probe` 时填充，`bpp` 与 `facts` 不探则 `null`）。

**`probe`**

```bash
ffbeacon probe <path>... [--dir <path>] [--files <p...>] [--recursive] [--refresh] [--json]
```

支持单文件（第一位置参数）、精确文件列表或 `--dir` 目录批量探测，单文件返回 `ProbeData`，多文件返回 `{ items, failed, clusters }`，按路径与 mtime 缓存。

**`inspect`**

```bash
ffbeacon inspect <path> [--section streams|format|chapters|hdr|keyframes|bitrate|crop|loudness]... [--sample-seconds <n>] [--json]
```

只读深度视图，不写 `media` 表；除 `streams|format|chapters|hdr` 外，支持：

- `keyframes`：I 帧时间点、平均/最大 GOP 间隔、关键帧数量与分布（判断 `copy` 裁剪精度与切片点）。
- `bitrate`：按秒/时间窗的码率均值、峰值、P95 与码率波动系数（辅助 AI 判断码控与压缩潜力）。
- `crop`：通过 `cropdetect` 识别黑边与有效画面占比（辅助识别双屏拼接/黑边视频真实 `bpp`）。
- `loudness`：通过 `ebur128` 采样计算整体响度（LUFS）、动态范围（LRA）与真峰（dBTP，判断削波与音量起伏）。

**`knowledge`、`guide` 与 `explain`**（领域知识 + 映射可解释性）

```bash
ffbeacon knowledge [--topic <name>...] [--search <kw>] [--json]
ffbeacon guide [--section codecs|quality|speed|containers|hdr|audio|subtitles|troubleshooting] [--json]
ffbeacon explain <param_or_topic> [--codec <h264|hevc|av1|vp9>] [--json]
```

- `knowledge` 读取独立封装在 `embed/knowledge/` 的**通用多媒体与 FFmpeg 原生知识库**（`compression-basics`、`codecs-software`、`codecs-hardware`、`containers-metadata`、`hdr-geometry`、`audio-loudness`、`sampling-metrics`、`scene-baselines`），`KnowledgeData` 固定形状：`{ sections: [{ name, title }], items: [{ name, title, content, matches?: string[] }] }`；
- `guide` 输出 FFBeacon 自身的映射与行为指南（`GuideData` 同构 `{ sections, items }`）；
- `explain` 结合本机 `doctor` 能力解释参数，响应 `ExplainData` 固定形状：`{ topic, codec, available, flags: string[], notes: string[], pitfalls: string[] }`。

**`suggest`**

```bash
ffbeacon suggest (--media <id> | --source <path>) [--target-size-mb <n>] [--preset <name>]
```

- `target-size-mb` 支持浮点数（与 REST/MCP `number` 对齐）。
- 候选生成根据本机 `doctor` 实测可用编码器（如 H.264 / HEVC / AV1 / 已验证硬件编码器）与源特征（4K/HDR/高码率）合理择优，不再死锁单一编码器；与 `--preset` 组合时严禁破坏容器/10-bit/码控互斥约束。

**`trial` 与 `render` 扁平参数、`--dry-run` 与防幻觉校验**

除 `--params` / `--params-file` / `--preset` 外，支持第一位置参数 `[source]` 与常用扁平快捷参数（按 `默认 → 预设 → JSON/stdin → 扁平参数` 叠加）：
`--mode <encode|copy>`、`--codec <h264|hevc|av1|vp9>`、`--hw <none|nvenc|qsv|amf>`（`--hwaccel` 别名）、`--crf <n>`（`--quality` 别名）、`--bitrate <bps|8M>`、`--target-size <50MB|n>`（`--target-size-mb` 别名）、`--speed <...>`、`--res <source|720p|1080p|1440p|2160p>`（`--resolution` 别名）、`--tonemap <auto|none|bt2390|hable>`、`--container <mp4|mkv|webm>`、`--audio <encode|copy|none>`（`--audio-mode` 别名）、`--audio-codec <aac|opus>`、`--audio-bitrate <bps|128k>`、`--trim-start <ms|00:01:00>`、`--trim-duration <ms|15s>`、`--slice <10s|60s+15s|3x10s>`、`--files <p...>`、`--dry-run`。

**AI 上下文保护、帮助与防幻觉约束**：

- `--help` 遵循 **Examples trump descriptions**：每条命令附带可直接复制的真实组合示例（含单文件压缩、文件夹 `--files` 选片、多点切片、`--params-file -` 管道用法），替代冗长抽象说明。
- 支持 `--fields <csv>`（对 `scan` / `status` / `show` / `presets` 的 JSON 数据做字段投影）及 `--limit` 控制输出体量，避免大目录扫描或长日志撑爆 agent 上下文。
- 严格校验 LLM 常见输入幻觉：拒绝含 query/fragment（`?` / `#`）的资源 ID、非绝对路径绕过、与 `--params` 语义矛盾的扁平覆盖以及显式空字符串。

**`status`**

```bash
ffbeacon status [--group <g>] [--batch <b>] [--status <csv>] [--ids <a,b>] [--kind trial|render] [--since <seq>] [--limit <n>] [--fields <csv>]
```

默认 200 条，上限 1000。按 `seq` 升序。`--status` 支持按 `draft,queued,running,...` 过滤；`--batch` 按批次过滤。显式传入空字符串 `--group ""` 或 `--ids ""` 返回 `parameter_invalid`。

**`cancel`**

```bash
ffbeacon cancel <id>...
```

支持一个或多个 id；先校验全部 id 存在且处于 `queued | running`，再原子逐一取消（禁止部分取消后半途抛出错误吞掉成功结果），返回 `cancelDataSchema` `{ tasks: [{id, status}] }`。

**`wait`**

```bash
ffbeacon wait <id>... [--timeout <s>] [--interval <s>]
```

每个轮询周期只发 1 次批量 `GET /api/tasks?ids=...`。`--timeout` 拒绝负数、`--interval` 拒绝 ≤ 0 的非法值（返回 `parameter_invalid`）。多 id 时全部达到终态或 `draft` 才返回 0（有 `draft` 时带 `pending_review: true`）。

**`raw`**

```bash
ffbeacon raw (--tool ffmpeg|ffprobe) -- <args...> [--timeout <s>] [--json]
ffbeacon raw --from-task <id> [--dry-run] [--timeout <s>]
```

只有 Bearer 身份可用，界面不暴露入口。`rawDataSchema` 内联返回有界 `stdout`（上限 256 KiB，附 `stdout_truncated: boolean`）与 `log_path`，使 AI 无需再手工读取并剥离 `# raw` 日志头。`--help` 明确提示 PowerShell 中需用 `'--'` 或 `--argv` JSON 避免 `--` 被壳剥离。

### 5.3 REST

| 方法   | 路径                       | 身份          | 说明                                                                                                                              |
| ------ | -------------------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/info`                | 任意          | 同 `info`；`?full=1` 需要凭据                                                                                                     |
| GET    | `/api/settings`            | 任意          | 配置安全视图                                                                                                                      |
| PATCH  | `/api/settings`            | **仅 cookie** | 写白名单键，返回 `restart_required`                                                                                               |
| GET    | `/api/doctor`              | 任意          | `?refresh=1` 强制重测                                                                                                             |
| POST   | `/api/ffmpeg/install`      | **仅 cookie** | 一键获取 ffmpeg（下载→校验→解压→落盘）                                                                                            |
| GET    | `/api/ffmpeg/install`      | 任意          | 安装状态与进度（轮询）                                                                                                            |
| GET    | `/api/fs`                  | 任意          | `?path=` 列目录，最多 1000 项                                                                                                     |
| GET    | `/api/scan`                | 任意          | 目录扫描（支持 `recursive`、`probe`、聚类）                                                                                       |
| POST   | `/api/probe`               | 任意          | `{path, refresh?}`，写 `media` 并返回事实                                                                                         |
| POST   | `/api/probe/batch`         | 任意          | `{paths \| dir, recursive?, refresh?}` 批量探测与聚类                                                                             |
| GET    | `/api/inspect`             | 任意          | `?path=&section=` 深度信息（含关键帧/码率），不写库                                                                               |
| GET    | `/api/presets`             | 任意          | 预设列表                                                                                                                          |
| POST   | `/api/presets`             | **仅 cookie** | 新建预设                                                                                                                          |
| PATCH  | `/api/presets/:id`         | **仅 cookie** | 修改用户预设                                                                                                                      |
| DELETE | `/api/presets/:id`         | **仅 cookie** | 删除用户预设                                                                                                                      |
| POST   | `/api/suggest`             | 任意          | 候选与预估                                                                                                                        |
| POST   | `/api/trial`               | 任意          | 创建 trial（单源/多源/批量/切片 `--slice`）                                                                                       |
| POST   | `/api/trial/preview`       | 任意          | 只编译不入队，供确认页展示命令                                                                                                    |
| POST   | `/api/render`              | 任意          | 创建单条 render 草稿                                                                                                              |
| POST   | `/api/render/batch`        | 任意          | 批量创建同 `batch_id` 的 render 草稿                                                                                              |
| GET    | `/api/tasks`               | 任意          | 列表，支持 `group/batch/status/kind/ids/since/limit`                                                                              |
| GET    | `/api/tasks/:id`           | 任意          | 详情                                                                                                                              |
| GET    | `/api/tasks/:id/log`       | 任意          | 日志分页                                                                                                                          |
| POST   | `/api/tasks/:id/confirm`   | **仅 cookie** | 单条草稿入队，绑定 `params_hash`                                                                                                  |
| POST   | `/api/tasks/:id/reject`    | **仅 cookie** | 单条拒绝草稿                                                                                                                      |
| POST   | `/api/tasks/batch/confirm` | **仅 cookie** | 批量草稿确认入队                                                                                                                  |
| POST   | `/api/tasks/batch/reject`  | **仅 cookie** | 批量拒绝草稿                                                                                                                      |
| POST   | `/api/tasks/:id/cancel`    | 任意          | 单条取消                                                                                                                          |
| POST   | `/api/tasks/cancel`        | 任意          | 原子批量取消 `{ids}`                                                                                                              |
| POST   | `/api/tasks/:id/pin`       | **仅 cookie** | 固定/取消固定任务并推送 SSE                                                                                                       |
| GET    | `/api/tasks/:id/verify`    | 任意          | 核验结果                                                                                                                          |
| GET    | `/api/tasks/:id/frames`    | 任意          | 生成/获取同帧并排抽帧对照图（源 vs 成品 `hstack`；默认 `image/jpeg`，`?meta=1` 返回 JSON `{task_id, timestamps, width, height}`） |
| GET    | `/api/explain`             | 任意          | `?topic=&codec=` 参数映射与 FFmpeg 误区解释（只读）                                                                               |
| GET    | `/api/knowledge`           | 任意          | `?topic=&q=` 通用 FFmpeg/音视频领域知识库 JSON（供 CLI/MCP）                                                                      |
| GET    | `/api/guide`               | 任意          | `?section=` FFBeacon 映射机制指南 JSON（供 CLI/MCP）                                                                              |
| GET    | `/api/tasks/:id/file`      | 任意          | 输出文件，支持 `Range`                                                                                                            |
| GET    | `/api/tasks/:id/thumbnail` | 任意          | 产物缩略图                                                                                                                        |
| POST   | `/api/tasks/:id/open`      | **仅 cookie** | 在系统默认应用或资源管理器中打开已入库产物/目录                                                                                   |
| GET    | `/api/media/:id/file`      | 任意          | 源文件，支持 `Range`                                                                                                              |
| GET    | `/api/media/:id/thumbnail` | 任意          | 源缩略图                                                                                                                          |
| POST   | `/api/media/:id/open`      | **仅 cookie** | 在系统默认应用或资源管理器中打开已入库源文件/目录                                                                                 |
| POST   | `/api/raw`                 | **仅 Bearer** | 透传 ffmpeg / ffprobe，审计并返回有界 stdout                                                                                      |
| GET    | `/api/tmp`                 | 任意          | 临时占用与上限（只读）                                                                                                            |
| POST   | `/api/tmp/cleanup`         | 任意          | 清理临时文件                                                                                                                      |
| GET    | `/api/events`              | **仅 cookie** | SSE                                                                                                                               |
| ALL    | `/mcp`                     | **仅 Bearer** | MCP Streamable HTTP（§5.9）                                                                                                       |

约定：

- `PATCH /api/settings` 白名单键为：`ffmpeg.path`、`ffmpeg.ffprobe_path`、`execution.trial_concurrency`、`execution.render_concurrency`、`execution.max_temp_bytes`、`output.default_dir`；未知键返回 `parameter_invalid`。

### 5.4 SSE

```text
GET /api/events[?since=<seq>]
Last-Event-ID: <seq>
```

- 每条事件 `id:` 为全局 `seq`；`event: task`；`data:` 为 `{seq, task}`，`task` 是 `TaskSummary`。
- `snapshot` 不是每次连接都发：首次连接没有游标时由客户端先 `GET /api/tasks` 取列表；只有游标超前（状态目录被回滚）、早于最早行或重放条数超过 5000 时，服务端才发一次 `event: snapshot`，`data` 为 `{tasks, next_seq}`。其余情况只补发 `since` 之后的 `task` 事件。
- `pin` 变更、`presets` 写入与任务状态变化分配新 `seq`；任务级变化（含 `pin`）统一经 `events.publishTask` 广播。
- 断线重连由 EventSource 自动带 `Last-Event-ID`；服务端从该 `seq` 之后继续。
- 无事件时每 15 秒发 `event: ping`。`seq` 跳号视为正常（非任务事件也占号）。
- 仅 cookie 身份；Bearer 不支持 SSE。
- 服务端不单独维护环形历史事件流，重放窗口直接来自任务持久状态中的 `seq` 索引（`state/tasks/*.json` 在内存按 `seq` 有序建立索引）。

### 5.5 文件、预览与清理

- `GET /api/media/:id/thumbnail`：从源文件首帧（章节起点优先）生成 320px JPEG，缓存到 `data/tmp/thumbs/<media_id>-<mtime>.jpg`；生成失败返回占位符并记 `thumbnail_failed` 警告，不阻塞列表。
- `GET /api/tasks/:id/file`：仅 `done` 的 trial / render 可用，内容为输出文件，支持 `Range`，同时作为播放源与下载（下载时加 `Content-Disposition`）；文件已被清理返回 404 + `not_found`（或 `output_missing` 提示）。
- `POST /api/media/:id/open` 与 `POST /api/tasks/:id/open`（仅 cookie，`human_only`）：请求 `{ action: 'file' | 'folder' }`，仅允许打开已在状态存储中记录的源文件或已完成产物（严禁接受任意路径），用于在 Windows 资源管理器或系统默认播放器中打开 MKV 等浏览器不可播格式。
- 确认 / 拒绝（单条与批量）必须来自界面会话：cookie + `Origin` 校验；Bearer 调用返回 `human_only`，这是 §1.4 权限矩阵的强制点。
- `GET /api/tmp` 只读返回 `{used_bytes, limit_bytes}`，供清理弹窗先展示当前占用。
- `GET /api/fs` 的 `roots`：Windows 先给桌面/文档/视频/下载/图片（同时探测 `Desktop` 与 `OneDrive\Desktop` 等重定向位置），再给存在的盘符；`entries` 目录优先、按数字感知 + 中文拼音自然序。文件夹探测结果由界面逐文件勾选（默认全选，可全不选），未勾选文件不进入试编码与“本次任务”。
- `POST /api/tmp/cleanup` 请求体 `{mode: "retention" | "all"}`，默认 `retention`：每组保留最新一条 `done` trial，删除其余超过 24 小时的非 pin 条目、缺失对应任务的孤儿日志、已取消/失败任务的 passlog 残留、以及超龄缩略图缓存；`all` 额外删除 retention 会保留的条目（并立即清理孤儿日志），但被未完成 render 草稿引用的产物仍然保留。解析运行中/排队中的 `.partial` 文件名时必须正确剥离前导 `.`，严禁误删正在写入的产物；`running` / `queued` 的文件与 render 输出永不触碰。同一函数在启动与正常关闭时执行。

### 5.6 给人看的确认流

1. **单条草稿详审**：展示原片媒体事实（分辨率/码率/编码/时长/HDR）、结构化人类可读参数摘要（`describeExpanded`）、来源 trial 对比卡片（缩略图/预览/SSIM/节省比例与跳转链接）、编译后的完整命令、输出路径（带服务端目录浏览器）与冲突提示；确认或驳回后提供“下一条待确认”快捷跳转。
2. **批量草稿审阅**：队列支持筛选“待确认”或按 `batch_id` 批方案卡片分组展示；卡片/批量确认弹窗一屏汇总文件数、源文件总大小 → 预计输出总大小、目标目录、覆盖告警、参数分布与代表切片试看预览，支持一键全部确认入队或统一填写原因批量驳回。
3. 确认校验、一次性 CAS 与 `output_exists` 防护同 §3.5。

### 5.7 agent 闭环（无内置 AI）

典型文件夹批处理闭环：

```text
schema --brief / guide --json / doctor
→ scan <dir> --probe（获得聚类画像、bpp 压缩建议与 media_id 列表）
→ inspect <rep> --section keyframes,bitrate,crop,loudness（如需深层分析）
→ trial <rep> --auto --slice 3x10s --metrics（多点切片试编，或预设 + 扁平覆盖，支持 --dry-run 预演）
→ wait → show / verify / frames（查看实测 SSIM min/mean、外推全片体积与并排抽帧对照图）
→ render --dir <dir> --files <选定文件...> --preset <name>（或 --from-trials，生成同 batch_id 草稿）
→ 人在网页端审阅批方案卡（总体积对比/代表切片）并单条或一键批量确认 → wait → verify
```

### 5.8 ffmpeg 获取（一键安装）

- 触发：界面设置 FFmpeg 组或 doctor 卡片在 `ffmpeg_missing` 时显示“获取 ffmpeg”；`POST /api/ffmpeg/install` 仅 cookie（人操作），返回 202 与初始状态；同一时间只允许一个安装（并发请求返回 `state_conflict`）。当前实现仅 Windows（gyan.dev essentials 主源 + BtbN GitHub 备用源）。
- 流程：按平台选官方发布构建（Windows 用 gyan.dev essentials zip）→ 竞速探测源可达性（`pickSource` 与 `downloadZip` 均须配置请求超时，如探测 10s、下载流读超时，单源卡死不得阻塞另一源）→ 下载 zip 与官方 `.sha256` → 本地校验，不符则删除临时包并报 `ffmpeg_install_failed`（details.stage=`checksum`）→ 解压出 `ffmpeg.exe` 与 `ffprobe.exe` 写入 `<数据目录>/ffmpeg/bin/`（先 `.download` 临时名再原子 rename，替换旧版本时旧文件改名 `.old` 后删除）→ 写 `VERSION` 标记 → 自动清空设置中被占用的无效路径、刷新 `ctx.ffmpeg`、透传 `doctorIo` 重测 doctor 并通知 `runner`。
- 进度：`GET /api/ffmpeg/install`（鉴权后可读）返回 `{stage: idle|downloading|verifying|extracting|done|error, percent, version, error, updated_at}`，前端 500ms 轮询。
- 源可达性失败（主源与镜像都失败）报 `ffmpeg_install_failed`（details.stage=`download`，含各源错误）；sha256 校验文件缺失按 `checksum` 处理。安装过程不阻塞其他 API。
- 不做后台自动更新；已有安装时 doctor 只显示版本与“重新检测”。

### 5.9 MCP

- 端点：`POST/GET/DELETE /mcp`，只接受 `server.json` 的 Bearer token；过期会话清理与非法会话拒绝路径必须显式调用 `transport.close()` 与 `server.close()`，不得泄漏实例；工具内部调本机 REST 必须设 `AbortSignal.timeout`，并区分 `TimeoutError`（`timeout`）与连接失败（`server_unreachable`），非 JSON 响应不得伪装为 `server_unreachable`。
- 工具集（覆盖 CLI 全部只读与非人类闸门操作，与 `COMMAND_SPECS` 保持防漂移测试）：
  `info`、`schema`、`knowledge`、`guide`、`explain`、`doctor`、`presets`、`scan`、`probe`、`inspect`、`suggest`、`trial`、`status`、`show`、`log`、`verify`、`render`（含 `group`/`batch`/`paths`）、`cancel`（符合 `cancelDataSchema`）。
- **信封统一**：所有 MCP 工具的 `structuredContent` 与文本内容必须统一遵循 §1.2 `okEnvelope` / `errorEnvelope`，禁止自定义非契约返回体（如 `{ results, failed }`）。
- 工具入参缺参校验在调用 REST 前由 Zod 校验，返回 `parameter_invalid`（禁止把 `undefined` 拼进 URL 变成 `not_found`）。

## 6. 执行

### 6.1 编译器

纯函数命令编译（转码、度量、缩略图、能力单帧试编、关键帧探测）统一收口在 `packages/ffmpeg`，无 IO、无时钟、可单测。主转码核心函数 `compile(params, media, caps, paths) → {argv, warnings}`。

- 纠正 SAR ≠ 1 缩放公式为 `scale=trunc(iw*sar/2)*2:trunc(ih/2)*2`，并与目标分辨率合并为单一 `scale` 滤镜。
- 纠正 8-bit `nv12`/`nv16` 位深误判。
- 当源无音轨（`facts.audio.length === 0`）时，编译期跳过所有 `-c:a`/`-b:a`/`-ac` 音频编码 flag，且不扣除音频码率。
- 两遍 `passlogfile` 统一放入 `data/tmp/passlogs/<task_id>`。

### 6.2 Runner

- 两条独立队列：trial 与 render 各一个槽位（按配置并发）。
- **`commitOutput` 与 `finishTaskDone` 顺序**：先完成临时输出写盘与可选度量，再检查是否已取消；`finishTaskDone` CAS 成功（仍为 `running`）后再原子提交 `finalOutputPath`（若提交失败再回滚失败原因），确保取消过程中绝不留下半成品或覆盖原输出。
- 两遍编码 Pass 1 必须支持进度映射（进度占 0–0.45，Pass 2 占 0.45–1.0），且 stdout 进度行只喂解析器而不混入 stderr 日志。
- Pass 1/2 产生的 passlog（含 `.log`、`.mbtree`、`.cutree` 等）必须在 `finally` 块中清理，失败/超时/取消不遗留。
- `measuring` 阶段必须写 `phase='measuring'` 并立即落库 `child_pid`；度量结束或失败后再进入 `verifying`/终态，不得错写 `verifying` 覆盖 `measuring`。

### 6.3 取消与进程树

1. 先 CAS 写 `canceled` 与 `canceled_at`，再发终止信号。
2. Windows 使用异步进程树终止（`taskkill /T /F /PID <pid>`，不阻塞主事件循环）；POSIX 发 `kill(-pgid, SIGTERM)`，5 秒后 `SIGKILL`。
3. 进程退出后清理半成品输出、passlog 与任务临时目录文件，保留日志。
4. 严守 10 秒 `unreleased` 槽位看门狗：超时未退出时标记槽位为 `unreleased` 并发出界面告警，同时仅允许最多 1 个 `unreleased` 槽位并存。

### 6.4 超时

trial 单任务 15 分钟，render 2 小时；超时等同取消，终态为 `failed`，`Diagnostic.code = "timeout"`，清理半成品与 passlog。超时不重排。

### 6.5 清理与核验

| 触发         | 范围                                                                   |
| ------------ | ---------------------------------------------------------------------- |
| 启动         | 残留 `running` → `failed(interrupted)`；孤儿临时文件按 24 小时清理     |
| retention    | 每组保留最新一条 `done` trial；其余超过 24 小时的非 pin 条目删除       |
| 正常关闭     | 与启动同一函数                                                         |
| 手动         | `POST /api/tmp/cleanup`，`retention` 或 `all`                          |
| 永不自动清理 | `running` / `queued` 的文件、render 输出、被未完成草稿引用的产物、日志 |

- pin 有两个来源：被未完成 render 草稿引用的产物自动 pin；界面可手动 pin（字段 `pinned`）。pin 的 trial 不参与自动清理，仍可手动删。
- `verify` 检查项：编码器、像素格式（以编译器实际输出期望为准，例如 HDR `tonemap: none` 期望 `yuv420p10le`）、容器、`faststart`（非 mp4 或 `faststart=false` 时显式输出 `{ name: 'faststart', ok: null, ... }`）、时长偏差（≤1.5 秒或 2%；带 `trim.start_ms > 0` 或 `slice` 时按有效裁剪时长并容许关键帧 seek 对齐偏差）、文件可读、体积比、若设置 `target_size_mb` 则含目标偏差（±5%）。输出逐项 `pass` / `warn` / `fail` / `ok:null` 与汇总；任何 `fail` 使命令退出 1，但响应仍是正常数据（`ok:true`）。

### 6.6 度量

`--metrics` 时在编码完成后、写终态之前跑 SSIM/PSNR（`phase = 'measuring'`）：

- 必须先对比输出分辨率与源显示分辨率；**跨分辨率时跳过度量，写 `ssim: null, psnr: null` 与 `reference.reason: "cross_resolution"`**。
- 参考为源文件，按目标分辨率（及相同切片/裁剪区间）缩放比较；**若成品已是切片（`slice`），仅对源流施加 `-ss -t` 对齐，成品必须从头（0）读起，双侧统一 `setpts=PTS-STARTPTS`**，禁止再对已切片成品加 `-ss`；源含 HDR 且已转 SDR 时，tonemap 滤镜链**只应用在源侧 `[0:v]`**，不得再次应用在输出侧 `[1:v]`；同时记录均值与最差帧最小值（`ssim` / `ssim_min`、`psnr` / `psnr_min`）。
- 启动度量进程后必须立即落库 `child_pid`；总预算 300 秒；超时或滤镜缺失则记 `metrics_unavailable` 警告并写 `reference.reason`，不影响任务终态。
- 结果写入 `metrics_json`，并计入指纹（§3.8）；未开启时不请求、不计入。

### 6.7 缩略图

首帧或首个章节起点抽 1 帧，缩到宽 320，JPEG 质量 70。缓存键 `media_id + mtime + size`。失败不重试、不阻塞，返回占位图并记警告。

## 7. 错误与警告

### 7.1 错误码

| code                     | 退出码 | HTTP | 含义                                                              |
| ------------------------ | ------ | ---- | ----------------------------------------------------------------- |
| `parameter_invalid`      | 1      | 400  | 参数取值不合法、显式空值、缺失必选字段或组合冲突                  |
| `params_file_invalid`    | 1      | 400  | 参数文件（含 stdin）JSON 非法或超限                               |
| `params_file_unreadable` | 1      | 400  | 参数文件不可读                                                    |
| `input_unreadable`       | 1      | 400  | 源文件不存在、不可读或不是文件                                    |
| `input_incomplete`       | 1      | 400  | 源缺少视频流或关键字段                                            |
| `output_exists`          | 1      | 409  | 未开启覆盖且目标已存在（含活动任务占用）                          |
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
| `timeout`                | 4      | 504  | 超出时间预算（含 HTTP 请求超时与 `wait` 超时；任务失败归入数据）  |
| `interrupted`            | 1      | 409  | 服务重启导致中断                                                  |
| `server_unreachable`     | 3      | 503  | CLI/MCP 连不上本机服务                                            |
| `port_in_use`            | 1      | 409  | 显式端口被占用                                                    |
| `config_invalid`         | 1      | 409  | 配置文件不合法；启动时降级为警告                                  |
| `fs_path_invalid`        | 1      | 400  | 路径不合法或越权                                                  |
| `fs_not_directory`       | 1      | 400  | 目标不是目录                                                      |
| `thumbnail_failed`       | 1      | 500  | 缩略图生成失败（列表场景降级为警告）                              |
| `unknown`                | 5      | 500  | 未分类内部错误或契约不匹配                                        |

退出码：`0` 成功；`1` 其余命令错误；`2` `not_found`；`3` `server_unreachable`；`4` `timeout`；`5` `unknown`。

- 任务进入 `failed` / `canceled` / `rejected` 是数据，不是命令失败。`timeout` 作为任务失败原因时，查询命令仍返回 0，只有 `wait` 超时或客户端请求超时才以 4 退出。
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
| `metrics_unavailable`        | 度量超时、跨分辨率跳过或滤镜缺失                   |
| `config_invalid`             | 配置被忽略或回退                                   |
| `retried_after_interruption` | 旧版本遗留：重启后自动重试过；当前只展示，不再产生 |

警告不改变终态；`done` + 警告是正常结果。界面与 `show`（及 CLI 非 JSON 模式）必须显示全部警告，不静默吞掉。
