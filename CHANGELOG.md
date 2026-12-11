# Changelog

## v0.1.0（2026-12-12）

- 首个公开版本：跨会话读取/解码会话日志

## v0.1.0

- 定名 `dsh-session-log`，工具名 `session_log`；
- 新增 `action=decode`：导出解压后的 JSONL 临时文件，供模型/用户用 read/grep 查问题；
- 新增系统提示词 section：查会话问题或解码会话日志时优先使用 `session_log`，不临时写 zstd 解码脚本；
- 保留 `action=summary`（压缩历史/事件计数）和 `action=list`（最近会话）；
- 多帧 zstd 逐帧解码，处理 checksum、skippable 帧和末尾不完整帧；
- 插件页中文元数据（`package.json` + `locale/zh.json`）；
- selftest 8 条。

