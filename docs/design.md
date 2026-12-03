# FFBeacon 设计

- 状态：目标设计（2026-12-03 架构审查修订）
- 契约细节见 [spec.md](spec.md)；开发路线见 [dev/roadmap.md](dev/roadmap.md)；FFmpeg 机制见 [ffmpeg.md](ffmpeg.md)

## 1. 产品

FFmpeg 能力很强，但“选编码器、定质量、判断兼容性、逐个调参验证”的成本挡住了普通用户，也迫使外部 AI 反复编写临时 probe/slice 脚本。FFBeacon 把这件事做成三步人机协同循环：

1. **目录探测与选定文件（AI / 人）**：以目录为单位扫描并聚类视频特征（含 `bpp` 与压缩价值评估），支持按目录整体推进或精准勾选目录内的特定文件作为最终转换目标；内置关键帧/码率/黑边/响度探测与 FFmpeg 认知辅助（`guide` / `explain`），减轻外部 AI 使用 FFmpeg 的难度。
2. **多点切片试编与验证（AI / 人）**：用 `suggest` 或“预设 + 扁平参数”叠加生成候选，优先跑多点短切片（如 `3x10s`）并测 SSIM（含 `min`/`mean`）、外推全片体积，同时可选输出源 vs 成品并排抽帧对照图（`hstack`）。
3. **审查与交付（人主导）**：AI 为选定文件批量生成 `render` 草稿（`batch_id` 串联），人在网页控制台一屏查看原片总览、方案摘要、切片与抽帧对比及输出冲突后，单条或一键批量点击确认，随时监控并发进度，完成后核验出片。

**差异点**：AI 与人类共用同一份任务与事实，不存在“AI 一套、界面一套”。AI 拥有自举、省 token、免脚本的 CLI/MCP 工具链；人拥有直观的审查、对比、试测与最终确认闸门。

**用户**：需要把整批视频文件夹压到合适体积/兼容格式的普通人；用外部 AI agent 辅助定方案的效率用户；需要可观测队列与可审计命令的半专业用户。

## 2. 范围

### 2.1 做

| 能力             | 具体内容                                                                                                                                                        |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 单文件与批量压缩 | 编码器 / 质量 / 码率 / 目标体积 / 分辨率 / 速度档 / 音频 / 封装 / 裁剪 / 直通复制 / 受控原生透传（`native_flags`）                                              |
| 目标选择与批处理 | 以目录为单位扫描聚类（含 `bpp` 压缩价值评估），同时支持精确勾选单个/多个文件；原生支持 Windows UNC/SMB NAS 共享路径（含中文/空格/`[...]` 方括号与跨网并发限流） |
| 快速切片测试     | 试编码专属 `slice`（单段及防偏差多点采样 `3x10s`）与全片体积/耗时外推；切片派生交付自动还原为全片                                                               |
| HDR 源           | 默认自动 tonemap 到 SDR；`none` 才保留原样并显式提示                                                                                                            |
| 源特征处理       | rotation、VFR、奇数尺寸、非方形像素、10-bit、多音轨、字幕                                                                                                       |
| 事实与辅助诊断   | `probe` 归一化事实；`inspect` 深度诊断（关键帧 GOP / 码率分布 / `cropdetect` 黑边 / `ebur128` 响度）；`doctor` 本机能力                                         |
| 知识与排错链路   | 内置独立 FFmpeg 领域知识库 `knowledge`（免外部搜索）、编译轨迹 `compile_trace`、`explain`、全阶段结构化诊断包 & 抽帧                                            |
| 候选与预估       | `suggest` 返回 2–3 档参数与体积/时长预估；`trial --auto` 直接创建（支持目标体积与切片）                                                                         |
| 目标体积         | `target_size_mb` 两遍码控，命中体积上限                                                                                                                         |
| 批量试编码       | 同组 trial、原片基准 + 体积/码率/可选 SSIM 对比、缩略图与播放器预览（MKV 优雅回退）                                                                             |
| 交付             | 单条或批量从 trial/参数派生 render 草稿 → 人看对照与画面 → 确认/驳回 → 执行 → verify                                                                            |
| 界面             | 队列（含批量草稿审阅）、历史、审查、新建（含快速切片试编）、比较、设置、预设、文件选择、预览                                                                    |
| 机器接口         | JSON CLI（含自举 `schema`、扁平参数与 stdin）、REST、SSE、MCP Streamable HTTP                                                                                   |
| 诊断             | 原始 argv 与 stderr 保留；`raw`（含有限内联 stdout）复现；失败带 code/hint                                                                                      |
| 运行形态         | 单 `ffbeacon.exe`，自带前端资源；ffmpeg 外置（支持一键获取）                                                                                                    |

### 2.2 不做

- 专业转码农场、多用户、集群调度。
- 任意 filtergraph、多输入拼接（除试编内部多段采样拼接）、自由命令行输入（`raw` 仅诊断）。
- 浏览器大文件上传；拖入不作为路径来源。
- MediaInfo 依赖；插件系统；watchfolder；自动确认。
- 内核内 LLM 调用、对话界面、提示词存储。
- 桌面壳；窗口用浏览器 app 模式承载（不做 Tauri / Electron / WebView 封装）。

### 2.3 运行依赖

运行只需要 `ffmpeg` 与 `ffprobe`（同一构建）。缺失时服务照常启动，任务入口禁用：界面提供“获取 ffmpeg”一键安装到数据目录（spec §5.8），或按指引自行放置；不后台自动更新、不自建构建。V1 不依赖 MediaInfo、Python、Node 或系统浏览器以外的组件。

## 3. 运行形态

| 项     | 决定                                                                                           |
| ------ | ---------------------------------------------------------------------------------------------- |
| 发布物 | 单个 `ffbeacon.exe`，自带 Bun 运行时与前端资源（约 112 MB），编译期注入 commit 标识            |
| 启动   | 无参数 = 起服务 + 打开浏览器 app 模式窗口；已有实例只打开窗口；`--no-open` 给自动化            |
| 窗口   | 优先 Edge/Chrome `--app=<url>` 独立窗口（无地址栏，贴近桌面应用）；失败回退默认浏览器          |
| 无 web | 资产缺失时服务照常启动（API/CLI/SSE 可用）；`/` 返回内置占位页并记警告，不自动开浏览器         |
| 单实例 | 数据目录独占锁；`server.json` 记录端口、pid、boot_id、token；存活判断靠 `/api/info`            |
| 端口   | 默认 7701；隐式端口被占自动改用系统分配；显式 `--port` 冲突返回 `port_in_use`                  |
| 服务   | 仅监听 `127.0.0.1`                                                                             |
| 鉴权   | CLI 用 `server.json` 的 Bearer token；UI 由 HTML 响应下发 HttpOnly 会话 cookie；token 不进 URL |
| 数据   | 默认 `%LOCALAPPDATA%\FFBeacon`；`--portable` 时用可执行文件旁 `data/`                          |
| ffmpeg | 配置 → 数据目录 `ffmpeg/bin/` → `bin/` → `PATH`；`ffmpeg` 与 `ffprobe` 必须同构建              |
| 获取   | 缺 ffmpeg 时界面可一键下载安装到数据目录（sha256 校验、原子落盘，详见 §6 与 spec §5.8）        |

服务窗口是 V1 的真实形态：双击 exe 会出现控制台，必须提示“关闭窗口即停止服务”。界面用浏览器 app 模式窗口承载，不做 WebView/Electron 壳。

## 4. 架构

```text
Web UI ──┐                                              ┌─> config.json + presets.json（外部配置）
CLI    ──┼─> Hono on Bun.serve ──> service（唯一业务判断）┼─> StateStore（单进程内存索引 + 分片原子 JSON，零 SQL）
MCP    ──┘                                              └─> Runner（唯一 ffmpeg 执行方）
```

- 三个适配器（Web / CLI / MCP）只做参数解析、传输鉴权与响应序列化，**禁止在适配器或 route 中复制业务判断**。
- `TaskSummary` 用于列表、SSE；`TaskDetail` 用于 `show`。两者统一由 `service` 组装产出，`store/`（M10 过渡阶段为 `repo/`）只负责实体读写与原子落盘。
- 每次状态变更在单进程串行写队列内分配全局单调 `seq`；UI 按 `seq` 收敛，CLI 用 `status --since` 增量轮询，SSE 事件 id 同用 `seq`。
- **热运行态与持久态分离**：运行中高频进度心跳（`progress`/`speed`/`eta_seconds`）驻留内存并通过 SSE 实时广播，采用节流快照（默认 3s 或阶段切换时写盘）；状态跃迁、确认、失败与 `child_pid` 登记则同步入串行写队列原子落盘，彻底避免无效磁盘写入。
- 批处理与单源对照分离：`group_id` 关联同一源文件同一轮比较的 trial 与派生 render；`batch_id` 关联同一次文件夹批量任务的多个 render 草稿，复用同一套 `tasks` 实体模型，**不建第二类任务文件或第二套状态机**。
- 试编切片与交付参数分离：`slice` 仅作为试编采样元数据存放在 trial 上并参与试编去重，**不进 `params_hash`**；`render --from-trial` 继承编码参数但剥离采样切片，保证“切片试看满意 → 确认交付全片”。
- 终态迁移用 CAS，避免 cancel 与 done 互相覆盖；文件提交（`commitOutput`）必须在 `finishTaskDone` CAS 成功之后或与临时文件隔离，取消时严禁残留目标文件。
- 内核不含任何 LLM 代码、对话界面或提示词；AI 自举完全通过 `schema` 导出的 Zod JSON Schema 与 `--brief` 契约完成。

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
        actions.ts             # 每条命令：解析入参、调 client/request、决定退出码（只依赖 infra/）
        print.ts               # 纯文本渲染（只写 stdout，只接收 contract 数据）
        format.ts              # 无 IO 格式化（时长/体积/码率/进度/uptime）
        commander.ts           # 从 CommandSpec 生成 commander 程序
        client.ts              # 服务发现：候选目录、server.json、探活
        request.ts             # 单次带鉴权的 JSON 调用（区分超时与不可达）
        wait.ts                # wait 批量轮询循环
      mcp/
        server.ts              # Streamable HTTP、工具注册、会话生命周期清理与审计
      infra/                   # 跨模块无业务底层基础设施（CLI / MCP / Server 共用）
        paths.ts               # 数据目录、可执行文件目录、各子路径
        errors.ts              # AppError 与错误码映射
        build.ts               # version/commit/boot_id 构建标识（支持编译期注入）
        config.ts              # config.json 读写与容错
        lock.ts                # 单实例锁与接管
        listen.ts              # 端口策略
        server-json.ts         # server.json 读写
        fs-json.ts             # 原子写 JSON
        file-size.ts           # 文件大小读取（含正数要求）
        hash.ts                # 源文件采样指纹
        ffmpeg-path.ts         # ffmpeg/ffprobe 路径解析与版本
        ffprobe-run.ts         # 运行 ffprobe 并取 JSON
        process.ts             # 子进程执行、stderr 尾部、异步进程树终止
      server/
        app.ts                 # Hono 装配、按 (method, path) 精准鉴权、统一错误出口
        serve.ts               # 进程生命周期：配置→锁→端口→store加载与旧库迁移→runner→恢复→开窗口
        runner.ts              # 队列、spawn、进度、取消、清理钩子（组合根）
        sse.ts                 # 事件总线 + 重放
        auth.ts                # token、cookie、Origin/Host 校验
        reply.ts               # 响应信封、JSON body 读取、校验错误映射
        static.ts              # 嵌入 embed/ 的静态资源、guide 分片与 SPA 回退
        routes/                # 端点薄层：解析入参 → 调一个 service → 写信封
        service/               # 业务判断唯一所在地（含 info/pin/presets/scan/batch 等）
        store/                 # 纯 JSON 状态存取（内存 Map 索引 + 单任务原子 JSON + 媒体缓存，替代旧 db.ts/repo）
    embed/                     # 构建生成的前端资源，不入库
  web/                         # React + Vite；只依赖 contract
    src/
      main.tsx                 # 挂载
      App.tsx                  # 路由壳、共享状态与 SSE
      pages/                   # 路由级整页视图（new-page / compare-page / guide-page）
      components/              # 可复用业务组件与弹窗（只接收 props 与回调，不直接 fetch）
        ui/                    # shadcn 原子组件
        layout.tsx             # 自研布局原语（Panel/Pill/Dot/EmptyState）
      hooks/                   # 全部 React 状态、取数、提交与 SSE hooks（use*）
      lib/                     # 纯 TS 领域逻辑、api 客户端、格式化与校验（零 React hook、零 JSX）
packages/
  contract/                    # 纯 Zod/类型：参数、task、API、事件、错误、命令、配置、schema 导出
  ffmpeg/                      # 纯函数：capabilities、compiler、probe、progress
docs/                          # 外层稳定文档（usage/design/spec/ffmpeg/development）+ dev/ 双 AI 协同区
```

### 5.2 目录职责

| 目录                        | 职责                                            | 禁止                                                                                |
| --------------------------- | ----------------------------------------------- | ----------------------------------------------------------------------------------- |
| `cli/`                      | 解析参数、调用服务、格式化输出                  | 业务判断、直接读写状态文件、直接 spawn ffmpeg、反向依赖 `server/`（除启动 `serve`） |
| `mcp/`                      | Streamable HTTP 协议适配、会话管理、审计        | 自定义响应体、业务判断、绕过 REST                                                   |
| `infra/`                    | 单一底层系统/IO 基础设施能力                    | 业务逻辑、互相耦合、依赖 `server/service`                                           |
| `server/routes/`            | 一个端点：解析入参、调一个 service、写信封      | 直接读写 `store`/`db`/`repo`、ffmpeg、跨 route 复用逻辑                             |
| `server/service/`           | 业务判断、并发协调边界、TaskSummary/Detail 组装 | HTTP 类型、直接返回 Hono Response                                                   |
| `server/store/`             | 内存索引维护、单写队列、原子文件持久化与缓存    | 业务规则、展示标签派生、Zod 校验、ffmpeg、HTTP                                      |
| `packages/contract`         | 契约、参数展开校验与 JSON Schema 导出           | Node/Bun/React import                                                               |
| `packages/ffmpeg`           | 纯计算：能力映射、argv 编译、probe 解析、进度   | 文件系统、进程、时钟                                                                |
| `web/pages/`                | 路由级整页容器、组合 hooks 与展示区             | 直接调用 `api.ts`                                                                   |
| `web/hooks/`                | 全部 React 状态、异步请求与 SSE hooks（`use*`） | JSX 渲染                                                                            |
| `web/lib/`                  | 纯 TypeScript 领域计算、API 客户端、格式化      | React hook、JSX 组件                                                                |
| `web/components/`           | 场景展示组件与交互表单                          | 直接调用 `api.ts`、重复定义状态字典/格式化                                          |
| `web/components/ui/`        | shadcn 原语                                     | 业务逻辑                                                                            |
| `web/components/layout.tsx` | 跨页面布局原语                                  | 业务状态、请求                                                                      |

### 5.3 文件职责

**`server/routes/`（一域一文件）**

`info`、`tasks`（列表/详情/batch confirm/reject）、`trial`、`render`（含 batch）、`review`（单条 confirm/reject）、`cancel`、`pin`、`events`（SSE）、`probe`（单条与批量）、`doctor`、`presets`、`settings`、`fs`（含 `scan`）、`media`（源/产物/缩略图/本地打开）、`log`、`tmp`（占用与清理）、`raw`、`verify`、`ffmpeg-install`。

**`server/service/`（一域一文件）**

- 任务：`trial`、`render`、`tasks`（含摘要/详情组装）、`review`（单条与批量 confirm/reject）、`cancel`、`pin`、`recovery`、`task-events`、`params`。
- 媒体与探测：`probe`（含批量探测与目录聚类）、`inspect`（含关键帧与码率分布）、`fs`（目录浏览与 `scan`）、`metrics`、`thumbnail`、`media-file`、`output-facts`。
- 能力与配置：`info`、`doctor`、`settings`、`presets`、`ffmpeg-install`。
- 诊断与文件：`log`（读/尾部）、`log-sink`（写/截断）、`raw`、`tmp`、`verify`。

**`packages/contract/src/`（一域一文件）**

`params`、`tasks`、`trial`、`render`、`verify`、`wait`、`presets`、`settings`、`doctor`、`raw`、`media`、`inspect`、`suggest`、`command`、`mcp`、`config`、`info`、`schema`、`envelope`、`error`、`constants`、`ffmpeg-install`；`index.ts` 统一导出。

**`packages/ffmpeg/src/`**

`capabilities`（编码器目录、容器矩阵与能力映射、单帧探测命令编译）、`compiler`（主转码 Plan→argv）、`metrics`（SSIM/PSNR 参考对照命令编译）、`thumbnail`（缩略图命令编译）、`probe`（ffprobe→facts/keyframes/bitrate 解析与命令构造）、`progress`（key=value 解析）、`index`（导出）。

**`apps/web/src/`**

- `App.tsx`：页面壳、路由分发、全局 SSE 与任务/临时占用状态。
- `pages/*.tsx`：路由级整页容器（`new-page`、`compare-page`、`guide-page`），持有领域 hooks 并向展示组件传数据。
- `components/*.tsx`：可复用业务展示与表单交互组件；数据加载与异步提交统一委托给 `hooks/use*`。
- `components/ui/*`：shadcn 原子组件，不含业务。
- `components/layout.tsx`：跨页面的布局原语。
- `hooks/*`：全部 React hooks（`useMediaProbe`、`useRoute`、`useTaskStream`、`useTaskWatch`、`useTaskGroup`、`useTaskVerify`、`useTaskPin`、`useSourceSelection` 等）。
- `lib/*`：纯 TS 逻辑与单一来源格式化/状态映射（`api`、`format`、`taskPhase`、`paramsDraft`、`paramsSummary`、`mediaSummary`、`compare`、`taskOrder`、`taskPage`、`taskLog`、`fieldIssues`、`theme`、`recentSources`、`droppedPath`、`guide`、`cn`）。

### 5.4 依赖方向

```text
web ──────────> contract
core ─────────> contract + ffmpeg
ffmpeg ───────> （无运行时依赖；编译期引用或镜像结构类型，核心映射常量由 contract/ffmpeg 协同单源维护）
contract ─────> （仅 zod）
```

服务内部：

```text
cli/ ──────────────────────────> infra/（paths / errors / server-json / fs-json / build）
app.ts ─> routes/ ─> service/ ─> store/（单进程 StateStore；M10 过渡期经 repo/ -> db.ts）
  └────> mcp/ (Streamable HTTP；工具复用本机 REST，不自创响应形状)
                         └────> runner.ts / infra/（process / ffmpeg-path / ffprobe-run / fs-json）
```

### 5.5 新文件落位规则

- 新端点 = contract schema + `routes/x.ts` + `service/x.ts`（需要持久化再扩展 `store/x.ts`）+ 测试；不准直接写进 `app.ts`，按 `(method, path)` 精确绑定鉴权中间件。
- 新业务规则只进 `service/`；route 里出现 `if` 业务分支或直接导入 `store`/`db`/`repo` 即为越界；route 之间不得互相导入内部辅助函数（共享逻辑下沉 `service/`）。
- 新全部 ffmpeg / ffprobe 命令与参数拼装只进 `packages/ffmpeg`（含转码、度量、缩略图、单帧探测、关键帧探测）；禁止在 `server/service/` 或 `runner.ts` 里手写 ffmpeg flag 字符串。
- 新 UI 取数与异步操作统一放 `hooks/use*`；展示组件与页面容器不引入全局 store，不直接调 `api.ts`。探针结果只存事实，勾选/筛选/审阅草稿等作业级状态放独立 hook；批量汇总（`summarizeItems`）、时间/码率格式化（`lib/format.ts`）、任务状态徽标（`lib/taskPhase.ts`）全站只有一个实现。
- 新底层系统/IO 基础设施文件放 `core/src/infra/`，只做一件事；需要协调两块业务时应下沉为 `server/service/`。
- 测试放在各包的 `test/`，文件名与被测模块对应。

### 5.6 结构说明

| 项                               | 处理                                                             |
| -------------------------------- | ---------------------------------------------------------------- |
| `apps/core/embed/`               | 构建产物（复制自 `apps/web/dist`），不入库，构建脚本生成         |
| `packages/ffmpeg` 类型重复       | 保留无运行时依赖边界；共享映射表须有防漂移单测与 `contract` 对齐 |
| `service/log.ts` / `log-sink.ts` | 保留；读与写分工，职责见 §5.3                                    |
| `lib/theme.ts`                   | 保留在 `lib/`（被 shadcn `sonner.tsx` 直接引用，轻量主题读写）   |

除上表外没有命名例外：同名不同义的模块一律改名，不用“计划内例外”解释。

### 5.7 大文件的模块边界

文件大小不是拆分的理由；先定义职责边界和数据方向，再迁移代码。允许大而内聚的文件。

- **CLI**：`cli/actions.ts` 只负责参数解析、调用 `request.ts`/`service`、决定退出码，不直接输出纯文本、不从 `infra/paths` 重复造轮子；`cli/print.ts` 只做文本渲染（输入 contract 数据，只写 stdout）；`cli/format.ts` 是无 IO 的纯格式化；发现与传输留在 `client.ts` / `request.ts`。
- **runner**：`server/runner.ts` 是执行管线的组合根（队列泵、进程生命周期、日志、取消）；质量测量与校验属于 service（`metrics` / `verify`），runner 只调用；新逻辑先进 service，接口显式、可单测。
- **Web 页面**：页面容器持有路由与数据 hooks；展示区只接收数据与回调，不自行取数；数据 hook 按领域拆分（watch / group / review / verify / presets / settings / doctor / log），视图状态（勾选、筛选）不混入探测事实；共享格式化与汇总只在 `lib/` 出现一次。
- **拆分判据**：一个文件承担两个以上会独立变化的原因、存在隐式共享状态、数据双向流动、或测试必须穿透 UI/IO 时，才按职责边界拆分；否则保留并注明其单一职责。
- 具体放置、验证与“架构不够用”的升级流程见 [development.md](development.md)。

## 6. 关键决策与理由

| 决策                | 选择                                                                       | 理由                                                                                                                                                            |
| ------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 运行时              | Bun 单二进制                                                               | 无需用户安装 Node；内置 File/Glob/spawn/serve；112 MB 可接受；编译期注入 commit 标识                                                                            |
| 机器接口            | Agent-First JSON CLI + 同源 MCP                                            | 吸收 Vercel CLI 指南与 Poehnelt 模式：交互/授权/格式分离、四问生命周期（目标/变更/结果/下一步）、`--fields` 省上下文、`z.toJSONSchema()` 运行时自省             |
| 文件夹批处理与选择  | `batch_id` + 单 `tasks` 实体 + `--dir`/`--files` 精确选片                  | 保持“单实体两 kind 七状态”极简模型；支持整目录操作也支持精准勾选子集文件为最终目标；网页以批方案卡一键确认                                                      |
| FFmpeg 封装         | 全部命令拼装统一收口进 `packages/ffmpeg`                                   | 消除 `metrics` / `thumbnail` / `doctor` 在 `service/` 手写 flags 导致的重复与规则漏改；辅以 `contract ↔ ffmpeg` 防漂移测试                                      |
| 知识库与可调试性    | 通用 `knowledge` 与软件 `guide` 分离；`compile_trace` + `DiagnosticBundle` | AI 先经 `knowledge` API 读取多媒体与 FFmpeg 原生知识免反复搜索；失败/预演携带 `stage`、`argv`、`compile_trace` 与去噪 `stderr_excerpt`（4 KiB），定位无需猜日志 |
| 参数与映射层简化    | 薄映射快捷参数 + 受控原生透传 `native_flags`，能力字典单源收口             | 避免跨 4 层重写枚举与硬加白名单字段导致的漂移 Bug；支持常见快捷参数直达与精细 FFmpeg 原生参数直接透传，保留完整可调试性                                         |
| 切片试编与对照      | `trial.slice`（含多点采样）+ `min/mean` 指标 + `hstack` 抽帧               | 单段采样码率波动可达 64% 且均值易掩盖糊帧，多点切片配合 `min` 指标与并排放大图更可信；`from-trial` 剥离切片交付全片                                             |
| 打包构建            | `scripts/build-exe.ts` 统一封装前端嵌入与编译                              | 一次完成 `build:web` + 注入 Git commit + `bun build --compile`，避免发布版 `commit` 丢失                                                                        |
| AI 参数易用性       | 位置参数 + 扁平常用参数 + `--preset` 叠加 + stdin + `--dry-run`            | 兼顾人类直觉与 AI JSON 零转换损耗输入，消除 Windows 引号转义摩擦；所有变更命令支持 `--dry-run` 预演且非 TTY 绝不阻塞交互                                        |
| 探测与切片工具      | 内置 `scan` / 批量 `probe` / `inspect`（含黑边/响度）/ `raw` 内联          | 让 AI 不再为评估压缩价值（`bpp`）、查看 GOP/码率/响度、快速采样而自写临时脚本                                                                                   |
| 业务实现            | 三个适配器共用 service                                                     | 一致性靠“只有一个实现”，不靠两端对齐                                                                                                                            |
| 存储与配置（去SQL） | 外部明文 `config.json`/`presets.json` + 分片原子 JSON `StateStore`         | 场景全单实例锁且无复杂 JOIN；彻底抛弃 SQLite 与冗长 SQL 迁移，热进度驻内存+节流落盘，任务/媒体/预设全部人类与 AI 明文可读（M10→M11 自动无损迁出旧库）           |
| 依赖与成熟库        | Hono + Commander + Zod v4 + `p-limit`/`p-queue`（零原生插件）              | 复用成熟 Web/CLI/Schema/并发原语，全部纯 JS/TS 保证 `bun build --compile` 稳定；**禁用 `fluent-ffmpeg`（已归档且遮蔽参数）与 `better-sqlite3`**                 |
| ffmpeg              | 外置 BYO                                                                   | 规避 GPL/专利分发链条；复用用户已有硬件构建                                                                                                                     |
| 内核 AI             | 零 LLM 代码                                                                | 模型判断在外部 agent；事实与执行在内核                                                                                                                          |
| 确认闸门            | 只有 UI 会话能单条或批量确认/拒绝                                          | 人机同源，但“交付必须人确认”；Bearer 不能代替人；支持批量审阅提升文件夹场景可用性                                                                               |
| HDR                 | 默认自动 tonemap，`none` 需显式                                            | 手机 HDR 源是主力场景；度量链仅作用源侧 `[0:v]`，不对已转码 SDR 输出二次 tonemap                                                                                |
| 网页压缩入口        | 新建页明确分「智能压缩」与「无损直通」双分支                               | 避免“悄悄默认直通复制”让想压缩体积的普通用户产生困惑；CLI 仍要求显式指定参数或预设不猜测意图                                                                    |
| 短命令走服务        | `probe` / `doctor` / `scan` 统一经本地 HTTP 服务执行                       | 保证单实例内存状态索引与缓存一致性（避免多进程并发写 `media` 缓存文件）                                                                                         |
| UNC / SMB 共享路径  | 直接支持 `\\server\share\...` + 并发降级与本机中转写入                     | NAS 目录常见中文、空格、`[...]` 方括号与长路径，禁用 Glob 防止方括号误判；探测并发降至 2 避拥堵；先本机写 `.partial`/faststart 再提交远程并前置可写检查         |
| 指标                | 默认体积/码率 + 缩略图；`--metrics` 才 SSIM                                | reference 需再解码一遍源；默认常开会与编码争 CPU；跨分辨率明确置 null 不产出失真结论                                                                            |
| 重试                | 不自动重试；重启置 `interrupted`                                           | 重启不是任务故障；显式重建比隐式重跑更可解释                                                                                                                    |
| 临时产物            | 24h + 手动清理 + pin 被草稿引用的产物                                      | 规则越少越不容易误删；pin 保证从 trial 派生 render 时文件还在；清理严格跳过 `.partial` 与 passlog 残留                                                          |
| 输出事实            | 产物写入 `media` 并挂到任务                                                | `verify` 优先复用已入库事实；能发现多个草稿/任务写同一输出                                                                                                      |
| 崩溃恢复            | 落库子进程 pid（含度量阶段），启动时收割孤儿                               | 父进程被强杀时 ffmpeg 可能存活；不收割会与后续任务双写同一输出                                                                                                  |
| 资源上限            | 临时空间与单任务墙钟（值见 spec §2）                                       | 防止一个 4K 长片拖垮整机                                                                                                                                        |
| 日志                | 每任务合并日志，前 4 MiB + 后 128 KiB                                      | 完整 stderr 不灌进 AI 上下文；Pass 1 进度不灌入日志文件                                                                                                         |
| 队列                | trial 与 render 两条独立队列                                               | render 不被两个长 trial 长时间占满                                                                                                                              |
| 能力探测            | 单帧试编（≥256×144）+ 关键滤镜 + TTL 缓存                                  | 避免 64×64 触发硬件编码器最小分辨率限制；`ssim`/`psnr` 纳入滤镜校验                                                                                             |
| 端口                | 隐式回退，显式冲突报错                                                     | 双击即用优先；自动化需要确定性                                                                                                                                  |
| 内核命名            | `apps/core`（包 `@ffbeacon/core`）                                         | 无界面也完整、AI JSON CLI 是一等公民；web 只是嵌入资产                                                                                                          |
| 无 web              | 资产缺失降级运行，不硬失败                                                 | 内核独立性是产品身份；构建缺失只影响浏览器界面                                                                                                                  |
| 窗口                | 浏览器 app 模式窗口，不做 WebView/Electron 壳                              | 零新依赖获得“独立窗口”桌面感；壳的维护成本不成比例                                                                                                              |
| ffmpeg 获取         | 界面一键下载到数据目录（BYO 保留）                                         | 固定源 + sha256 + 探测超时 + 原子落盘 + doctor 卡片三态；点一下可用不改变“外置 ffmpeg”的定位                                                                    |
| 文档                | 外层稳定文档 + `docs/dev/` 协同区                                          | 旧文档多源重复已导致矛盾；历史交给 git                                                                                                                          |

## 7. 界面

界面采用 **精密媒体母带工作台（Precision Mastering Bay）** 风格：温润石纸中性底色（浅色 `oklch(0.973 0.004 80)`、深墨 `oklch(0.175 0.004 75)`）配合 IBM Plex Sans + 等宽数字排版（`tabular-nums`），以严苛的语义用色区分状态（琥珀橙 `--brand` 实时进行、紫罗兰 `--attention` 人类确认闸门、翠绿 `--success` 校验通过），服务一条主循环：**选源/AI 探测推荐 → 试编对照 → 人类审阅确认 → 控制台实时监控**。

| 场景       | 当前已实装界面能力                                                                                                                 | 待 M11–M13 后端就绪后演进能力                                                               |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| 顶栏与导航 | 品牌标志 + 工作区导航（控制台 / 新建与选源 / FFmpeg 指南）+ SSE 实时状态点 + 运行总进度微光条 + 设置/主题                          | 同现有骨架，保持单层扁平导航                                                                |
| 队列首屏   | `RunPanel` 真并发进度（主任务 + 并发副行 + 待确认提示）+ `TaskQueue`（含体积与 SSIM 并行展示）+ `LogPeek`                          | 支持按 `batch_id` 批方案卡片汇总与勾选 `draft` 一键「批量确认 / 批量驳回」                  |
| 新建与选源 | 文件夹批表显示 **`bpp` 压缩潜力评估** + **点击任意行就地预览单文件与视频**；`ParamsEditor` **双分支策略卡（智能压缩 / 无损直通）** | 参数主区加入「快速切片试编（`10s` / `3x10s`）」与外推全片体积展示；SPA 内跳转指南保留草稿   |
| 审查详情   | 原片媒体事实 + 结构化参数 + 编译 `argv` + 产物 `<video onError>` 缩略图诚实降级提示 + 校验 + 实时日志                              | 补齐本地「打开文件/打开目录」、来源 `trial` 与推荐理由聚合、确认/驳回后「下一条待确认」流转 |
| 对照页     | 顶部 **「原片基准」对比条** + 各 trial 相对原片体积变化率（`-xx%`）+ 码率/SSIM 并排对比 + `<video>` 降级                           | 集成 `/api/tasks/:id/frames` 同帧 `hstack` 并排画质对比与跨分辨率提示优化                   |
| 设置/预设  | ffmpeg 路径与一键获取、并发、默认输出目录、临时空间上限；预设增删改                                                                | 同步读写外部 `presets.json`                                                                 |

### 7.1 已落地的视觉与交互规范

- **文件与目录选源**：走服务端 `/api/fs` 只读浏览（`SourcePicker` 支持目录跳转与按钮自动换行）或路径输入；拖入仅识别本地路径文本并给明确提示。文件夹探测默认全选且支持逐文件勾选；`BatchMediaView` 表格展示 `bpp` 压缩建议，**点击文件名可展开单文件预览卡片**查看画面与真实码率/HDR/声道事实，不影响勾选集。
- **双分支参数编辑器**：`ParamsEditor` 顶部以视觉策略卡显式区分「**智能压缩 · 重新编码**」与「**无损直通 · 仅换封装或裁剪（`-c:v copy`）**」，避免新用户误停留在默认 `copy` 界面困惑；CRF 输入框显式描边并与滑杆范围联动。
- **视频舞台与播放降级**：所有 `.stage` 视频帧在浅/深双主题统一使用 `border: 1px solid var(--border)`；`<video onError>` 时（如 MKV 或 10-bit HEVC 浏览器不支持解码）**自动退回显示首帧缩略图与明确提示**（加完整输出路径），禁止误报“产物已清理”。
- **真并发与稳定队列**：`RunPanel` 真实统计所有 `running` 任务并在并发 > 1 时列出副行进度；有待确认草稿且当前槽位忙碌时展示紫罗兰「待确认快捷入口」。`TaskQueue` 按创建序排列不跳行，完成行同时显示体积与 `SSIM`，保持 `lib/taskPhase.ts` 与 `lib/format.ts` 单一定义。
- **无障碍与动态节制**：全面尊重 `prefers-reduced-motion: reduce`（减弱或停止呼吸与入场动画）；焦点外框统一 `var(--ring)`；移动端 16px 内边距留白与表格横向滚动容器隔离，不导致整页溢出；所有文案使用动词与中文事实（例如明确标注“HDR 源 · 默认自动转 SDR”）。

### 7.2 视觉与体验演进原则（M13 落地准则）

1. **队列首屏回答四件事**：现在在跑什么（真实并发数与多任务进度）、接下来排什么、哪里出了问题（含待确认批次 `batch_id` 入口）、临时空间还剩多少。概览与行内不重复。
2. **批量审阅与快速切片**：文件夹批量生成 `draft` 后，用户在队列可打开 `batch_id` 批方案弹窗，一屏看清总原片大小 → 预计出片大小、输出目录冲突与代表切片预览，支持一键全部确认或写原因批量驳回；新建页支持一键发起 `10s / 3x10s` 切片并看外推全片体积。
3. **层级与克制**：暖低饱和石纸中性色；等宽只用于路径、命令与 `tabular-nums` 数据；交互组件取数收口进 `hooks/use*`，不直接在 `components/` / `pages/` 裸调 `api.ts`。

## 8. 产品验收

1. 干净机器：放入 `bin/ffmpeg.exe` 或界面一键获取，双击 exe，独立窗口打开，`doctor` 显示路径与可用编码器/滤镜快照。
2. 文件夹与精确选片：AI 一条 `scan --probe` 命令完成目录探测、`bpp` 压缩价值评估与特征聚类，并可通过 `--files` 仅针对选定文件生成批量试编或交付；人在网页批表默认全选且支持逐文件勾选/跳过与单点预览。
3. AI 零文档自举与知识辅助：AI 只靠 `info` + `schema`（含完整参数 JSON Schema、约束矩阵、错误码/退出码）+ `guide`/`explain` 即可掌握 FFmpeg 参数边界、x264/x265 差异与采样规范，无需翻源码或外部教程。
4. AI 参数友好度：支持第一位置参数、常用扁平参数（`--codec`/`--crf`/`--res` 等）、`--preset` 与覆盖参数叠加、`--params-file -`（stdin）、`--dry-run` 预演，在 Windows PowerShell / Git Bash / CMD 下无引号折磨。
5. 快速切片试编与抽帧对照：支持单段与防波动多点切片（`3x10s`），同步记录 `ssim_min`/`ssim_mean`、外推全片体积及可选 `hstack` 并排抽帧图；满意后 `render --from-trial` 自动生成**全片**交付草稿。
6. 人类批量审阅与确认：AI 批量生成文件夹 `render` 草稿后，用户在网页可查看源事实、结构化参数、来源 trial 对比与输出路径，并支持单条连续审阅或一键批量确认/驳回。
7. HDR 手机视频默认得到正常 SDR 画面，且开启 `--metrics` 时仅对源参考做 tonemap、不二次扭曲输出；tonemap 滤镜缺失时有明确错误与 hint。
8. `target_size_mb` 产物体积在目标范围内（两遍码控，正确按所选音轨换算 kbps，按裁剪后时长计算，无 Pass 1 日志污染）。
9. 界面 `CompareDialog` 展示原片基准列、压缩比与可选 SSIM；mp4/webm 可直接播放，mkv 或不支持格式自动回退缩略图与“打开文件/目录”。
10. 取消后 2 秒内状态一致，无僵尸进程与半成品（`commitOutput` 不先于 CAS，度量阶段 pid 同样可收割）。
11. 拒绝草稿（单条或批量）并写原因，AI 下一次查询能读到；`status` 支持按状态和批次过滤。
12. 失败返回 code + hint，完整日志不整包灌入上下文；`raw` 返回有限内联 `stdout` 供 `ffprobe` 诊断。
13. 源文件永不被写；已存在的输出（含队列中已占用的待输出路径）在未确认覆盖时不被替换。
14. 二次启动只打开窗口（app 模式优先）；默认端口被占用时自动改用随机端口；显式端口冲突有明确错误。
15. 所有 trial/render 都能看到来源 `media_id`；跨分辨率不产出 SSIM 结论（`null`）。
16. 手工改坏 `config.json` 后重启，服务仍以默认值启动，`info.config.warnings` 可读。
17. 浏览器会话 cookie 可用；跨源页面调用被 403；Bearer 调单条/批量 confirm 与 reject 被拒绝（`human_only`）。
18. `render --from-trial` 保留原 group，按当前契约重算哈希，并记录 `derived_params_hash`。
19. HDR / VFR / rotation / 奇数尺寸（SAR 正确按 `trunc(ih/2)*2`）/ `nv12` 8-bit 识别均准确无误，有可见 warning 或明确错误，不静默产出坏画面。
20. `status --since` 增量不漏行；同一草稿确认两次返回 `state_conflict`。
21. `--preset` 与展开后的 `--params` 生成相同 `params_hash`；`--params-file`（含 stdin）与内联 JSON 也一致。
22. `raw --from-task --dry-run` 的 argv 与 `show.argv` 一致；`raw` 非零退出仍返回 `ok:true` 与 `exit_code`。
23. 产物事实落库；`verify` 优先使用已记录事实，仅在文件特征变化或缺失时重新探测。
24. 强杀服务后重启：孤儿 ffmpeg（含度量进程）被收割，任务置 `failed(interrupted)`，清理不会误删 `.partial` 运行中产物。
25. MCP 工具面与 CLI 只读/草案能力对齐（含 `presets`/`inspect`/`guide`/`info`/`scan`），返回统一信封且及时清理过期会话。
26. 外层文档只有单一权威定义，过程与阶段规划隔离在 `docs/dev/`，任何字段/状态/端点只有一个定义处。

## 9. 非目标

- 多用户、账号、远程部署、集群。
- 任意 filtergraph、多输入自由混剪、插件系统。
- 自动确认、AI 直接交付、预算三件套。
- 全量媒体库管理、watchfolder、编码器历史账本。
- 不做 WebView/Electron 桌面壳；窗口由浏览器 app 模式承载，控制台窗口保留。
- 不做 ffmpeg 后台自动更新与自建 ffmpeg 构建管线；一键获取只装官方发布构建。
