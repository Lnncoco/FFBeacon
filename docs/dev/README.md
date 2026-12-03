# 双 AI 开发协同区（`docs/dev/`）

本目录专门服务于 **架构与审查 AI** 和 **执行 AI** 之间的跨轮次、多版本持续协同。**最终用户与外部使用 AI 无需阅读本目录。**

## 1. 目录与文件分工

| 路径                     | 维护规则                                                          | 版本与清理原则                                                               |
| ------------------------ | ----------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| [status.md](status.md)   | 当前驾驶舱快照：代码真实基线、活跃轮次指针、阻塞项、最新验证结果  | 每次会话结束**直接整体覆写**，始终保持一页可读                               |
| [roadmap.md](roadmap.md) | 按里程碑（M10–M13）列出当前有效任务包与验收标准                   | 里程碑彻底闭环且已验收后直接从待办移除，结项摘要沉淀至对应轮次               |
| [review.md](review.md)   | **当前活跃轮次**的精确缺陷清单与边界整改核销单                    | 执行 AI 修复并验证一项即勾选 `[x]`；整轮清零后归档至 `rounds/`               |
| `decisions/`             | 轻量架构决策记录（`ADR-NNN-<slug>.md`），记录重大方案变更与不变量 | 每次重大架构转向新建编号 ADR 或追加 `Superseded by` 指针，不破坏既有决策脉络 |
| `rounds/`                | 按轮次保存多轮评审意见与方案修订记录（`rNN-<slug>.md`）           | 只增不覆盖旧轮次，清晰体现方案如何从 r01 → r02 → r03 迭代演进                |

## 2. 多轮次、多版本协同流程

1. **架构 / 审查 AI 发起审阅或方案修订**：
   - 更新外层规范真相（[../design.md](../design.md)、[../spec.md](../spec.md)、[../ffmpeg.md](../ffmpeg.md)、[../development.md](../development.md)）；
   - 涉及架构路线转向或技术选型调整时，在 `decisions/` 新增或更新对应 `ADR-NNN-*.md`（写清问题、备选、决策、代价与系统不变量）；
   - 在 `rounds/rNN-*.md` 记录本轮审阅范围、新增/修订结论与变更对照；
   - 更新当前待执行任务到 [review.md](review.md) 与 [roadmap.md](roadmap.md)，并在 [status.md](status.md) 指明活跃轮次与下一棒起点。
2. **执行 AI 认领与落地**：
   - 先读 [status.md](status.md) → [review.md](review.md) → [roadmap.md](roadmap.md) 与相关 `decisions/`，确认当前真实代码边界与不可违反的不变量；
   - 按小批独立提交修改源码与单测，跑通 [../development.md](../development.md) §5 验证阶梯；
   - 在 [review.md](review.md) 与 [roadmap.md](roadmap.md) 勾选已完成项，必要时在对应 `rounds/rNN-*.md` 补充实施偏差说明与实际验证输出；
   - 完成后覆写 [status.md](status.md)；若已交付新用户能力，提请或同步更新 [../usage.md](../usage.md) 与 [../README.md](../README.md)。
3. **禁止行为**：
   - 禁止把多轮迭代流水账、ADR 争论过程混入外层 `README.md` / `docs/*.md`；
   - 禁止在根目录新建 `NOTES.md`、`TODO.md`、`CHANGELOG.md` 等过程散落文件；
   - 禁止修改既有已冻结的旧 `rounds/rXX` 结论（新变化一律开下一轮或新 ADR）。

## 3. 执行 AI 起手检查与遇阻升级规则

1. **开工前必核对 3 件事**：
   - 核对 [status.md](status.md) 当前真实版本（`PARAMS_CONTRACT` / 存储形态），确认正在实施哪一个子批次；
   - 核对相关 `decisions/ADR-*.md` 里的系统不变量；
   - 确认改动触及的所有字段与响应结构已在 [../spec.md](../spec.md) 明确定义。
2. **遇阻暂停汇报条件**（禁止擅自妥协或发明）：
   - 发现 [../spec.md](../spec.md) 遗漏某个端点的字段/错误码；
   - 发现修某个 Bug 必须修改 `PARAMS_CONTRACT` 或打破跨包依赖方向；
   - 架构守卫测试或现有核心测试在当前批次边界内无法同时满足。
3. **交接最低标准**：每完成一个子批次，跑通 [../development.md](../development.md) §5 验证阶梯，在 [review.md](review.md) / [roadmap.md](roadmap.md) 勾选核销并覆写 [status.md](status.md)。
