# dsh-session-log

读取/解码 DSH 会话日志：查问题、看会话历史、统计压缩次数。

## 优势

- **不让日志正文进上下文**：`decode` 只返回临时 JSONL 路径、行数和字节数（约 50 tokens），不把 36MB 日志灌进模型；后续 `read`/`grep` 只读需要的部分。
- **免写 zstd 解码脚本**：`session.v4.jsonl.zstd` 是多帧拼接，Node 的 `zstdDecompressSync` 只解第一帧；本插件自己逐帧解析，模型不必临时试错。
- **实测速度**：1.27MB zstd / 762 帧 → 4.13MB JSONL，解压 28.2ms、解析 14.1ms、建 JSONL+写盘 17.1ms，合计 **59.5ms**；当前 36.7MB live 日志导出约 **0.5s** 级。
- **省的是脚本试错 + 大段日志入上下文**：自己写解码脚本再读日志，通常要 15K–300K+ tokens/次；本插件 `summary` 约 0.5–1K、`decode` 约 50、按需读 1–20K，合计约 2–22K tokens/次。固定成本只有 schema 约 100–180 tokens（v0.1.3 起 description 精简为 90 字、无 section；v0.1.4 加临时文件自动清理），且在缓存前缀里。
- **新会话自动会用**：工具 schema 自动进入系统提示；v0.1.3 起 tool description 精简为 90 字并保留“查会话问题/解码日志优先用 session_log，不要临时写 zstd 脚本”，不再额外注册 system prompt section。
- **A/B 实测**：`sectionMode: none` + 增强 description 的新 subagent 仍主动调用 `summary/list/decode`，未写 zstd；v0.1.3 进一步把 description 压到 90 字，复测仍正确选 action。按“最新 user 消息”动态注入会在 time-context/后台 subagent 通知下漏注入或误注入，所以 v0.1.2 采用 A、v0.1.3 精简 description。
- **临时文件会清理**：`decode` 写到 `os.tmpdir()`，插件加载和每次 `decode` 前清理自己的 `dsh-session-*.jsonl`；默认保留 24 小时、最多 10 个、总计 256MB，同一会话覆盖同一文件，不碰其他程序的临时文件。
- **跨会话 + 压缩历史**：`summary` 报告压缩次数/时间/规模、事件计数和继承关系；`list` 查最近会话并显示会话标题；`decode` 支持当前、活动、归档会话。

## 解决什么

DSH 的 `session.v4.jsonl.zstd` 不是一个普通 zstd 文件，而是**多条 JSONL 各自的 zstd 帧拼接**：

- Node 的 `zstdDecompressSync` 只解第一帧；
- 流式解码器遇到第二帧的 magic 会报 `Unknown frame descriptor`；
- 直接按文本读又会读到压缩字节。

本插件把逐帧解析、解压、统计和导出封进 Host 工具 `session_log`。注册后 schema 自动进入系统提示，**工具 description 本身要求模型在查问题、决定解码会话时优先使用它**；v0.1.3 起 description 精简为 90 字，action/session/limit 细节由 `parameters` 承担，不再注册全局 system prompt section，避免“不用也带”的常驻开销。

## 用法

| 问题 | 工具参数 |
|---|---|
| 这个会话压缩了几次？ | `{"action":"summary"}` |
| 另一个会话呢？ | `{"action":"summary","session":"session-..."}` |
| 最近有哪些会话？ | `{"action":"list","limit":8}` |
| 帮我把这个会话日志解压出来查问题 | `{"action":"decode"}` 或 `{"action":"decode","session":"session-..."}` |

`summary` 返回会话头、压缩列表、事件计数和数据来源。

`list` 返回最近会话，每行格式为 `id | 更新时间 | 标题 | cwd | 日志路径`。标题从 DSH 的 `sessionProjections.getProjectionsFromCache` 读取（DSH 0.2.3-alpha.4+；先读当前格式，再以 `acceptLowerFormatVersion` 兜底，零 I/O 内存读，不额外解析日志）；旧版 DSH 自动回退 `sessionProjectionCache.cachedSnapshot`。新建会话还没生成标题时显示 `(无标题)`，列不会错位。传未声明的参数（例如 `query`）会直接报错，不会被静默忽略。

`decode` 把当前/活动会话的内存事件，或归档会话的日志，写成临时 JSONL：

```
已解码 session-... → C:\Users\...\Temp\dsh-session-session-....jsonl
8123 行 / 36219145 字节；来源：当前会话（内存）
可继续用 read/grep 查看该文件。
```

它**不把整份日志灌进模型上下文**，只返回路径；模型/用户再用 `read`、`grep` 检查。

## 当前会话与跨会话

- `session: "current"`（默认）：summary 读内存 `snapshotEvents`；decode 用内存事件写 JSONL，不碰正在写入的文件；
- 另一个**活动**会话：通过 `ctx.agents.get(id)` 读内存；
- 归档/其他会话：定位 `~/.dsh/sessions/<workspace>/session-<id>/session.v4.jsonl.zstd`，逐帧解压；
- 末尾帧不完整（仍在写入）时返回已有部分并标注，不抛异常；
- 种子/分支会话（`isSeeded`）的压缩计数含父会话继承历史，报告会标注「继承」。

## 文件

- `index.js`：多帧 zstd 解码、会话定位、summary/list/decode、工具 description 行为提示；
- `selftest.mjs`：合成多帧日志、截断末帧、skippable 帧、JSONL 导出、临时文件清理、`list` 标题取值契约；
- `cordis.patch.yml`：bundle 挂载行（row id `session-log`）；
- `locale/{zh,en}.json`：插件页标题/简介。

## 限制

- 只读会话，不修改会话；
- summary 只返回统计；decode 只写临时文件，不把日志内容塞进上下文；
- 同步解码大日志会占用一次工具调用时间，但不会写会话；
- 没有读权限或会话不存在时返回明确错误。
