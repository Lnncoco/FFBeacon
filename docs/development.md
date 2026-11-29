# FFBeacon 开发指南

> 这份文档回答“**改代码时放在哪、按什么顺序改、怎么验证、什么时候说明现有架构不够用了**”。
> 它不是行为权威：字段与行为以 [spec.md](spec.md) 为准，为什么这样设计见 [design.md](design.md)。两者冲突时先改真相文档，再改本指南。

## 1. 先建立心智模型

一条任务的全部数据流（不要凭直觉跨层）：

```text
源路径 ─ probe ─> media.facts ─┐
                               ├─ params 草稿 ─ draftToInput ─ expandParams（唯一校验源）
用户/AI 参数 ──────────────────┘        │
                                        ├─ packages/ffmpeg 编译器 ─> argv + compiled
                                        └─ service/trial|render ─> tasks 行（SQLite）
tasks ─ SSE / REST / CLI / MCP ─> 网页队列、详情、对照
```

固定事实：

- **网页、CLI、MCP 走同一 REST 与服务**；MCP 只是 Streamable HTTP 入口，没有第二套业务逻辑。
- **参数语义只在 `expandParams` 判定**；UI 只负责“文本→值”的解析错误与中文化。
- **argv 只在 `packages/ffmpeg` 生成**；service 与 route 不拼命令。
- **写库只在 `repo/`**；`service/` 放业务判断；`routes/` 只做入参→service→序列化。
- **视图状态与事实分离**：探测结果只存事实；勾选、筛选放独立 hook（如 `sourceSelection`）。

## 2. 放置决策树

| 要加的东西    | 按这个顺序改                                                                                                                                                                          | 不能做                                                |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| 参数/字段     | [spec.md](spec.md) §4 → `contract/params.ts`（input/expanded/默认值/校验）→ 编译器 → 草稿模型 → UI → `params_label`/摘要 → 测试 →（必要时）`PARAMS_CONTRACT`、`COMPILER_VERSION` 递增 | 只在 UI 做校验；只加展开字段不改输入；忘记旧行解释    |
| REST 端点     | spec §5.3 → contract schema → `routes/` 薄层 → `service/` → 测试                                                                                                                      | 业务 `if` 写进 route；绕过统一 envelope               |
| 数据库列/迁移 | `db.ts` `CREATE`/`ensureColumn` → `DB_SCHEMA_VERSION` → 读取层按 NULL 解释 → 测试                                                                                                     | 重建表、搬数据；静默改变旧行语义                      |
| CLI 命令/输出 | `contract/command.ts` `COMMAND_SPECS` → `cli/actions.ts` → `cli/print.ts`（渲染）→ `cli/format.ts`（格式化）→ CLI 测试                                                                | 在 actions 里拼表格文本；打印器里做请求               |
| MCP 工具      | `contract/mcp.ts` 注册表 → `mcp/server.ts` 分派 → 防漂移测试 → 审计                                                                                                                   | 暴露 confirm/reject/pin/设置/安装；工具里写第二套规则 |
| 网页面板      | 数据 hook（`lib/use*`）→ 容器传数据 → 纯展示组件                                                                                                                                      | 展示组件自己取数；把视图状态塞进 media/task 事实      |
| ffmpeg 机制   | [ffmpeg.md](ffmpeg.md) → 编译器/能力层 → 编译器测试 → 若输出语义变化递增 `COMPILER_VERSION`                                                                                           | 在 app 层拼滤镜/参数                                  |
| 错误码        | spec §7 → `contract/error.ts` → `server/errors.ts` 状态映射 → 测试                                                                                                                    | 用 `unknown` 掩盖可归因错误                           |

## 3. 不可越过的边界（防架构偏移）

- **单一校验源**：参数规则只存在于 `expandParams`；UI 的 `validateDraft` 只做字符串解析检查。新增规则加到契约，不在两处各写一遍。
- **单一短语源**：`TaskSummary.params_label` 由服务端读时派生；队列、详情、对照、MCP 共用。
- **人机闸门**：confirm / reject / pin / 预设写入 / 设置写入 / ffmpeg 安装仅浏览器会话；`raw` 仅 Bearer。MCP/CLI 不得绕过。
- **兼容要带证据**：只为“真实存在的旧数据”保留兼容分支（指纹升级、编译 meta 双形状、预设刷新、`params_label` 容错）；没有旧数据的一律删除，不留“万一以后”。
- **不建第二套**：不加第二状态机、第二 store、第二套任务表、第二份参数模型；UI 不复制服务端规则。
- **稳定顺序**：队列按创建序展示，完成行不跳位；对照按创建时间；筛选只收窄不过重排。
- **文案诚实**：未知就写未知；估算标“约”；能力缺失不露入口，或给出明确解释。

## 4. 常见场景手册

**新增一个参数（例：音频响度归一化）**

1. 先在 spec §4 定义语义、默认值、互斥/边界；
2. contract：input（可选）→ expanded（必有）→ 默认 → `expandParams` 校验；
3. 编译器映射成 ffmpeg flags；若该滤镜需能力探测，加 `capabilities` 与 `filter_missing` 错误；
4. 草稿模型：文本/选择状态 → `draftToInput`；来源标记、diff 字段、摘要；
5. UI：低频项进“高级参数”，错误就地；如涉及 AI 建议，确认弹窗展示 diff；
6. 测试：契约边界/互斥、编译器 argv 快照、UI 解析错误；
7. 递增 `PARAMS_CONTRACT`（形状/语义变化）与 `COMPILER_VERSION`（输出变化）。

**新增建议版本规则**：改 `SUGGEST_VERSION`，因为它参与 `trial --auto` 去重；`reason_code` 增改也必须递增。

**新增 MCP 工具**：先在注册表写 JSON Schema 与 `writes` 标记，再在 `mcp/server.ts` 分派到本机 REST；`trial/render/cancel` 类写操作要设 `created_by: mcp:<client>` 并落审计；新增工具必须过防漂移测试。

**缓存与事实**：媒体缓存键是 path+size+mtime；指纹采样 4 MiB；旧指纹只重算哈希不重跑 ffprobe。改缓存键或指纹算法要同时考虑去重域。

**失败处理**：错误必须是 `{code, message, hint, details}`；`details.fields` 用 `{field, reason, limit?}`；UI 用 `fieldIssues` 映射中文，不新增错误文案分叉。

## 5. 验证阶梯（提交前最低要求）

| 改动                | 必须跑                                                                                                                 |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 契约/编译器/service | `bun run typecheck` + 相关 `bun test`（纯函数优先）                                                                    |
| API/CLI/MCP         | 上述 + 对应集成/CLI 子进程测试                                                                                         |
| 网页                | 上述 + `bun run build:web`；UI 变化要在隔离实例里实际打开页面检查（临时 `LOCALAPPDATA` + `--port 7702` + `--no-open`） |
| 打包/分发           | `bun run build:exe` + `bun run smoke`（可选 `--dev` / `--no-ffmpeg` / `--sample <file>`）                              |
| 仅文档              | `bun run lint`（biome 负责 md 格式）                                                                                   |

- **重构与功能分开提交**；重构要求测试不改语义、提交信息写清“行为不变”。
- 没有测试的字段不进 schema 输出；没有入口的能力不允许提前出现在界面。

## 6. 什么时候说明“现有架构不够用了”

先判断是**职责/数据流问题**还是**能力边界问题**。以下信号出现任意两个，先停下来写设计变更，不要硬塞：

1. 同一个事实出现两个定义处（两处校验、两份标签、两个状态机）；
2. 数据开始双向流动或需要跨层回写（UI 需要改 service 内部状态、route 需要懂编译）；
3. 同一类 bug 反复出现在同一耦合点；
4. 新需求要求**进程模型/访问模型**变化：多用户、远程访问、多进程、常驻守护、跨机存储；
5. 单进程 SQLite + 文件锁的假设被打破（并发写入、任务量级、长时间后台作业）；
6. 契约无法表达需求，只能靠旁路字段或字符串约定；
7. 策略只能靠穿透 UI/IO 的测试来验证。

不构成重构理由：文件大、想用新技术、个人风格、“以后可能需要”。

**升级流程**：

1. 在 [design.md](design.md) 的决策表写“问题 → 选择 → 理由 → 代价”，必要时新增一节；行为变化先改 [spec.md](spec.md)；
2. 画出目标数据流与职责边界（新模块只拿显式输入，不读全局）；
3. 切成可独立验证的迁移片（先加新路径，再切调用方，最后删旧路径；不做大爆炸式重写）；
4. 每片都保持测试绿；旧数据迁移一次性完成，然后删除兼容层；
5. 收尾更新 `plan.md` §1 与 `STATE.md`，不在文档里留历史层。

## 7. 代码里的“红旗”清单

- route 里出现业务 `if`；service 里出现 argv/SQL；展示组件里发请求；hook 里存“事实”。
- UI 复制了契约的边界/互斥规则；错误文案在三个地方各写一份。
- 为“可能存在的旧数据”加兼容分支却拿不出样本；反之，删兼容前没确认旧采样。
- 新增全局状态、第二套领域对象、把 `params_label` 之类的展示短语挪回客户端。
- 用行数判断该不该拆文件（拆分判据见 [design.md](design.md) §5.7）。
