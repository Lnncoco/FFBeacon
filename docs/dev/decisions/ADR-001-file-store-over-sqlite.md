# ADR-001：彻底放弃 SQLite，采用纯文件配置 + 内存索引分片原子 JSON (`StateStore`)

- 状态：Accepted（2026-12-03 / Round 2 修订）
- 关联里程碑：M11-0（前置取代原 M12-1 DB v6 迁移）

## 1. 背景与问题

早期版本引入 `bun:sqlite` 持久化 `meta`、`media`、`tasks` 与 `presets`。经实盘审查（见 `apps/core/src/server/db.ts`、`repo/tasks.ts`）发现：

1. 全仓几乎无真正的关系型 `JOIN` 或复杂 SQL 聚合查询，核心字段（`facts_json`、`params_json`、`compile_meta_json`、`argv_json`、`metrics_json`、`warnings_json`、`run_meta_json`）均以 JSON 字符串塞入 TEXT 列，反而导致约 1,100 行 ORM/SQL 拼装与双份序列化样板代码；
2. 每次结构演进（如新增 `batch_id`、`slice`）都要编写繁琐的 SQLite `ensureColumn`、`schema_version` 升级与 `COLLATE NOCASE` 对齐代码；
3. SQLite 二进制库（含 `-wal`/`-shm`）对普通用户和外部排查 AI 不够直观，无法像查看文本文件一样直接打开预设或任务明细。

同时，FFBeacon 的并发与访问模型具备以下确定前提：

- 服务由 `server.lock` 保证**单实例、单进程独占写权**，CLI 与 MCP 一律通过本地 HTTP REST 通信；
- 单个工作目录的媒体数量通常为几十至数百个视频、数百条以内任务，完全可驻留内存索引。

## 2. 决策

**在 M11-0 彻底移除 `bun:sqlite` 与 SQL 迁移体系，切换为「外部明文配置 + 单进程内存索引 + 分片原子 JSON `StateStore`」：**

1. **外部可读配置与预设**：
   - `<数据目录>/config.json`：全局设置；
   - `<数据目录>/presets.json`：全部内置与用户预设（可版本控制、手工备份或直接检视）。
2. **分片任务与媒体运行态（`<数据目录>/state/`）**：
   - `state/meta.json`：`{ state_schema_version, params_contract, seq }`；
   - `state/media.json`：已探测的 `media` 记录集合；
   - `state/tasks/<task_id>.json`：每任务一个原子 JSON 文件（约 1–3 KB），**消除每次写单个任务都重写全量历史大文件的写放大问题**。
3. **热冷数据分离写入策略**：
   - 内存维护 `Map` 索引（`byId`、`bySeq`、`byGroupId`、`byBatchId`、`byMediaCacheKey`）与单进程 FIFO 异步写队列（确保无竞态、CAS 状态校验与全局单调 `seq`）；
   - 状态跃迁（`draft`/`confirm`/`reject`/`cancel`/`done`/`failed`/`interrupted`/`pin`/`child_pid`/`media` 写入）同步调用 `writeJsonAtomic` 立即落盘；
   - 运行期高频进度（`progress`/`speed`/`eta_seconds`）更新内存 + SSE 推送，磁盘按 3 秒节流或在切换 `phase` 时落盘一次。
4. **Windows 原子写稳健性**：`infra/fs-json.ts` 增加针对 Windows `EPERM`/`EBUSY` 文件占用的短指数退避重试，避免防病毒/编辑器临时锁定导致崩溃。
5. **平滑迁出旧库**：M11-0 启动时若发现历史 `db/ffbeacon.db` 且 `state/meta.json` 尚未初始化，自动用只读方式无损导出其中自定义 `presets`、`media`、`tasks` 与 `meta.seq` 后标记已迁移，之后代码库彻底删除 `db.ts` 与 `bun:sqlite` 引用。

## 3. 代价与系统不变量

- **代价**：失去跨进程直接读写并发能力；若未来产品演进为“多进程/上万任务后台”，需升级存储引擎。在当前“个人本机目录批处理单进程服务”边界内，该代价收益比极高。
- **执行时刻（为什么放在 M11-0）**：先按 M10 清单保持现有 SQLite v5 稳定修完 P0/P1；一进入 M11 先做去 SQL 化，从而**直接跳过毫无意义的 SQL DB v6（`batch_id`/`slice_json` 列迁移）开发工作**。
- **不变量**：
  - 只有 `apps/core/src/server/store/` 有权读写 `state/` 文件，严禁在 `routes/` / `service/` / `cli/` 直接读取或拼装持久化文件；
  - 外部 `presets.json` / `config.json` 写入仍严格受 `human_only`（UI cookie + 回环 Origin）权限闸门保护。
