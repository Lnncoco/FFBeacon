# `@ffbeacon/contract`

全仓共享的 Zod 4 契约：REST 请求/响应、CLI JSON 信封与命令注册表、MCP 工具注册表、参数与预设 schema、错误码及常量定义。`@ffbeacon/core` 与 `@ffbeacon/web` 均从此包导入类型与校验器，保证三端共享唯一数据形状。规范详见 [docs/spec.md](../../docs/spec.md)。

## 命令

- `bun run typecheck`

无独立构建产物：以 TS 源码导出（`exports: "./src/index.ts"`），由使用方直接编译。唯一第三方运行时依赖为 `zod`。

## 结构（`src/`，经 `src/index.ts` 统一出口）

| 模块                                                         | 职责                                                                                                                                 |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `constants`                                                  | 版本常量（`ENVELOPE_SCHEMA_VERSION`、`PARAMS_CONTRACT`、`DB_SCHEMA_VERSION`、`SUGGEST_VERSION`）、默认端口、临时限制、默认与枚举常量 |
| `envelope` / `error`                                         | 统一响应信封 `{ schema, ok, data, warnings, error }` 与错误体 `{ code, message, hint, details }`、`fields[]` 校验条目                |
| `params`                                                     | 参数输入 `paramsInputSchema`、展开校验 `expandParams`、`expandedParamsSchema`、规范化哈希 `paramsHash`、编码器/容器兼容基础常量      |
| `command` / `schema` / `wait`                                | CLI 子命令注册表（`COMMAND_SPECS` / `GLOBAL_ARGS`）、CLI 自举元信息输出（`schemaDataSchema` / `buildSchemaData`）、`wait` 查询与结果 |
| `mcp`                                                        | MCP 工具注册表（与 `COMMAND_SPECS` 通过单测防漂移对齐）                                                                              |
| `info` / `config` / `settings` / `doctor` / `ffmpeg-install` | 运行时元信息、配置结构、允许写入的设置白名单、能力快照、Windows 一键安装状态模型                                                     |
| `media` / `inspect` / `presets`                              | 探测事实（`MediaFacts`）、深度剖析（`inspect`）、内置/用户预设 schema                                                                |
| `suggest` / `trial` / `render` / `tasks` / `verify` / `raw`  | 候选建议（`SUGGEST_VERSION = 2`）、试编码、交付草稿、任务摘要/详情（`params_label` 与 build 标识辅助）、核验与 `raw` 透传            |

## 约定

- **改参数先改契约文档**：先修订 [docs/spec.md](../../docs/spec.md) §4，再更新本包 schema，必要时同步递增 `PARAMS_CONTRACT`、`COMPILER_VERSION`（`packages/ffmpeg`）与 `SUGGEST_VERSION`。
- **防漂移与单真源**：错误 `details.fields`（`{ field, reason, limit? }[]`）是字段级校验的统一载体；M11 目标通过 Zod 4 原生 `z.toJSONSchema()` 自动导出参数 JSON Schema，不维护第二套手写 schema。
