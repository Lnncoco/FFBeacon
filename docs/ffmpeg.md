# FFBeacon 的 FFmpeg 编译映射与调试规约

本文定义 FFBeacon 如何把上层便捷参数编译为最终 `ffmpeg` / `ffprobe` 原生命令行、推导理由追踪以及失败错误归因。**通用的多媒体压缩原理、编码器取舍与原版 FFmpeg 参数知识请查阅独立领域知识库 [`ffmpeg-knowledge.md`](ffmpeg-knowledge.md)**（AI 可通过 `ffbeacon knowledge` / `GET /api/knowledge` 直接读取）。契约在 [`spec.md`](spec.md)，代码布局在 [`design.md`](design.md)。

## 1. 定位与薄映射原则

- **少层透明编译**：避免多层隐式重写导致“参数写错了都不知道在哪一层被改掉”。CLI 扁平快捷参数与 UI 草稿先归一为 `ParamsInput`，再由 `packages/ffmpeg` 一次性编译为最终 `argv[]` 与逐项解释的 `compile_trace[]`。
- **便捷层 + 受控原生直通（`native_flags`）**：常用 80% 需求通过 `codec`/`quality`/`bitrate`/`target_size_mb`/`speed`/`resolution`/`slice` 表达；精细调优参数（如 `-x265-params`、`-rc-lookahead` 等）允许经 `video.native_flags` / `audio.native_flags` 原生数组直通（仅拦截 `-i`、输出覆盖、`-f` 等结构破坏参数），无需为每个 FFmpeg 旗标跨层改造四套 schema。
- **能力真源与运行时校准**：编码器支持情况以运行时 `doctor` 快照为准；静态能力目录唯一归属于 `packages/ffmpeg`，其他包不得维护第二份映射字典。
- 目标 ffmpeg 版本：7.x 及以上；`doctor` 记录实际版本，低于 6.0 时启动警告。

## 2. 源特征 → 参数策略

`probe` 归一化后的源特征决定初始参数；用户显式传入的参数优先。

| 源特征                       | 判定                                                         | 默认处理                                                                   |
| ---------------------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------- |
| 旋转 90°/270°                | side data `rotate` 或 display matrix                         | 目标宽高交换；依赖 ffmpeg 5+ 默认 autorotate                               |
| VFR                          | `r_frame_rate != avg_frame_rate` 显著                        | 保原时长，输出恒定帧率并记 `vfr_converted`                                 |
| SAR ≠ 1                      | `sample_aspect_ratio` 非 `1:1`                               | 按显示宽高缩放；奇数修正见 §3                                              |
| 奇数宽高                     | 目标宽或高为奇数                                             | `trunc(w*sar/2)*2:trunc(ih/2)*2` 修正并记 `dimensions_adjusted`            |
| HDR（PQ / HLG）              | `color_transfer` ∈ {smpte2084, arib-std-b67}                 | `tonemap: auto` 默认转 SDR，见 §4                                          |
| 10-bit（p010 / yuv420p10le） | 仅识别真实高位深像素格式（排除 `nv12`/`nv16` 等 8-bit 布局） | 默认输出 8-bit `yuv420p`；显式 `pixel_format` 才保留 10-bit（h264 不支持） |
| 多音轨                       | `audio` 流 > 1                                               | 默认首轨并重编码为容器默认音频；`audio.track` 选择其一，无“全带”参数       |
| 字幕轨                       | `subtitle` 流存在                                            | 默认 `subtitles: none`；`copy` 需容器支持                                  |
| 章节                         | `chapters` 非空                                              | 默认保留（`-map_chapters 0`）                                              |
| 超长（> 4 小时）             | `duration`                                                   | 建议先用 `trial --slice` 试测或 `trim`；不自动分段                         |

源探测失败不进入编译，返回 `input_unreadable` 或 `input_incomplete`。字段命名见 [`spec.md`](spec.md) §3.1。

## 3. 尺寸、裁剪与快速切片

### 3.1 缩放

```text
未指定分辨率，且 SAR = 1：不缩放，只做奇数修正（trunc(iw/2)*2:trunc(ih/2)*2）
未指定分辨率，且 SAR ≠ 1：scale=trunc(iw*sar/2)*2:trunc(ih/2)*2,setsar=1
指定短边（如 1080p）：与 SAR 合并为单一 scale 表达式（按显示宽高比计算目标偶数宽高），不再串联双 scale 或对非方形 SAR 使用 -2
```

- 只缩不放：目标大于源时保持源尺寸。
- 禁止对非 `1:1` SAR 使用 `-2`（FFmpeg `-2` 仅按存储像素比例计算另一边，会二次乘算或漏除 SAR 导致画面拉伸）。
- `scale` 之后若 SAR 仍非 1，加 `setsar=1`，避免播放器二次拉伸。
- 奇数修正在**编译期**完成，不靠编码失败后补救。

### 3.2 裁剪与时间（`trim`）

- `trim.start_ms` / `trim.end_ms` / `trim.duration_ms` 换算为输入侧 `-ss`（放在 `-i` 之前）与 `-t`（放在 `-i` 之后或输出侧），先快速跳到前置关键帧再执行解码。
- 重编码模式下现代 FFmpeg 默认启用 `-accurate_seek`：内部只解码前置关键帧到目标时间点之间的少量帧并丢弃，兼顾毫秒级跳转速度与帧精确起切。
- `video.mode = copy` 模式下无法使用 `-accurate_seek`，起点会锁定至最近前置 I 帧（因此实际时长可能略长于指定值，属于无损流复制的固有特性）。

### 3.3 快速切片试编（`trial.slice`）

`trial` 支持试编专属采样切片，不进入交付 `params_hash`：

- **单段切片**（`start` / `mid` / `at`）：输入侧 `-ss <start> -i <src> -t <duration>`，只编短片段（默认 10s）。重编码时自动启用 `-accurate_seek`；若源视频极短（`duration_ms <= slice.duration_ms`），自动降级为整片编码。
- **多点代表采样（推荐用于 AI 推断，`multi`，如 `3x10s`）**：同一文件不同片段的码率差异在实测中可达 **64%**，单段取样极易偏高或偏低。多点采样避开片头片尾，在 20% / 50% / 80% 位置各取 `duration`（通过多输入 `-ss t_1 -t d -i src ...` + `concat=n=k:v=1:a=1`，无音轨时 `a=0`），合并为单个可预览试编产物，避免写零散中间碎片。
- **全片外推**：切片试编完成后，按 `slice_bytes * (source_duration_ms / actual_slice_duration_ms)` 与 `elapsed_ms * (source_duration_ms / actual_slice_duration_ms)` 计算外推体积与耗时，明确标记 `estimated: true`。

## 4. HDR 与色调映射

### 4.1 判定

HDR 源满足任一：

- `color_transfer = smpte2084`（PQ）或 `arib-std-b67`（HLG）；
- `color_primaries = bt2020` 且真实位深 ≥ 10（`nv12`/`nv16` 等 8-bit 半平面格式明确排除）。

`probe` 把 `transfer`、`primaries`、`mastering_display` 摘要、`max_cll` 写进 `media.facts`。

### 4.2 滤镜链

`tonemap` 取值决定行为：

| 值       | 行为                                                 |
| -------- | ---------------------------------------------------- |
| `auto`   | HDR 源 → 执行 §4.3 链；SDR 源 → 无操作（默认）       |
| `none`   | 不转色调，保留 HDR 元数据；记 `hdr_tonemap_disabled` |
| `bt2390` | 用 BT.2390 曲线                                      |
| `hable`  | 用 Hable 曲线                                        |

### 4.3 默认链（zscale）

```text
zscale=t=linear:npl=100,
format=gbrpf32le,
zscale=p=bt709,
tonemap=tonemap=hable:desat=0,
zscale=t=bt709:m=bt709:r=tv,
format=yuv420p
```

- `bt2390` 只替换 `tonemap=tonemap=bt2390`。
- 目标为 10-bit 时末段 `format=yuv420p10le`。
- 度量时该链**仅应用在源参考流 `[0:v]` 上**，已转码为 SDR 的输出流 `[1:v]` 严禁再走一遍 tonemap 链。

### 4.4 缺失与失败

- `doctor` 检查 `zscale`、`tonemap` 滤镜与 `gbrpf32le` 支持。
- HDR 源 + `tonemap != none` + 滤镜缺失 → `filter_missing`，提示改装 ffmpeg 或显式 `tonemap: none`。
- HDR 源 + `tonemap: none` + 目标编码器/容器不支持 HDR 元数据 → `hdr_unsupported`。
- 滤镜链执行失败归 `ffmpeg_failed`，stderr 尾部保留；不静默改成 SDR 重跑。

## 5. 编码器矩阵

### 5.1 软件编码器

| 编码器     | `codec` | 质量参数          | 常用范围 | 速度参数                       | 10-bit                 |
| ---------- | ------- | ----------------- | -------- | ------------------------------ | ---------------------- |
| libx264    | `h264`  | `-crf`            | 0–51     | `-preset ultrafast…veryslow`   | 构建支持时 yuv420p10le |
| libx265    | `hevc`  | `-crf`            | 0–51     | 同上 + `-x265-params`          | yuv420p10le            |
| libsvtav1  | `av1`   | `-crf`            | 0–63     | `-preset 0–13`                 | yuv420p10le            |
| libvpx-vp9 | `vp9`   | `-crf` + `-b:v 0` | 0–63     | `-deadline good -cpu-used 0–8` | yuv420p10le            |

默认质量（`quality` 档）：x264 CRF 23，x265 CRF 28，SVT-AV1 CRF 35，VP9 CRF 32（x264/x265 每 **±6 CRF** 码率约翻倍/减半；x265 CRF 28 视觉约等于 x264 CRF 23）。

**x264 vs x265 调优要点**：

- x265 默认 `keyint=250`、`bframes=4`、`open-gop=1`、`aq-mode=2`、`sao=1`；需要切片/拖动跟手时优先设置 `open-gop=0` 与适度 `keyint`（如 `200`）；
- `tune` 枚举不可跨编码器混用：**x265 没有 `stillimage`**（仅支持 `psnr` / `ssim` / `grain` / `zero-latency` / `fast-decode` / `animation`），且 `tune grain` 会明显撑大体积，除非保留胶片颗粒否则不应开启；
- 先选对 CRF 档位，再微调 `preset`（`medium` 为日常效率与画质甜点，`slow` 边际收益通常仅个位数百分比）。

### 5.2 硬件编码器

| 家族  | `codec`             | 质量参数                      | 速度参数                    | 备注                                 |
| ----- | ------------------- | ----------------------------- | --------------------------- | ------------------------------------ |
| NVENC | `h264` `hevc` `av1` | `-rc vbr -cq <n>`             | `-preset p1…p7`             | AV1 需 RTX 40 系；10-bit 仅 hevc/av1 |
| QSV   | `h264` `hevc` `av1` | `-global_quality <n>`         | `-preset veryfast…veryslow` | 依赖驱动与 iGPU                      |
| AMF   | `h264` `hevc` `av1` | `-rc cqp -qp_i <n> -qp_p <n>` | `-quality speed…quality`    | Windows / AMD GPU                    |

硬件编码器目录与参数范围由 `capabilities.ts` 与 `doctor` 单帧实测共同约束；后续可扩展解析 `-h encoder=<name>` 动态补充选项范围。`videotoolbox` 为保留枚举值，仅 macOS 平台可用，非苹果平台按 `missing` 处理。

### 5.3 速度映射

| 用户档    | x264      | x265      | SVT-AV1 | VP9 `-cpu-used` | NVENC | QSV      | AMF      |
| --------- | --------- | --------- | ------- | --------------- | ----- | -------- | -------- |
| `fastest` | ultrafast | ultrafast | 12      | 8               | p1    | veryfast | speed    |
| `fast`    | veryfast  | fast      | 10      | 6               | p3    | fast     | speed    |
| `medium`  | medium    | medium    | 8       | 4               | p4    | medium   | balanced |
| `slow`    | slow      | slow      | 6       | 2               | p6    | slow     | quality  |
| `slowest` | veryslow  | veryslow  | 4       | 0               | p7    | veryslow | quality  |

VP9 另按档设 `-deadline`：`fastest` 用 `realtime`，`slowest` 用 `best`，其余 `good`。

### 5.4 容器兼容

| 容器   | h264 | hevc | av1 | vp9 | 音频默认      | 字幕 |
| ------ | ---- | ---- | --- | --- | ------------- | ---- |
| `mp4`  | ✅   | ✅   | ✅  | ❌  | aac           | none |
| `mkv`  | ✅   | ✅   | ✅  | ✅  | copy/aac/opus | copy |
| `webm` | ❌   | ❌   | ✅  | ✅  | opus          | none |

不兼容组合在编译期返回 `container_incompatible`，不靠 ffmpeg 运行时报错。`faststart` 仅 `mp4` 生效（重写 moov 前置以便边下边播）。**MP4 封装 HEVC 时必须写入 `-tag:v hvc1`**（避免写入 `hev1` 导致 Apple / QuickTime 黑屏）。

### 5.5 像素格式

| 条件                     | `-pix_fmt`                          | 说明                                                                       |
| ------------------------ | ----------------------------------- | -------------------------------------------------------------------------- |
| SDR 8-bit，默认          | `yuv420p`                           | 兼容性底线（老旧设备、浏览器最稳）                                         |
| SDR 10-bit（显式指定）   | `yuv420p10le`                       | 可显著减轻暗部/渐变色带，等质量体积略优（等 CRF 约 +0.6%）；x265 配 Main10 |
| HDR 源 + `tonemap: none` | `yuv420p10le`                       | 保留 10-bit 与 HDR 元数据透传                                              |
| 源为 4:2:2 / 4:4:4       | 默认降 4:2:0；显式 `pix_fmt` 才保留 | 彩字/录屏若需保留锐利彩色边缘需注意色度降采样                              |
| 编码器不支持目标格式     | 降级并记 `bit_depth_reduced`        | 如 x264 非 10-bit 构建                                                     |

### 5.6 直通复制与音频选项

- `video.mode=copy`：视频流原样复制（`-c:v copy`），不生成任何视频滤镜；缩放、帧率、像素格式与 tonemap 均不适用；容器兼容按**源视频编码**判断。
- `audio.channels`：`source`（默认）不传 `-ac` 保持源声道布局（防止单声道人声被盲目翻倍为立体声）；`mono` → `-ac 1`（或等权 `pan`），`stereo` → `-ac 2`。
- `audio.sample_rate`：非空时传 `-ar <Hz>`，null 跟随源。
- `audio.track`：0-based 音轨索引，映射为 `-map 0:a:<N>`；默认第一条。只保留选中轨，其余丢弃并记 `audio_tracks_dropped`；源无音轨时不生成任何 `-c:a`/`-b:a`/`-ac` 参数。
- 音频直通（`mode=copy`）只受容器兼容列表约束；`channels/sample_rate` 仅重编码时有效。

## 6. 目标体积（两遍）

### 6.1 计算

```text
总码率 kbps   = target_mb * 8192 / trimmed_duration_s
视频码率 kbps = 总码率 - 所选音频码率_kbps - 容器开销（取总码率 1%）
```

- 有效时长必须按 `trim` 裁剪后时长计算（若未裁剪则取整片时长）。
- 音频码率按**实际选中 `audio.track`** 计算：`copy` 时取选中音轨的 `bitrate / 1000`（bps → kbps）；`encode` 时取参数 `audio.bitrate / 1000`；源无音轨或 `audio.mode = none` 时按 `0` 处理。
- 视频码率 ≤ 0 → `parameter_invalid`，提示目标过小或时长过长。
- 结果写入 `params_hash` 的是 `target_size_mb`，不是推导出的码率。

### 6.2 两遍命令

```bash
# pass 1（禁用进度文本写入 stderr/task.log，进度通过 pipe:1 上报至 0-0.45）
ffmpeg -y -i in.mp4 -c:v libx264 -b:v <kbps>k -pass 1 -passlogfile data/tmp/passlogs/<id> -an -f null -
# pass 2
ffmpeg -y -i in.mp4 -c:v libx264 -b:v <kbps>k -pass 2 -passlogfile data/tmp/passlogs/<id> -c:a aac -b:a <kbps>k out.mp4
```

- passlog 统一放在 `data/tmp/passlogs/<task_id>`，任务结束/失败/取消/超时均在 `finally` 中清理全部相关后缀（`.log`、`.mbtree`、`.cutree`）。
- 硬件编码器或容器不支持两遍时 → 单遍目标码率，记 `two_pass_unsupported`。
- 完成后偏差 > ±5% → 任务仍 `done`，附 `target_missed`；不自动重编。

### 6.3 与 CRF 的关系

`target_size_mb` 与质量参数互斥：设置目标体积时忽略 `quality`（不再映射 CRF）。`suggest --target-size-mb` 返回的候选只含容器、编码器、速度与音频选择。

## 7. 进度与收尾

### 7.1 读取

```bash
-progress pipe:1 -nostats -loglevel error
```

键值流按块解析：`frame`、`fps`、`bitrate`、`total_size`、`out_time_us`、`speed`、`progress`。忽略：

- 负时间、`N/A`、空值；
- `out_time` 超过已知有效时长（>100%）；
- 缺 `total_size`（只更新时间类字段）。

### 7.2 faststart、SMB 远程输出与提交顺序

`-movflags +faststart` 在编码完成后重写 moov，期间进度可能停在 100% 且 `speed` 归零。Runner 依据“进程仍存活 + 进度不再前进”判定收尾中，UI 显示“收尾中”。输出文件必须等到 `finishTaskDone` CAS 确认任务仍为 `running` 之后再提交至最终路径，避免取消竞态留下半成品。

若源路径或最终输出为 Windows SMB/UNC 共享路径（如 `\\nas\share\...`），禁止在远端共享目录原地做 `faststart` 二次重写（会造成整部视频经网络双倍读写及断连残留）；编码临时文件（`.partial`）应落在本机磁盘（数据目录或指定本地工作区）完成写入与 `faststart` 封装，CAS 通过后再原子/流式提交到目标 SMB 路径。

### 7.3 取消

取消信号与进程树处理见 [`spec.md`](spec.md) §6.3。ffmpeg 收到终止信号后通常以非零码退出；Runner 先看任务是否已 CAS 为 `canceled`，是则忽略退出码并清理临时文件。

## 8. 错误归因、调试追踪与错误收集机制

为了彻底避免外层封装把 FFmpeg 真实报错掩盖成“黑盒失败”，编译与运行链路实行**全阶段诊断包（`DiagnosticBundle`）**传递与去噪收集：

1. **编译轨迹（`compile_trace`）**：`compileTrial` 在输出 `argv[]` 的同时记录结构化追踪项 `{ step, flags, reason }`（例如为什么加 `trunc(iw*sar/2)*2`、为什么注入 `-tag:v hvc1`、目标码率扣减后的算式值、`native_flags` 透传片段），在 `--dry-run`、预览页与 `show` 中原样展示。
2. **错误阶段（`stage`）与脱敏复现**：失败统一标记发生阶段：`probe | compile | preflight | pass1 | encode | measure | verify | commit`，并附带 `exit_code`、`signal`、`command`（实际执行参数数组）与一键复现提示（`ffbeacon raw --from-task <id>`）。
3. **高信噪比 stderr 提炼（`stderr_excerpt`）**：在完整保留 `data/logs/<task_id>.log` 的同时，错误采集器自动剔除 `frame= ... fps= ...` 进度刷屏噪音，精确提取报错行及前后上下文（10–25 行，上限 4 KiB）写入 `Diagnostic.stderr_excerpt`，让 AI 与用户一次报错就能看清根因，不必人工翻找日志文件。
4. **跨层零吞没规则**：`packages/ffmpeg` → `runner` → `service` → `reply`/`CLI`/`MCP` 传递错误时必须保留原始 `details.diagnostic` 与因果链，禁止把子进程崩溃、参数校验拒收或请求超时降格为模糊的 `unknown` / `server_unreachable`。

规则按 stderr 尾部匹配，命中即写 `Diagnostic.code`；未命中落 `ffmpeg_failed` 并携带 `stderr_excerpt`：

| stderr 特征（不区分大小写）                                             | code                     | hint 方向                       |
| ----------------------------------------------------------------------- | ------------------------ | ------------------------------- |
| `No space left on device`                                               | `disk_full`              | 清理磁盘或换输出目录            |
| `Permission denied`                                                     | `output_not_writable`    | 检查输出目录权限                |
| `Unknown encoder` / `Encoder not found` / `Error while opening encoder` | `encoder_missing`        | 运行 doctor，检查驱动或换编码器 |
| `Could not find tag for codec` / `not currently supported in container` | `container_incompatible` | 换容器或编码器                  |
| `No such filter` / `Filter not found` / `No such option`                | `filter_missing`         | 换 ffmpeg 构建或修正透传参数    |
| `width not divisible by 2` / `height not divisible by 2`                | `dimensions_invalid`     | 检查滤镜或奇数尺寸修正是否生效  |
| `Invalid data found when processing input`                              | `input_incomplete`       | 检查源文件是否完整              |
| `Conversion failed!`（无更具体行）                                      | `ffmpeg_failed`          | 查看 `stderr_excerpt` 与日志    |

- 上表每一项必须在 `classifyFfmpegFailure` 中实现并有固定单测样本，不遗漏映射规则。
- 错误分类不依赖模型判断，也不依赖本地化文本（匹配英文关键字，日志语言固定 `-loglevel` 英文输出）。

## 9. 度量

`--metrics` 时执行：

```bash
# 仅在输出分辨率等于源显示分辨率时运行；若源为 HDR 且已转 SDR，tonemap 链仅加在 [0:v] 侧
# 若 out.mp4 已是切片（slice），仅对源流 [0:v] 施加 -ss/-t 对齐，成品从 0 读起并双侧 setpts=PTS-STARTPTS
ffmpeg -ss <t> -t <d> -i src.mp4 -i out.mp4 -lavfi \
  "[0:v]setpts=PTS-STARTPTS,<optional_tonemap_for_hdr>,scale=<w>:<h>,setsar=1[a];[1:v]setpts=PTS-STARTPTS,scale=<w>:<h>,setsar=1[b];[a][b]ssim;[a][b]psnr" \
  -f null -
```

- 参考固定为源（`[0:v]`），**若输入任务为已切片的试编产物，绝对禁止对输出流 `[1:v]` 再次施加 `-ss`**（否则输出整段被跳过得出 `nan`）；双侧统一 `setpts=PTS-STARTPTS` 对齐帧序。
- **跨分辨率保护**：若输出几何尺寸不同于源显示几何尺寸，跳过测量，直接置 `ssim: null, psnr: null` 并记 `reference.reason = "cross_resolution"`。
- **HDR 单侧规范**：源含 HDR 且产物已转码为 SDR 时，zscale+tonemap 链**只能放在源流 `[0:v]`**，绝对禁止对 `[1:v]` 重复执行。
- **指标判读（`mean` + `min`）**：同时记录均值与最差帧最小值（`ssim_min` / `psnr_min`），防止单段局部糊帧被均值掩盖；暗光/噪点素材 SSIM 天然偏低，同一素材跨档位横向对比才有意义，不可用绝对值当一刀切及格线。
- 总预算 300 秒；超时或滤镜缺失 → 写 `metrics_unavailable` 警告，不影响终态。
- 启动度量进程后立即写入 `child_pid`；取消任务时一并终止。

## 10. 能力快照与 doctor

| 命令                            | 解析目标                                                      |
| ------------------------------- | ------------------------------------------------------------- |
| `ffmpeg -hide_banner -version`  | 版本、构建配置（是否含 x264/x265/vmaf）                       |
| `ffmpeg -hide_banner -encoders` | 编码器清单                                                    |
| `ffmpeg -hide_banner -filters`  | `scale`、`setsar`、`fps`、`zscale`、`tonemap`、`ssim`、`psnr` |
| `ffmpeg -hide_banner -hwaccels` | 硬件加速后端                                                  |
| 单帧试编                        | 编码器真实可用性                                              |

单帧试编：

```bash
ffmpeg -hide_banner -f lavfi -i color=c=black:s=256x144:r=1 -frames:v 1 \
  -c:v <encoder> -f null -
```

- 试编画布至少 `256x144`（禁止 `64x64`，避免 NVENC/AMF/QSV 等硬件编码器因最小分辨率下限误判 `missing`）。
- 退出码 0 才标记 `available`；超时或非零标记 `missing`；无法判定标记 `unknown`。
- 结果缓存 24 小时；缓存键含 ffmpeg 路径、版本、mtime、OS。
- `capability_digest` 是可用编码器 + 关键滤镜 + 版本的稳定哈希，任务创建时记录。

## 11. 缩略图、并排抽帧与深度探测

### 11.1 缩略图与并排对比图（`hstack`）

```bash
# 单帧缩略图
ffmpeg -ss <t> -i src -frames:v 1 -vf "scale=320:-2" -q:v 3 -f image2 out.jpg
# 同帧源 vs 成品并排对比图（放大文字/暗部肉眼终审）
ffmpeg -y -ss <t> -i src -ss <t_out> -i out -frames:v 1 -filter_complex "[0:v][1:v]hstack=inputs=2" cmp.jpg
```

- `t` 取首个章节起点，否则取 10% 时长处（无时长则 0）；失败返回占位图，不重试。

### 11.2 关键帧、码率、黑边与响度探测（`inspect`）

为减少 AI 编写临时 `ffprobe`/`ffmpeg` 脚本，`inspect` 提供只读深度采样：

- **关键帧/GOP 分析**（`keyframes`）：
  `ffprobe -v error -select_streams v:0 -skip_frame nokey -show_entries frame=pts_time,pkt_pos -of json <path>`
  汇总输出关键帧总数、最小/平均/最大 GOP 秒数（判断 `video.mode = copy` 切片误差与拖动跟手度）。
- **码率分布分析**（`bitrate`）：
  `ffprobe -v error -select_streams v:0 -show_entries packet=pts_time,size,flags -of json <path>`
  按 1 秒窗口聚合码率，汇总均值、峰值、P95 与变异系数（辅助 AI 区分静态录屏与高动态画面）。
- **黑边与有效画面识别**（`crop`）：
  `ffmpeg -ss <t> -t 20 -i <path> -vf "cropdetect=limit=24:round=2:reset=0" -f null -`
  计算有效像素面积比，防止双屏拼接/大黑边视频的整画幅 `bpp` 被低估。
- **音频响度与削波检查**（`loudness`）：
  `ffmpeg -ss <t> -t 90 -i <path> -map 0:a:0 -af ebur128=peak=true -f null -`
  读取 `Summary:` 后的积分响度（LUFS）、响度范围（LRA）与真峰值（dBTP，>0 表示源已削波）。

## 12. 来源与致谢

| 来源                     | 借鉴内容                                        | 许可          |
| ------------------------ | ----------------------------------------------- | ------------- |
| `kajisho5/ffmpeg-skill`  | probe / doctor / metrics 的语义、稳定错误码思路 | MIT           |
| `ffmpeg-quality-metrics` | 跨分辨率比对、逐帧与池化统计语义                | MIT           |
| `VERT-sh/VERT`           | 奇数尺寸修正方式                                | GPL（仅思路） |
| `codeforreal1/compressO` | 硬件编码器单帧验证、目标体积多轮择优            | MIT           |
| `ab-av1`                 | 多点短切片采样、编码前复杂度探索                | MIT           |
| `mifi/lossless-cut`      | `-progress` 解析容错、进程终止顺序              | GPL（仅思路） |
| FFmpeg 文档              | 滤镜与编码器参数                                | LGPL/GPL      |

只借鉴设计与语义，不复制代码；署名以上表为准。

## 13. 手工验证清单

```bash
# 能力与目录探测
ffbeacon doctor --refresh
ffbeacon scan "D:\Videos" --probe

# 单片探测与关键帧/码率深度信息
ffbeacon probe sample.mp4
ffbeacon inspect sample.mp4 --section keyframes --section bitrate

# 快速切片试编（10 秒）→ 确认效果后派生全片交付草稿
ffbeacon trial --source sample.mp4 --auto --slice 10s --metrics
ffbeacon wait <id>
ffbeacon show <id>
ffbeacon render --from-trial <trial-id>

# HDR 与目标体积
ffbeacon probe hdr.mp4
ffbeacon trial --source hdr.mp4 --codec hevc --tonemap auto --slice 10s --metrics
ffbeacon trial --source sample.mp4 --codec h264 --target-size-mb 50

# 成品核验
ffbeacon wait <render-id>
ffbeacon verify <render-id>
```

## 14. 与领域知识库的边界

本文件中仅维护 **FFBeacon 自身参数 ↔ FFmpeg 原生编译与错误收集规约**；编码器原理、`bpp` 压缩潜力判定、x264/x265 参数差异、HDR 原理、音频响度及场景选档等**通用音视频领域知识**，已独立沉淀于 [`ffmpeg-knowledge.md`](ffmpeg-knowledge.md)（并随构建打包进 `embed/knowledge/`），供 AI 与开发通过 `ffbeacon knowledge` / `GET /api/knowledge` / MCP `knowledge` 直接查阅。
