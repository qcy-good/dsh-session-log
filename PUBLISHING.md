# dsh-session-log · 上架状态

> 发版机制（三件套、市场判定、PR/CI、凭据坑）唯一源在容器 `..\docs\发版与市场.md`；本文件只记本插件状态与待办。

## 一、现状

| 项 | 状态 |
|---|---|
| 源码仓库 | `https://github.com/qcy-good/dsh-session-log`（public，`main`，无 LICENSE 文件；package 标 MIT） |
| 安装态（本机） | `link:C:/Users/Yang/Desktop/DshPlugin/dsh-session-log` → 市场归为 `linked`，看不到自己的「有新版本」徽标 |
| 安装串（对外） | `dsh plugin --profile web add github:qcy-good/dsh-session-log` |
| 仓库 topic | `dsh-plugin`、`deepseek-harness` |
| 市场条目 | `data/plugins/qcy-good__dsh-session-log.yml`（category `dev`），镜像在 `market/` |
| 收录 PR | `#22598`（open；与 dsh-compact-once 同一 PR；2026-12-18 推分支提交 `a86c7df` 更新条目描述并重新触发检查） |
| repo-age 窗口 | 建仓 2026-12-12 05:40 +08；最早可提 2026-12-13 07:40 +08（26h 缓冲）；本 PR 在 14h 时提，早于窗口 |
| 版本说明 | 远端最新 Release `v0.1.6`（2026-12-18 发布）；`main`、tag `v0.1.6`、Release 三件套已闭环 |
| npm | 不发布 |

## 二、卖点（写进市场条目的口径）

- v0.1.4 加临时文件自动清理：只清 `os.tmpdir()` 下本插件前缀 `dsh-session-*.jsonl`，默认 24 小时 / 10 个 / 256MB，插件加载和每次 `decode` 前各跑一次；同会话覆盖、不碰其他程序文件。
- v0.1.3 采用 A 并精简 description 到 90 字：description 承担“优先用、别写 zstd”的行为提示，action/session/limit 细节交给 `parameters`；无额外 system prompt section；schema 约 100–180 tokens/请求，缓存后更小；
- A/B 真实 subagent 验证：A（无 section、仅增强 description）仍主动用 `summary/list/decode`，未写 zstd；B（按最新 user 消息动态注入）在 time-context/后台通知下漏/误注入，不采用；
- schema 是插件自创的工具定义（name/description/parameters/output），不是 DSH 原生工具；不装插件就没有；
- decode 只回临时路径，不把日志正文灌进模型上下文；
- 逐帧解析多帧 zstd，模型不必临时写解码脚本；
- 实测 1.27MB zstd → 4.13MB JSONL 约 59.5ms；36.7MB live 导出约 0.5s；
- 自己写脚本+灌日志约 15K–300K+ tokens/次；本插件约 2–22K tokens/次；
- 跨会话、压缩历史、继承标注、当前/活动/归档会话都可查。

## 三、发一版摘要

改 `package.json` 的 `version` → 推 `main` → 建同名 Release（tag `v<version>`，正文写人话）。脚本、40 位 sha、4 KB 上限、24 小时生效延迟都在 `..\docs\发版与市场.md` 第 2 节；本插件 `-Release` 只打本地 tag，推送需手动。

## 四、本插件相关文件

| 文件 | 作用 |
|---|---|
| `market/qcy-good__dsh-session-log.yml` | 上游条目副本（与上游一致，不带注释） |
| `../docs/market/dsh-session-log.md` | 市场 PR 正文草稿（容器统一存放） |
| `PUBLISHING.md` | 本文件 |
| `icon.svg` / `assets/` | 暂无；市场 tile 用默认，后续可补 GitHub 托管位图 |

## 五、待办

- `#22598` 在途：2026-12-18 更新市场条目描述（补 v0.1.5 标题列、v0.1.6 投影 API 兼容）并推 commit `a86c7df` 到 `qcy-good:compact-once-session-log`，重新触发 `check` 与 `Submission gate`；仓库已满 1 天，等检查结果与合并，合并后市场数据最长 24 小时生效。
- v0.1.5 发布完成（2026-12-14）、v0.1.6 发布完成（2026-12-18）：`main`、tag、GitHub Release 三件套均已同步。
- 下次新插件按 `..\docs\发版与市场.md` 第 3.0/10.0 节排期：决定上架当天建公开仓，`created_at` 满 26 小时后再提 PR，首轮即绿，不依赖 `regate`。
- 图标/截图可选，补的时候市场 tile 用 `icon:`，必须是 GitHub 托管的 png/jpg/webp，不收 svg。
