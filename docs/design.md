# FFBeacon 设计（V1）

- 状态：设计定稿，Phase 0 骨架已落地
- 更新：2026-11-19
- 接口细节见 [interface.md](interface.md)；FFmpeg 机制见 [knowledge/ffmpeg-model.md](knowledge/ffmpeg-model.md)；编码器映射见 [knowledge/encoder-matrix.md](knowledge/encoder-matrix.md)

## 1. 产品

FFmpeg 能力很强，但"选编码器、定质量、判断兼容性"的成本挡住了普通用户。FFBeacon 把这件事做成三步：

1. 用户给源文件；AI 或人选择参数；
2. 系统 probe 源、跑几组试编码，比较体积与画质；
3. 人在网页上看画面、看指标、确认，真正出片。

**差异点**：AI 与人类共用同一份任务与事实，不存在"AI 一套、界面一套"。

**用户**：需要把视频压到能发出去/能存下的普通人；能调脚本的半专业用户；外部 agent。

**不做**：专业转码农场、复杂 filtergraph 创作、多用户、集群。

## 2. V1 范围

| 做                                                                      | 不做                                          |
| ----------------------------------------------------------------------- | --------------------------------------------- |
| 单文件压缩：编码器 / 质量 / 码率 / 分辨率 / 速度档 / 音频 / 封装 / 裁剪 | 任意 filtergraph、多输入拼接                  |
| 文件选择器、输出目录选择、路径输入；源与产物 Range 播放；缩略图         | 浏览器大文件上传、完整文件管理器              |
| probe、inspect 深度技术信息、doctor、preset 读取；3 个种子预设          | 插件系统、watchfolder、MediaInfo 全字段对齐   |
| 批量试编码 + 体积 / SSIM 对比 + 同组比较（详情含 PSNR）                 | 规则引擎/自动选参、Encoder Ledger、预算三件套 |
| trial → 人看画面 → 用某个 trial 建交付草稿 → 确认出片                   | AI 直接交付、自动确认                         |
| 浏览器界面 + 设置抽屉 + 预设管理                                        | 多用户、远程部署                              |
| `raw` 原版 ffmpeg/ffprobe 诊断透传                                      | 在界面暴露任意命令执行                        |

V1 不引入 MediaInfo 依赖；`inspect` 覆盖决策字段与主要技术档案，剩余用 `raw --tool ffprobe`。

V1 明确不支持 HDR tonemap：遇到 HDR 源返回 `hdr_unsupported` 与 hint，不静默输出发灰画面。

## 3. 运行形态

| 项     | 决定                                                                                                                                          |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 发布物 | 单个 `ffbeacon.exe`，自带 Bun 运行时与前端资源（实测约 115 MB）                                                                               |
| 启动   | 无参数运行 = 起服务 + 打开默认浏览器；已有实例在跑时只打开浏览器；`--no-open` 供自动化与桌面壳                                                |
| 单实例 | 数据目录 `server.lock` 独占锁；`server.json` 带 `port`、`pid`、`boot_id`、`token`；存活判断靠 `/api/info`，不靠端口猜测                       |
| 端口   | 默认 7701；未显式 `--port` 且被占用时自动改用系统分配端口并写回 `server.json`；显式端口冲突返回 `port_in_use`                                 |
| 服务   | 仅监听 `127.0.0.1`；`--port 0` 由系统分配                                                                                                     |
| 鉴权   | CLI 用 `server.json` 的 Bearer token；UI 由 HTML 响应下发 HttpOnly 会话 cookie，公开 `/api/info` 最小形状除外；token 不进 URL                 |
| 数据   | 默认 `%LOCALAPPDATA%\FFBeacon`；仅 `--portable` 或旁侧 `portable.marker` 时用可执行文件旁 `data/`；含 db、logs、tmp、config.json、server.json |
| ffmpeg | 外置：配置 → `bin/` → `PATH`；`ffmpeg` 与 `ffprobe` 必须同构建；缺失时界面提示、任务禁用                                                      |
| 桌面   | 后置：Tauri v2 加载同一 `dist/`，以 sidecar 启动同一 exe；启动前先探活再决定是否拉起 sidecar                                                  |

服务窗口是 V1 的真实形态：双击 exe 会出现控制台。它必须明确提示"关闭窗口即停止服务"；如果面向完全不懂命令行的用户，需要提前做 Tauri 托盘，而不是让用户猜。

## 4. 架构

```
Web UI ──┐
CLI    ──┼─> Hono on Bun.serve ──> service（唯一实现）──> SQLite（唯一写入方）
MCP*   ──┘                       └─> Runner（唯一 ffmpeg 执行方）

* MCP 为后置适配器，复用同一 service。
```

- 三个适配器只做解析与序列化，业务判断只在 service。
- `TaskSummary` 用于列表、SSE；`TaskDetail` 用于 `show`。两者由同一 service 产出，不做 AI/UI 两套形状。
- 每次写入分配全局单调 `seq`；UI 按 `seq` 收敛，CLI 用 `status --since` 增量轮询，SSE 事件 id 同用 `seq`。
- 终态迁移用 CAS，避免 cancel 与 done 互相覆盖。
- 内核不含任何 LLM 代码、对话界面或提示词。

### 4.1 代码布局

仓库顶层只放 FFBeacon 自己的内容；其他项目不进入 workspace。

```text
apps/
  ffbeacon/                    # 单二进制：server + CLI + runner
    src/
      main.ts                  # 入口：CLI 分发 / 起服务
      cli/                     # 命令解析、HTTP 客户端、输出格式
      server/
        app.ts                 # Hono app、中间件、统一错误出口
        auth.ts                # token、cookie、Origin 校验
        sse.ts                 # 事件总线 + 重放缓冲
        config.ts              # config.json 读写/校验
        routes/                # tasks/media/presets/doctor/raw/fs/files/settings
        service/               # 业务判断唯一所在地
        db/                    # 打开、pragma、迁移、领域 repo
        runner/                # 队列、spawn、进度、进程树终止、清理
  web/                         # React + Vite；只依赖 contract
    src/
      routes/
      features/                # tasks/new-job/review/presets/settings
      components/ui/           # shadcn
      lib/                     # api/sse/query/format
packages/
  contract/                    # 纯 Zod/类型：params、task、api、events、errors、commands、config
  ffmpeg/                      # 纯函数：capabilities、compiler、probe、progress、metrics
docs/
```

### 4.2 依赖方向

```text
web ──> contract
ffbeacon ──> contract + ffmpeg
ffmpeg ──> contract
contract ──> 无
```

- `contract` 不 import Node/Bun/React，保证 CLI、服务、前端都能用。
- `ffmpeg` 保持纯函数，compiler/parser 可以单测，不需要起进程。
- 只有 `apps/ffbeacon` 写 SQLite、spawn ffmpeg。
- `web` 不 import 服务端代码，只通过 REST/SSE。
- 不做 DDD 分层，不做万能壳；按数据流与职责拆，不按文件数拆。

### 4.3 数据流

**写入路径**

```text
Web / CLI
  -> Hono route
  -> service（唯一业务判断）
  -> repo 事务：分配 seq + 写行
  -> SSE event
  -> Web cache 更新
```

**执行路径**

```text
queued
  -> runner 取任务
  -> Bun.spawn(ffmpeg, argv)
  -> -progress pipe:1 解析
  -> repo 更新 progress/seq
  -> SSE
  -> 终态 CAS
  -> metrics（trial）
  -> 清理 / 保留
```

**其他路径**

- `probe`：路径 → ffprobe → 写 `media`，不建任务。
- `doctor`：静态矩阵 + ffmpeg 能力测试 → 能力缓存，不建任务。
- `raw`：CLI → `/api/raw` → ffmpeg/ffprobe → 写 raw 日志，不建任务、不写 DB。
- 读路径：Web/CLI → service → repo → `TaskSummary` / `TaskDetail`。

### 4.4 前端资源嵌入

- Vite 构建到 `apps/web/dist`，构建脚本复制为 `apps/ffbeacon/web`。
- `bun build --compile --asset ./web` 把目录嵌入二进制；运行时 `Bun.file(import.meta.dir + "/web/index.html")` 可读。已实测。
- 无扩展名的未知路径回退 `index.html`；带扩展名的未知资源返回 404；`web/assets/*` 直接按路径返回并长期缓存。所有 HTML 响应（含 `/index.html` 与别名）统一下发会话 cookie 与 `no-store`。
- `guide` 的机制文档同样作为嵌入资源，不依赖外部文件。

## 5. 任务模型

两种 `kind`：`trial`（试编码，临时产物）、`render`（交付，需确认）。`probe` 不是任务，同步执行后只写 `media`；`raw` 也不是任务。

七个状态：`draft / rejected / queued / running / done / failed / canceled`。

一条安全分界：**临时产物免确认，交付产物必确认**。完整字段、状态迁移与命令见 [interface.md](interface.md) §2–§5。

- `group_id` 把同一源、同一轮比较的 trial 与最终 render 关联起来；任务之间不建父子层级。
- `presets` 是独立表；任务保存 `preset_id`、`preset_name` 与展开后的参数，预设之后修改不影响已创建任务。
- `render` 草稿在创建时固定 `params_hash` 与 `params_contract`；确认必须回传同一个值，且只消费一次。
- `render --from-trial` 复制 trial 的媒体、参数和 group，记录 `derived_from_task_id`；这是"人选完 trial 再交付"的正常路径。
- `wait` 遇到 `draft` 立即返回 `pending_review:true`、`next_action:"confirm"`，不把人工审查当作超时。

## 6. 执行层规则

| 主题       | 规则                                                                                                                                                                                                                                    |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 命令构造   | 纯函数 `Plan → argv[]`；转义串只用于展示                                                                                                                                                                                                |
| 探测闸门   | trial/render 必须落到 `media_id`；只给源路径时服务端同步 probe；无事实不编译                                                                                                                                                            |
| 深度查看   | `inspect` 只读；默认 `streams/format/hdr`，`chapters` 按需；不写 `media`、不建任务；ffprobe 缺失字段写 `null`，不猜                                                                                                                     |
| 拒绝       | `output == input`、已存在且无 `--overwrite`、容器×编码器不兼容，编译期拒绝                                                                                                                                                              |
| 尺寸与旋转 | 按显示几何缩放；奇数宽高/非方形像素按 `trunc(iw*sar/2)*2` 修正并记 warning；默认不放大                                                                                                                                                  |
| HDR        | V1 不 tonemap；检测到 PQ/HLG/BT.2020 直接返回 `hdr_unsupported`，不静默发灰                                                                                                                                                             |
| VFR        | `r_frame_rate` 与 `avg_frame_rate` 差异大时告警；未指定 fps 时按平均帧率转 CFR                                                                                                                                                          |
| 像素格式   | 默认 `yuv420p`；10-bit 需显式 `pixel_format`，否则给 `bit_depth_reduced` warning                                                                                                                                                        |
| 音轨与字幕 | 默认第一条音频、丢弃字幕并 warning；`audio.mode` 与 `subtitles` 显式控制                                                                                                                                                                |
| 分辨率     | `720p/1080p/1440p/2160p` 是短边语义；竖屏 1080p 不会变成 1920 高                                                                                                                                                                        |
| 裁剪       | 毫秒；`-ss` 在 `-i` 前并启用精确 seek；`end_ms` 不得超过源时长                                                                                                                                                                          |
| 进度       | 只读 `-progress pipe:1` 键值流；负值、`N/A`、>100% 忽略                                                                                                                                                                                 |
| 取消       | 状态先 CAS 到 `canceled`，再立即强杀进程树：POSIX 进程组 SIGTERM → 5s → SIGKILL；Windows `taskkill /T /F`，失败回退 `proc.kill()`；ffmpeg 不读 stdin（`-nostdin`，stdin 忽略）。15s 未退出补 SIGKILL，再 10s 仍未退出则释放槽位并记诊断 |
| 清理       | 取消/失败删除半成品；启动与每个 trial 成功后扫 `data/tmp`；trial 产物按 group 保留最近一次 `done`，其余 `done` 保留 24 h，被 render 草稿引用时 pin 到草稿终态；孤儿文件与半成品直接删除；手动清理 `POST /api/tmp/cleanup` 可在磁盘告急时放弃宽限（保留 pin 与运行中输出） |
| 失败       | 统一 `{code,message,hint,details}`；保留原始 stderr 尾部；错误不回显调用方输入                                                                                                                                                          |
| 校验       | trial 记录体积/码率/SSIM/PSNR；reference = 源解码 + 与 trial 相同的 scale/fps/pix_fmt，不编码；只比较同输出几何                                                                                                                         |
| 持久化     | metrics 连同 reference 指纹与 ffmpeg build 落库；跨分辨率不给 SSIM 结论，改用体积/码率 + 人工判断                                                                                                                                       |
| 去重       | 只认全量 `fingerprint_sha256 + params_hash + params_contract + ffmpeg_build + capability_digest`；哈希失败或不确定时 fail-open，不复用                                                                                                  |
| 能力       | 硬件编码器以单帧试编验证并缓存；`doctor` 给 quality option/range、speed map、容器兼容；`show.compiled` 显示实际映射                                                                                                                     |
| 限制       | 临时磁盘默认 5 GiB 或可用空间 10%；上限计入现有占用、排队 trial 的源大小预留与本次内容，超限时新 trial 返回 `disk_full`；trial 15 min、render 2 h 墙钟，超时失败并清理                                                                     |
| 一致性     | 终态 CAS；全局 `seq`；启动把残留 `running` 置 `failed`（`error_code=interrupted`）并清理半成品                                                                                                                                          |
| 队列       | render 与 trial 两条独立队列；render 不被两个长 trial 长时间占满                                                                                                                                                                        |
| 文件服务   | 只服务已知 `media.path`/`output_path`；支持 Range；缩略图用 ffmpeg 抽帧并缓存；不接受任意路径                                                                                                                                           |
| 配置       | `config.json` 是唯一持久配置；界面写入立即生效，手改后重启；CLI 只读                                                                                                                                                                    |
| 可穿透     | 每个任务落库 `argv` 与 `compile_meta`；界面可复制命令，`raw --from-task` 可绕开工具复现                                                                                                                                                 |

## 7. 界面

承担六件事：

1. **观察**：队列、进度、日志、指标、错误。
2. **审查**：草稿的确认 / 拒绝（必填原因）/ 取消。
3. **查看**：参数、argv、日志、指标、输出目录、源与 trial 产物预览；额外的“技术信息”面板按轨道/容器/HDR/章节分组，可复制 JSON。
4. **手动创建**：AI 不在时的等效入口，含 3 个种子预设；文件选择器、输出目录选择、路径输入。
5. **比较**：同一 group 的 trial 列表（体积、SSIM、状态，详情含 PSNR），点行切换到该任务；可从 trial 详情"用它创建交付"。
6. **设置与预设**：ffmpeg 路径、并发、默认输出目录、临时空间上限；预设创建/修改/删除。

界面没有第二套状态机，也没有 AI 专属页面。

**文件选择**：浏览器不能把拖入文件的绝对路径交给服务端，所以必须提供服务端只读文件浏览接口。用户可以在界面里选源文件、选输出目录，也可以粘贴路径。V1 不做浏览器大文件上传，拖入不作为路径来源。

**预览**：mp4/webm 用 `<video>` 直接播放；mkv 等浏览器不支持的容器至少给缩略图和"打开文件/目录"。只有数字没有人愿意点确认。

**审查**：草稿的任务详情抽屉顶部是"交付确认"区：源、输出路径（可改）、覆盖开关、参数哈希与契约、编译后的 argv，同时列出进入交付的来源 trial。来源 trial 的画质指标在 trial 自己的详情里查看。拒绝必须写原因。

**空态与首次使用**：ffmpeg 缺失横幅（提供官网或配置的下载入口，不代下载）、种子预设、空队列引导、AI 接入说明；不让用户先读文档。

## 8. 技术栈

| 层            | 选择                                                                               |
| ------------- | ---------------------------------------------------------------------------------- |
| 运行时        | Bun 1.4.4，`bun build --compile` 单文件；`--asset` 嵌入前端与 guide                |
| HTTP / SSE    | Hono 4.13.19，运行在 `Bun.serve` 上；`hono/streaming` 写 SSE                       |
| 契约 / 校验   | Zod 4.6.7；`z.toJSONSchema()` 生成 `schema`；REST/CLI/表单共用                     |
| 存储          | `bun:sqlite`（WAL）；手写 SQL + 领域 repo，不引入 ORM                              |
| CLI           | commander 15.1.0 + `CommandSpec`；同一份定义生成解析、help、schema                 |
| 前端          | React 19.3.1 + Vite 8.3.8 + TypeScript 7.0.2 + Tailwind 4.3.5 + 官方 shadcn 4.23.0 |
| 前端数据      | TanStack Query 5.108；SSE 直接更新 query cache，不引入全局 store                   |
| 表单          | react-hook-form 7.92 + `@hookform/resolvers` 7.0.7                                 |
| 路由          | wouter 3.13（3 个页面足够）                                                        |
| 工具          | canonicalize 5.1（RFC 8785）、nanoid 6.0.2、open 11.0.4                            |
| Lint / format | Biome 2.6.8                                                                        |
| 测试          | `bun test`（server/core）+ Vitest 5.1.1（web DOM）                                 |
| 桌面（后置）  | Tauri v2 + WebView2                                                                |

版本是 2026-11-19 的最新稳定面。Vite 8 / TypeScript 7 / Tailwind 4 是新大版本，编码前先做 0.5 天兼容性 spike；只有撞到硬墙才回退并写明证据。

不引入 ORM、全局状态库、图表库、表格库、日志框架、`fluent-ffmpeg`、`execa`/`zx` 或 `tree-kill`。这些在 4 张表、单进程、本地工具的场景里只会增加层数。

## 9. 里程碑

| 顺序 | 内容                                                                               | 估时  |
| ---- | ---------------------------------------------------------------------------------- | ----- |
| 0    | Spike：Windows 进程树终止、Vite 8 + shadcn + TS 7 构建、嵌入资源                   | 0.5 d |
| 1    | 骨架：contract + CommandSpec + Hono + SQLite + 全局 seq/CAS + info/schema/guide    | 0.7 d |
| 2    | Runner：spawn / progress / SSE / 取消（含 Windows 树终止）/ 清理 / 上限 / 两条队列 | 1.5 d |
| 3    | probe + fs + doctor + presets（含种子）+ encoder matrix + inspect 深度信息         | 1.2 d |
| 4    | Web UI：队列、审查、详情、设置、文件选择、预览/缩略图、trial 比较、技术信息面板    | 2.3 d |
| 5    | CLI：命令注册表 + schema + wait + raw                                              | 1.2 d |
| 6    | trial 指标与去重、SSIM 基准、确认绑定、from-trial                                  | 1.5 d |
| 7    | 鉴权、Origin 校验、REST/SSE 收口、UI 会话                                          | 0.8 d |
| 8    | 打包、图标、Windows 选项、收尾                                                     | 0.5 d |

约 10.2 人日，按 10.5 天排期。主要成本在文件选择器、预览/缩略图、trial 到 render、端口回退与服务生命周期。若把 Tauri 托盘提前，再加 2–3 天。

## 10. 产品验收

1. 干净机器：放入 `bin/ffmpeg.exe`，双击 exe，浏览器打开，`doctor` 显示路径与版本。
2. 通过文件选择器或路径输入选源，事实字段可见；不需要普通人手输路径。
3. AI 用 `probe → trial ×3 → render` 完成一轮，无需读文档。
4. 界面能看 trial 缩略图与预览，选一个 trial 建交付草稿，确认后出片。
5. 取消后 2 秒内状态一致，无僵尸进程与半成品。
6. 拒绝草稿并写原因，AI 下一次查询能读到。
7. 失败返回 code + hint，完整日志不整包灌入上下文。
8. 源文件永不被写；已存在的输出在未确认覆盖时不被替换。
9. 二次启动只打开浏览器；默认端口被占用时自动改用随机端口；显式端口冲突有明确错误。
10. 所有 trial/render 都能看到来源 `media_id`；跨分辨率比较不产出 SSIM 结论。
11. Windows 上取消任务后，进程列表无 ffmpeg 子进程。
12. 手工改坏 `config.json` 后重启，服务仍以默认值启动，界面与 `info` 能看到配置告警。
13. 浏览器会话 cookie 可用；跨源页面调用被 403；Bearer 调 confirm 被拒绝。
14. `render --from-trial` 保留原 `params_hash` 与 `group_id`，并记录 `derived_from_task_id`。
15. HDR / VFR / rotation / 奇数尺寸都有可见 warning 或明确错误，不静默产出坏画面。
16. mp4/webm trial 可直接播放；mkv 至少能看缩略图并打开文件/目录。
17. `status` 用 `next_seq` 分页不漏行；同一草稿确认两次返回 `state_conflict`。
18. `--preset` 与展开后的 `--params` 生成相同 `params_hash`；`--params-file` 与内联 JSON 也一致。
19. `raw --from-task --dry-run` 的 argv 与 `show.argv` 一致；`raw` 非零退出仍返回 `ok:true` 与 `exit_code`。
20. 仓库与 workspace 只包含 FFBeacon；不混入其他项目。
21. `inspect` 默认返回 `streams/format/hdr`；`--section all` 才含 `chapters`；不写 `media`、不建任务；未知 section 与不存在的 media 有明确错误；技术信息可复制 JSON。
22. V1 不依赖 MediaInfo；ffprobe 缺失的字段返回 `null`，需要时用 `raw --tool ffprobe` 兜底。

## 11. 相关文档

- 接口与状态：[interface.md](interface.md)
- FFmpeg 机制：[knowledge/ffmpeg-model.md](knowledge/ffmpeg-model.md)
- 编码器矩阵：[knowledge/encoder-matrix.md](knowledge/encoder-matrix.md)
- 资料入口：[knowledge/sources.md](knowledge/sources.md)
