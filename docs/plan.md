# FFBeacon 实施计划

本文只回答"现在做到哪、下一步做什么"。目标行为以 [`spec.md`](spec.md) 为准；两者冲突时先改 spec 再改这里。代码布局见 [`design.md`](design.md)。

## 1. 当前状态（2026-11-28）

已实现的 Phase 1 是一条可用的试编码闭环：

```
serve → 界面/CLI 拖入源 → probe → trial（显式参数或 preset）
→ 队列执行 → 进度/日志 → 取消 → 渲染草稿 → 人确认 → 执行 → verify
```

| 能力                   | 状态 | 说明                                                       |
| ---------------------- | ---- | ---------------------------------------------------------- |
| 单实例、端口、token    | 完成 | 回环、cookie、Origin 校验、端口回退                        |
| probe / 媒体缓存       | 完成 | 归一化事实 + 缩略图                                        |
| doctor                 | 完成 | 编码器/滤镜/硬件，单帧验证，24h 缓存                       |
| trial                  | 完成 | 显式参数、preset、去重、组、并发槽位                       |
| render 草稿 + 确认     | 完成 | `params_hash` 绑定、一次性、cookie-only                    |
| runner                 | 完成 | `-progress`、进程树终止、日志、超时、重启中断处理          |
| verify                 | 部分 | 已有编码器/像素格式/容器/时长/体积；缺可读、目标偏差与逐项 pass/warn |
| raw                    | 完成 | 透传 + 审计日志                                            |
| 预设                   | 完成 | 内置预设 + 界面/REST 增删改；内置不可改删                   |
| SSE / 日志分页         | 完成 | snapshot + 增量                                            |
| 设置、fs 浏览、清理    | 完成 | 基础版                                                     |
| `inspect` / `guide`    | 未做 | spec §5.2 已定义                                           |
| `suggest` / `--auto`   | 未做 | 规则候选与预估                                             |
| HDR 探测               | 完成 | probe 输出 `hdr`、transfer、primaries                       |
| HDR tonemap            | 未做 | 当前对 HDR 源直接拒绝；无滤镜链                             |
| 目标体积两遍           | 未做 | 参数与执行都缺                                             |
| trial `--metrics`      | 部分 | 当前每个 trial 自动测 SSIM/PSNR；未接 `--metrics` 开关，去重仍依赖指标 |
| from-trial 重算哈希    | 部分 | 已按当前契约重算；未写 `derived_params_hash` 审计字段       |
| 产物事实入库           | 未做 | 无 `output_media_id`，`verify` 依赖部分字段                |
| 子进程 pid 持久化      | 未做 | `run_meta_json` 只存构建与开始时间，没有 `child_pid`        |
| 不自动重试             | 未做 | 仍在 boot retry；`attempt` 字段与界面提示尚存              |
| 清理 pin / 24h         | 部分 | 清理函数存在，pin 字段与界面未做                           |
| MCP 适配               | 未做 | 外部 AI 的唯一接入面                                       |
| 打包                   | 部分 | Bun 单二进制构建脚本在，未做发布产物                       |

"部分"指结构已在、行为未完整。计划里凡标"未做"的，界面不应提前暴露入口。

## 2. 里程碑

### M2：契约补齐（参数与事实）

目标：`spec.md` §3、§4 全部可执行；数据库与参数契约各升一版。

| # | 工作项                  | 验收                                                                 | 触点                          |
| - | ----------------------- | -------------------------------------------------------------------- | ----------------------------- |
| 1 | 参数 v2                 | `tonemap`、`target_size_mb` 进入 Zod；旧参数仍可解析           | `packages/contract/params.ts` |
| 2 | 参数契约版本            | `params_contract` +1；旧行读取时按旧契约解释，不重算历史哈希         | `contract/constants.ts`、DB    |
| 3 | HDR 事实补全           | `media.facts` 补 mastering_display / max_cll 摘要；界面显示 HDR 标记 | `ffprobe-run.ts`、`web`       |
| 4 | tonemap 编译           | `auto/bt2390/hable/none` 四值；滤镜缺失 → `filter_missing`；链见 ffmpeg.md §4 | `packages/ffmpeg`             |
| 5 | 目标体积两遍           | `target_size_mb` 触发两遍；码率 ≤ 0 → `parameter_invalid`；偏差 > 5% → `target_missed` | compiler、runner              |
| 6 | from-trial 重算        | 确认时用当前契约重算 `params_hash`；`derived_params_hash` 记录审计；源变 → `media_changed` | service                       |
| 7 | 产物事实               | `done` 后 probe 输出，写 `output_media_id`；失败 → `output_unprobed` 警告 | runner、repo                  |
| 8 | 取消 `attempt`         | 删字段与 boot retry；重启残留 → `failed(interrupted)`                | DB 迁移                       |
| 9 | pid 持久化 + 收割      | spawn 后写 `child_pid`；启动时按 pid 判活并清理；平台差异见 spec §6.3 | runner、process.ts            |
| 10| metrics 选项           | `trial --metrics`；SSIM/PSNR；300s 预算；计入指纹                    | runner、metrics 模块          |
| 11| 清理 pin               | `pinned` 字段；界面 pin；启动/关闭/手动清理跳过                         | DB、service、web              |
| 12| 迁移                   | schema +1；幂等 `ensureColumn`；旧库可升级，不丢任务                 | `db.ts`                       |

M2 的测试：编译器纯函数快照（含 HDR/奇数/两遍）、参数契约双版本解析、迁移前后行读取、runner 取消与中断、pid 收割（伪造 pid）。

### M3：候选与诊断面

| # | 工作项        | 验收                                                                 |
| - | ------------- | -------------------------------------------------------------------- |
| 1 | `suggest`     | `--media/--source` + 可选目标体积；2–3 档含预估与理由；只读           |
| 2 | `trial --auto`| 与 `suggest` 同源候选；去重键包含 `auto` 版本                         |
| 3 | `inspect`     | 只读深度视图，不写 `media`；`--section` 可重复                        |
| 4 | `guide`       | 嵌入文本；与 ffmpeg.md 同源生成                                       |
| 5 | verify 补全   | faststart、目标偏差、逐项 pass/warn/fail；`verify_failed` 语义        |
| 6 | 预设写入收尾  | 增删改已完成；补 `builtin` 不可改与名称大小写唯一的界面提示           |
| 7 | 设置页补全    | 白名单键、`restart_required`、告警展示                                |

### M4：界面收口

| # | 工作项        | 验收                                                                 |
| - | ------------- | -------------------------------------------------------------------- |
| 1 | 场景式首页    | 拖入 → 事实 → 候选 → 试编码 → 对比 → 渲染，一条路径可走完            |
| 2 | History 路由  | 列表/详情/对比用真实路由；刷新可恢复                                  |
| 3 | 密集批表      | 稳定顺序、批量选择、异常内联标记（见用户偏好）                        |
| 4 | 浅色默认      | 暗色为持久化选项；token 一致                                          |
| 5 | 空/错/进行中  | 每个状态有明确文案与下一步动作；不静默吞警告                          |
| 6 | 大目录        | fs 浏览分页 1000；缩略图异步，不阻塞列表                              |

### M5：AI 接入面

| # | 工作项        | 验收                                                                 |
| - | ------------- | -------------------------------------------------------------------- |
| 1 | capability 单一来源 | 一份定义生成 REST 文档、MCP schema、CLI schema；防漂移测试     |
| 2 | MCP 适配      | Streamable HTTP；粗粒度工具；长任务返回 id；审计日志                  |
| 3 | 工具集        | `probe`、`suggest`、`trial`、`status`、`show`、`verify`、`render`（草稿）、`cancel` |
| 4 | 闸门          | MCP 只能建草稿；确认端点仅 cookie；工具描述不承担强制                 |
| 5 | 无 AI 基线    | 不装任何客户端也完成 M2–M4 的全部路径                                 |

MCP 的前提是 M2 的参数与事实稳定；在 M2 完成前不写适配器，避免 schema 返工。

### M6：分发

| # | 工作项        | 验收                                                                 |
| - | ------------- | -------------------------------------------------------------------- |
| 1 | 单二进制      | `bun build --compile --asset ./embed`；干净 Windows 可启动            |
| 2 | ffmpeg 策略   | BYO + doctor 自检；缺什么明确列出                                     |
| 3 | 版本与升级    | 构建标识、schema 兼容检查、降级拒绝                                   |
| 4 | 发布检查      | 冒烟脚本：启动 → probe → trial → render → verify                     |

## 3. 顺序与依赖

```
M2（参数/事实）
  ├── M3（suggest 依赖源特征；verify 依赖产物事实）
  ├── M4（界面依赖 M2/M3 的字段）
  └── M5（MCP schema 依赖稳定契约）
M6 可并行，但发布卡在 M2 + M4
```

- M2 内部先做 1–4（参数、HDR），再做 5–7（体积、重算、产物），最后 8–12（迁移、pid、metrics、pin）。
- 每个工作项合入前必须有对应契约测试；没有测试的字段不进 `schema` 输出。

## 4. 数据库迁移

| 版本 | 变更                                                                 |
| ---- | -------------------------------------------------------------------- |
| v4   | `attempt`、`run_meta_json`（现状）                                    |
| v5   | `pinned`、`output_media_id`、`derived_params_hash`、`child_pid`（可并入 `run_meta_json`） |
| v5   | 删除 `attempt` 的语义；列可保留但不再读写（SQLite 不支持安全删列）    |

规则：

- 迁移只 `CREATE TABLE IF NOT EXISTS` + `ensureColumn`，不重建表、不搬数据。
- 旧行缺新字段时按 `NULL` 解释；读取层不因缺字段报错。
- 新库直接建到当前版本；旧库逐列补齐。
- schema 高于本构建 → 拒绝启动（现状已实现），提示使用新构建或新数据目录。

## 5. 参数契约迁移

| 旧行为                     | 新行为                                             | 旧行处理                     |
| -------------------------- | -------------------------------------------------- | ---------------------------- |
| 无 `tonemap`               | 默认 `auto`；HDR 源自动转 SDR                      | 读取时补默认，不改哈希       |
| 无 `target_size_mb`        | 缺省即 CRF 路径                                    | 不变                         |
| HDR 源直接拒绝             | 默认转色调；`none` 才显式透传                      | 旧任务保持原结果，不重跑     |
| from-trial 沿用原哈希      | 重算 + `derived_params_hash`                       | 旧 render 不回填             |
| 失败 boot retry            | 不自动重试，重启即 `failed(interrupted)`           | 旧 `attempt > 1` 仅展示      |

## 6. 风险

| 风险                                   | 信号                                   | 应对                                             |
| -------------------------------------- | -------------------------------------- | ------------------------------------------------ |
| HDR 滤镜在某些构建缺失                 | doctor 报 `zscale`/`tonemap` missing   | 明确报错 + `tonemap:none` 逃生；不静默降级       |
| 两遍在硬件编码器上收益不稳             | 目标偏差常超 5%                        | 硬件编码器默认单遍；目标体积仅软件编码器两遍     |
| from-trial 重算使旧草稿哈希失效        | 确认时 `params_changed` 增多           | 草稿详情提示"参数契约已更新"，一键重建           |
| 删 `attempt` 语义影响旧界面            | 旧前端仍显示重试次数                   | 界面同批更新；不保留兼容层                       |
| MCP SDK 在 Bun 上不稳                  | tools/call 超时、流中断                | 手写 JSON-RPC 适配层；工具面不变                 |
| 单二进制体积                           | 发布包过大                             | 已知约 115 MB，本地工具可接受；不引入 Electron   |

## 7. 明确不做

- 不做内置 LLM、对话 UI、agent loop；AI 只走外部客户端 + MCP。
- 不做多用户、账号、远程访问；只回环。
- 不做自动重试与断点续编；失败即失败，重跑由人决定。
- 不做 VMAF（V1）；SSIM/PSNR 足够做试编码对比。
- 不做媒体库、标签、收藏等资产管理。
- 不做 Tauri/Electron 壳；单二进制 + 浏览器。
- 不做历史文档层：git 即历史，文档只有当前真相。

## 8. 完成定义

一个里程碑算完成，必须同时满足：

1. `spec.md` 对应条目全部有实现与契约测试；
2. 界面入口要么可用，要么不出现；
3. `bun test` 与类型检查通过；
4. 手工路径按 ffmpeg.md §13 跑通一次（涉及媒体时）；
5. 文档只改当前文件，不新增历史说明。
