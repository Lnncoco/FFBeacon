# FFBeacon 的 FFmpeg 机制

本文回答"参数最终变成哪条命令、为什么是这条"。契约在 [`spec.md`](spec.md)，代码布局在 [`design.md`](design.md)。同一事实只在这里展开一次。

## 1. 定位

- 执行面只有 `ffmpeg` / `ffprobe` 可执行文件，argv 数组直传（[`spec.md`](spec.md) §6.1）。
- 本文的表格是**机制说明**：参数如何映射到 flag、图像链为什么这样接、错误如何归因。
- 编码器支持情况以运行时 `doctor` 快照为准，不以本文的静态表为准。静态表是默认映射；快照缺什么，编译器就拒绝什么。
- 目标 ffmpeg 版本：7.x 及以上；`doctor` 记录实际版本，低于 6.0 时启动警告。

## 2. 源特征 → 参数策略

`probe` 归一化后的源特征决定初始参数；用户显式传入的参数优先。

| 源特征                       | 判定                                         | 默认处理                                                                   |
| ---------------------------- | -------------------------------------------- | -------------------------------------------------------------------------- |
| 旋转 90°/270°                | side data `rotate` 或 display matrix         | 目标宽高交换；依赖 ffmpeg 5+ 默认 autorotate                               |
| VFR                          | `r_frame_rate != avg_frame_rate` 显著        | 保原时长，输出恒定帧率并记 `vfr_converted`                                 |
| SAR ≠ 1                      | `sample_aspect_ratio` 非 `1:1`               | 按显示宽高缩放；奇数修正见 §3                                              |
| 奇数宽高                     | 目标宽或高为奇数                             | `trunc(w*sar/2)*2` 修正并记 `dimensions_adjusted`                          |
| HDR（PQ / HLG）              | `color_transfer` ∈ {smpte2084, arib-std-b67} | `tonemap: auto` 默认转 SDR，见 §4                                          |
| 10-bit（p010 / yuv420p10le） | `pix_fmt` 位深 ≥ 10                          | 默认输出 8-bit `yuv420p`；显式 `pixel_format` 才保留 10-bit（h264 不支持） |
| 多音轨                       | `audio` 流 > 1                               | 默认首轨并重编码为容器默认音频；`audio.track` 选择其一，无“全带”参数       |
| 字幕轨                       | `subtitle` 流存在                            | 默认 `subtitles: none`；`copy` 需容器支持                                  |
| 章节                         | `chapters` 非空                              | 默认保留（`-map_chapters 0`）                                              |
| 超长（> 4 小时）             | `duration`                                   | 建议先 `trim`；不自动分段                                                  |

源探测失败不进入编译，返回 `input_unreadable` 或 `input_incomplete`。字段命名见 [`spec.md`](spec.md) §3.1。

## 3. 尺寸与时间

### 3.1 缩放

```
未指定分辨率，且 SAR = 1：不缩放，只做奇数修正
未指定分辨率，且 SAR ≠ 1：scale=trunc(iw*sar/2)*2:trunc(ih/2)*2
指定短边（如 1080p）：长边按显示比例换算，短边取 1080
指定宽高：scale=<w>:<h>:force_original_aspect_ratio=decrease，再 pad 或保持
```

- 只缩不放：目标大于源时保持源尺寸。
- `scale` 之后若 SAR 仍非 1，加 `setsar=1`，避免播放器二次拉伸。
- 奇数修正在**编译期**完成，不靠编码失败后补救。

### 3.2 裁剪与时间

- `trim_start` / `trim_duration` 映射为输入侧 `-ss` / `-t`；不重编码前段。
- 需要帧精确时 `-ss` 放在 `-i` 之后；默认放之前（快速定位，误差 ≤ 1 秒）。
- 旋转与裁剪同时存在：先旋转（autorotate），后 `crop`，再 `scale`。

## 4. HDR 与色调映射

### 4.1 判定

HDR 源满足任一：

- `color_transfer = smpte2084`（PQ）或 `arib-std-b67`（HLG）；
- `color_primaries = bt2020` 且位深 ≥ 10。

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

```
zscale=t=linear:npl=100,
format=gbrpf32le,
zscale=p=bt709,
tonemap=tonemap=hable:desat=0,
zscale=t=bt709:m=bt709:r=tv,
format=yuv420p
```

- `bt2390` 只替换 `tonemap=tonemap=bt2390`。
- 目标为 10-bit 时末段 `format=yuv420p10le`。
- 需要保留更亮高光时 `npl` 可调（80–200）；当前不暴露为参数。
- 链在两处出现：编码前（输入侧）与度量前（参考侧），保证分辨率与色调一致后再比。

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

默认质量（`quality` 档）：x264 CRF 23，x265 CRF 28，SVT-AV1 CRF 35，VP9 CRF 32。数值只作起点，`suggest` 的档位在此基础上加减。

### 5.2 硬件编码器

| 家族  | `codec`             | 质量参数                      | 速度参数                    | 备注                                 |
| ----- | ------------------- | ----------------------------- | --------------------------- | ------------------------------------ |
| NVENC | `h264` `hevc` `av1` | `-rc vbr -cq <n>`             | `-preset p1…p7`             | AV1 需 RTX 40 系；10-bit 仅 hevc/av1 |
| QSV   | `h264` `hevc` `av1` | `-global_quality <n>`         | `-preset veryfast…veryslow` | 依赖驱动与 iGPU                      |
| AMF   | `h264` `hevc` `av1` | `-rc cqp -qp_i <n> -qp_p <n>` | `-quality speed…quality`    | Windows / AMD GPU                    |

硬件编码器的参数名与取值范围**以 `-h encoder=<name>` 的实际输出为准**；`doctor` 解析后生成可用参数表，编译器只使用表中存在的键。静态表只用于选择默认值。

### 5.3 速度映射

用户侧五档，映射到各编码器：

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

不兼容组合在编译期返回 `container_incompatible`，不靠 ffmpeg 运行时报错。`faststart` 仅 `mp4` 生效。

### 5.5 像素格式

| 条件                     | `-pix_fmt`                          |
| ------------------------ | ----------------------------------- |
| SDR 8-bit，默认          | `yuv420p`                           |
| SDR 10-bit               | `yuv420p10le`                       |
| HDR 源 + `tonemap: none` | `yuv420p10le`（+ HDR 元数据透传）   |
| 源为 4:2:2 / 4:4:4       | 默认降 4:2:0；显式 `pix_fmt` 才保留 |
| 编码器不支持目标格式     | 降级并记 `bit_depth_reduced`        |

### 5.6 直通复制与音频选项

- `video.mode=copy`：视频流原样复制（`-c:v copy`），不生成任何视频滤镜；缩放、帧率、像素格式与 tonemap 均不适用；容器兼容按**源视频编码**判断。
- `audio.channels`：`source` 不传 `-ac`（保持源布局），`mono` → `-ac 1`，`stereo` → `-ac 2`。
- `audio.sample_rate`：非空时传 `-ar <Hz>`，null 跟随源。
- `audio.track`：0-based 音轨索引，映射为 `-map 0:a:<N>`；默认第一条。只保留选中轨，其余丢弃并记 `audio_tracks_dropped`。
- 音频直通（`mode=copy`）只受容器兼容列表约束；`channels/sample_rate` 仅重编码时有效。

## 6. 目标体积（两遍）

### 6.1 计算

```
总码率 kbps   = target_mb * 8192 / duration_s
视频码率 kbps = 总码率 - 音频码率 - 容器开销（取总码率 1%）
```

- 音频码率按实际音轨（copy 时取源码率，编码时取参数值）。
- 视频码率 ≤ 0 → `parameter_invalid`，提示目标过小或时长过长。
- 结果写入 `params_hash` 的是 `target_size_mb`，不是推导出的码率。

### 6.2 两遍命令

```bash
# pass 1
ffmpeg -y -i in.mp4 -c:v libx264 -b:v <kbps>k -pass 1 -an -f null -
# pass 2
ffmpeg -y -i in.mp4 -c:v libx264 -b:v <kbps>k -pass 2 -c:a aac -b:a <kbps>k out.mp4
```

- x264 / x265：`-pass 1|2` + `-passlogfile <data/tmp/<task>>`。
- SVT-AV1：`-b:v` + `-pass 1|2`；VP9：`-b:v` + `-pass 1|2`（`-deadline good`）。
- 两遍期间日志与临时文件都在任务目录，任务结束后清理。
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
- `out_time` 超过已知时长（>100%）；
- 缺 `total_size`（只更新时间类字段）。

### 7.2 faststart

`-movflags +faststart` 在编码完成后重写 moov，期间进度可能停在 100% 且 `speed` 归零。Runner 依据"进程仍存活 + 进度不再前进"判定收尾中，UI 显示"收尾中"，任务不提前转 `done`。

### 7.3 取消

取消信号与进程树处理见 [`spec.md`](spec.md) §6.3。ffmpeg 收到终止信号后通常以非零码退出；Runner 先看任务是否已 CAS 为 `canceled`，是则忽略退出码。

## 8. 错误归因

规则按 stderr 尾部匹配，命中即写 `Diagnostic.code`；未命中落 `ffmpeg_failed` 并保留尾部。

| stderr 特征（不区分大小写）                                             | code                     | hint 方向                    |
| ----------------------------------------------------------------------- | ------------------------ | ---------------------------- |
| `No space left on device`                                               | `disk_full`              | 清理磁盘或换输出目录         |
| `Permission denied`                                                     | `output_not_writable`    | 检查输出目录权限             |
| `Unknown encoder` / `Encoder not found`                                 | `encoder_missing`        | 运行 doctor，换编码器        |
| `Could not find tag for codec` / `not currently supported in container` | `container_incompatible` | 换容器或编码器               |
| `No such filter` / `Filter not found`                                   | `filter_missing`         | 换 ffmpeg 构建或关闭 tonemap |
| `Invalid data found when processing input`                              | `input_incomplete`       | 检查源文件是否完整           |
| `Error while opening encoder`                                           | `encoder_missing`        | 参数组合或驱动问题           |
| `Conversion failed!`（无更具体行）                                      | `ffmpeg_failed`          | 看日志尾部                   |

- 规则表可单测；每条规则有固定样本。
- `Diagnostic` 不回显调用方传入的路径与编码器名，只给类型化提示。
- 错误分类不依赖模型判断，也不依赖本地化文本（匹配英文关键字，日志语言固定 `-loglevel` 英文输出）。

## 9. 度量

`--metrics` 时执行：

```bash
ffmpeg -i out.mp4 -i src.mp4 -lavfi \
  "[0:v]scale=<w>:<h>,setsar=1[a];[1:v]scale=<w>:<h>,setsar=1[b];[a][b]ssim=stats_file=<f>" \
  -f null -
```

- 参考固定为源，统一缩放到输出分辨率后比较。
- HDR 两侧先做同一 tonemap 链（§4.3）再比。
- SSIM 与 PSNR 各跑一次或一次 `-lavfi` 串联；逐帧写 stats，池化取均值与最小值。
- 总预算 300 秒；超时或滤镜缺失 → `metrics_unavailable`，不影响终态。
- 结果字段：`ssim_mean`、`ssim_min`、`psnr_mean`、`psnr_min`、`measure_ctx`。
- V1 不接 VMAF：模型文件与分发成本另议。

## 10. 能力快照与 doctor

| 命令                                    | 解析目标                                |
| --------------------------------------- | --------------------------------------- |
| `ffmpeg -hide_banner -version`          | 版本、构建配置（是否含 x264/x265/vmaf） |
| `ffmpeg -hide_banner -encoders`         | 编码器清单                              |
| `ffmpeg -hide_banner -filters`          | `zscale`、`tonemap`、`ssim`、`psnr` 等  |
| `ffmpeg -hide_banner -hwaccels`         | 硬件加速后端                            |
| `ffmpeg -hide_banner -h encoder=<name>` | 该编码器可用选项与取值                  |
| 单帧试编                                | 硬件编码器真实可用性                    |

单帧试编：

```bash
ffmpeg -hide_banner -f lavfi -i color=c=black:s=256x144:r=1 -frames:v 1 \
  -c:v <encoder> -f null -
```

- 退出码 0 才标记 `available`；超时或非零标记 `missing`；无法判定（如驱动查询失败）标记 `unknown`。
- 结果缓存 24 小时；缓存键含 ffmpeg 路径、版本、mtime、OS。
- `capability_digest` 是可用编码器 + 关键滤镜 + 版本的稳定哈希，任务创建时记录。

## 11. 缩略图

```bash
ffmpeg -ss <t> -i src -frames:v 1 -vf "scale=320:-2" -q:v 3 -f image2 out.jpg
```

- `t` 取首个章节起点，否则 0。
- 失败返回占位图，不重试。

## 12. 来源与致谢

| 来源                     | 借鉴内容                                        | 许可          |
| ------------------------ | ----------------------------------------------- | ------------- |
| `kajisho5/ffmpeg-skill`  | probe / doctor / metrics 的语义、稳定错误码思路 | MIT           |
| `ffmpeg-quality-metrics` | 跨分辨率比对、逐帧与池化统计语义                | MIT           |
| `VERT-sh/VERT`           | 奇数尺寸修正方式                                | GPL（仅思路） |
| `codeforreal1/compressO` | 硬件编码器单帧验证、目标体积多轮择优            | MIT           |
| `mifi/lossless-cut`      | `-progress` 解析容错、进程终止顺序              | GPL（仅思路） |
| FFmpeg 文档              | 滤镜与编码器参数                                | LGPL/GPL      |

只借鉴设计与语义，不复制代码；署名以上表为准。

## 13. 手工验证清单

```bash
# 能力
ffbeacon doctor --refresh

# 源事实
ffbeacon probe sample.mp4

# 默认试编码
ffbeacon trial --source sample.mp4 --auto
ffbeacon wait <id>
ffbeacon show <id>

# HDR
ffbeacon probe hdr.mp4
ffbeacon trial --source hdr.mp4 --params '{"video":{"codec":"hevc","tonemap":"auto"}}'

# 目标体积
ffbeacon trial --source sample.mp4 --params '{"video":{"codec":"h264"},"container":"mp4","target_size_mb":50}'

# 成品
ffbeacon render --from-trial <trial-id>
ffbeacon wait <render-id>
ffbeacon verify <render-id>
```
