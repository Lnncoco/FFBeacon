# Round 01：全仓代码、架构与交互深度审查

- 时间：2026-12-03
- 范围：`packages/contract`、`packages/ffmpeg`、`apps/core`（server/cli/mcp）、`apps/web`、及既有文档体系
- 状态：审查结论已定稿，整改清单挂载于 [../review.md](../review.md)（M10-A ~ M10-E）

## 1. 关键结构清理（已在 r01 直接完成）

1. **文档分层与瘦身**：清理过期 `STATE.md` 与 `docs/plan.md`；新建面向用户的 [../../usage.md](../../usage.md) 与宪章 [../../../AGENTS.md](../../../AGENTS.md)。
2. **Core 分层去耦合**：将原混放在 `apps/core/src/server/` 的 13 个平台基础设施文件迁入 `apps/core/src/infra/`，切断 `cli/` 对 `server/` 内部工具的反向导入。
3. **Web 分层收敛**：将全部 `use*` React hooks 迁入 `apps/web/src/hooks/`，整页视图迁入 `apps/web/src/pages/`，`apps/web/src/lib/` 恢复纯 TS 计算职责。

## 2. 审查定位的高优先缺陷摘要（对应 M10 18 项整改）

- **Contract & FFmpeg**：`nv12`/`nv16` 位深正则误判（导致 8-bit 误入 HDR 路径）；SAR 缩放使用 `-2` 及双 `scale` 串接；`target_size_mb` copy 音轨 bps/kbps 混算、忽略选中音轨与无音轨扣减；`advanced` 仅校验部分编码器键。
- **Server & Runner**：`.partial` 前导点截断导致 `tmp.ts` 误删运行中输出；`runner.ts` 在 `finishTaskDone` CAS 前移动文件且度量阶段遗漏 `child_pid`、Pass 1 进度写入日志、passlog 清理不全；`metrics.ts` HDR 两侧二次 tonemap 与跨分辨率照算；`doctor.ts` 64×64 过小探测图；路由层直接访问 `db`/`repo` 与鉴权挂载顺序依赖。
- **CLI & MCP**：`commander.ts` 默认值传参顺序屏蔽解析器、`start` 别名缺失；`config path` 破坏机器信封；`TimeoutError` 误报 `server_unreachable`；`mcp/server.ts` 过期会话未 close 与非标准错误/返回体。
- **Web UI**：过时文案“HDR 源 · V1 不转色调”、队列 SSIM 死代码、并发显示写死 `1`、`paramsDraft` 导入导出丢字段、深色舞台白边、MKV 预览回退体验与组件内散落直接调用 `api.ts`。
