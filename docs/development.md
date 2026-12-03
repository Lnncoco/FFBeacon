# FFBeacon 开发指南

> 这份文档回答“**改代码时放在哪、按什么顺序改、怎么验证、什么时候说明现有架构不够用了**”。
> 它不是行为权威：字段与行为以 [spec.md](spec.md) 为准，为什么这样设计见 [design.md](design.md)。两者冲突时先改真相文档，再改本指南。

## 1. 先建立心智模型

一条任务的全部数据流（不要凭直觉跨层）：

```text
目录/文件 ─ scan/probe(选定文件) ─> media.facts ─┐
                                              ├─ params 草稿 ─ 预设/JSON/扁平覆盖 ─ expandParams（唯一校验源）
用户/AI 参数 ─────────────────────────────────┘        │
                                                       ├─ packages/ffmpeg（全部 ffmpeg/ffprobe 命令编译）
                                                       └─ service/trial(+slice)|render(+batch_id) ─> StateStore（内存索引 + 原子 JSON）
config.json + presets.json（外部明文配置与预设）
StateStore ─ SSE / REST / CLI / MCP ─> 网页队列（单条/批方案审阅）、详情、对照
```

固定事实：

- **网页、CLI、MCP 走同一 REST 与服务**；MCP 只是 Streamable HTTP 入口，必须返回统一信封，禁止第二套业务逻辑或自定义结果形状。
- **参数语义只在 `expandParams` 判定**；UI 只负责“文本→值”的解析错误与中文化；`trial.slice` 仅作为试编采样元数据，**不进入 `params_hash`，也不遗传给 `render --from-trial`**。
- **单实体批处理**：单源比较用 `group_id`，文件夹批次交付用 `batch_id`，共用同一任务实体，不建第二套状态机。
- **argv 只在 `packages/ffmpeg` 生成**：包括主转码、度量对照、缩略图、能力单帧试编、关键帧/码率探测在内的全部 FFmpeg/FFprobe 命令构造均收口在 `packages/ffmpeg`，`service/` 与 `runner.ts` 不得手写拼装 flag。
- **薄映射 + 原生直通**：`packages/ffmpeg` 是编码器能力目录与映射的唯一真源；常用 80% 需求走便捷快捷参数，精细调优经受控 `native_flags` 原生透传，禁止为了新增单个编码器开关跨 4 层重写枚举字典。
- **全景可调试传递**：编译期返回 `compile_trace`；各执行阶段失败必须携带 `DiagnosticBundle`（`stage`、`exit_code`、`command`、去噪 `stderr_excerpt`、`log_path`），严禁在适配器、service 或 fetch 包装层吞掉底层错误细节。
- **持久化隔离**：仅由 `store/`（M10 过渡期为 `repo/` + `db.ts`）读写状态，热进度驻内存并节流落盘；`service/` 放业务判断与 `TaskSummary/TaskDetail` 组装；`routes/` 只做入参→service→序列化。
- **依赖克制与可编译性**：`apps/core` 须可 `bun build --compile` 为单二进制，新增成熟库只允许零原生 C++ 插件的纯 JS/TS 包（如 `p-limit`/`p-queue` 管控并发，Zod 4 原生 `z.toJSONSchema()` 自省），严禁引入 `fluent-ffmpeg` 或 `better-sqlite3`。
- **视图状态与事实分离**：探测结果只存事实；勾选、筛选放独立 hook（`hooks/useSourceSelection`）；组件与页面只接收数据或委托给 `hooks/use*`，不直接调用 `api.ts`。

## 2. 放置决策树

| 要加的东西    | 按这个顺序改                                                                                                                                                                            | 不能做                                                                    |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| 参数/字段     | [spec.md](spec.md) §4 → `contract/params.ts`（input/expanded/默认值/校验）→ `schema.ts`（Zod JSON Schema 自动同步）→ 编译器 → 草稿模型 → UI → `params_label` → 测试 →（必要时）递增版本 | 只在 UI 做校验；手写第二份 JSON Schema；忘记旧行解释                      |
| REST 端点     | spec §5.3 → contract schema → `routes/` 薄层 → `service/` → `app.ts` 按 `(method, path)` 绑定鉴权 → 测试                                                                                | 业务 `if` 或 `db`/`repo` 写进 route；依赖跨方法路由顺序                   |
| 持久化实体    | M10：`repo/`；M11+：`store/`（内存索引 + `writeJsonAtomic` 分片存储）→ `STATE_SCHEMA_VERSION` / `meta.json` → 旧版读取兼容（含 SQLite 一次性自动导出）→ 测试                            | 在 `route`/`service` 散落裸 SQL 或直接写磁盘 JSON；热进度同步频繁全量写盘 |
| CLI 命令/输出 | `contract/command.ts` `COMMAND_SPECS` → `cli/actions.ts`（`new Argument` 注意传参顺序）→ `cli/print.ts`（只写 stdout）→ `cli/format.ts` → CLI 测试                                      | 在 `actions` 里拼文本或反向导入 `server/`；跳过 `--json` 信封             |
| MCP 工具      | `contract/mcp.ts` 注册表 → `mcp/server.ts` 分派（设超时、统一信封、及时 close）→ 防漂移测试 → 审计                                                                                      | 暴露 confirm/reject/pin/设置/安装/本地打开；自创响应形状                  |
| 网页面板      | 数据 hook（`hooks/use*`）→ 页面容器（`pages/`）传数据 → 纯展示组件（`components/`，复用 `lib/taskPhase.ts` 与 `lib/format.ts`）                                                         | 展示组件直接调 `api.ts`；把视图状态塞进 media/task 事实                   |
| ffmpeg 机制   | [ffmpeg.md](ffmpeg.md) → 编译器/能力层 → 编译器测试 → 若输出语义变化递增 `COMPILER_VERSION`                                                                                             | 在 app 层拼滤镜/参数；非方形 SAR 使用 `-2`                                |
| 错误码        | spec §7 → `contract/error.ts` → `infra/errors.ts` 状态映射 → `fieldIssues.ts` 中文映射 → 测试                                                                                           | 用 `server_unreachable` 掩盖 `TimeoutError`                               |

## 3. 不可越过的边界（防架构偏移）

- **单一校验源**：参数规则只存在于 `expandParams`；UI 的 `validateDraft` 只做字符串解析检查；`schema` 与 MCP 从同一批 Zod schema 经 `z.toJSONSchema()` 自动派生。
- **单一短语与状态源**：`TaskSummary.params_label` 由服务端读时派生；Web 端任务状态徽标与格式化函数只在 `lib/taskPhase.ts` 和 `lib/format.ts` 出现一次。
- **人机闸门**：confirm / reject（单条与批量）、pin、预设写入、设置写入、ffmpeg 安装、本地打开文件/目录仅浏览器会话；`raw` 仅 Bearer。MCP/CLI 不得绕过。
- **提交先于破坏**：`runner` 必须等 `finishTaskDone` CAS 成功后才提交最终输出路径，且在 `finally` 清理 passlog 与半成品。
- **兼容要带证据**：只为“真实存在的旧数据”保留兼容分支（指纹升级、编译 meta 双形状、预设刷新、`params_label` 容错）；没有旧数据的一律删除，不留“万一以后”。
- **不建第二套**：不加第二状态机、第二 store、第二套任务表、第二份参数模型；UI 不复制服务端规则。
- **稳定顺序**：队列按创建序展示，完成行不跳位；对照按创建时间；筛选只收窄不重排。
- **文案诚实**：未知就写未知；外推估算标“约”；MKV 预览降级缩略图+打开文件/目录，不误报“产物已清理”。

## 4. 常见场景手册

**新增一个参数（例：音频响度归一化）**

1. 先在 spec §4 定义语义、默认值、互斥/边界；
2. contract：input（可选）→ expanded（必有）→ 默认 → `expandParams` 校验（`schema` 自动经 Zod 导出）；
3. 编译器映射成 ffmpeg flags；若该滤镜需能力探测，加 `capabilities` 与 `filter_missing` 错误；
4. 草稿模型：文本/选择状态 → `draftToInput` / `draftFromInput` / `draftFromExpanded` 四处同步（不可遗漏字段）；
5. UI：低频项进“高级参数”，高频切片/指标留在主区，错误就地；
6. 测试：契约边界/互斥、编译器 argv 快照、UI 解析错误；
7. 递增 `PARAMS_CONTRACT`（形状/语义变化）与 `COMPILER_VERSION`（输出变化）。

**新增建议版本规则**：改 `SUGGEST_VERSION`，因为它参与 `trial --auto` 去重；`reason_code` 增改也必须递增。

**新增 MCP 工具**：先在注册表写 JSON Schema 与 `writes` 标记，再在 `mcp/server.ts` 分派到本机 REST；设超时、做 Zod 入参预校验、统一打包 `okEnvelope`/`errorEnvelope`；`trial/render/cancel` 类写操作设 `created_by: mcp:<client>` 并落审计；新增工具必须过防漂移测试。

**缓存与事实**：媒体缓存键是 `path+size+mtime`；指纹采样 4 MiB；旧指纹只重算哈希不重跑 ffprobe；`verify` 优先消费已写入的 `output_media_id`。

**失败处理**：错误必须是 `{code, message, hint, details}`；`details.fields` 用 `{field, reason, limit?}`；UI 用 `fieldIssues` 映射中文，CLI 非 JSON 模式下也要把 `warnings` 打给用户。

## 5. 验证阶梯（提交前最低要求）

| 改动                | 必须跑                                                                                                                 |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 契约/编译器/service | `bun run typecheck` + `bun run lint` + 相关 `bun test`（纯函数优先）                                                   |
| API/CLI/MCP         | 上述 + 对应集成/CLI 子进程测试（注意在非沙箱隔离环境下验证本机回环子进程测试）                                         |
| 网页                | 上述 + `bun run build:web`；UI 变化要在隔离实例里实际打开页面检查（临时 `LOCALAPPDATA` + `--port 7702` + `--no-open`） |
| 打包/分发           | `bun run build:exe`（含 commit 注入）+ `bun run smoke`（可选 `--dev` / `--no-ffmpeg` / `--sample <file>`）             |
| 仅文档              | `bun run lint`（biome 负责 md 格式）                                                                                   |

- **重构与功能分开提交**；重构要求测试不改语义、提交信息写清“行为不变”。
- 没有测试的字段不进 schema 输出；没有入口的能力不允许提前出现在界面。

## 6. 什么时候说明“现有架构不够用了”

先判断是**职责/数据流问题**还是**能力边界问题**。以下信号出现任意两个，先停下来写设计变更，不要硬塞：

1. 同一个事实出现两个定义处（两处校验、两份标签、两个状态机）；
2. 数据开始双向流动或需要跨层回写（UI 需要改 service 内部状态、route 需要懂编译）；
3. 同一类 bug 反复出现在同一耦合点；
4. 新需求要求**进程模型/访问模型**变化：多用户、远程访问、多进程、常驻守护、跨机存储；
5. 单进程锁 + 内存索引分片 JSON `StateStore` 的假设被打破（需多进程并发写、跨机共享或任务数量达到数万条级）；
6. 契约无法表达需求，只能靠旁路字段或字符串约定；
7. 策略只能靠穿透 UI/IO 的测试来验证。

不构成重构理由：文件大、想用新技术、个人风格、“以后可能需要”。

**升级流程**：

1. 在 [dev/decisions/](dev/decisions/) 新增或更新 ADR 说明“问题 → 选择 → 理由 → 代价 → 不变量”，在 [design.md](design.md) 同步决策表；行为变化先改 [spec.md](spec.md)；
2. 画出目标数据流与职责边界（新模块只拿显式输入，不读全局）；
3. 切成可独立验证的迁移片（先加新路径，再切调用方，最后删旧路径；不做大爆炸式重写）；
4. 每片都保持测试绿；旧数据迁移一次性完成，然后删除兼容层；
5. 收尾覆写 [dev/status.md](dev/status.md)，核销 [dev/roadmap.md](dev/roadmap.md) / [dev/review.md](dev/review.md)，并在 `docs/dev/rounds/` 记录当轮评审与落地变更。

## 7. 代码里的“红旗”清单

- route 里出现业务 `if` 或直接导入 `store`/`db`/`repo`；route 间互相导入内部函数；`app.ts` 用 `app.use(path)` 跨 HTTP 方法混绑鉴权。
- `service/` 里出现任何 FFmpeg/FFprobe 参数字符串拼接（转码、度量、缩略图、doctor、inspect）、散落裸 SQL 或绕过 `store/` 直接读写状态目录；`repo/`/`store/` 里做展示文案/Zod 推导。
- 跨层吞错：在 `runner`/`service`/`cli`/`mcp` 吞掉子进程 `stderr_excerpt`、`compile_trace` 或把 `TimeoutError`/校验错误降格成 `unknown`/`server_unreachable`。
- 直接将用户目录路径拼进 `Glob`/正则匹配（例如含 `[2024]` 的 UNC 共享路径会被当成字符集通配符导致扫空目录）；路径扫描须使用 `readdir` 字面量遍历，并按 `win32.resolve` 兼容 `\\server\share\...`。
- 引入依赖原生 C++ 编译插件的 npm 包（破坏 `bun build --compile` 单二进制打包）或引入 `fluent-ffmpeg`。
- 展示组件里直接调用 `api.ts` 或重复定义状态字典/格式化函数；hook 里存“事实”。
- UI 复制了契约的边界/互斥规则；`paramsDraft` 转换链漏字段；错误文案在三个地方各写一份。
- `actions.ts` 直接打印纯文本或绕过 `request.ts`；`mcp/server.ts` 返回自定义非信封结构或漏关 session。
- `runner` 在 `finishTaskDone` CAS 前移动或覆盖输出文件；`tmp` 清理未识别 `.partial` 前导点。
- 为“可能存在的旧数据”加兼容分支却拿不出样本；反之，删兼容前没确认旧采样。
- 用行数判断该不该拆文件（拆分判据见 [design.md](design.md) §5.7）。
