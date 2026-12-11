# Changelog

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
