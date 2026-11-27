# FFmpeg 一手资料清单

> 不镜像全文。只记录权威入口与本机自检方式；链接随上游更新。

## 1. 通用手册

| 入口                                   | 用途                                                   |
| -------------------------------------- | ------------------------------------------------------ |
| https://ffmpeg.org/ffmpeg.html         | CLI 全参数，查 `-ss`、`-movflags`、`-map`、`-fps_mode` |
| https://ffmpeg.org/ffprobe.html        | `-show_streams` 字段语义                               |
| https://ffmpeg.org/ffmpeg-codecs.html  | 编码器通用选项                                         |
| https://ffmpeg.org/ffmpeg-filters.html | 滤镜语法：`scale`、`tile`、`ssim`、`psnr`、`libvmaf`   |
| https://ffmpeg.org/ffmpeg-formats.html | 容器（muxer/demuxer）选项                              |

## 2. 编码指南（Trac wiki）

| 入口                                      | 用途                              |
| ----------------------------------------- | --------------------------------- |
| https://trac.ffmpeg.org/wiki/Encode/H.264 | CRF/preset/two-pass 的权威解释    |
| https://trac.ffmpeg.org/wiki/Encode/H.265 | 同上                              |
| https://trac.ffmpeg.org/wiki/Encode/AV1   | SVT-AV1 的 CRF 与 preset          |
| https://trac.ffmpeg.org/wiki/Encode/VP9   | libvpx-vp9 的 `-b:v 0` + `-crf`   |
| https://trac.ffmpeg.org/wiki/Encode/VMAF  | VMAF 滤镜与模型                   |
| https://trac.ffmpeg.org/wiki/Seeking      | `-ss` 前置/后置的区别（高频误区） |

## 3. 本机事实（不查文档，查构建）

```bash
ffmpeg -version
ffmpeg -hide_banner -encoders
ffmpeg -hide_banner -filters
ffmpeg -hide_banner -hwaccels
ffmpeg -hide_banner -h encoder=<name>
ffmpeg -hide_banner -h filter=<name>
```

优先级：**构建事实 > 官方文档 > 社区经验**。

## 4. 质量指标

- VMAF 模型与实现：https://github.com/Netflix/vmaf
- SSIM / PSNR：FFmpeg 内置滤镜，无需外部依赖
- 池化统计语义参考：`ffmpeg-quality-metrics`（MIT）

## 5. 使用规则

- 引用文档时标注**适用的 ffmpeg 版本**；不同大版本滤镜选项有出入。
- 社区文章只作假设来源，不作事实来源。
- 任何"某 CRF 约等于某体积"的说法一律不采信，必须实测。
