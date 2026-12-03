# AGENTS.md — 多 AI 协作与开发总规范

本文是所有参与 FFBeacon 项目的 AI（架构/审查 AI、执行 AI、使用/测试 AI）的最高工作指南。开始任何任务前先确认自己的角色与对应文档边界。

---

## 一、角色分工与文档读写权限

项目将文档严格分为两层：**外层稳定文档（`README.md`、`docs/*.md`）** 只记录系统设计、契约真相与用户使用手册，绝不混入开发过程流水账与历史里程碑；**内层开发协同区（`docs/dev/`）** 专供架构 AI 与执行 AI 之间传递任务、状态、架构决策记录（ADR）与多轮次迭代审查记录。

| 角色               | 职责                                                     | 必读入口                                                                                                              | 可写入范围                                                                                                       | 禁止行为                                                                                          |
| ------------------ | -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| **使用 / 测试 AI** | 调用 `ffbeacon` CLI/MCP、配合人完成测试与转码评估        | `README.md`、`docs/usage.md`、`docs/ffmpeg.md`                                                                        | 无（只操作被测文件夹与调用 CLI/MCP）                                                                             | 禁止翻改源码；无需阅读 `docs/dev/` 过程信息                                                       |
| **执行 AI**        | 按路线图与审查单分步修改代码、补全单测、维护当前状态     | `AGENTS.md`、`docs/dev/status.md`、`docs/dev/roadmap.md`、`docs/dev/review.md`、`docs/development.md`、`docs/spec.md` | 源码、测试、`docs/dev/status.md`、在 `docs/dev/review.md` / `roadmap.md` 核销已完成项、按轮次补充 `rounds/` 记录 | 禁止擅自修改 `docs/design.md` / `docs/spec.md` 既定契约；禁止在外层文档留存历史或顺手大改无关模块 |
| **架构 / 审查 AI** | 审查代码质量、架构边界、交互合理性，制定或修订契约与路线 | `AGENTS.md`、`docs/design.md`、`docs/spec.md`、`docs/dev/*`（含 `decisions/` 与 `rounds/`）、`全仓源码`               | `README.md`、`AGENTS.md`、`docs/*.md`、`docs/dev/*`、`scripts/`；必要时可直接调整目录骨架或示范基础模块          | 禁止在外层文档保留过时“历史层”段落；每次重大方案修订须同步更新对应 ADR / 轮次记录与关联契约       |

> **改契约先改 `spec.md`，再改代码与测试。** 执行 AI 若发现现有代码与 `docs/spec.md` 冲突且无明确修复指令，优先按 `docs/dev/review.md` 确认或暂停向用户/架构 AI 汇报，不得私自发明第二套字段或状态。

---

## 二、代码目录与依赖方向（当前结构）

```text
apps/
  core/src/
    main.ts                 # 进程入口：argv -> serve 或 CLI
    stdio.ts                # 终端输出原语（stdout JSON / stderr 日志）
    cli/                    # CLI 参数解析、发现、请求与文本输出（只调 infra/，禁止反向依赖 server/）
    mcp/                    # Streamable HTTP MCP 适配器（复用本机 REST，不自创响应形状）
    infra/                  # 跨模块底层基础设施（paths/errors/build/config/lock/listen/fs-json/server-json/file-size/hash/process/ffmpeg-path/ffprobe-run）
    server/                 # HTTP 服务与核心执行域
      app.ts / serve.ts / runner.ts / sse.ts / auth.ts / reply.ts / static.ts
      # 注：当前基线使用 db.ts + repo/（SQLite）；M11 起演进为 store/（纯 JSON StateStore，彻底去 SQL 化）
      db.ts                 # （基线过渡）M10 保留，M11 由 store/ 替代并移除
      routes/               # 端点薄层：校验入参 -> 调一个 service -> 写信封
      service/              # 唯一业务逻辑、事务/并发边界、TaskSummary/Detail 组装
      repo/ | store/        # 纯持久化存取层（M10 为 repo/ SQL 映射；M11 起迁至 store/ 内存索引+分片原子 JSON）
  web/src/
    App.tsx / main.tsx / index.css
    pages/                  # 路由级整页视图（new-page / compare-page / guide-page）
    components/             # 可复用业务组件与弹窗 + ui/（shadcn）+ layout.tsx
    hooks/                  # 全部 React 状态、取数、提交与 SSE hooks（use*）
    lib/                    # 纯 TypeScript 领域逻辑、api 客户端、格式化与校验（零 React hook、零 JSX）
packages/
  contract/src/             # 共享 Zod 4 契约、命令注册表、MCP 注册表、错误码与常量（仅依赖 zod）
  ffmpeg/src/               # 纯函数计算：能力目录、argv 编译器、probe 解析、progress 解析（零外部运行时依赖）
scripts/                    # 开发热更、构建嵌入、guide 生成、exe 冒烟
docs/                       # 外层文档 + docs/dev/ 内部开发协同区
```

### 不可越过的工程红线

1. **禁止跨层穿透**：`routes/` 不得直接导入 `db.ts`、`repo/` 或 `store/`，route 之间不得互引辅助函数；`cli/` 不得绕过 `request.ts` 或导入 `server/` 内部服务；`web/components/` 与 `web/pages/` 禁止直接调用 `api.ts`，取数统一收口到 `web/hooks/`。
2. **禁止制造第二套真相**：参数语义与互斥仅在 `packages/contract/src/params.ts`（`expandParams`）校验；`TaskSummary.params_label` 仅由服务端生成；Web 状态徽标与格式化只在 `lib/taskPhase.ts` 与 `lib/format.ts` 定义一次。
3. **人机确认闸门不可绕过**：`confirm`、`reject`、`pin`、预设写入、设置写入、ffmpeg 一键安装、本地打开文件/目录均限浏览器 UI 会话（cookie + 回环 `Origin`）；CLI/MCP 的 Bearer token 严禁获得这些权限。
4. **外层零历史层，内层有序留痕**：外层 `README.md` 与 `docs/*.md` 只保留当前真相；多轮次审查与多版本架构演进统一沉淀在 `docs/dev/decisions/`（ADR）与 `docs/dev/rounds/`，`status.md` 始终覆写为最新驾驶舱快照。

---

## 三、开发与验证规范

1. **改动前**：先读 `docs/dev/status.md` 与 `docs/dev/review.md` 了解当前真实基线与待修复项，勿把未实现的目标契约（`docs/spec.md` 中 M11–M13 规划项）当成已存在代码调用。
2. **改动后最低验证**：
   - `bun run format` 与 `bun run lint`（`biome check .` 必须 0 错误，包括所有 Markdown 文档）。
   - `bun run typecheck`（四个 `tsconfig.json` 必须全通过）。
   - 涉及前端改动：`bun run build:web`（同步验证 `scripts/build-embed.ts` 资源嵌入与指南分节生成）。
   - `bun test`：注意受限沙箱环境可能阻断子进程访问本机回环端口（CLI 子进程/重启恢复测试）；提交前需在宿主机正常终端跑通全量 `bun test` 及（涉打包/核心链路时）`bun run smoke`。
3. **交接动作**：执行 AI 完成一轮工作后，**直接覆写** `docs/dev/status.md` 反映最新现实，在 `docs/dev/review.md` / `docs/dev/roadmap.md` 中核销已关闭项，并按需在 `docs/dev/rounds/` 更新当轮执行记录；重大设计变更由架构 AI 追加 `docs/dev/decisions/ADR-*.md`；**不要**在根目录新建 `NOTES.md`、`TODO.md`、`CHANGELOG.md` 等过程文件。
