# 决策记录（ADR）

ADR 是历史记录：说明当时为什么这么选。**当前事实以 [design.md](../design.md) 和 [interface.md](../interface.md) 为准**，不要从 ADR 里找现状。

| ADR                                          | 主题              | 状态                           | 一句话结论                                          | 何时读                      |
| -------------------------------------------- | ----------------- | ------------------------------ | --------------------------------------------------- | --------------------------- |
| [003](adr-003-external-ai.md)                | AI 全外置         | 部分修订（§4 由 009 修订）     | AI 是契约的调用者，内核不含 LLM；约定由服务端强制   | 想知道为什么没有聊天入口    |
| [004](adr-004-base-stack.md)                 | CLI 为底座        | 有效                           | 不采 wrapper 库，自建薄事实层                       | 想换库或质疑为什么不用 PyAV |
| [005](adr-005-ffmpeg-skill.md)               | ffmpeg-skill 定位 | 有效                           | 只移植 4 个脚本，禁止暴露它的 42 个 MCP 工具        | 实现 probe/doctor/check     |
| [006](adr-006-bun-runtime.md)                | Bun 单二进制      | 有效                           | Bun 1.4.4 编译产物约 115 MB，资源嵌入已实测         | 打包、启动、SQLite          |
| [007](adr-007-knowledge-assets.md)           | 知识资产          | 有效                           | 不引外部 knowledge skill，自建结构化知识 + 机制文档 | 改 `guide` 或知识文件       |
| [008](adr-008-ffmpeg-tooling-lessons.md)     | 工具工程经验      | 有效（错误形状、奇数尺寸修订） | 进度/取消/清理/错误分类的成熟做法与禁用项           | 写 runner 与诊断            |
| [009](adr-009-lean-core-cli-first.md)        | 极简内核          | 有效（2026-11-19 评审修订）    | 单 `tasks` 表，JSON CLI 优先，临时产物免确认        | 实现主体                    |
| [010](adr-010-frontend-and-desktop-shell.md) | 前端与桌面        | 有效                           | React + 官方 shadcn；Tauri 后置；纯 SPA 约束        | 做界面或桌面壳              |
| [011](adr-011-ffmpeg-distribution.md)        | FFmpeg 分发       | 有效                           | 不内置、不代下载；只提供可配置的下载入口            | 处理 ffmpeg 缺失或分发问题  |

已归档的早期方案见 [../archive/](../archive/README.md)。
