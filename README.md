# FFBeacon

本地 FFmpeg 控制塔：AI 通过 JSON CLI 探测源、跑试编码、调参数；人只在网页上查看、审查、确认。

## 状态

试编码与交付闭环已可用：单二进制、Hono 服务、SQLite、probe / doctor / trial / render / confirm / verify / raw，以及网页队列、对比与日志。已接入：`inspect`、`guide`、`suggest`（界面“自动三档”与 `trial --auto`）、HDR tonemap、目标体积两遍、from-trial 重算、产物事实入库、pin、`--metrics`；界面收口（M7）：参数摘要 `params_label`、`reason_code` 中文化、guide/doctor 入口、三档创建失败保上下文；直通复制（`video.mode=copy`，新建页默认，不重编码）与 10 个内置预设；ffmpeg 一键获取（源+镜像探测、sha256 校验、原子落盘，免重启生效）；无 web 降级与 Edge/Chrome app 模式窗口；参数契约 v4（含音频声道/采样率/音轨）；批量勾选与选择器快捷目录；MCP（`/mcp` Streamable HTTP，Bearer token，工具与 CLI 同名）。能力清单以 [docs/plan.md](docs/plan.md) 为准。

## 它做什么

- **probe**：读取源文件的客观事实
- **doctor**：报告本机 ffmpeg 能力
- **trial**：批量试编码（临时产物，免确认）
- **render**：生成待确认的交付任务，人确认后执行
- **verify / status / log / show / cancel**：核验、查询与取消

AI 与界面共用同一份任务表：AI 创建的任务经 SSE 实时出现在同一个队列里，用户在界面上取消后，AI 下一次查询读到的是同一行的 `canceled`。

## 给 AI 的最小流程

```bash
ffbeacon schema --json                    # 命令与参数的机器可读清单
ffbeacon probe "D:\video.mp4" --json      # 或直接 trial --source；得到 media_id
ffbeacon suggest --media m_xxx --json     # 三档候选（也可 --target-size-mb 500）
ffbeacon trial --media m_xxx --auto --json
ffbeacon wait <id> --json                 # 排到 running/终态再返回
ffbeacon show <id> --json
ffbeacon verify <id> --json
ffbeacon render --from-trial <id> --output "D:\out.mp4" --json
```

另外可连 MCP：`http://127.0.0.1:7701/mcp`（Streamable HTTP，`Authorization: Bearer <server.json token>`）；工具与 CLI 同名，confirm / reject / pin / 设置 / 安装不暴露。

规则：所有命令都有 `--json`，成功是 `{ok,data,warnings}`，失败是 `{code,message,hint,details}`；草稿只能由浏览器会话确认（`human_only`）；`dedupe` 默认开启，同一参数重复创建会复用结果；AI 的改动不需要额外同步，网页通过 SSE 即时反映。

## 运行形态

发布物是一个自带 Bun 运行时的 `ffbeacon.exe`（约 112 MB），双击即启动服务并打开窗口。ffmpeg 外置：缺失时由 `doctor` 明确列出，可在设置里一键获取（官方源 + 镜像探测、校验后原子落盘，立即生效），也可自行放置（BYO 优先）。不需要安装 Bun 或 Node。

## 开发与验证

```bash
bun install
bun run dev                 # core + web（Vite）
bun run typecheck && bun test
bun run build:exe           # 单二进制（含 web 与 guide）
bun run smoke               # exe 冒烟；--dev / --no-ffmpeg / --sample <file>
```

## 文档

- [STATE.md](STATE.md) — 会话交接（当前做到哪，每轮重写）
- [docs/README.md](docs/README.md) — 文档地图与权威规则
- [docs/design.md](docs/design.md) — 设计（先读这个）
- [docs/spec.md](docs/spec.md) — 唯一规范契约
- [docs/ffmpeg.md](docs/ffmpeg.md) — FFmpeg 机制
- [docs/plan.md](docs/plan.md) — 实现状态与路线
- [docs/development.md](docs/development.md) — 开发指南（放置、验证、架构升级判据）

## 技术栈

Bun（单二进制）+ Hono + Zod + React 19 + Vite + Tailwind + shadcn。
