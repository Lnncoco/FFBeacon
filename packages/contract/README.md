# @ffbeacon/contract

全仓共享的 Zod 4 契约：REST 请求/响应、CLI JSON 信封、参数与预设 schema、错误结构。app、web、CLI 均从此导入类型与校验器，保证三端对同一份数据形状达成一致。规则与字段语义见 [docs/spec.md](../../docs/spec.md)。

## 命令

- `bun run typecheck`

无独立构建：以 TS 源码形式被直接引用（`exports: "./src/index.ts"`），跟随使用方一起编译。

## 结构

按域分文件，经 `src/index.ts` 汇总出口：

- `params` — 参数契约（`PARAMS_CONTRACT = 4`：copy、音频 channels/sample_rate/track、tonemap、target_size_mb、advanced 白名单、expandParams 展开）
- `trial` / `suggest`（`SUGGEST_VERSION = 2`，`reason_code` 受控枚举）/ `render` / `verify` / `tasks`（含 `params_label` 与 build 标识helpers）/ `media` / `inspect` / `presets` / `settings` / `config` / `doctor` / `ffmpeg-install` — 各域的请求与数据 schema
- `mcp` — MCP 工具注册表（与 CLI `COMMAND_SPECS` 防漂移测试）
- `command` / `wait` — CLI 子命令与轮询查询
- `envelope` / `error` — 统一响应信封 `{ ok, data, warnings }` 与错误 `{ code, message, hint, details }`
- `schema` — 公共标量（路径、哈希、枚举等）
- `constants` — `PARAMS_CONTRACT`、`DB_SCHEMA_VERSION` 等版本常量

## 约定

- 改参数 schema 必须同步 `PARAMS_CONTRACT`，并核对 `COMPILER_VERSION`（packages/ffmpeg）与 `SUGGEST_VERSION` 的去重语义
- 错误 `details.fields`（`{ field, reason, limit? }[]`）是字段级校验的统一载体；`limit` 仅用于边界错误，供界面显示具体数值
