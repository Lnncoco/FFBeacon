# @ffbeacon/web

FFBeacon 的网页端：React 19 + Vite + Tailwind 4 + shadcn/Radix 单页应用，浅色为默认主题，深色为可选覆盖。构建产物被复制进 `apps/core/embed/` 随单二进制分发，不单独部署。

## 命令

- `bun run dev` — Vite dev server（root 的 `bun run dev` 会同时起 app 与 web）
- `bun run build` — 产出 `dist/`
- `bun run typecheck`
- root `bun run build:web` — build + copy-web + generate-guide 全链（嵌入 exe 前的完整步骤）

## 结构

- `src/App.tsx` — 路由壳、共享状态与 SSE
- `src/components/` — 页面与对话框：`new-view`（新建三步）、`trial-form`、`params-editor`、`task-queue`（密集批表）、`task-dialog`、`source-picker`（文件浏览）、`app-feedback`（全局提示）、`auto-suggest-dialog`、`settings-dialog` 等；`ui/` 为 shadcn 基件
- `src/lib/` — `api.ts`（REST + schema 校验）、`useRoute`、`useTaskStream`、参数草稿与摘要（`paramsDraft`/`paramsSummary`）、数据 hooks（`sourceSelection`、`useTaskWatch/Group/Verify/Pin`）、`format`、`fieldIssues` 等

## 约定

- 所有服务端响应先过 `@ffbeacon/contract` 的 schema 再进组件
- 人类专属写操作（render 确认、预设写、设置）走 cookie-only 接口；AI 专属入口不在此层暴露
- 界面行为与能力边界以 [docs/spec.md](../../docs/spec.md) 为准；凡计划中标"未做"的能力不提前露出入口
- 探针结果只存事实；勾选筛选等视图状态放独立 hook；参数语义校验只来自 contract 的 `expandParams`，UI 只保留文本解析错误与中文映射
