# Changelog

## v0.1.6（2026-12-15）

- 适配 DSH 0.2.3-alpha.4 起删除旧投影 API 的变更：`list` 标题优先读 `sessionProjections.getProjectionsFromCache`，先读当前 Session 格式，未命中再带 `acceptLowerFormatVersion: true` 读低格式（照官方 `api-session` 的两步写法）；修复 DSH 0.3.0-rc.2 下标题全部显示 `(无标题)` 的问题。
- 保留旧版兼容：新服务不可用、返回空或抛错时回退 `sessionProjectionCache.cachedSnapshot`（DSH 0.2.3-alpha.3 及更早）；两条路径都原样传 header，不做 `version` → `formatVersion` 映射。
- 暂不声明 `engines.dsh`：未实测新旧 API 的版本边界，双路径让插件继续在旧版 DSH 加载；运行版本 0.3.0-rc.2 实测通过。
- selftest 增加双路径用例：当前格式命中、低格式兜底、旧 API 回退、空标题/抛错/服务缺失降级，并继续锁住「原样传 header」引用。
- 无其他行为变更：解码器、`summary`、`decode`、临时文件清理、`inject`、工具 description 均未改。

## v0.1.5（2026-12-13）

- `list` 增加会话标题列：从 DSH 的 `sessionProjectionCache` 服务读取（零 I/O 内存读），不再只能看 UUID 猜是哪个会话。取不到标题时显示 `(无标题)`，列不会错位。
- **注意实现契约**：`cachedSnapshot(header, ['title'])` 必须收到**原样的 session header**——服务内部自己用 `header.version` 映射 `formatVersion`；若把 header 重建成 `{ formatVersion, createdAt, cwd, isSeeded }` 丢了 `version`，会静默匹配失败（实测原始 header 47/47 命中，重建后 0/47）。插件里不做任何字段映射，selftest 锁住这一点。
- 服务缺失或调用异常时降级为 `(无标题)`，插件不崩；服务句柄惰性获取（其初始化是异步的，`apply` 时可能还没注册）。
- 未声明参数改为报错：`session_log({action:'list', query:'接手'})` 现在抛 `未知参数：query（可用：action、session、limit）`，不再静默返回全量列表。此前静默忽略会被误读成「没有匹配结果」。
- 无其他行为变更：解码器、`summary`、`decode`、临时文件清理、`inject`、工具 description 均未改。

## v0.1.4（2026-12-12）

- `decode` 临时文件自动清理：只扫 `os.tmpdir()` 下本插件前缀 `dsh-session-*.jsonl`，默认保留 24 小时、最多 10 个、总计 256MB；插件加载和每次 `decode` 前各执行一次。
- 同一会话重复 `decode` 仍覆盖同一文件；不同会话各一个文件，过期/超限自动删除；不触碰其他程序的临时文件。
- 新增配置 `tempRetentionHours` / `tempMaxFiles` / `tempMaxTotalMB`（默认 24 / 10 / 256）。
- selftest 增加临时文件清理用例；真实 subagent 测试确认 `decode` 仍正常。

## v0.1.3（2026-12-12）

- 精简 tool description：160 字 → 90 字，action/session/limit 的说明交给 `parameters`，不再在 description 里重复。
- 真实 subagent 测试：无 section、仅 90 字 description 时仍正确调用 `summary` / `decode`，未写 zstd；action 从 `parameters.action` 的 enum 读到。
- schema 约 150–250 → 约 100–180，净省约 50–80 tokens/请求；缓存后有效差异更小。
- 无行为变更：不改 `inject`、不加 section、不改工具参数。

## v0.1.2（2026-12-12）

- 采用 A：把“优先用 session_log、不要临时写 zstd 脚本”并入工具 description，移除全局 system prompt section；`inject` 从 `['tools','agents','systemPrompt']` 改为 `['tools','agents']`。
- A/B 真实 subagent 测试：A（无 section、只靠增强 description）仍主动调用 `session_log summary/list/decode`，未写 zstd；B（按最新 user 消息动态注入）在 time-context/后台 subagent 通知下出现漏注入和误注入，暂不采用。
- 固定开销由 section 50–70 + schema 150–250 变为 schema+nudge 170–290，净省约 10–50 tokens/请求；缓存后有效差异更小。
- README/PUBLISHING/市场条目同步说明：schema 是插件自创的工具定义，不是 DSH 原生工具。

## v0.1.1（2026-12-12）

- 系统提示词 section 缩短：删掉 action 列表（工具描述已有），只留“查会话问题/解码日志用 session_log，不要写 zstd 脚本”；约省几十 tokens。
- 插件页/README/市场条目补充实测优势：1.27MB zstd → 4.13MB JSONL 约 59.5ms；36.7MB live 导出约 0.5s；decode 只回临时路径，不灌日志正文；自己写脚本+灌日志约 15K–300K+ tokens/次，本插件约 2–22K tokens/次。
- 包元数据补充 keywords/license/author/repository/homepage/bugs。

## v0.1.0

- 定名 `dsh-session-log`，工具名 `session_log`；
- 新增 `action=decode`：导出解压后的 JSONL 临时文件，供模型/用户用 read/grep 查问题；
- 新增系统提示词 section：查会话问题或解码会话日志时优先使用 `session_log`，不临时写 zstd 解码脚本；
- 保留 `action=summary`（压缩历史/事件计数）和 `action=list`（最近会话）；
- 多帧 zstd 逐帧解码，处理 checksum、skippable 帧和末尾不完整帧；
- 插件页中文元数据（`package.json` + `locale/zh.json`）；
- selftest 8 条。
