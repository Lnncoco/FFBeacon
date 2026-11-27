# 编码器映射矩阵

- 更新：2026-11-19
- 用途：说明 `video.codec + hwaccel + quality + speed` 如何落到具体 ffmpeg 参数。
- 权威顺序：`doctor` 实测 > 本表名义值。表里的范围是常见构建的默认值；不同 ffmpeg 版本、驱动、硬件可能不同。

## 1. 适用范围

FFBeacon 只暴露四个编码家族：

| `video.codec` | 软件编码   | 硬件编码                         |
| ------------- | ---------- | -------------------------------- |
| `h264`        | libx264    | h264_nvenc / h264_qsv / h264_amf |
| `hevc`        | libx265    | hevc_nvenc / hevc_qsv / hevc_amf |
| `av1`         | libsvtav1  | av1_nvenc / av1_qsv / av1_amf    |
| `vp9`         | libvpx-vp9 | 无                               |

`hwaccel: videotoolbox` 只在 macOS 构建中存在，V1 不承诺；`doctor` 不通过就不展示。

不暴露编码器名（如 `libx264rgb`、`h264_vaapi`）作为参数。需要任意编码器时走 `raw` 诊断通道，不进入任务表。

## 2. 质量参数

| 编码器                  | 选项                  | 名义范围 | 默认 | 说明                                        |
| ----------------------- | --------------------- | -------- | ---- | ------------------------------------------- |
| libx264                 | `-crf`                | 0–51     | 23   | 18 左右视觉无损；0 无损                     |
| libx265                 | `-crf`                | 0–51     | 28   | 同数值通常比 x264 更省码率                  |
| libvpx-vp9              | `-crf` + `-b:v 0`     | 0–63     | 32   | 必须同时给 `-b:v 0`，否则不是恒定质量       |
| libsvtav1               | `-crf`                | 0–63     | 35   | 数值语义与 x264 不可直接互换                |
| h264_nvenc / hevc_nvenc | `-rc vbr -cq`         | 0–51     | 23   | 需 `-b:v 0` 才是纯恒定质量；否则是 VBR 上限 |
| av1_nvenc               | `-rc vbr -cq`         | 0–63     | 30   | 以 `doctor` 实测为准                        |
| h264_qsv / hevc_qsv     | `-global_quality`     | 1–51     | 23   | 越低越好；旧驱动对 10-bit 支持不同          |
| av1_qsv                 | `-global_quality`     | 1–63     | 30   | 以 `doctor` 实测为准                        |
| h264_amf / hevc_amf     | `-rc cqp -qp_i -qp_p` | 0–51     | 23   | 低延迟路径；AMF 版本差异较大                |
| av1_amf                 | `-rc cqp -qp_i -qp_p` | 0–63     | 30   | 以 `doctor` 实测为准                        |

统一语义：`quality` 越低画质越高、体积越大。用户不需要知道底层叫 CRF 还是 CQ。

`bitrate` 非空时改用目标码率模式，`quality` 必须为空：

| 编码器            | 目标码率参数                         |
| ----------------- | ------------------------------------ |
| libx264 / libx265 | `-b:v <bps>`                         |
| libvpx-vp9        | `-b:v <bps>`（去掉 `-crf`/`-b:v 0`） |
| libsvtav1         | `-b:v <bps>`                         |
| NVENC             | `-rc vbr -b:v <bps>`                 |
| QSV               | `-b:v <bps>`                         |
| AMF               | `-rc vbr_peak -b:v <bps>`            |

## 3. 速度档

FFBeacon 只有五档：`fastest / fast / medium / slow / slowest`。映射不跨编码器比较数值。

| 编码器              | fastest                       | fast     | medium   | slow    | slowest  |
| ------------------- | ----------------------------- | -------- | -------- | ------- | -------- |
| libx264 `-preset`   | ultrafast                     | veryfast | medium   | slow    | veryslow |
| libx265 `-preset`   | ultrafast                     | fast     | medium   | slow    | veryslow |
| libvpx-vp9          | deadline=realtime, cpu-used=8 | good, 6  | good, 4  | good, 2 | best, 0  |
| libsvtav1 `-preset` | 12                            | 10       | 8        | 6       | 4        |
| NVENC `-preset`     | p1                            | p3       | p4       | p6      | p7       |
| QSV `-preset`       | veryfast                      | fast     | medium   | slow    | veryslow |
| AMF `-quality`      | speed                         | speed    | balanced | quality | quality  |

- `fastest` 只用于快速预览，不用于交付。
- VP9 使用 `-row-mt 1`；`best` + `cpu-used=0` 可能极慢，界面必须显示预计耗时不可保证。
- AMF 只有三档，五档映射有重复；`show.compiled` 会显示实际值，避免用户以为五档都生效。
- SVT-AV1 的 `slowest` 取 4 而不是 0：0 在实际机器上常不可用。

## 4. 容器与音频

| 编码器 | mp4 | mkv | webm | 音频                                |
| ------ | --- | --- | ---- | ----------------------------------- |
| H.264  | ✅  | ✅  | ❌   | mp4/mkv: aac；mkv 也可 opus         |
| HEVC   | ✅  | ✅  | ❌   | mp4/mkv: aac；mkv 也可 opus         |
| AV1    | ✅  | ✅  | ✅   | mp4: aac；mkv: aac/opus；webm: opus |
| VP9    | ❌  | ✅  | ✅   | mkv: opus/aac；webm: opus           |

- `webm` 只允许 VP9/AV1 + Opus。
- `mp4` 的 `faststart` 默认开；`mkv`/`webm` 忽略该字段。
- 字幕 `copy`：mkv 最宽松；mp4 只接受兼容的字幕格式，否则显式拒绝，不静默丢弃。
- 不兼容组合在编译期返回 `parameter_invalid`，不等到 ffmpeg 报错。

## 5. 像素格式

| 编码器     | yuv420p | yuv420p10le            |
| ---------- | ------- | ---------------------- |
| libx264    | ✅      | 取决于构建；默认不承诺 |
| libx265    | ✅      | ✅                     |
| libvpx-vp9 | ✅      | ✅                     |
| libsvtav1  | ✅      | ✅                     |
| NVENC      | ✅      | 取决于 GPU/驱动        |
| QSV        | ✅      | 取决于 CPU/驱动        |
| AMF        | ✅      | 取决于 GPU/驱动        |

`pixel_format` 默认 `yuv420p`。选 10-bit 但编码器不支持时，编译期拒绝或返回 `bit_depth_reduced` warning；不静默降位深。

## 6. 高级参数白名单

`video.advanced` 只接受：`profile`、`level`、`tune`、`gop`、`bframes`、`refs`。每个键按编码器校验，不支持就拒绝。

- `tune` 仅 libx264/libx265 与部分 NVENC 构建接受；取值不做跨编码器翻译。
- `profile`/`level` 用 ffmpeg 的字符串值；HEVC 与 H.264 的合法值不同。
- 白名单之外一律拒绝。需要任意参数时用 `raw`，不要往 `advanced` 里塞。

## 7. 能力探测

`doctor` 对每个候选编码器做一次单帧试编，记录：

- 编码器是否存在；
- 质量选项名与实际范围；
- 速度选项名与合法值；
- 支持容器；
- 10-bit 是否可用；
- ffmpeg 构建与硬件信息。

结果缓存，带 `capability_digest` 与 TTL；`doctor --refresh` 强制重测。`show.compiled` 暴露本次任务实际使用的编码器、质量选项/值、速度选项/值、派生标志与 capability digest。

**原则**：矩阵是文档，`doctor` 是事实。两者冲突时以 `doctor` 为准，并更新本表。
