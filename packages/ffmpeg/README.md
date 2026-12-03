# `@ffbeacon/ffmpeg`

pure TS（零第三方运行时依赖）的 FFmpeg/FFprobe 计算、编译与解析层，以源码被 `@ffbeacon/core` 直接引用。参数映射规约与错误归因见 [docs/ffmpeg.md](../../docs/ffmpeg.md)，通用音视频领域知识见 [docs/ffmpeg-knowledge.md](../../docs/ffmpeg-knowledge.md)。

## 当前文件结构（`src/`，经 `src/index.ts` 统一出口）

| 模块              | 当前职责                                                                                                                                         |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `capabilities.ts` | 静态编码器目录（软/硬件家族）、容器支持的视频编码器矩阵、质量/速度 flag 候选表                                                                   |
| `compiler.ts`     | `compileTrial` 纯函数：`CompileFacts + CompileParams + CapabilitySnapshot + paths -> argv[] + CompiledView + warnings`（`COMPILER_VERSION = 4`） |
| `probe.ts`        | `ffprobe` JSON 解析 → 归一化 `MediaFacts`（分辨率/旋转/SAR/HDR/位深/VFR/音轨/字幕等）                                                            |
| `progress.ts`     | 解析 `-progress pipe:1` 键值进度流（含两遍比例计算辅助）                                                                                         |

> **待收敛边界（见 [docs/dev/roadmap.md](../../docs/dev/roadmap.md) M10-A / M11）**：度量（SSIM/PSNR）、缩略图、能力单帧试编（`doctor`）与深度探测（`inspect`）的命令行构造目前尚未完全迁入本包，后续按路线图统一收口到本包（并补充 `compile_trace` 与受控原生透传），彻底消除 `apps/core/src/server/service/` 中的手写 ffmpeg 参数拼接。

## 约定

- **纯计算、零副作用**：禁止访问文件系统、环境变量、系统时钟或派生子进程；可执行文件路径与能力快照统一由调用方显式传入。
- **只做事实解析与命令编译**：HDR 策略决策、去重指纹、重试/超时与队列调度均归属 `apps/core` 的 `service/`。
- **语义变更必升版本**：修改任何直接影响编码产物字节的编译规则或参数映射时，必须递增 `COMPILER_VERSION`。
