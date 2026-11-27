# ADR-004：以 FFmpeg CLI 为底座，自建薄事实层

- 状态：提议
- 日期：2026-11-19
- 背景：需要为 capability 层选基础。原表述为"找一个对 AI 友好的 FFmpeg 库"，需先修正口径。

## 1. 口径修正

ADR-003 之后 AI 不接触 ffmpeg，只接触我们的 capability。所以"对 AI 友好"实际指：

> **这一层能否稳定产出机器可读的事实、能力和错误。**

不是"API 好不好写"。判据是：probe 是否返回结构化字段、进度是否机器可读、错误是否可分类、编码器能力是否可枚举。

## 2. 结论

1. **底座 = `ffmpeg` / `ffprobe` 可执行文件**，通过子进程调用，不自建封装依赖。
2. **自建一层薄事实层**（约 0.8–1.2k 行，原估 1.5–2k，由 ADR-005 下调）负责：能力快照、probe 归一化、argv 编译、进度解析、错误分类。其中能力快照、probe、验收可直接复用 `ffmpeg-skill` 的对应脚本。
3. **画质测量直接调 `-lavfi ssim/psnr/libvmaf`**，池化统计逻辑参考 `ffmpeg-quality-metrics`，不引入 Python 运行时。
4. **不采纳任何 wrapper 库作为基础**，理由见 §4。

## 3. 候选实测（2026-11-19）

| 项目                   | 语言   | 最近推送   | Stars | 许可                            | 判断                                               |
| ---------------------- | ------ | ---------- | ----- | ------------------------------- | -------------------------------------------------- |
| fluent-ffmpeg          | JS     | 2025-05-22 | 8.2k  | MIT                             | **已归档**，禁用                                   |
| ffmpeg-python          | Python | 2024-08-04 | 11k   | Apache-2.0                      | 停滞，524 open issues，禁用                        |
| PyAV                   | Python | 2026-11-18 | 3.3k  | BSD-3                           | 活跃，但是 libav 绑定：帧/包级，不是 CRF/preset 级 |
| node-av                | TS     | 2026-11-18 | 392   | MIT（绑定）/ GPL（内置 ffmpeg） | 活跃，同上；类型由 FFmpeg 元数据生成，值得借鉴     |
| ffmpeg-quality-metrics | Python | 2026-10-25 | 564   | MIT                             | 活跃，指标覆盖 PSNR/SSIM/VIF/MSAD/VMAF，JSON 输出  |
| Kinocut                | Python | 2026-11-18 | 271   | Apache-2.0                      | 活跃，竞品/参考实现，不当地基                      |
| Netflix/vmaf           | C      | 2026-11-16 | 5.6k  | BSD+Patent                      | VMAF 模型与参考实现来源                            |

## 4. 为什么不拿库当地基

1. **抽象层级不对。** PyAV / node-av 给你 packet、frame、codec context。我们要的是"用 CRF 26、preset slow、缩放 1080p 编一段"。用它等于把 CLI 的成熟约定（两遍码控、`x264-params`、硬件编码器、filtergraph 字符串）全部重新实现一遍。
2. **便利型封装全死。** 活着的库恰好都不是便利型。
3. **它们会藏掉我们要的东西。** `-progress` 的结构化进度、stderr 的错误行、`-h encoder=` 的能力清单，正是我们做归因和给 AI 喂事实的原料。
4. **ABI 与构建耦合。** 绑定库把 libav 版本、编译选项、GPL/LGPL 一起锁进产物；CLI 只锁一个可执行文件。

**CLI 不是妥协，是选型。** 它本身就是 ffmpeg 唯一稳定、跨平台、文档完整的接口。

## 5. 自家薄事实层（要写的部分）

| 模块                | 职责                                                                                                 | 依赖的 ffmpeg 能力             |
| ------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------ |
| Capability Snapshot | 启动时枚举并缓存：版本、`-encoders`、`-filters`、`-hwaccels`、`-h encoder=<name>` 选项表、`-formats` | 一次性执行，结果缓存到配置目录 |
| Probe 归一化        | `-print_format json -show_format -show_streams` → `MediaFacts`；处理旋转、VFR、HDR、多音轨、附字幕   | ffprobe JSON                   |
| Plan→argv 编译器    | **纯函数** `Plan → string[]`。可单测；UI 能展示"将要执行的完整命令"                                  | 无（只是拼装）                 |
| 进度解析            | `-progress pipe:1 -nostats` 的 key=value 流 → `{frame,fps,bitrate,totalSize,outTimeUs,speed}`        | `-progress`                    |
| 错误分类            | stderr 尾部 + 退出码 → `Diagnostic`，规则表显式可查，原始尾部保留                                    | stderr 文本                    |
| 测量                | 两输入 `-lavfi ssim/psnr/libvmaf`，解析 `stats_file` 与汇总行                                        | 滤镜                           |

两条硬规则：

- **进度不读人类可读的 stderr**（`frame= 123 fps=...`），格式随版本/语言变动；只读 `-progress`。
- **错误分类是规则表，不是模型判断**；规则命中写进 `Diagnostic.matched_rule`，未命中落 `unknown` 并保留尾部。

## 6. 值得读源码、不要当依赖

| 项目                     | 借什么                                                                                                                       |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| node-av                  | "从 FFmpeg 元数据生成编码器/滤镜选项类型"的思路 → 我们的 Capability Snapshot 可以照此生成 JSON schema，直接喂给 MCP 工具描述 |
| ffmpeg-quality-metrics   | VMAF 模型选择、跨分辨率自动缩放比对、逐帧 vs 池化统计的语义                                                                  |
| Kinocut                  | 工具面设计与 fail-closed 校验（Apache-2.0，借用需署名）                                                                      |
| lossless-cut / compressO | 取消/杀进程/临时文件清理的工程细节、预设命名习惯                                                                             |

## 7. 二进制分发与许可（需你确认）

- `ffmpeg-static` 发布物是 **GPL-3.0**；常见构建含 x264/x265（GPL），打包进产物会影响你的分发许可。
- 三条路：**BYO**（要求用户已装 ffmpeg，`ffbeacon doctor` 自检）、**运行时下载**（不打包，从 BtbN / gyan.dev 拉取）、**打包 LGPL 构建**（失去 x264/x265，能力缩水）。
- V1 建议：**BYO + doctor 自检**。doctor 报告：ffmpeg 版本、可用编码器、libvmaf 是否存在、硬件加速可用性。缺什么明确列出，不静默降级。
- 若后续要降低安装门槛，再加"运行时下载并校验哈希"，不改架构。

## 8. 运行形态（与 ADR-003 配套）

```
ffbeacon start
  ├── 单实例锁（端口/配置目录）
  ├── HTTP :PORT
  │     ├── /                 Beacon Console（人类）
  │     ├── /mcp              MCP Streamable HTTP（AI 客户端）
  │     └── /api              REST（非 MCP 客户端、CLI）
  └── executor（ffmpeg/ffprobe 子进程池）
```

- **MCP 主线走 HTTP**：常驻进程无法被客户端 stdio 拉起；stdio 只作为 `ffbeacon mcp --attach` 的转发入口。
- 端口占用时给出明确提示与已运行实例的 PID，不静默换端口。
- 本地 token：写入配置目录，MCP/ REST 请求带 Bearer；防止同机其他应用误调。
- 打开页面用默认浏览器，CLI 打印 URL + token 一次性提示。

## 9. 风险与反转条件

| 风险                            | 触发信号                       | 应对                                               |
| ------------------------------- | ------------------------------ | -------------------------------------------------- |
| 自建事实层成本超预期            | 超过 ~3k 行仍在补边界情况      | 引入 node-av 处理帧级场景，CLI 仍保留为主路径      |
| Windows 上 ffmpeg 路径/引号问题 | 用户报告 doctor 通过但执行失败 | argv 编译走数组直传（不做 shell 拼接），作为硬规则 |
| BYO 挡住非技术用户              | 安装流失                       | 加运行时下载                                       |
| VMAF 构建缺失普遍               | doctor 显示缺 libvmaf 比例高   | 降级为 SSIM/PSNR 主指标，VMAF 标记"不可用"而非失败 |
