# `scripts/` — 开发、嵌入与验证编排脚本

本目录存放仓库级的构建、开发热更与冒烟测试脚本（全部采用 `<动词>-<对象>.ts` 命名，通过根目录 [package.json](../package.json) 入口调用）。

## 脚本清单

| 文件             | 对应根命令          | 职责与参数                                                                                                                                                                                                                                              |
| ---------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `start-dev.ts`   | `bun run dev`       | 并行拉起 `@ffbeacon/core`（`serve --no-open`）与 `@ffbeacon/web`（Vite dev server），任一进程退出时连带清理关闭                                                                                                                                         |
| `build-embed.ts` | `bun run build:web` | 先将 `apps/web/dist/` 同步复制到 `apps/core/embed/`，再解析 [docs/ffmpeg.md](../docs/ffmpeg.md) 与 [docs/ffmpeg-knowledge.md](../docs/ffmpeg-knowledge.md)，生成 `embed/guide/*.md` 与 `embed/knowledge/*.md`（支持传入 `--guide-only` 仅刷新文档分片） |
| `run-smoke.ts`   | `bun run smoke`     | 在隔离临时数据目录启动服务端并验证 `/api/info`、前端入口与指南可达性；支持 `--dev`（源码模式）、`--no-ffmpeg`（无 ffmpeg 降级路径）、`--sample <file>`（完整 `probe -> trial -> verify -> render draft` 链路）                                          |

> 后续规划（[docs/dev/roadmap.md](../docs/dev/roadmap.md) M10-B）：新增 `build-exe.ts`，统一编排 `build:web`、自动读取 Git commit 注入 `FFBEACON_BUILD_COMMIT` 并调用 `bun build --compile` 输出 `apps/core/dist/ffbeacon.exe`。
