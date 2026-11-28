# FFBeacon

本地 FFmpeg 控制塔：AI 通过 JSON CLI 探测源、跑试编码、调参数；人只在网页上查看、审查、确认。

## 状态

试编码与交付闭环已可用：单二进制、Hono 服务、SQLite、probe / doctor / trial / render / confirm / verify / raw，以及网页队列、对比与日志。M2/M3 能力已接入：`inspect`、`guide`、`suggest`（界面"自动三档"与 `trial --auto`）、HDR tonemap、目标体积两遍、from-trial 重算、产物事实入库、pin、`--metrics` 开关。未接入：MCP。能力清单以 [docs/plan.md](docs/plan.md) 为准。

## 它做什么

- **probe**：读取源文件的客观事实
- **doctor**：报告本机 ffmpeg 能力
- **trial**：批量试编码（临时产物，免确认）
- **render**：生成待确认的交付任务，人确认后执行
- **verify / status / log / show / cancel**：核验、查询与取消

AI 与界面共用同一份任务表：AI 创建的任务出现在同一个队列里，用户在界面上取消后，AI 下一次查询读到的是同一行的 `canceled`。

## 运行形态

发布物是一个自带 Bun 运行时的 `ffbeacon.exe`（约 112 MB），双击即启动服务并打开窗口。ffmpeg 外置：缺失时由 `doctor` 明确列出，可在界面一键获取安装到数据目录，或自行放置（BYO 优先）。不需要安装 Bun 或 Node。

## 文档

- [STATE.md](STATE.md) — 会话交接（当前做到哪，每轮重写）
- [docs/README.md](docs/README.md) — 文档地图与权威规则
- [docs/design.md](docs/design.md) — 设计（先读这个）
- [docs/spec.md](docs/spec.md) — 唯一规范契约
- [docs/ffmpeg.md](docs/ffmpeg.md) — FFmpeg 机制
- [docs/plan.md](docs/plan.md) — 实现状态与路线

## 技术栈

Bun（单二进制）+ Hono + Zod + React 19 + Vite + Tailwind + shadcn。
