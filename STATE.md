# 会话交接

> 给下一个会话（人或 AI）的入口：30 秒了解现状。**每轮工作结束时整体重写本文件**——历史在 git，真相在 docs/。

更新时间：2026-11-29

## 当前位置

- 阶段：**功能主体完成 + 参数面板增强 + 批量勾选/快捷目录 + 测试素材**。参数契约 v4、编译器 v4。
- 验证：lint / typecheck / **528 测试**全绿；exe 冒烟（含 `--sample` 用新测试片）通过。

## 本轮完成（2026-11-29）

- **文件夹批量勾选**：探测后默认全选，可逐条取消/全选/全不选；仅勾选文件进入预览、入队与“本次任务”汇总；全取消时按钮提示“未勾选任何文件”。选中行降透明度，探测失败行不可勾选。
- **选择器快捷目录**：`GET /api/fs` roots 增加 桌面/文档/视频/下载/图片（同时探测 `Desktop` 与 `OneDrive\Desktop` 重定向），盘符列在其后；有测试。
- **参数面板**（上轮同批）：音频 channels/sample_rate/track（契约/编译器 v4）；视频处理两级（直通 vs 重编码 → 码控）；小输入/下拉 `text-meta!` 统一字号。
- **测试视频**（从 UNC 课程目录切片，`%USERPROFILE%\Videos`）：
  - `ffbeacon-test-h264-720p-20s.mp4`（1.9 MB）基础 H.264；
  - `ffbeacon-test-h265-1080p-20s.mp4`（7.2 MB）HEVC 编码路径；
  - `ffbeacon-test-copy-90s.mp4`（75 MB）原码流直通，适合目标体积/长片；
  - `ffbeacon-test-two-audio-15s.mp4`（2.4 MB）双音轨（第 2 条为静音 eng），验证音轨选择。
- 文档：spec §4.2/§4.7/§5.5/§6.1、design §7、plan 状态、ffmpeg.md 多音轨。

## 进行中

- 无。工作树 **167+ 个改动文件未提交**（含 core 更名大 diff）。dev 进程已停止，需自行 `bun run dev`。

## 下一步

1. 提交基线（建议两条：`refactor: rename app→core` / `feat: capabilities, MCP, distribution, params v4`）。
2. 可选打磨：ffmpeg 源国内可达性、doctor 更新提示、延迟指纹、响度归一化。
3. 新需求按 docs-first 流程推进。

## 会话注意事项

- 改行为先改 docs；文档只有当前真相，不做历史层。
- UI 验证用隔离实例：临时 `LOCALAPPDATA` + `--port 7702` + `--no-open`；用户可能在 7701 跑正式实例，重启/占用端口前先问。
- Tailwind 小字号覆盖 Input 时用 `text-meta!`（原生 `text-base` 会赢）。
- 冒烟：`bun run smoke` / `--dev` / `--no-ffmpeg` / `--sample <file>`；可用上面的测试片。
- MCP 仅 Bearer；dev 模式无 `apps/core/embed`，指南入口隐藏。

## 已知风险 / 阻塞

- 一键获取仅 Windows；gyan.dev/BtbN 国内可达性未实测。
- 批量勾选在探测完成前不可全选（按钮禁用），避免半探测状态入队；预期行为。
- 旧 DB 任务不与 v4 请求去重复用（预期）；旧 media facts 失效自动重探。
- 探测首扫仍主要耗时在 ffprobe + 4 MiB 采样哈希；延迟指纹未做。
