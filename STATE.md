# 会话交接

> 给下一个会话（人或 AI）的入口：30 秒了解现状。**每轮工作结束时整体重写本文件，不追加历史**——历史在 git，真相在 docs/。

更新时间：2026-11-29

## 当前位置

- 阶段：**文档轮完成，M7 待开工**。M7（UI 暴露收口，11 项）与 M8（core 更名 / 无 web 降级 / ffmpeg 一键获取 / 桌面窗口 / 打包冒烟）已写入 docs/plan.md，实现未开始。
- 约定顺序：M7 → M8#1 更名 → M8 其余。

## 上一轮完成（2026-11-28）

- docs 重构为 5 文件最终真相（README/design/spec/ffmpeg/plan），M2/M3 能力状态对齐。
- UI/UX 全量走查（隔离实例 + AX 检查），发现项已转为 plan.md M7 清单。
- Ghost-Downloader-3 调研：一键安装机制转为 spec §5.8；桌面形态定为 Edge/Chrome `--app` 窗口。
- 新决策已落 docs：core 更名（apps/ffbeacon→apps/core）、无 web 降级（占位页 + `web_assets:false`）、TaskSummary 增 `params_label`、suggest 增 `reason_code`。
- 4 个包 README 已写。

## 进行中

- 无代码进行中。dev 分支有 **87 个改动文件**（文档 + M2/M3 实现 + README/STATE）。
- 开工体检已通过（2026-11-29）：`typecheck` 全绿、`lint` 全绿、502 测试全过、`build:web` 正常。顺手修复：biome 忽略旧目录 `apps/ffbeacon/web` → `embed/`，并全仓格式化/import 排序。
- 仍未提交：建议提交为 M7 前基线。

## 下一步

1. 用户确认 docs 后提交基线。
2. M7：目标体积入口 → 指标开关+文案 → `params_label` 参数摘要（contract+repo+队列+详情）→ 其余 8 项，见 plan.md M7。
3. M8：按 plan.md M8 顺序。

## 会话注意事项

- 改行为先改 docs（spec/design），再动代码；文档只有当前真相，不做历史层。
- UI 验证用隔离实例：临时 `LOCALAPPDATA` + `--port 7702` + `--no-open`；用户可能在 7701 跑正式实例，重启/占用端口前先问。
- 待确认项：代码审查发现的 5 个小问题（弹窗失败自动关、pinTask 多余 GET、apiFieldIssues 双调用、NOCASE 仅 ASCII、filterSection 边界）等用户点头再修。
- UI 修复范围以用户确认为准，逐条确认后再动（独立复核流程）。

## 已知风险 / 阻塞

- 用户手里的旧 exe 报 `apps\ffbeacon\web` 缺 index.html——那是旧构建产物；新代码查 `embed/`，且 M8#2 会做无 web 降级，exe 内始终内嵌。
- ffmpeg 官方源国内可达性差：spec §5.8 已设计主源+镜像竞速探测，实现时验证。
