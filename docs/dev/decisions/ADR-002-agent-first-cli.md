# ADR-002：Agent-First CLI 架构规范（Vercel CLI 准则 + Poehnelt 模式）

- 状态：Accepted（2026-12-03 / Round 2 修订）
- 关联里程碑：M11-1 ~ M11-3

## 1. 背景与问题

现有 CLI 过度依赖必须手写的深层嵌套 `--params '<json>'`，并且：

1. 在 Windows PowerShell / CMD / Git Bash 环境下引号转义成本极高；
2. 参数校验报错或缺失时缺少结构化字段导航与示例引导，外部 AI 容易反复试错或另写临时 `ffprobe` / `ffmpeg` Python/Bash 脚本；
3. 缺少全局预览（`--dry-run`）与输出投影（`--fields`），容易在扫描大目录或长任务列表时撑爆 agent 上下文。

## 2. 决策（吸收 Vercel CLI Design Guidelines 与 Justin Poehnelt Agent-First 模式）

1. **四问生命周期设计**：每条关键执行或预演命令在 JSON / 文本输出中明确回答：
   - **What will it act on?**（已解析的文件列表、目录与媒资 ID，不静默猜测创建）；
   - **What will change?**（`--dry-run` 返回展开后 `params`、`params_hash`、`argv` 与预计产物）；
   - **What happened?**（确定状态 `done | pending | no-op | partial | canceled | failed` 与精确语义退出码）；
   - **What next?**（明确且可执行的 `next_action` / 下一步引导，如 `draft` 提示前往界面确认）。
2. **交互、授权与格式三权彻底分离**：
   - 非 TTY 或传入 `--json` 时**永久禁止交互式输入等待**，缺参立即返回 `parameter_invalid` 与缺失字段列表供 AI 自纠；
   - `--json` 只控制机器可读输出，绝不隐含授权（`confirm`/`reject` 仍严格归属 `human_only` 浏览器会话）；
   - `--dry-run` 适用于所有写/入队命令，保证零副作用验证。
3. **Dual Input Surface（人类快捷 vs AI 原始 JSON 零损耗）**：
   - **第一层（位置参数 + 扁平常用参数）**：`ffbeacon trial input.mp4 --codec hevc --crf 26 --slice 3x10s`；
   - **第二层（预设底稿 + 叠加覆盖）**：`--preset` 与 `--params` / `--params-file` / 扁平参数可按 `默认 → 预设 → JSON/stdin → 扁平参数` 合并覆盖；
   - **第三层（原始嵌套 JSON / Stdin 管道）**：支持 `--params-file -` 经 stdin 传入完整契约 JSON，消除 Windows 转义痛点。
4. **运行时 Schema 自省与最小依赖栈**：
   - 使用项目现有 **Zod 4 原生 `z.toJSONSchema()`** 生成 `ffbeacon schema [--command] [--brief]` 与 MCP `inputSchema`，拒绝维护第二套手写 JSON Schema；
   - 保留现有 `commander`（修复 `commander.ts` 参数顺序 Defect）与 `hono`，可选引入零原生依赖的 `p-limit` / `p-queue` 管控探测并发，严禁引入已归档的 `fluent-ffmpeg`；
   - `--help` 坚持 **Examples trump descriptions**，给出可直接复制的真实组合命令。
5. **上下文纪律与防幻觉防线**：
   - 增加 `--fields <csv>` 与 `--limit` 控制返回体体积；
   - 对传入 ID 显式拦截 query/fragment（`?` / `#`）、非绝对路径与自相矛盾的扁平覆盖参数。
