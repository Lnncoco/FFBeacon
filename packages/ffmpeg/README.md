# @ffbeacon/ffmpeg

对 ffmpeg/ffprobe 的唯一封装层：进程调用、参数编译、能力探测、进度解析。零第三方依赖，以 TS 源码被 app 直接引用。ffmpeg 机制与滤镜链原理见 [docs/ffmpeg.md](../../docs/ffmpeg.md)。

## 结构

- `probe.ts` — ffprobe JSON 输出 → 归一化媒体事实（含 HDR transfer/primaries、mastering display、max CLL、音轨码率）
- `compiler.ts` — ExpandedParams → ffmpeg argv（`COMPILER_VERSION = 2`：tonemap 滤镜链、target_size 两遍、faststart、raw 透传）
- `capabilities.ts` — doctor 数据源：编码器/滤镜/硬件能力枚举 + 单帧验证
- `progress.ts` — `-progress` 输出行解析为任务进度

## 约定

- 只做"事实与编译"，不做业务决策：HDR 拒绝/tonemap 选择、去重、超时策略都在 app 层
- ffmpeg 可执行文件路径由调用方传入；缺失或不可用时以结构化错误上抛，由 doctor/界面呈现
- 改编译产物语义（影响输出结果的参数变化）必须递增 `COMPILER_VERSION`，它参与去重指纹
