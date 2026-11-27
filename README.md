# FFBeacon

AI 与人类共用的本地 FFmpeg 控制塔。AI 通过 JSON CLI 探测源、跑试编码、调参数；人只在网页上查看、审查、确认。

## 状态

Phase 0 骨架已落地：单二进制、Hono 服务、SQLite、`serve` / `info` / `schema` CLI 与网页骨架可以运行；probe、trial、render 等业务链路尚未接入。文档以 `docs/` 为准。

## 它做什么

- **probe**：读取源文件的客观事实
- **inspect**：按需查看每轨、章节、HDR/DOVI 等技术档案（只读）
- **trial**：批量试编码（临时产物，按组保留最近一次，免确认）
- **render**：生成待确认的交付任务，人确认后执行
- **doctor**：报告本机 ffmpeg 的能力

网页端可以选源文件（服务端文件浏览或粘贴路径）、播放源与试编码产物、比较同组结果，并用选中的 trial 直接创建交付草稿。

AI 与界面共用同一份任务表：AI 创建的任务出现在同一个队列里，用户在界面上取消后，AI 下一次查询读到的是同一行的 `canceled`。

## 运行形态

发布物是一个自带 Bun 运行时的 `ffbeacon.exe`（实测约 115 MB），双击即启动服务并打开浏览器。ffmpeg 外置：缺失时界面只提供下载入口，用户自行下载后放进 `bin/` 或系统 `PATH`；FFBeacon 不代下载。不需要安装 Bun 或 Node。

## 文档

- [docs/README.md](docs/README.md) — 文档地图
- [docs/design.md](docs/design.md) — 当前设计（先读这个）
- [docs/interface.md](docs/interface.md) — CLI / HTTP 契约

## 技术栈

Bun（单二进制）+ Hono + Zod + React 19 + Vite + Tailwind + shadcn；桌面壳后置为 Tauri。
