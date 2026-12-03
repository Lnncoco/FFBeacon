# FFBeacon

本地 FFmpeg 控制塔：AI 通过结构化 JSON CLI / MCP 探测源文件、运行试编码并生成交付方案；人只在网页控制台查看对比、审查参数并点击确认出片。

## 核心能力

- **探测与能力自检**：`probe` 读取源媒体客观事实（分辨率、HDR、VFR、多音轨、指纹缓存）；`inspect` 深度透传关键技术字段；`doctor` 实测本机可用编码器与滤镜。
- **候选推荐与批量试编码**：`suggest` 生成 2–3 档压缩候选；`trial` 创建临时试编码（支持预设、显式 JSON、`--auto`、目标体积两遍码控、可选 SSIM/PSNR 指标与结果去重）。
- **人机协同确认闸门**：`render` 只创建 `draft` 草稿，**必须由用户在网页控制台审查并点击确认后才入队出片**；AI 无法绕过此闸门自动交付。
- **同源多入口**：Web 控制台、JSON CLI 与 MCP（`/mcp` Streamable HTTP）共用同一套任务表与 SSE 实时事件流，AI 与人类永远看到同一份任务状态。
- **单二进制运行**：打包为自带 Bun 运行时的 `ffbeacon.exe`，内置前端控制台与离线指南；ffmpeg 外置（支持 Windows 网页一键获取或自行放置）。

## 快速开始

### 1. 运行程序

- **直接运行**：双击 `ffbeacon.exe`（或开发态执行 `bun run start`），自动启动本地服务（默认 `http://127.0.0.1:7701`）并以独立应用窗口打开控制台。
- **准备 FFmpeg**：若本机尚未安装，可在网页 **设置 → FFmpeg** 点击一键获取，或自行将 `ffmpeg.exe` / `ffprobe.exe` 放入 `PATH` 或程序旁 `bin/` 目录。

### 2. 给 AI 的标准操作流

```bash
ffbeacon info --json                      # 确认服务版本与运行状态
ffbeacon schema --json                    # 查看命令清单与权限标记
ffbeacon doctor --json                    # 检查本机可用编码器与滤镜
ffbeacon probe "D:\video.mp4" --json      # 探测源视频事实，获得 media_id
ffbeacon suggest --media m_xxx --json     # 获取三档候选参数（支持 --target-size-mb）
ffbeacon trial --media m_xxx --auto --json
ffbeacon wait <id> --json                 # 等待试编码完成
ffbeacon show <id> --json                 # 查看指标、参数与输出细节
ffbeacon verify <id> --json               # 核验成品参数与体积
ffbeacon render --from-trial <id> --output "D:\out.mp4" --json
```

> 所有子命令在非 TTY 环境下默认输出 JSON 信封 `{schema, ok, data, warnings, error}`，TTY 下传 `--json` 可强制 JSON；`render` 创建草稿后需人在网页确认。详细用法见 [docs/usage.md](docs/usage.md)。

### 3. 开发与验证命令

```bash
bun install
bun run dev                 # 同时启动 core 服务与 Vite 前端热更
bun run typecheck           # 全仓 TypeScript 校验
bun run lint                # Biome 格式与代码规范检查
bun test                    # 运行测试套件
bun run build:exe           # 构建前端、切片指南并编译单二进制 exe
bun run smoke               # 验证打包产物（可选 --dev / --no-ffmpeg / --sample <file>）
```

## 文档导航

| 面向读者              | 入口文档                                                        | 说明                                         |
| --------------------- | --------------------------------------------------------------- | -------------------------------------------- |
| 用户 / 测试 / 使用 AI | [docs/usage.md](docs/usage.md)                                  | CLI、MCP、Web 控制台实操指南与排错           |
| 全体协作 AI（必读）   | [AGENTS.md](AGENTS.md)                                          | 角色分工、文档读写权限、代码红线与验证规范   |
| 架构与开发总览        | [docs/README.md](docs/README.md)                                | 外层规范真相与内层开发区的分层索引           |
| 系统设计与规范        | [docs/design.md](docs/design.md) / [docs/spec.md](docs/spec.md) | 架构边界、目录职责与唯一接口契约             |
| 开发状态与任务板      | [docs/dev/README.md](docs/dev/README.md)                        | 双 AI 协同开发阶段、路线图与审查意见（内部） |

## 技术栈

Bun（单二进制）+ Hono + SQLite（`bun:sqlite`）+ Zod 4 + React 19 + Vite + Tailwind 4 + shadcn。
