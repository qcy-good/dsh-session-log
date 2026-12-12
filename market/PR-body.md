## 新增两个插件

- **qcy-good/dsh-compact-once** — 在模型请求前把工具结果剪枝与旧历史摘要合成一次压缩事务，省一次缓存重建；默认保留官方 16% 尾部并抢在内置阈值前触发；生产实测上下文 635,892 → 171,318 tokens，组合实测 441,918 → 226,498 tokens。
- **qcy-good/dsh-session-log** — 常驻 `session_log` 工具跨会话读取/解码会话日志：`decode` 只回临时 JSONL 路径，不把日志正文灌进上下文；逐帧解析多帧 zstd，免写解码脚本；v0.1.2 采用 A，把“优先用本工具、别写 zstd”并入 tool description，不再额外注册 system prompt section；实测 1.27MB zstd → 4.13MB JSONL 约 60ms，36.7MB live 导出约 0.5s；自己写脚本+灌日志约 15K–300K+ tokens/次，本插件约 2–22K tokens/次。

## 条目

- `data/plugins/qcy-good__dsh-compact-once.yml`（category `usage`）
- `data/plugins/qcy-good__dsh-session-log.yml`（category `development`）

## 验证

- 两个仓库均为 public；`dsh-compact-once` 带 `v0.1.0` tag/Release，`dsh-session-log` 带 `v0.1.2` tag/Release；
- `dsh-compact-once` selftest 11 条、`dsh-session-log` selftest 8 条；容器 `check-all.ps1` 8 组全绿；
- A/B 真实 subagent 测试：A（无 section、仅增强 description）仍主动用 `session_log summary/list/decode`，未写 zstd；B（按最新 user 消息动态注入）在 time-context/后台通知下漏/误注入，故 v0.1.2 采用 A；
- 两个仓库创建于 2026-12-12，市场 CI 的 1 天 repo-age 规则在 2026-12-13 后满足；此前 PR 的检查会先红，`regate.yml` 每 6 小时自动重跑。
