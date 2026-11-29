# FFBeacon 实施计划

本文只回答"现在做到哪、下一步做什么"。目标行为以 [`spec.md`](spec.md) 为准；两者冲突时先改 spec 再改这里。代码布局见 [`design.md`](design.md)。

## 1. 当前状态（2026-11-28，M2 + M3 完成后）

已实现的是一条完整的试编码与交付闭环：

```
serve → 界面/CLI 拖入源 → probe → suggest 三档 或 显式参数/preset → trial
→ 队列执行 → 进度/日志 → 取消 → 渲染草稿 → 人确认 → 执行 → verify → 产物入库
```

| 能力                    | 状态 | 说明                                                                                                                                          |
| ----------------------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 单实例、端口、token     | 完成 | 回环、cookie、Origin 校验、端口回退                                                                                                           |
| probe / 媒体缓存        | 完成 | 归一化事实 + 缩略图；HDR 事实含 mastering/CLL                                                                                                 |
| doctor                  | 完成 | 编码器/滤镜/硬件，单帧验证，24h 缓存                                                                                                          |
| suggest / trial --auto  | 完成 | 三档候选与预估（质量/目标体积）；去重键含 suggest 版本                                                                                        |
| inspect / guide         | 完成 | 只读深视图；guide 由 ffmpeg.md 生成并随构建嵌入                                                                                               |
| trial                   | 完成 | 显式参数、preset、--auto、去重、组、并发槽位、--metrics                                                                                       |
| 参数契约 v2             | 完成 | tonemap、target_size_mb、advanced 白名单；契约版本 2                                                                                          |
| 直通复制                | 完成 | `video.mode=copy`；契约 4 / 编译器 4；新建页默认直通（2026-11-29）                                                                            |
| 内置预设扩充            | 完成 | 10 个种子预设（平台/教程/归档/省体积/直通）；启动补齐并刷新                                                                                   |
| HDR tonemap             | 完成 | auto/bt2390/hable/none；滤镜缺失 → filter_missing                                                                                             |
| 目标体积两遍            | 完成 | 码率推导、两遍执行、target_missed 判定                                                                                                        |
| from-trial 重算         | 完成 | derived_params_hash 审计；源变 → media_changed                                                                                                |
| 产物事实入库            | 完成 | done 后 probe 输出，写 output_media_id                                                                                                        |
| render 草稿 + 确认      | 完成 | params_hash 绑定、一次性、cookie-only                                                                                                         |
| runner                  | 完成 | -progress、进程树终止、日志、超时、child_pid 持久化与收割                                                                                     |
| 中断与重试              | 完成 | 重启残留 → failed(interrupted)；无自动重试                                                                                                    |
| verify                  | 完成 | 逐项 pass/warn/fail；faststart、可读、目标偏差                                                                                                |
| metrics                 | 完成 | --metrics 开关；SSIM/PSNR 300s 预算；计入去重指纹                                                                                             |
| raw                     | 完成 | 透传 + 审计日志                                                                                                                               |
| 预设                    | 完成 | 内置预设 + 界面/REST 增删改；内置不可改删；名称不区分大小写                                                                                   |
| pin                     | 完成 | pinned 字段、界面固定/取消；清理跳过固定产物                                                                                                  |
| 设置                    | 完成 | 白名单键、restart_required 提示                                                                                                               |
| SSE / 日志分页          | 完成 | snapshot + 增量                                                                                                                               |
| 界面（M4）              | 完成 | 场景式新建、History 路由、密集批表、浅色默认、自动三档入口                                                                                    |
| UI 暴露收口             | 完成 | M7：目标体积/指标入口、参数摘要、guide/doctor 入口、文案修正（2026-11-29）                                                                    |
| 单二进制                | 完成 | build:exe；web 与 guide 嵌入；exe 冒烟通过（/、/guide、contract 3）                                                                           |
| 探测与缓存              | 完成 | 采样指纹；旧指纹只重算哈希不重跑 ffprobe；UNC 60s 超时；批次并发 6                                                                            |
| 目录与批量排序          | 完成 | `Intl.Collator`：数字感知 + 中文拼音序，目录优先；不绑定具体目录                                                                              |
| 代码去债（职责/数据流） | 完成 | 勾选解耦、重复合并、死代码清理、页面/选择器拆分、TaskDialog hooks、CLI 分层、参数校验单源；runner 经复查保持组合根（策略已在 metrics/ffmpeg） |
| 批量勾选                | 完成 | 文件夹探测默认全选，可逐条取消/全不选；仅勾选文件进入预览、入队与“本次任务”（2026-11-29）                                                     |
| 选择器快捷目录          | 完成 | 桌面/文档/视频/下载/图片（含 OneDrive 重定向），盘符列在其后                                                                                  |
| 临时文件                | 完成 | 队列清理入口；`GET /api/tmp` 展示占用与上限；固定产物保留                                                                                     |
| 无 web 降级             | 完成 | 资产缺失仍启动；`/` 占位页（200）；`web_assets:false`；不自动开窗（2026-11-29）                                                               |
| core 更名               | 完成 | `apps/core`（`@ffbeacon/core`），脚本/文档一次迁移（2026-11-29）                                                                              |
| ffmpeg 一键获取         | 完成 | 源+镜像探测、sha256、原子替换、免重启；仅 Windows（2026-11-29）                                                                               |
| 桌面窗口形态            | 完成 | Edge/Chrome `--app` 窗口，回退默认浏览器；`FFBEACON_OPEN=browser` 强制浏览器                                                                  |
| MCP 适配                | 完成 | `/mcp` Streamable HTTP；11 工具；防漂移测试；mcp-audit.log（2026-11-29）                                                                      |
| 发布检查                | 完成 | `bun run smoke`（exe/source/`--no-ffmpeg`/`--sample`）：契约、界面、指南、缺 ffmpeg、probe→trial→verify→草稿                                  |
| ffmpeg 缺失引导         | 完成 | 横幅“一键获取”+ 设置卡片三态轮询；`smoke --no-ffmpeg` 验证启动不受影响                                                                        |
| 视觉升级（M9）          | 完成 | 队列概览+批量选择、新建三步、空状态入口、间距/标题统一（2026-11-29）                                                                          |

计划里凡标"未做"的，界面不应提前暴露入口。

## 2. 里程碑

### M2：契约补齐（参数与事实）

目标：`spec.md` §3、§4 全部可执行；数据库与参数契约各升一版。

| #   | 工作项            | 验收                                                                                       | 触点                          |
| --- | ----------------- | ------------------------------------------------------------------------------------------ | ----------------------------- |
| 1   | 参数 v2           | `tonemap`、`target_size_mb` 进入 Zod；旧参数仍可解析                                       | `packages/contract/params.ts` |
| 2   | 参数契约版本      | `params_contract` +1；旧行读取时按旧契约解释，不重算历史哈希                               | `contract/constants.ts`、DB   |
| 3   | HDR 事实补全      | `media.facts` 补 mastering_display / max_cll 摘要；界面显示 HDR 标记                       | `ffprobe-run.ts`、`web`       |
| 4   | tonemap 编译      | `auto/bt2390/hable/none` 四值；滤镜缺失 → `filter_missing`；链见 ffmpeg.md §4              | `packages/ffmpeg`             |
| 5   | 目标体积两遍      | `target_size_mb` 触发两遍；码率 ≤ 0 → `parameter_invalid`；偏差 > 5% → `target_missed`     | compiler、runner              |
| 6   | from-trial 重算   | 确认时用当前契约重算 `params_hash`；`derived_params_hash` 记录审计；源变 → `media_changed` | service                       |
| 7   | 产物事实          | `done` 后 probe 输出，写 `output_media_id`；失败 → `output_unprobed` 警告                  | runner、repo                  |
| 8   | 取消 `attempt`    | 删字段与 boot retry；重启残留 → `failed(interrupted)`                                      | DB 迁移                       |
| 9   | pid 持久化 + 收割 | spawn 后写 `child_pid`；启动时按 pid 判活并清理；平台差异见 spec §6.3                      | runner、process.ts            |
| 10  | metrics 选项      | `trial --metrics`；SSIM/PSNR；300s 预算；计入指纹                                          | runner、metrics 模块          |
| 11  | 清理 pin          | `pinned` 字段；界面 pin；启动/关闭/手动清理跳过                                            | DB、service、web              |
| 12  | 迁移              | schema +1；幂等 `ensureColumn`；旧库可升级，不丢任务                                       | `db.ts`                       |

M2 的测试：编译器纯函数快照（含 HDR/奇数/两遍）、参数契约双版本解析、迁移前后行读取、runner 取消与中断、pid 收割（伪造 pid）。

### M3：候选与诊断面

| #   | 工作项         | 验收                                                           |
| --- | -------------- | -------------------------------------------------------------- |
| 1   | `suggest`      | `--media/--source` + 可选目标体积；2–3 档含预估与理由；只读    |
| 2   | `trial --auto` | 与 `suggest` 同源候选；去重键包含 `auto` 版本                  |
| 3   | `inspect`      | 只读深度视图，不写 `media`；`--section` 可重复                 |
| 4   | `guide`        | 嵌入文本；与 ffmpeg.md 同源生成                                |
| 5   | verify 补全    | faststart、目标偏差、逐项 pass/warn/fail；`verify_failed` 语义 |
| 6   | 预设写入收尾   | 增删改已完成；补 `builtin` 不可改与名称大小写唯一的界面提示    |
| 7   | 设置页补全     | 白名单键、`restart_required`、告警展示                         |

### M4：界面收口

| #   | 工作项       | 验收                                                      |
| --- | ------------ | --------------------------------------------------------- |
| 1   | 场景式首页   | 拖入 → 事实 → 候选 → 试编码 → 对比 → 渲染，一条路径可走完 |
| 2   | History 路由 | 列表/详情/对比用真实路由；刷新可恢复                      |
| 3   | 密集批表     | 稳定顺序、批量选择、异常内联标记（见用户偏好）            |
| 4   | 浅色默认     | 暗色为持久化选项；token 一致                              |
| 5   | 空/错/进行中 | 每个状态有明确文案与下一步动作；不静默吞警告              |
| 6   | 大目录       | fs 浏览分页 1000；缩略图异步，不阻塞列表                  |

### M5：AI 接入面

| #   | 工作项              | 验收                                                                                                           |
| --- | ------------------- | -------------------------------------------------------------------------------------------------------------- |
| 1   | capability 单一来源 | 注册表（contract/mcp.ts）驱动 MCP schema；与 CLI `COMMAND_SPECS` 的防漂移测试；REST 契约仍以 spec 为准         |
| 2   | MCP 适配            | Streamable HTTP（Bearer，会话 30min 清理）；粗粒度工具；长任务返回 id；mcp-audit.log                           |
| 3   | 工具集              | `probe`、`doctor`、`suggest`、`trial`、`status`、`show`、`log`、`verify`、`render`（草稿）、`cancel`、`schema` |
| 4   | 闸门                | MCP 只能建草稿；确认端点仅 cookie；工具描述不承担强制                                                          |
| 5   | 无 AI 基线          | 不装任何客户端也完成 M2–M4 的全部路径                                                                          |

MCP 的前提是 M2 的参数与事实稳定；在 M2 完成前不写适配器，避免 schema 返工。

### M6：分发

| #   | 工作项      | 验收                                                                               |
| --- | ----------- | ---------------------------------------------------------------------------------- |
| 1   | 单二进制    | `bun build --compile --asset ./embed`；干净 Windows 可启动                         |
| 2   | ffmpeg 策略 | BYO + doctor 自检；缺什么明确列出                                                  |
| 3   | 版本与升级  | 构建标识、schema 兼容检查、降级拒绝                                                |
| 4   | 发布检查    | 冒烟脚本：启动 → probe → trial(copy) → verify；render 只建草稿（确认闸门不自动化） |

### M7：界面与能力暴露收口（来源：2026-11-28 UI 走查）

目标：凡是契约里已存在的能力，界面要么有入口，要么有诚实解释；三档试编码在列表里可分辨。

| #   | 工作项               | 验收                                                                       | 触点                                 |
| --- | -------------------- | -------------------------------------------------------------------------- | ------------------------------------ |
| 1   | 目标体积入口         | 压缩方式三档 CRF/目标码率/目标体积；目标体积需已知时长，误差随片长增大     | `params-editor`（契约已有字段）      |
| 2   | 指标开关 + 文案      | 新建页可勾选"测量画质指标"；未测量时文案为"创建时未开启"，与几何不匹配区分 | `trial-form`、`task-dialog`          |
| 3   | 参数摘要             | `TaskSummary.params_label` 服务端生成；队列行/详情页/对照页共用            | contract、repo、`task-queue`、详情页 |
| 4   | 三档创建失败保上下文 | 自动三档弹窗失败时不关闭，错误内联展示                                     | `trial-form`                         |
| 5   | guide 入口           | 参数编辑器旁 + `/guide/:section` 路由渲染 embed 分片；未构建时不出现       | `static.ts`、web 路由（marked 渲染） |
| 6   | doctor 入口          | 设置 FFmpeg 组"检测本机能力"；probe 失败提示带跳转；三态卡片               | `settings-dialog`、`source-panel`    |
| 7   | 理由中文化           | suggest `reason_code` 受控枚举；界面映射中文，英文原文留 title             | contract、`suggest.ts`、弹窗         |
| 8   | AI 建议示例          | "插入示例 / 复制当前参数"按钮；字段错误 reason 映射中文                    | `ai-import-dialog`                   |
| 9   | 清理文案一致         | 两个范围说明补"固定产物始终保留"；可选影响预览（N 个文件 · X MB）          | `cleanup-dialog`                     |
| 10  | HDR 提示             | 选中 HDR 源时提示将自动 tonemap，链接到 ffmpeg.md §4                       | `trial-form`                         |
| 11  | 杂项                 | "应用 {n} 项"空标签、对照"当前"徽标、空状态入口收敛、编译构建字段折叠      | 各组件                               |

M7 测试：`params_label` 生成快照（三种压缩方式 + 直通）、`reason_code` 枚举与去重版本联动、guide 路由 404 行为。

### M8：分发与形态

| #   | 工作项          | 验收                                                                         | 触点                         |
| --- | --------------- | ---------------------------------------------------------------------------- | ---------------------------- |
| 1   | core 更名       | `apps/ffbeacon` → `apps/core`（包 `@ffbeacon/core`）；脚本/文档引用一次迁移  | 目录、根 scripts、docs       |
| 2   | 无 web 降级     | 资产缺失时 serve 正常启动；`/` 返回内置占位页；JSON 信封 `web_assets:false`  | `serve.ts`、`app.ts`         |
| 3   | ffmpeg 一键获取 | spec §5.8 全流程；sha256 不符删包重试；安装后 doctor 立即可用                | 新 service、`ffmpeg-path.ts` |
| 4   | 桌面窗口        | Edge/Chrome app 模式优先，回退默认浏览器；`FFBEACON_OPEN=browser` 强制浏览器 | `serve.ts`                   |
| 5   | 打包冒烟        | build:exe 后：无 ffmpeg 环境可启动并显示"获取"卡片而非报错                   | dist 冒烟                    |

### M9：视觉升级（场景驱动，来源：2026-11-29 用户反馈）

原则见 design.md §7.1。不做装饰性改版，每项对应一个场景问题。

| #   | 工作项           | 验收                                                                |
| --- | ---------------- | ------------------------------------------------------------------- |
| 1   | 队列首屏概览     | 运行/排队/异常/临时占用一眼可见；批量选择仅在选中时出现             |
| 2   | 新建页步骤感     | 选源→参数→确认分段清楚；默认直通+预设；高级项折叠；错误就地         |
| 3   | 全站排版与空状态 | 字阶/间距/等宽使用统一；空状态给可执行入口；390/768/1440 无横向滚动 |

M9 依赖功能稳定（M7/M8 已定），可与 M5/M8#3 并行。

## 3. 顺序与依赖

```
M2（参数/事实）
  ├── M3（suggest 依赖源特征；verify 依赖产物事实）
  ├── M4（界面依赖 M2/M3 的字段）
  └── M5（MCP schema 依赖稳定契约）
M6 可并行，但发布卡在 M2 + M4
M7（界面收口）依赖已完成的契约能力，可立即动工
M8 依赖 M7 的 doctor/guide 入口；更名（M8#1）先行，其余可并行
```

- M2 内部先做 1–4（参数、HDR），再做 5–7（体积、重算、产物），最后 8–12（迁移、pid、metrics、pin）。
- 每个工作项合入前必须有对应契约测试；没有测试的字段不进 `schema` 输出。

## 4. 数据库迁移

| 版本 | 变更                                                                                      |
| ---- | ----------------------------------------------------------------------------------------- |
| v4   | `attempt`、`run_meta_json`（现状）                                                        |
| v5   | `pinned`、`output_media_id`、`derived_params_hash`、`child_pid`（可并入 `run_meta_json`） |
| v5   | 删除 `attempt` 的语义；列可保留但不再读写（SQLite 不支持安全删列）                        |

规则：

- 迁移只 `CREATE TABLE IF NOT EXISTS` + `ensureColumn`，不重建表、不搬数据。
- 旧行缺新字段时按 `NULL` 解释；读取层不因缺字段报错。
- 新库直接建到当前版本；旧库逐列补齐。
- schema 高于本构建 → 拒绝启动（现状已实现），提示使用新构建或新数据目录。

## 5. 参数契约迁移

| 旧行为                | 新行为                                   | 旧行处理                 |
| --------------------- | ---------------------------------------- | ------------------------ |
| 无 `tonemap`          | 默认 `auto`；HDR 源自动转 SDR            | 读取时补默认，不改哈希   |
| 无 `target_size_mb`   | 缺省即 CRF 路径                          | 不变                     |
| HDR 源直接拒绝        | 默认转色调；`none` 才显式透传            | 旧任务保持原结果，不重跑 |
| from-trial 沿用原哈希 | 重算 + `derived_params_hash`             | 旧 render 不回填         |
| 失败 boot retry       | 不自动重试，重启即 `failed(interrupted)` | 旧 `attempt > 1` 仅展示  |

## 6. 风险

| 风险                            | 信号                                 | 应对                                                                    |
| ------------------------------- | ------------------------------------ | ----------------------------------------------------------------------- |
| HDR 滤镜在某些构建缺失          | doctor 报 `zscale`/`tonemap` missing | 明确报错 + `tonemap:none` 逃生；不静默降级                              |
| 两遍在硬件编码器上收益不稳      | 目标偏差常超 5%                      | 硬件编码器默认单遍；目标体积仅软件编码器两遍                            |
| from-trial 重算使旧草稿哈希失效 | 确认时 `params_changed` 增多         | 草稿详情提示"参数契约已更新"，一键重建                                  |
| 删 `attempt` 语义影响旧界面     | 旧前端仍显示重试次数                 | 界面同批更新；不保留兼容层                                              |
| MCP SDK 在 Bun 上不稳           | tools/call 超时、流中断              | 手写 JSON-RPC 适配层；工具面不变                                        |
| ffmpeg 官方源国内可达性差       | 一键获取下载失败或极慢               | 主源 + 备用镜像竞速探测（Range 0-0）；失败保留 BYO 指引，不阻塞其余功能 |
| 单二进制体积                    | 发布包过大                           | 已知约 112 MB，本地工具可接受；不引入 Electron                          |

## 7. 明确不做

- 不做内置 LLM、对话 UI、agent loop；AI 只走外部客户端 + MCP。
- 不做多用户、账号、远程访问；只回环。
- 不做自动重试与断点续编；失败即失败，重跑由人决定。
- 不做 VMAF（V1）；SSIM/PSNR 足够做试编码对比。
- 不做媒体库、标签、收藏等资产管理。
- 不做 Tauri/Electron 壳；窗口用浏览器 app 模式（M8），控制台窗口保留。
- 不做历史文档层：git 即历史，文档只有当前真相。

## 8. 完成定义

一个里程碑算完成，必须同时满足：

1. `spec.md` 对应条目全部有实现与契约测试；
2. 界面入口要么可用，要么不出现；
3. `bun test` 与类型检查通过；
4. 手工路径按 ffmpeg.md §13 跑通一次（涉及媒体时）；
5. 文档只改当前文件，不新增历史说明。
