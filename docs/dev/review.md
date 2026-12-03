# 代码与架构审查意见单（当前活跃：M10 整改清单）

- 对应轮次：[r01-full-audit.md](rounds/r01-full-audit.md)（已合并 [r02](rounds/r02-architecture-redesign.md) 提出的 `-tag:v hvc1` 与 `packages/ffmpeg` 命令收口要求）。
- 使用规则：本文件是 **架构与审查 AI** 交付给 **执行 AI** 的当前活跃核销单。每完成并验证一项后勾选 `[x]`；整轮闭环后总结归档进 `rounds/` 并开启下一轮。

---

## 一、Contract 与 FFmpeg 编译器（M10-A）

- [ ] **1. `inferBitDepth` 误判 8-bit `nv12` / `nv16`**
  - 位置：`packages/ffmpeg/src/probe.ts:173-183`
  - 问题：正则 `/(9|10|12|14|16)(?:le|be)?$/` 把 `nv12` 识别为 12-bit、`nv16` 识别为 16-bit，导致 `detectHdr` 与 `compileTrial` 误判。
  - 修复：显式白名单/精确匹配像素格式后缀，排除 `nv12`/`nv16`/`nv21` 等 8-bit 格式，并补充单测。
- [ ] **2. SAR ≠ 1 缩放使用 `-2` 导致纵横比畸变 & MP4 HEVC 缺失 `-tag:v hvc1`**
  - 位置：`packages/ffmpeg/src/compiler.ts:387-396`
  - 问题：输出 `scale=trunc(iw*sar/2)*2:-2`（未按 `ffmpeg.md §3.1` 用 `trunc(ih/2)*2`），且与目标分辨率共存时串联两个 `scale`；MP4 封装 HEVC 未统一加 `-tag:v hvc1` 导致 Apple/QuickTime 黑屏风险。
  - 修复：修正公式并合并为单一 `scale` 表达式 + `setsar=1`，为 `mp4 + hevc` 补齐 `-tag:v hvc1`，更新编译器快照测试。
- [ ] **3. `target_size_mb` 码率推导三重偏差**
  - 位置：`apps/core/src/server/service/params.ts:32`、`packages/ffmpeg/src/compiler.ts:531-536, 601-622`、`packages/contract/src/params.ts:435-446`
  - 问题：(a) `audio.mode=copy` 直接把 bps 当 kbps 传给 `source_audio_bitrate_kbps`（未 `/ 1000`）；(b) 硬编码取 `facts.audio[0]` 忽略 `audio.track`；(c) 无音轨源仍扣除 `128 kbps` 且输出无效 `-c:a`/`-b:a`/`-ac`；(d) 校验期未按 `trim` 后有效时长计算。
  - 修复：四处口径统一，补充对应边界单测。
- [ ] **4. `advanced` 白名单按编码器严格校验**
  - 位置：`packages/contract/src/params.ts:376-387`
  - 问题：仅检查了 `profile` 与 `tune` 存在性（且仅限 `h264|hevc`），`level`/`gop`/`bframes`/`refs` 未按具体编码器校验。
  - 修复：按软/硬编码器能力表补全校验与清晰错误提示。
- [ ] **5. 消除映射常量多处重复并收口全部 FFmpeg 命令拼装**
  - 位置：`packages/contract/src/params.ts:105-131` vs `packages/ffmpeg/src/capabilities.ts:14-18` / `compiler.ts:167-178`，以及 `apps/core/src/server/service/{metrics,thumbnail,doctor}.ts`
  - 修复：(a) 将 `metrics`（SSIM/PSNR）、`thumbnail`（抽帧）、`doctor`（单帧探测）及未来 `inspect`（关键帧/码率探测）的命令生成函数统一迁入 `packages/ffmpeg`，消除 `service/` 中散落的手写 ffmpeg flags；(b) 增加 `contract ↔ ffmpeg` 映射常量防漂移单测。

---

## 二、Server、Runner 与核心 Service（M10-B & M10-C）

- [ ] **6. `tmp.ts` 误删运行中 `.partial` 文件 & 清理盲区**
  - 位置：`apps/core/src/server/service/tmp.ts:52, 76-78, 216`、`apps/core/src/infra/paths.ts:84`
  - 问题：`.partial` 文件以 `.` 开头使 `indexOf('.') === 0` 取错 taskId，导致清理器误把运行中产物当孤儿；未清理 `tmp/thumbs/` 与 `tmp/passlogs/`；`mode=all` 未立即清孤儿日志。
  - 修复：正确剥离前导 `.` 解析 taskId，纳入 `thumbs`/`passlogs` 清理并完善 `tmp.test.ts`。
- [ ] **7. `runner.ts` 提交顺序竞态、度量 pid 与两遍日志污染**
  - 位置：`apps/core/src/server/runner.ts:346, 441, 529-532, 581-622, 677-701, 757-792`、`apps/core/src/infra/process.ts:70-98`
  - 修复：(a) `finishTaskDone` CAS 成功后再 `commitOutput`；(b) `measuring` 写对 `phase` 并落库 `child_pid`；(c) Pass 1 上报 0–0.45 进度且不写入 `task.log`；(d) `finally` 统一清理 `.log`/`.mbtree`/`.cutree` passlog；(e) Windows 改异步进程树终止并严守 10s `unreleased` 单槽限制。
- [ ] **8. `metrics.ts` HDR 二次 tonemap 与跨分辨率违约**
  - 位置：`apps/core/src/server/service/metrics.ts:20-62`
  - 修复：HDR tonemap 链仅加在源流 `[0:v]`，禁止再加到已转码输出 `[1:v]`；输出与源显示分辨率不一致时跳过测量写 `null`；失败/超时写 `metrics_unavailable` 警告。
- [ ] **9. `verify.ts` 缓存复用与校验准确性**
  - 位置：`apps/core/src/server/service/verify.ts:93-94, 130-140, 154, 165-172`
  - 修复：优先复用 `output_media_id`；HDR `tonemap:none` 按 `yuv420p10le` 预期核验；非 mp4 / `faststart=false` 输出 `ok: null` 检查项；裁剪任务按有效时长与关键帧对齐宽容度核验。
- [ ] **10. `suggest.ts` 死锁与预设崩溃**
  - 位置：`apps/core/src/server/service/suggest.ts:21-38, 105-188, 201, 247-257`
  - 修复：支持按 `doctor` 能力建议 HEVC/AV1/已验证硬件编码器；与 `--preset` 组合时不覆盖破坏容器/10-bit/码控互斥；修复 `target_size_mb = 1` 重复档与 `estimateSeconds`。
- [ ] **11. `doctor.ts`、错误归因与 exe 编译 commit**
  - 位置：`apps/core/src/server/service/doctor.ts:326-335`、`packages/ffmpeg/src/capabilities.ts:22`、`apps/core/src/server/runner.ts:1084-1118`、`apps/core/src/server/service/ffmpeg-install.ts:182-204`、`apps/core/src/infra/build.ts:14`
  - 修复：单帧试编改为 `256x144`（命令构造迁入 `packages/ffmpeg`）；`REQUIRED_FILTERS` 补全 `ssim`/`psnr`；补齐 `ffmpeg.md` §8 错误归因规则；为 `pickSource`/`downloadZip` 加超时；新增 `scripts/build-exe.ts` 在编译 exe 时注入真实 `FFBEACON_BUILD_COMMIT`。
- [ ] **12. 服务端分层越界与索引对齐**
  - 位置：`apps/core/src/server/routes/{events,pin,presets,ffmpeg-install,review,tasks}.ts`、`apps/core/src/server/app.ts:251-275, 419-465`、`apps/core/src/server/service/presets.ts:69-147`、`apps/core/src/server/repo/tasks.ts:172-256`、`apps/core/src/server/db.ts:57-64`
  - 修复：路由/装配层全面下沉 `service/`；`pin` 触发 `events.publishTask`；`presets` 写操作更新 `seq` 且与表约束同为 `COLLATE NOCASE`；`app.ts` 按 `(method, path)` 绑定鉴权中间件；`db.ts` 建表/加列成功后更新 `schema_version` 并补索引。

---

## 三、CLI 与 MCP（M10-D）

- [ ] **13. `commander.ts` 与 `main.ts` 参数校验修复**
  - 位置：`apps/core/src/cli/commander.ts:12-48, 92-98`、`apps/core/src/main.ts:63-69, 99-136`
  - 修复：改用 `new Argument(...)` + `.argParser()` + `.default()` 修复位置参数校验被忽略问题；补全 `serve` 的 `start` 别名及根命令 `--port`/`--no-open`/`--portable` 与 `.allowExcessArguments(false)`；`mayTakeValue` 排除 `-h`/`-v`；`optionNameMatches` 统一 kebab-case 匹配。
- [ ] **14. CLI 信封、超时与边界规范化**
  - 位置：`apps/core/src/cli/actions.ts:297-339, 413-419, 734-777, 843-844, 926, 983-988, 1053-1097`、`apps/core/src/cli/request.ts:48-61`、`apps/core/src/cli/print.ts`
  - 修复：`config path` 遵守 `--json`/非 TTY 信封并支持 `--portable`；`callServer` 将 `TimeoutError` 映射为 `timeout`（exit 4）；拒绝负超时/非正 interval 与显式空串；非 JSON 模式输出服务端 `warnings`；`infoAction` 复用 `callServer`；`actions.ts` 文本打印全部迁入 `print.ts`（且 `print.ts` 仅写 stdout）。
- [ ] **15. `mcp/server.ts` 生命周期与契约对齐**
  - 位置：`apps/core/src/mcp/server.ts:20-62, 121-153, 198-241`
  - 修复：过期/非法会话清理调用 `transport.close()` 与 `server.close()`；自调用 `fetch` 加超时与非 JSON 错误处理；前置 Zod 校验缺参；`cancel` 与 `schema` 返回标准 §1.2 信封。

---

## 四、Web 网页与交互（M10-E）

- [ ] **16. 信息正确性与计算 Bug 修复（部分已在 UX 升级收口）**
  - 已完成：`source-panel.tsx` 修正过期 HDR 文案并新增 `bpp` 压缩评估与点击行预览；`task-queue.tsx` 修复 SSIM 死代码；`run-panel.tsx` 修复并发计数写死 `1`；`compare-dialog.tsx` 补充原片基准条与 `<video onError>` 缩略图降级；`task-dialog.tsx` 修正产物预览失败提示。
  - 待办：`lib/paramsDraft.ts` 补齐 `target_size_mb`、`video.hwaccel`、`video.tonemap`，修复 `{params:null}` 与 `copy` 模式覆写 Bug。
- [ ] **17. 样式、溢出与导航修复（部分已完成）**
  - 已完成：`index.css` `.stage` 边框改用 `var(--border)` 并补齐 `prefers-reduced-motion`；`source-picker.tsx` 工具栏 `flex-wrap`；`params-editor.tsx` CRF 输入框描边、滑杆空值守卫与顶部双分支策略卡；`App.tsx` 顶栏工作区导航。
  - 待办：`pages/new-page.tsx` / `components/trial-form.tsx`（guide 链接改为 SPA 内导航并持久化草稿）。
- [ ] **18. 组件取数收拢与单一来源**
  - 位置：`apps/web/src/components/*` 与 `apps/web/src/hooks/*`、`lib/format.ts`、`lib/taskPhase.ts`
  - 修复：补齐 `useTaskReview`、`useCompareGroup`、`useTaskLog`、`usePresets`、`useSettings`、`useDoctor` 等 hooks，移除组件内直接调用 `api.ts`；全站状态徽标收拢至 `lib/taskPhase.ts`，码率/时间格式化收拢至 `lib/format.ts`；`CleanupDialog` 复用 `App.tsx` 传入的 `tmpUsage`。
- [ ] **19. 机械化架构边界守卫单测（防止后续回归漂移）**
  - 位置：新增 `apps/core/test/architecture-boundaries.test.ts`（或各包对应测试）
  - 要求：静态扫描源码 `import` 与危险模式，自动化断言以下五条红线永远成立：(a) `server/routes/**` 零导入 `db`/`repo`/`store`；(b) `cli/**` 零反向导入 `server/`（除 `serve` 启动）；(c) `apps/core/src/**` 零手写 FFmpeg/FFprobe 参数表（M10-A 完成后）；(d) `web/src/{components,pages}/**` 零导入 `lib/api`；(e) `packages/contract/src/**` 零依赖 `node:*`/`bun:*`/`react`。
