# @ffbeacon/core

FFBeacon 的可执行应用：commander CLI + Hono 本地服务 + SQLite，打包为自带 Bun 运行时的单二进制。人用网页，AI 用 JSON CLI（stdout 为管道时自动输出 JSON 信封），两者共用同一任务表。架构见 [docs/design.md](../../docs/design.md)，接口契约见 [docs/spec.md](../../docs/spec.md)。

## 命令

- `bun run dev` — `serve --no-open` 本地开发（配合 root 的 `bun run dev` 可同时起 web 热更）
- `bun run start -- <command>` — 完整 CLI（`serve` / `trial` / `render` / `verify` / …）
- `bun run typecheck`
- root `bun run build:exe` — 见下方打包；`bun run smoke [--dev|--no-ffmpeg|--sample <file>]` 验证打包/源码/缺 ffmpeg/真实链路

## 结构

- `src/main.ts` — CLI 入口（commander），`serve` 子命令启动本地服务
- `src/stdio.ts` — JSON 信封输出（人读文本 / 机器读 JSON 的分流）
- `src/cli/` — 命令执行（actions）、纯文本渲染（print）、纯格式化（format）、发现与请求（client、request、wait）
- `src/mcp/` — `/mcp` Streamable HTTP：工具注册、会话、审计日志
- `src/server/` — Hono 应用
  - `routes/` — REST 路由（trial、render、verify、inspect、suggest、pin、settings、ffmpeg-install、…）
  - `service/` — 业务逻辑（队列、suggest、tonemap 校验、verify、ffmpeg 安装、恢复收割、…）
  - `repo/` — SQLite 访问（tasks、media、presets）
  - 基础设施：auth（cookie + Origin）、lock（单实例）、runner（-progress 与进程树终止）、sse、file-size
- `embed/` — 构建期生成（gitignore）：web 构建产物 + guide 分片，由 root 的 `scripts/copy-web.ts` 与 `scripts/generate-guide.ts` 填充

## 数据位置

默认 `%LOCALAPPDATA%\FFBeacon`（Windows）或 `$XDG_DATA_HOME/FFBeacon`（类 Unix）：SQLite 库、媒体缓存、渲染产物、`logs/`（含 `mcp-audit.log`）、一键获取的 `<data>/ffmpeg/bin/`。ffmpeg 路径与输出目录在设置中可改。

## 打包

root `bun run build:exe`：先跑 `build:web` 链（vite build → copy-web → generate-guide）填充 `embed/`，再 `bun build --compile --asset ./embed` 产出 `dist/ffbeacon.exe`（约 112 MB，自带运行时，无需安装 Bun/Node）。ffmpeg 外置：缺失时由 `doctor` 明确列出；Windows 可在设置里一键获取（主源+镜像、sha256、原子落盘），也可自行放置。
