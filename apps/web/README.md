# `@ffbeacon/web`

FFBeacon 的网页控制台：React 19 + Vite + Tailwind 4 + shadcn/Radix 单页应用，浅色为默认主题、深色为可选覆盖。构建产物经 [scripts/build-embed.ts](../../scripts/build-embed.ts) 复制进 `apps/core/embed/` 随单二进制分发，不单独部署。

## 命令

- `bun run dev` — Vite dev server（推荐在根目录运行 `bun run dev` 联合调试前后端）
- `bun run build` — 产出 `dist/`
- `bun run typecheck`
- 仓库根目录 `bun run build:web` — 完整执行 Vite 构建 + 嵌入静态资源与 `guide` / `knowledge` 分节

## 结构（`src/`）

- `src/App.tsx` / `main.tsx` / `index.css` — 应用挂载、全局 CSS token（浅/深色主题）与路由/SSE 外壳
- `src/pages/` — 路由级整页视图（`new-page.tsx`、`compare-page.tsx`、`guide-page.tsx`）
- `src/components/` — 可复用业务展示组件与弹窗（`trial-form`、`params-editor`、`task-queue`、`task-dialog`、`compare-dialog`、`source-panel`、`source-picker`、`settings-dialog`、`preset-manager-dialog`、`cleanup-dialog` 等）；`ui/` 为 shadcn 原子组件；`layout.tsx` 为通用布局原语
- `src/hooks/` — 全部 React 状态、取数与 SSE 订阅 hooks（`useMediaProbe`、`useRoute`、`useSourceSelection`、`useTaskGroup`、`useTaskPin`、`useTaskStream`、`useTaskVerify`、`useTaskWatch` 等）
- `src/lib/` — 纯 TypeScript 领域逻辑（零 JSX、零 React hook）：`api`（HTTP 客户端）、`paramsDraft` / `paramsSummary` / `mediaSummary` / `compare`（草稿与对比）、`format` / `taskPhase` / `fieldIssues`（全站唯一格式化与状态映射）、`taskOrder` / `taskPage` / `taskLog`、`guide` / `theme` / `droppedPath` / `recentSources` / `cn`

## 约定

- 所有服务端响应先过 `@ffbeacon/contract` 的 Zod schema 校验后再流向组件；展示组件与整页视图禁止直接调用 `lib/api.ts`，取数统一收口至 `hooks/`。
- 人类专属写操作（草稿确认/驳回、`pin`、预设与设置写入、一键安装 ffmpeg、打开本地文件）仅通过浏览器会话 cookie 调用；AI 专属接口（如 `raw`）不在此层暴露。
- 探针结果只存客观媒体事实；勾选、筛选等视图交互状态置于 `hooks/`；参数语义校验唯一来源于 `@ffbeacon/contract` 的 `expandParams`。
- 行为与交互规范见 [docs/design.md](../../docs/design.md) §7 与 [docs/spec.md](../../docs/spec.md)；待落地迭代见 [docs/dev/roadmap.md](../../docs/dev/roadmap.md)。
