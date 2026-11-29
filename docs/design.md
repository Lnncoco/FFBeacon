# FFBeacon 设计

- 状态：目标设计（2026-11-28）
- 契约细节见 [spec.md](spec.md)；实现状态见 [plan.md](plan.md)；FFmpeg 机制见 [ffmpeg.md](ffmpeg.md)

## 1. 产品

FFmpeg 能力很强，但“选编码器、定质量、判断兼容性”的成本挡住了普通用户。FFBeacon 把这件事做成三步：

1. 用户给源文件；AI 或人选择参数。
2. 系统 probe 源、生成候选、跑试编码，比较体积与画质。
3. 人在网页上看画面、看指标、确认，真正出片。

**差异点**：AI 与人类共用同一份任务与事实，不存在“AI 一套、界面一套”。

**用户**：需要把视频压到能发出去/能存下的普通人；能调脚本的半专业用户；外部 agent。

## 2. 范围

### 2.1 做

| 能力       | 具体内容                                                               |
| ---------- | ---------------------------------------------------------------------- |
| 单文件压缩 | 编码器 / 质量 / 码率 / 目标体积 / 分辨率 / 速度档 / 音频 / 封装 / 裁剪 |
| HDR 源     | 默认自动 tonemap 到 SDR；`none` 才保留原样并显式提示                   |
| 源特征处理 | rotation、VFR、奇数尺寸、非方形像素、10-bit、多音轨、字幕              |
| 事实采集   | probe 决策摘要；inspect 深度技术档案；doctor 本机能力                  |
| 候选与预估 | `suggest` 返回 2–3 档参数与体积/时长预估；`trial --auto` 直接创建      |
| 目标体积   | `target_size_mb` 两遍码控，命中体积上限                                |
| 批量试编码 | 同组 trial、体积/码率/可选 SSIM 对比、缩略图与预览                     |
| 交付       | 从 trial 派生 render 草稿 → 人看画面 → 确认/拒绝 → 出片 → verify       |
| 界面       | 队列、历史、审查、新建、比较、设置、预设、文件选择、预览               |
| 机器接口   | 19 条 JSON CLI 命令、REST、SSE、`schema` 自描述                        |
| 诊断       | 原始 argv 与 stderr 保留；`raw` 绕开工具复现；失败带 code/hint         |
| 运行形态   | 单 `ffbeacon.exe`，自带前端资源；ffmpeg 外置                           |

### 2.2 不做

- 专业转码农场、多用户、集群调度。
- 任意 filtergraph、多输入拼接、自由命令行输入（`raw` 仅诊断）。
- 浏览器大文件上传；拖入不作为路径来源。
- MediaInfo 依赖；插件系统；watchfolder；自动确认。
- 内核内 LLM 调用、对话界面、提示词存储。
- 桌面壳；窗口用浏览器 app 模式承载（不做 Tauri / Electron / WebView 封装）。

### 2.3 运行依赖

运行只需要 `ffmpeg` 与 `ffprobe`（同一构建）。缺失时服务照常启动，任务入口禁用：界面提供"获取 ffmpeg"一键安装到数据目录（spec §5.8），或按指引自行放置；不后台自动更新、不自建构建。V1 不依赖 MediaInfo、Python、Node 或系统浏览器以外的组件。

## 3. 运行形态

| 项     | 决定                                                                                           |
| ------ | ---------------------------------------------------------------------------------------------- |
| 发布物 | 单个 `ffbeacon.exe`，自带 Bun 运行时与前端资源（约 112 MB）                                    |
| 启动   | 无参数 = 起服务 + 打开浏览器 app 模式窗口；已有实例只打开窗口；`--no-open` 给自动化            |
| 窗口   | 优先 Edge/Chrome `--app=<url>` 独立窗口（无地址栏，贴近桌面应用）；失败回退默认浏览器          |
| 无 web | 资产缺失时服务照常启动（API/CLI/SSE 可用）；`/` 返回内置占位页并记警告，不自动开浏览器         |
| 单实例 | 数据目录独占锁；`server.json` 记录端口、pid、boot_id、token；存活判断靠 `/api/info`            |
| 端口   | 默认 7701；隐式端口被占自动改用系统分配；显式 `--port` 冲突返回 `port_in_use`                  |
| 服务   | 仅监听 `127.0.0.1`                                                                             |
| 鉴权   | CLI 用 `server.json` 的 Bearer token；UI 由 HTML 响应下发 HttpOnly 会话 cookie；token 不进 URL |
| 数据   | 默认 `%LOCALAPPDATA%\FFBeacon`；`--portable` 时用可执行文件旁 `data/`                          |
| ffmpeg | 配置 → 数据目录 `ffmpeg/bin/` → `bin/` → `PATH`；`ffmpeg` 与 `ffprobe` 必须同构建              |
| 获取   | 缺 ffmpeg 时界面可一键下载安装到数据目录（sha256 校验、原子落盘，详见 §6 与 plan M8）          |

服务窗口是 V1 的真实形态：双击 exe 会出现控制台，必须提示“关闭窗口即停止服务”。界面用浏览器 app 模式窗口承载，不做 WebView/Electron 壳。

## 4. 架构

```
Web UI ──┐
CLI    ──┼─> Hono on Bun.serve ──> service（唯一业务判断）──> SQLite（唯一写入方）
MCP*   ──┘                       └─> Runner（唯一 ffmpeg 执行方）

* MCP 为后置适配器，复用同一 service。
```

- 三个适配器只做解析与序列化，业务判断只在 service。
- `TaskSummary` 用于列表、SSE；`TaskDetail` 用于 `show`。两者由同一 service 产出。
- 每次写入分配全局单调 `seq`；UI 按 `seq` 收敛，CLI 用 `status --since` 增量轮询，SSE 事件 id 同用 `seq`。
- 终态迁移用 CAS，避免 cancel 与 done 互相覆盖。
- 内核不含任何 LLM 代码、对话界面或提示词。

## 5. 代码布局

本仓库只包含 FFBeacon 自己的内容，不混入其他项目。

### 5.1 目标树

```text
apps/
  core/                        # 单二进制：server + CLI + runner（@ffbeacon/core）
    src/
      main.ts                  # 进程入口：argv → serve/CLI，统一错误与退出码
      stdio.ts                 # 终端输出原语（stdout JSON、stderr 日志），CLI 与 serve 共用
      cli/
        actions.ts             # 每条命令：解析入参、调 HTTP、决定退出码
        print.ts               # 纯文本渲染（只接收 contract 数据）
        format.ts              # 无 IO 格式化（时长/体积/码率/进度）
        commander.ts           # 从 CommandSpec 生成 commander 程序
        client.ts              # 服务发现：候选目录、server.json、探活
        request.ts             # 单次带鉴权的 JSON 调用
        wait.ts                # wait 轮询循环
      mcp/
        server.ts              # Streamable HTTP、工具注册、会话与审计
      server/
        app.ts                 # Hono 装配、中间件、鉴权闸门、统一错误出口
        serve.ts               # 进程生命周期：配置→锁→端口→db→runner→恢复→开窗口
        runner.ts              # 队列、spawn、进度、取消、清理钩子
        sse.ts                 # 事件总线 + 重放
        auth.ts                # token、cookie、Origin/Host 校验
        db.ts                  # 打开 SQLite、pragma、迁移入口
        config.ts              # config.json 读写与容错
        paths.ts               # 数据目录、可执行文件目录、各子路径
        lock.ts                # 单实例锁与接管
        listen.ts              # 端口策略
        reply.ts               # 响应信封、JSON body 读取、校验错误映射
        errors.ts              # AppError 与错误码
        static.ts              # 嵌入 embed/ 的静态资源、guide 分片与 SPA 回退
        server-json.ts         # server.json 读写
        fs-json.ts             # 原子写 JSON
        build.ts               # version/commit/boot_id 构建标识
        hash.ts                # 源文件采样指纹
        file-size.ts           # 文件大小读取（含正数要求）
        ffmpeg-path.ts         # ffmpeg/ffprobe 路径解析与版本
        ffprobe-run.ts         # 运行 ffprobe 并取 JSON
        process.ts             # 子进程执行、stderr 尾部、超时
        routes/                # 端点薄层：解析入参 → service → 序列化（含 ffmpeg-install）
        service/               # 业务判断唯一所在地（runner 之外的测量/校验、ffmpeg 安装）
        repo/                  # SQL 与行映射，唯一写库处
    embed/                     # 构建生成的前端资源，不入库
  web/                         # React + Vite；只依赖 contract
    src/
      main.tsx                 # 挂载
      App.tsx                  # 路由壳、共享状态与 SSE
      components/              # 页面与功能组件（new-view、task-dialog、source-picker、app-feedback…）
        ui/                    # shadcn 原子组件
        layout.tsx             # 自研布局原语（Panel/Pill/Dot/EmptyState）
      lib/                     # api、路由、纯逻辑与数据 hooks
                               #（sourceSelection、useTaskWatch/Group/Verify/Pin、paramsSummary、mediaSummary、format）
packages/
  contract/                    # 纯 Zod/类型：参数、task、API、事件、错误、命令、配置
  ffmpeg/                      # 纯函数：capabilities、compiler、probe、progress
docs/
```

### 5.2 目录职责

| 目录                        | 职责                                          | 禁止                               |
| --------------------------- | --------------------------------------------- | ---------------------------------- |
| `cli/`                      | 解析参数、调用服务、格式化输出                | 业务判断、SQL、直接 spawn ffmpeg   |
| `server/routes/`            | 一个端点：解析入参、调一个 service、写信封    | SQL、ffmpeg、跨 route 复用业务逻辑 |
| `server/service/`           | 业务判断、事务边界、调用 repo/runner/ffmpeg   | HTTP 类型、直接返回 Hono Response  |
| `server/repo/`              | SQL 与行映射                                  | 业务规则、ffmpeg、HTTP             |
| `server/*.ts`               | 单一基础设施能力                              | 互相塞业务                         |
| `packages/contract`         | 契约与校验                                    | Node/Bun/React import              |
| `packages/ffmpeg`           | 纯计算：能力映射、argv 编译、probe 解析、进度 | 文件系统、进程、时钟               |
| `web/lib/`                  | API 客户端、hooks、纯逻辑                     | JSX 组件                           |
| `web/components/ui/`        | shadcn 原语                                   | 业务逻辑                           |
| `web/components/layout.tsx` | 跨页面布局原语                                | 业务状态、请求                     |

### 5.3 文件职责

**`server/routes/`（一域一文件）**

`tasks` 列表与详情、`trial`、`render`、`review`（confirm/reject）、`cancel`、`events`（SSE）、`probe`、`doctor`、`presets`、`settings`、`fs`（目录浏览）、`media`（源/产物/缩略图）、`log`、`tmp`（清理）、`raw`、`verify`。

**`server/service/`（一域一文件）**

- 任务：`trial`、`render`、`tasks`、`cancel`、`recovery`、`task-events`、`params`。
- 媒体：`probe`、`metrics`、`thumbnail`、`media-file`。
- 能力与配置：`doctor`、`settings`、`presets`。
- 诊断与文件：`log`（读/尾部）、`log-sink`（写/截断）、`fs`、`raw`、`tmp`、`verify`。

**`packages/contract/src/`（一域一文件）**

`params`、`tasks`、`trial`、`render`、`verify`、`wait`、`presets`、`settings`、`doctor`、`raw`、`media`、`command`、`config`、`info`、`schema`、`envelope`、`error`、`constants`；`index.ts` 统一导出。

**`packages/ffmpeg/src/`**

`capabilities`（编码器目录与映射）、`compiler`（Plan→argv）、`probe`（ffprobe→facts）、`progress`（key=value 解析）、`index`（导出）。

**`apps/web/src/`**

- `App.tsx`：页面壳、路由分发、全局请求状态。
- `components/*.tsx`：队列、任务详情、新建、比较、设置、预设、导入等场景组件。
- `components/ui/*`：shadcn 原子组件，不含业务。
- `components/layout.tsx`：跨页面的布局原语。
- `lib/*`：`api`（请求）、`useTaskStream`/`useMediaProbe`/`useRoute`（hooks）、`paramsDraft`/`taskOrder`/`taskPage`/`taskPhase`/`taskLog`/`compare`/`theme`/`recentSources`（纯逻辑）。

### 5.4 依赖方向

```text
web ──────────> contract
ffbeacon ─────> contract + ffmpeg
ffmpeg ───────> （无运行时依赖；结构性类型按需重复定义）
contract ─────> （仅 zod）
```

服务内部：

```text
app.ts ─> routes/ ─> service/ ─> repo/ ─> db.ts
  └────> mcp/ (Streamable HTTP；工具复用本机 REST)
                         └────> runner.ts / process.ts / ffmpeg-path.ts / ffprobe-run.ts / fs-json.ts
```

### 5.5 新文件落位规则

- 新端点 = contract schema + `routes/x.ts` + `service/x.ts`（需要持久化再加 `repo/x.ts`）+ 测试；不准直接写进 `app.ts`。
- 新业务规则只进 `service/`；route 里出现 `if` 业务分支即为越界。
- 新 ffmpeg 参数映射只进 `packages/ffmpeg`；不得在 service 里拼 argv。
- 新 UI 状态进 `lib/` 的 hook 或纯函数；不引入全局 store。探针结果只存事实，勾选/筛选等作业级状态放独立 hook（如 `useSourceSelection`）；批量汇总只有一个实现（`summarizeItems`），组件内不重复累加。
- 新基础设施文件放 `server/*.ts`，只做一件事；需要协调两块业务时应下沉为 service。
- 测试放在各包的 `test/`，文件名与被测模块对应。

### 5.6 结构说明

| 项                               | 处理                                                              |
| -------------------------------- | ----------------------------------------------------------------- |
| `apps/core/embed/`               | 构建产物（复制自 `apps/web/dist`），不入库，构建脚本生成          |
| `packages/ffmpeg` 类型重复       | 保留；故意重复 contract 的结构类型，保持零依赖，由 app 校验后调用 |
| `service/log.ts` / `log-sink.ts` | 保留；读与写分工，职责见 §5.3                                     |
| `lib/` 内的 `use*` hooks         | 保留；新增 hook 仍放 `lib/`，不引入第二套 hooks 目录              |

除上表外没有命名例外：同名不同义的模块一律改名，不用“计划内例外”解释。

### 5.7 大文件的模块边界

文件大小不是拆分的理由；先定义职责边界和数据方向，再迁移代码。允许大而内聚的文件。

- **CLI**：`cli/actions.ts` 只负责参数解析、调用 client/service、决定退出码，不格式化输出；`cli/print.ts` 只做文本渲染（输入 contract 数据，写 stdout）；`cli/format.ts` 是无 IO 的纯格式化；发现与传输留在 `client.ts` / `request.ts`。
- **runner**：`server/runner.ts` 是执行管线的组合根（队列泵、进程生命周期、日志、取消）；质量测量与校验属于 service（`metrics` / `verify`），runner 只调用；新逻辑先进 service，接口显式、可单测。
- **Web 页面**：页面容器持有路由与数据 hooks；展示区只接收数据与回调，不自行取数；数据 hook 按领域拆分（watch / group / review / verify），视图状态（勾选、筛选）不混入探测事实；共享格式化与汇总只在 `lib/` 出现一次。
- **拆分判据**：一个文件承担两个以上会独立变化的原因、存在隐式共享状态、数据双向流动、或测试必须穿透 UI/IO 时，才按职责边界拆分；否则保留并注明其单一职责。
- 具体放置、验证与“架构不够用”的升级流程见 [development.md](development.md)。

## 6. 关键决策与理由

| 决策        | 选择                                          | 理由                                                                                                     |
| ----------- | --------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| 运行时      | Bun 单二进制                                  | 无需用户安装 Node；内置 SQLite/spawn/serve；112 MB 可接受                                                |
| 机器接口    | JSON CLI 优先 + MCP 复用                      | CLI 是超集、调试便宜；MCP 走同一 REST 与注册表，避免第二套业务逻辑                                       |
| 数据模型    | 单 `tasks` 表，两 kind，七状态                | 折叠 Plan/Experiment/Job 四层；AI 与人看同一行                                                           |
| 业务实现    | 三个适配器共用 service                        | 一致性靠“只有一个实现”，不靠两端对齐                                                                     |
| 存储        | `bun:sqlite` + WAL + 手写 SQL                 | 四张表、单进程；ORM 只增加层数                                                                           |
| ffmpeg      | 外置 BYO                                      | 规避 GPL/专利分发链条；复用用户已有硬件构建                                                              |
| 内核 AI     | 零 LLM 代码                                   | 模型判断在外部 agent；事实与执行在内核                                                                   |
| 确认闸门    | 只有 UI 会话能确认/拒绝                       | 人机同源，但“交付必须人确认”；Bearer 不能代替人                                                          |
| HDR         | 默认自动 tonemap，`none` 需显式               | 手机 HDR 源是主力场景；拒绝等于挡住主用例                                                                |
| 直通复制    | `video.mode: copy`，新建页默认直通            | 载入文件不应默认压缩；换封装/裁剪零画质损失；用户显式切到 CRF/码率/体积才压缩                            |
| 指标        | 默认体积/码率 + 缩略图；`--metrics` 才 SSIM   | reference 需再解码一遍源；默认常开会与编码争 CPU                                                         |
| 重试        | 不自动重试；重启置 `interrupted`              | 重启不是任务故障；显式重建比隐式重跑更可解释                                                             |
| 临时产物    | 24h + 手动清理 + pin 被草稿引用的产物         | 规则越少越不容易误删；pin 保证从 trial 派生 render 时文件还在                                            |
| 输出事实    | 产物写入 `media` 并挂到任务                   | verify 与审计需要；能发现两个任务写同一输出                                                              |
| 崩溃恢复    | 落库子进程 pid，启动时收割孤儿                | 父进程被强杀时 ffmpeg 可能存活；不收割会与后续任务双写同一输出                                           |
| 资源上限    | 临时空间与单任务墙钟（值见 spec §2）          | 防止一个 4K 长片拖垮整机                                                                                 |
| 日志        | 每任务合并日志，前 4 MiB + 后 128 KiB         | 完整 stderr 不灌进 AI 上下文；磁盘可控                                                                   |
| 队列        | trial 与 render 两条独立队列                  | render 不被两个长 trial 长时间占满                                                                       |
| 能力探测    | 单帧试编 + TTL 缓存                           | `-encoders` 列表不等于可用；驱动/硬件差异只能实测                                                        |
| 端口        | 隐式回退，显式冲突报错                        | 双击即用优先；自动化需要确定性                                                                           |
| 内核命名    | `apps/core`（包 `@ffbeacon/core`）            | 无界面也完整、AI JSON CLI 是一等公民；web 只是嵌入资产                                                   |
| 无 web      | 资产缺失降级运行，不硬失败                    | 内核独立性是产品身份；构建缺失只影响浏览器界面                                                           |
| 窗口        | 浏览器 app 模式窗口，不做 WebView/Electron 壳 | 零新依赖获得"独立窗口"桌面感；壳的维护成本不成比例                                                       |
| ffmpeg 获取 | 界面一键下载到数据目录（BYO 保留）            | 学习 Ghost-Downloader：固定源 + sha256 + 原子落盘 + doctor 卡片三态；点一下可用不改变"外置 ffmpeg"的定位 |
| 文档        | 5 个文件、单一权威源                          | 旧文档多源重复已导致矛盾；历史交给 git                                                                   |

## 7. 界面

界面服务于一条主循环：**AI 调参 → 用户确认与反馈 → 控制台检查**。不按功能清单堆页面。

| 场景      | 承担的事                                                                             |
| --------- | ------------------------------------------------------------------------------------ |
| 队列      | 观察进度、阶段、速度、日志尾部、错误；取消；批量清理                                 |
| 历史      | 已结束任务按时间浏览、筛选、回到详情；History API 路由，不用 hash                    |
| 新建      | 选源（服务端浏览或粘贴路径）、参数编辑、预设、候选、试编码；右栏给源事实与提示       |
| 审查      | 草稿详情顶部是交付确认区：源、输出、覆盖、参数哈希、argv、来源 trial；拒绝必须写原因 |
| 比较      | 同组 trial 的体积、码率、可选 SSIM，点行切换；从 trial 直接建交付                    |
| 设置/预设 | ffmpeg 路径、并发、默认输出目录、临时空间上限；预设增删改                            |

行为约束：

- 文件选择必须走服务端只读浏览或路径输入；拖入只作为提示，不作为路径来源。选择器顶部给桌面/文档/视频/下载/图片快捷入口。
- 文件夹探测默认全选，可逐条取消或全不选；只有勾选的文件进入预览、入队与“本次任务”汇总。
- mp4/webm 用 `<video>` 预览；mkv 至少给缩略图与“打开文件/目录”。
- 首屏只读公开 `info`；401 时自动刷新一次会话。
- 大量源文件用密集表格：表头吸顶、行高紧凑、探测状态就地显示。
- 浅色为默认，深色是持久化可选项；暖中性色，不用高饱和强调色。
- 文案用直接动作词（“试编码”“交付”“取消”），不用系统术语。
- 界面没有第二套状态机，也没有 AI 专属页面。
- 参数摘要短语由服务端生成单一来源（`TaskSummary.params_label`），队列行、详情页、对照页共用，AI 与人看到同一短语。
- 视频处理先分“直通复制 / 重新编码”；重编码下再选码控方式（CRF / 目标码率 / 目标体积）。画质指标开关在参数主区；音频提供编码/码率/声道/采样率/音轨；高级参数只收低频字段（帧率、Profile、裁剪、字幕）。
- guide 与 doctor 的入口放在“看不懂 / 查不了”的现场：参数编辑器旁（guide）、设置 FFmpeg 组与 probe 失败提示（doctor）；不做独立帮助中心。
- suggest 候选理由在界面按 `reason_code` 映射为中文，英文原文保留在 title 供 AI 对照；未知 code 回退显示原文。
- 自动三档创建失败时保留弹窗与三档内容，错误内联展示，不把上下文丢回侧栏。
- 破坏性操作（清理）的文案必须与实际保留范围一致（pin、草稿引用、运行中）；清理前先展示当前临时占用与上限。

### 7.1 视觉升级原则（下一轮，场景驱动）

不为“变化”而改版；每个改动都要回答一个具体场景问题：

1. **队列首屏回答四件事**：现在在跑什么、接下来排什么、哪里出了问题、临时空间还剩多少。概览与行内信息不重复；批量选择只在选中时出现。
2. **新建页有步骤感**：选源 → 参数 → 确认三段清楚分开；默认直通 + 常用预设，高级项默认折叠，错误就地显示并聚焦。
3. **层级靠排版而非装饰**：暖低饱和中性色；等宽只用于路径、命令、数字；字重与间距决定层级，不用彩色块堆砌。
4. **文案是动作与事实**：按钮动词开头，结果给事实与下一步；估算统一标“约”，未知就写未知。
5. **响应式三档**：390 单列可完成主流程、768 双栏、1440 工作区 + 右侧摘要；任何一档都不出现横向滚动。
6. **动效只表达状态**：进度、行插入、错误出现可用过渡；尊重 `prefers-reduced-motion`，不做装饰性循环动画。
7. **空状态是入口**：空队列/空结果给一个可执行动作（新建、载入示例、打开目录），不留空白页。

## 8. 产品验收

1. 干净机器：放入 `bin/ffmpeg.exe`，双击 exe，浏览器打开，`doctor` 显示路径与版本。
2. 文件选择器或路径输入选源，事实字段可见；大目录探测保持可交互。
3. AI 只靠 `info` + `schema` 能完成 probe → suggest → trial → render，无需读文档。
4. HDR 手机视频默认得到正常 SDR 画面；tonemap 滤镜缺失时有明确错误与 hint。
5. `target_size_mb` 产物体积在目标范围内（两遍码控，容差见 spec）。
6. 界面能看 trial 缩略图与预览，选一个 trial 建交付草稿，确认后出片。
7. 取消后 2 秒内状态一致，无僵尸进程与半成品。
8. 拒绝草稿并写原因，AI 下一次查询能读到。
9. 失败返回 code + hint，完整日志不整包灌入上下文。
10. 源文件永不被写；已存在的输出在未确认覆盖时不被替换。
11. 二次启动只打开窗口（app 模式优先）；默认端口被占用时自动改用随机端口；显式端口冲突有明确错误。
12. 所有 trial/render 都能看到来源 `media_id`；跨分辨率不产出 SSIM 结论。
13. Windows 上取消任务后，进程列表无 ffmpeg 子进程。
14. 手工改坏 `config.json` 后重启，服务仍以默认值启动，`info.config.warnings` 可读。
15. 浏览器会话 cookie 可用；跨源页面调用被 403；Bearer 调 confirm 被拒绝。
16. `render --from-trial` 保留原 group，按当前契约重算哈希，并记录 `derived_params_hash`。
17. HDR / VFR / rotation / 奇数尺寸都有可见 warning 或明确错误，不静默产出坏画面。
18. mp4/webm trial 可直接播放；mkv 至少能看缩略图并打开文件/目录。
19. `status --since` 增量不漏行；同一草稿确认两次返回 `state_conflict`。
20. `--preset` 与展开后的 `--params` 生成相同 `params_hash`；`--params-file` 与内联 JSON 也一致。
21. `raw --from-task --dry-run` 的 argv 与 `show.argv` 一致；`raw` 非零退出仍返回 `ok:true` 与 `exit_code`。
22. 产物事实落库；`verify` 优先使用已记录事实，缺失时才重新探测。
23. 强杀服务后重启：孤儿 ffmpeg 被收割，任务置 `failed(interrupted)`，同一输出不会被两个进程写。
24. 文档只有 5 个文件，任何字段/状态/端点只有一个定义处。

## 9. 非目标

- 多用户、账号、远程部署、集群。
- 任意 filtergraph、多输入、插件系统。
- 自动确认、AI 直接交付、预算三件套。
- 全量媒体库管理、watchfolder、编码器历史账本。
- 不做 WebView/Electron 桌面壳；窗口由浏览器 app 模式承载，控制台窗口保留。
- 不做 ffmpeg 后台自动更新与自建 ffmpeg 构建管线；一键获取只装官方发布构建。
