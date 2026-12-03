# FFBeacon 使用手册

本手册面向 **最终用户、测试人员以及使用 FFBeacon 完成视频分析与转码的外部 AI**，只描述**当前版本可直接运行的真实命令与界面操作**。若需查看后续版本规划与开发契约，请查阅 [spec.md](spec.md)（开发者使用）。

---

## 1. 安装与首次启动

1. **运行程序**：
   - 打包版：直接双击 `ffbeacon.exe`，或在终端运行 `ffbeacon serve`（自动化测试可加 `--no-open`，便携模式加 `--portable` 将数据存在程序旁 `data/`）。
   - 源码开发态：在仓库根目录运行 `bun run dev`（同时起后端与 Vite 前端）或 `bun run --cwd apps/core start`。
   - 首次启动会自动打开浏览器应用窗口（优先 Edge/Chrome `--app` 无地址栏模式，默认地址 `http://127.0.0.1:7701`）。关闭控制台窗口即停止服务。
2. **准备 FFmpeg**：
   - 本程序需要同构建的 `ffmpeg` 与 `ffprobe`。
   - **方法 A（界面一键获取，推荐 Windows 用户）**：打开页面右上角「设置」→ FFmpeg 组，点击 **获取 FFmpeg**，程序自动从官方源/镜像下载、校验 SHA-256 并立即生效。
   - **方法 B（自带构建）**：将 `ffmpeg.exe` 与 `ffprobe.exe` 放入程序同级 `bin/` 目录、系统 `PATH`，或在网页「设置」里填入路径。

---

## 2. 给外部 AI 的推荐工作流（CLI & MCP）

### 2.1 通过 CLI 操作（推荐）

CLI 在非交互终端（管道/AI Shell）下自动输出结构化 JSON；若在交互终端测试请附加 `--json`。

```bash
# 1. 检查服务与本机 FFmpeg 能力
ffbeacon info --json
ffbeacon schema --json
ffbeacon doctor --json

# 2. 探测源视频客观事实，拿到 media_id（例如 m_01abc...）
ffbeacon probe "D:\Videos\clip.mp4" --json
# 如需查看流/封装/章节/HDR 原始细节（只读不入库）
ffbeacon inspect "D:\Videos\clip.mp4" --json

# 3. 获取 2-3 档编码候选推荐（也可附加 --target-size-mb 50 指定目标体积）
ffbeacon suggest --media m_01abc... --json

# 4. 发起试编码（--auto 自动跑推荐三档；加 --metrics 同时测 SSIM/PSNR；若要切片试编可用 --params 传 trim）
ffbeacon trial --media m_01abc... --auto --metrics --json
# 也可使用预设或显式 JSON 参数（Windows PowerShell 建议用 --params-file 避免引号转义问题）：
ffbeacon trial --media m_01abc... --preset web-1080p --json

# 5. 等待试编码完成并读取细节与核验结果
ffbeacon wait <trial_id_1> <trial_id_2> --json
ffbeacon show <trial_id_1> --json
ffbeacon log <trial_id_1> --tail 50 --json
ffbeacon verify <trial_id_1> --json

# 6. 从满意的 trial 创建待确认的交付草稿（AI 只能建草稿，不能自动确认）
ffbeacon render --from-trial <trial_id_1> --output "D:\Videos\clip.ffbeacon.mp4" --json
```

**常用技巧与注意事项**：

- **目标文件夹多个文件**：目前 CLI `probe` 与 `render` 每次接收单个文件路径，AI 可逐文件探测后创建各自 `trial`/`render` 草稿；如果仅先验证效果，建议选 1 个代表文件并用 `--params '{"video":{"codec":"hevc"},"trim":{"start_ms":30000,"end_ms":45000}}'` 先跑 15 秒片段试编码，满意后再不带 `trim` 创建全片 `render` 草稿。
- **查询所有可用预设**：`ffbeacon presets --json`（内置含 `web-1080p`、`small-720p`、`wechat-720p`、`keep-quality-hevc`、`remux-mkv` 等 10 个预设）。
- **增量轮询任务列表**：`ffbeacon status --since <next_seq> --json`。
- **原版 FFmpeg 透传诊断（`raw`）**：
  - 在 Git Bash / CMD 下：`ffbeacon raw --tool ffprobe -- -v error -show_streams "D:\video.mp4" --json`
  - **注意 PowerShell 用户**：PowerShell 会吞掉裸 `--`，请改用引号 `'--'` 或 `--argv` JSON 形式：`ffbeacon raw --tool ffprobe --argv '["-v","error","-show_streams","D:\\video.mp4"]' --json`。

### 2.2 通过 MCP 接入

当本地服务运行后，可在支持 Streamable HTTP 的 MCP 客户端中配置：

```json
{
  "mcpServers": {
    "ffbeacon": {
      "type": "streamableHttp",
      "url": "http://127.0.0.1:7701/mcp",
      "headers": {
        "Authorization": "Bearer <从数据目录 server.json 读取的 token>"
      }
    }
  }
}
```

- 数据目录默认位置：Windows 为 `%LOCALAPPDATA%\FFBeacon\server.json`；便携模式为程序旁 `data\server.json`。
- 当前 MCP 暴露的工具包括：`probe`、`doctor`、`suggest`、`trial`、`status`、`show`、`log`、`verify`、`render`（只建草稿）、`cancel`、`schema`。确认/驳回/固定/修改设置等人类闸门操作仅在网页控制台提供。

---

## 3. 网页控制台操作指南（面向人类用户）

1. **队列首页**：
   - 实时查看正在运行、排队中、待确认（`draft`）及已结束的任务；
   - 查看顶部临时空间占用，点击 **清理临时文件** 释放非固定的历史试编码产物。
2. **新建试编码 / 批量选择文件夹**：
   - 点击 **新建** → **选择文件或目录**（支持桌面/文档/视频/下载等快捷入口与盘符浏览；Windows 拖入文件可作路径提示）。
   - 选中文件夹后，系统默认全选已探测的视频，可按需要取消勾选不需要转换的文件。
   - **默认参数为直通复制（`video.mode = copy`）**：不重编码画面，仅换封装或裁剪；需要压缩体积时请切换到「重新编码」选择预设、CRF 质量、目标码率或目标体积（MB），并可勾选「测量画质指标」。
   - 若不确定效果，可在单文件场景点击 **自动三档** 一键生成高质量/均衡/小体积对比组。
3. **对比与查看结果**：
   - 在队列或任务详情进入 **同组比较**，对比不同方案的输出体积、码率、SSIM 与预览画面。
   - 选中满意的试编码方案后，点击生成交付草稿。
4. **审查与确认交付（关键安全门）**：
   - 所有 AI 创建的交付任务都处于 **待确认** 状态，不会擅自覆盖或占用硬盘出片。
   - 打开待确认任务详情，核对输出路径、覆盖选项与生成的 FFmpeg 参数，确认无误点击 **确认并渲染**；若不满意，填写驳回原因点击 **驳回**，AI 下一次查询任务即可读取你的反馈并调整参数。

---

## 4. 常见错误码与排查方向

| 错误码 / 现象            | 原因                                       | 建议处理                                                        |
| ------------------------ | ------------------------------------------ | --------------------------------------------------------------- |
| `server_unreachable`     | 本地 FFBeacon 服务未启动或端口不匹配       | 先执行 `ffbeacon serve` 或双击 exe；检查 `FFBEACON_SERVER` 变量 |
| `ffmpeg_missing`         | 未找到可用 `ffmpeg`/`ffprobe`              | 在网页「设置」一键获取，或确认 `ffmpeg` 与 `ffprobe` 在同一目录 |
| `filter_missing`         | 源为 HDR 视频但本机缺少 `zscale`/`tonemap` | 更换完整构建版 FFmpeg，或显式设置 `video.tonemap = "none"`      |
| `container_incompatible` | 容器不支持所选视频/音频/字幕编码           | 例如 VP9 选 `webm`/`mkv`，直通字幕选 `mkv`                      |
| `human_only`             | 通过 CLI/MCP 尝试调用确认、驳回或改设置    | 属安全设计限制，请在浏览器控制台完成确认/修改                   |
| `output_exists`          | 目标输出路径已存在文件且未允许覆盖         | 更换输出文件名，或显式开启覆盖（`--overwrite`）                 |
