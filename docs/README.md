# 文档地图

当前文档与历史记录分开，避免实现时被旧方案干扰。

## 当前文档（以此为准）

| 我想…                 | 读这个                                                     |
| --------------------- | ---------------------------------------------------------- |
| 了解产品与当前设计    | [design.md](design.md)                                     |
| 调用接口 / 实现服务端 | [interface.md](interface.md)                               |
| 理解 FFmpeg 机制      | [knowledge/ffmpeg-model.md](knowledge/ffmpeg-model.md)     |
| 查编码器参数映射      | [knowledge/encoder-matrix.md](knowledge/encoder-matrix.md) |
| 查权威资料入口        | [knowledge/sources.md](knowledge/sources.md)               |

## 历史与过程（默认不看）

| 内容                | 位置                                                                       |
| ------------------- | -------------------------------------------------------------------------- |
| 决策原因            | [decisions/README.md](decisions/README.md)                                 |
| 早期被取代的方案    | [archive/README.md](archive/README.md)                                     |
| 2026-11-19 评审记录 | [reviews/2026-11-19-design-review.md](reviews/2026-11-19-design-review.md) |

## 约定

- **契约与范围以两处为准**：`design.md`（设计与范围）与 `interface.md`（契约）；`knowledge/` 只解释机制与映射，不另立结论。
- 当前文档不引用 ADR、归档或评审记录；历史只在"历史与过程"入口里追溯。
- ADR 记录当时的决策与依据；当前结论以 `design.md` / `interface.md` 为准。
- 归档目录不再维护，只用于追溯。
