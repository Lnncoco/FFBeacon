# `@ffbeacon/core`

FFBeacon 的可执行内核：Commander CLI + Hono 回环服务 + 任务执行引擎（Runner）+ MCP Streamable HTTP 适配器，打包为自带 Bun 运行时的单二进制 `ffbeacon.exe`。整体架构与演进路线见 [docs/design.md](../../docs/design.md)，接口契约见 [docs/spec.md](../../docs/spec.md)。

## 命令

- `bun run dev` — 启动 `serve --no-open`（推荐从仓库根目录运行 `bun run dev` 同时拉起前后端）
- `bun run start -- <command>` — 以源码运行 CLI（`serve` / `trial` / `render` / `verify` / `guide` / …）
- `bun run typecheck`
- 仓库根目录 `bun run build:web` + `bun run build:exe` — 打包完整单二进制；`bun run smoke` — 冒烟验证

## 结构（`src/`）

| 位置              | 职责与包含模块                                                                                                                                                                                                                        |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/main.ts`     | 进程总入口：解析 argv 路由至 `serve` 或 CLI 子命令，统一异常与退出码映射                                                                                                                                                              |
| `src/stdio.ts`    | 终端输出原语（stdout JSON 信封 / stderr 诊断日志），CLI 与服务端共用                                                                                                                                                                  |
| `src/cli/`        | `commander.ts`、`actions.ts`、`print.ts`、`format.ts`、`client.ts`、`request.ts`、`wait.ts`（只依赖 `infra/` 与 `@ffbeacon/contract`，不反向依赖 `server/`）                                                                          |
| `src/mcp/`        | `server.ts`（Streamable HTTP `/mcp` 端点：工具注册、会话清理、审计日志；内部复调本机 REST，不自创业务与形状）                                                                                                                         |
| `src/infra/`      | 跨模块无业务底层基础设施：`paths`、`errors`、`build`、`config`、`lock`、`listen`、`server-json`、`fs-json`、`file-size`、`hash`、`ffmpeg-path`、`ffprobe-run`、`process`                                                              |
| `src/server/`     | 核心服务与执行引擎：`app`、`serve`、`runner`、`sse`、`auth`、`reply`、`static`、`db`（注：当前基线使用 `db.ts + repo/` SQLite，M11 按 [ADR-001](../../docs/dev/decisions/ADR-001-file-store-over-sqlite.md) 迁为 `store/` 去 SQL 化） |
| `server/routes/`  | HTTP 薄适配层：参数校验 → 调一个 `service/` → 返回统一信封（禁止直接导入 `db`/`repo`）                                                                                                                                                |
| `server/service/` | 唯一业务逻辑与 `TaskSummary` / `TaskDetail` 组装所在地                                                                                                                                                                                |
| `server/repo/`    | 当前基线 SQL 与原始行映射（`tasks`、`media`、`presets`）                                                                                                                                                                              |
| `embed/`          | 构建产物（gitignore）：由根目录 [scripts/build-embed.ts](../../scripts/build-embed.ts) 填入前端静态资源、`guide/*.md` 与 `knowledge/*.md`                                                                                             |

## 数据位置

默认 `%LOCALAPPDATA%\FFBeacon`（Windows）或 `$XDG_DATA_HOME/FFBeacon`（类 Unix），支持 `--portable` 切换至可执行文件旁 `data/`：包含配置文件 `config.json`、运行状态（当前 `db/ffbeacon.db`，M11 迁为 `state/` + `presets.json`）、临时试编产物 `tmp/`、日志 `logs/` 与一键安装的 `ffmpeg/bin/`。
