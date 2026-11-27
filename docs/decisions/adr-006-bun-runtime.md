# ADR-006：运行时采用 Bun，单二进制分发

- 状态：提议（修订 ADR-005 §3 的 sidecar 方案；前端选型由 ADR-010 修订）
- 日期：2026-11-19

## 1. 结论

1. 服务端运行时用 **Bun**，前端用 **Vite + Vue 3**，产物打包为单可执行文件。
2. **不引入 Python 运行时**。`ffmpeg-skill` 由"sidecar 调用"改为"有限移植"：只移植 probe / doctor / metrics / look 四个脚本的逻辑，`check.py` 只移植平台规格表（数据）与判据，按 MIT 署名。
3. 不引入 ORM、不引入原生模块、不引入框架层。

## 2. 为什么 Bun 适配这个产品

| 需求                              | Bun 能力                                             |
| --------------------------------- | ---------------------------------------------------- |
| "启动这个工具"要极简              | `bun build --compile` 出单文件；无需 Node 安装       |
| Plan/Job/Experiment/Ledger 持久化 | `bun:sqlite` 内置，WAL 模式                          |
| 安全执行 ffmpeg                   | `Bun.spawn` 数组参数，天然不经过 shell               |
| 网页 + MCP 同端口                 | `Bun.serve` 路由 + SSE                               |
| 契约单一来源                      | 一份 TS 类型同时产出 MCP schema、REST 文档、前端类型 |
| 测试                              | `bun test`                                           |

## 3. 技术栈清单

| 层     | 选型                                                     | 说明                                              |
| ------ | -------------------------------------------------------- | ------------------------------------------------- |
| 运行时 | Bun（锁 minor 版本）                                     | 单二进制分发                                      |
| HTTP   | `Bun.serve`                                              | `/` 控制台、`/mcp`、`/api`、`/events`（SSE）      |
| MCP    | `@modelcontextprotocol/sdk` 的 Streamable HTTP transport | 若在 Bun 上不稳，退化为手写 JSON-RPC（约 300 行） |
| 数据库 | `bun:sqlite`                                             | 单文件 db，位于配置目录                           |
| 子进程 | `Bun.spawn`                                              | argv 数组；stdout 读 `-progress`，stderr 读错误   |
| 前端   | React 19 + Vite + Tailwind + 官方 shadcn（ADR-010）      | 纯静态 SPA，产物由服务端托管；不使用壳专有 API    |
| 测试   | `bun test`                                               | 契约一致性、argv 编译、错误规则表                 |

## 4. 与 ffmpeg-skill 的关系（修订 ADR-005 §3）

| 原方案                                 | 现状                             | 处理     |
| -------------------------------------- | -------------------------------- | -------- |
| Sidecar：`python3 scripts/x.py --json` | 需 Python 运行时，与单二进制冲突 | 放弃     |
| 移植全部 42 个工具                     | 不必要                           | 放弃     |
| **有限移植**                           | 只取我们要的                     | **采用** |

移植范围与顺序：

| 顺序 | 移植对象                                                                                             | 来源                               | 估时  |
| ---- | ---------------------------------------------------------------------------------------------------- | ---------------------------------- | ----- |
| 1    | `probe`：ffprobe JSON → MediaFacts（VFR/HDR/旋转/多音轨）                                            | 语义照搬                           | 0.5 d |
| 2    | `doctor`：`-encoders/-filters/-hwaccels/-h encoder=x` → 能力快照，区分 available/missing/**unknown** | 语义照搬                           | 0.5 d |
| 3    | `metrics`：SSIM/PSNR/VMAF 滤镜 + 池化统计                                                            | 语义照搬                           | 0.5 d |
| 4    | `look`：`tile` 滤镜联系表 PNG                                                                        | 语义照搬                           | 0.5 d |
| 5    | `check`：平台规格表 + 判据（PASS/WARN/FAIL）                                                         | **只搬数据与规则**，不复刻 42 工具 | 1–2 d |
| 后置 | `export --max-mb` 两遍码控                                                                           | 逻辑简单，自己写                   | 0.5 d |

MIT 署名：README 与 `docs/third-party.md` 记录来源与借鉴范围。

## 5. Python 互操作边界（硬规则）

Bun 能 spawn Python，但不能 import 它。允许的形态只有一种：

| 允许                                                            | 禁止                           |
| --------------------------------------------------------------- | ------------------------------ |
| 可选 sidecar：`Bun.spawn(["python3" / "py", script, "--json"])` | 主干链路依赖 Python            |
| 缺失时产品降级可用                                              | 安装包强制附带 Python          |
| 仅用于移植成本明显高于收益的单项能力                            | 用 Python 承载队列、调度、契约 |

配套要求：

- 探测解释器顺序为 `python3` → `python` → `py`，Windows 上三者不保证都存在。
- sidecar 调用的输出必须走我们的适配层映射，不直接透传给前端或 AI。
- 每次调用约 30–80ms 启动开销；若一个实验要 spawn 数十次，必须改为常驻进程。

当前没有任何能力满足"必须用 sidecar"的条件。`check.py` 的平台规格按数据移植。

## 6. 需要先验证（spike）

1. **MCP SDK 在 Bun 上的 Streamable HTTP**：`tools/list` + `tools/call` + 长任务轮询。
2. **`bun build --compile` 与 `bun:sqlite` 共存**，产物能在干净的 Windows 上启动。
3. **`Bun.spawn` 读取 `-progress pipe:1` 的流式输出**与 `AbortSignal` 取消，Windows 下无残留进程。
4. **静态前端产物嵌入**：编译后无需外部资源目录。**已验证**，见 §6.1。

任一项不成立，回退路径：MCP 手写 JSON-RPC；前端产物外置为目录。

### 6.1 已验证（2026-11-19，Bun 1.4.4，Windows x64）

| 项             | 实测结果                                                                                                                                       |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 单文件资源嵌入 | `bun build main.ts --compile --asset ./web/dist` 成功；`Bun.embeddedFiles` 列出嵌入文件，`Bun.file(import.meta.dir + "/dist/index.html")` 可读 |
| 路径规则       | `--asset ./web/dist` 以目录 basename 为根嵌入，运行时路径是 `/dist/...`，**不是** `/web/dist/...`                                              |
| 产物体积       | 空壳 115 MB（含 Bun 运行时）；前端资源占比极小                                                                                                 |
| Windows 选项   | `--windows-hide-console`、`--windows-icon`、`--windows-title` 均可用                                                                           |
| 外置依赖       | 不需要 Bun/Node；ffmpeg 仍外置，按 ADR-009 §4.2 查找                                                                                           |

## 7. 风险

| 风险                              | 应对                                                                 |
| --------------------------------- | -------------------------------------------------------------------- |
| Bun 版本升级破坏 spawn/serve 行为 | 锁 minor；CI 跑一条端到端 smoke                                      |
| MCP SDK 依赖 Node 内部实现        | spike 先验证；不成立则手写协议层                                     |
| 移植 check 规则时语义走样         | 用它的 `--json` 输出做对照测试样本                                   |
| 单二进制体积较大                  | 实测约 115 MB（Bun 1.4.4）；仍小于 Electron 打包体积，本地工具可接受 |

## 8. 不做

- 不引入 ORM / 迁移框架（schema 直接写在 SQL 里，启动时 `CREATE TABLE IF NOT EXISTS`）。
- 不引入 DI 容器、不引入通用插件系统。
- 不为了"以后可能换 Node"做抽象层。
- 不做前端 SSR。
