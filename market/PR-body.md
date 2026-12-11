## 新增两个插件

- **qcy-good/dsh-compact-once** — 在模型请求前把工具结果剪枝与旧历史摘要合成一次压缩事务，省一次缓存重建；默认保留官方 16% 尾部并抢在内置阈值前触发。
- **qcy-good/dsh-session-log** — 常驻 `session_log` 工具跨会话读取/解码会话日志，查压缩历史、最近会话，并在模型查问题时导出解压后的 JSONL。

## 条目

- `data/plugins/qcy-good__dsh-compact-once.yml`（category `usage`）
- `data/plugins/qcy-good__dsh-session-log.yml`（category `development`）

## 验证

- 两个仓库均为 public，带 `v0.1.0` tag/Release；
- `dsh-compact-once` selftest 11 条、`dsh-session-log` selftest 8 条；容器 `check-all.ps1` 8 组全绿；
- 两个仓库创建于 2026-12-12，市场 CI 的 1 天 repo-age 规则在 2026-12-13 后满足；此前 PR 的检查会先红，`regate.yml` 每 6 小时自动重跑。
