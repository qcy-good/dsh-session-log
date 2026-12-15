/**
 * dsh-session-log: read or decode DSH session logs across sessions, report
 * compaction history and event counts, and export a decoded JSONL for
 * investigation. The durable log is a concatenation of zstd frames, one per
 * line/batch; Node's single-buffer zstd decoder only reads the first frame, so
 * this plugin walks the frame headers itself and decompresses each frame.
 *
 * The tool is registered globally, so a new session sees `session_log` in its
 * tool list without any per-session instruction from the user. The tool
 * description itself asks the model to prefer this tool when it decides to
 * decode a session during an investigation, instead of writing an ad-hoc zstd
 * script; no global system-prompt section is registered.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'

export const name = 'session-log'
export const inject = ['tools', 'agents']

const ZSTD_MAGIC = 0xfd2fb528
const SKIPPABLE_MASK = 0xfffffff0
const SKIPPABLE_MAGIC = 0x184d2a50
const HEADER_PREFIX_BYTES = 64 * 1024
const MAX_BLOCK_GUARD = 1000000

/** Resolve the DSH home directory. */
function dshHome() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
}

/** Directory holding every persisted session log. */
function sessionsRoot() {
  return path.join(dshHome(), 'sessions')
}

/**
 * Decompress a session log that is a concatenation of zstd frames.
 * A partial final frame (a live writer may be mid-append) yields `truncated`
 * instead of an exception; already decoded frames are still returned.
 *
 * @param {Buffer} buffer raw .jsonl.zstd bytes
 * @returns {{text: string, frames: number, truncated: boolean}}
 */
export function decodeSessionLog(buffer) {
  const parts = []
  let offset = 0
  let frames = 0
  let truncated = false
  const need = (count) => offset + count <= buffer.length

  while (offset < buffer.length) {
    const start = offset
    if (!need(4)) {
      truncated = true
      break
    }
    const magic = buffer.readUInt32LE(offset)
    offset += 4

    if (magic === ZSTD_MAGIC) {
      if (!need(1)) {
        truncated = true
        break
      }
      const descriptor = buffer[offset++]
      const fcsFlag = descriptor >>> 6
      const singleSegment = (descriptor >>> 5) & 1
      const checksum = (descriptor >>> 2) & 1
      const dictFlag = descriptor & 3

      if (!singleSegment) {
        if (!need(1)) {
          truncated = true
          break
        }
        offset += 1
      }
      if (dictFlag) {
        const dictBytes = [0, 1, 2, 4][dictFlag]
        if (!need(dictBytes)) {
          truncated = true
          break
        }
        offset += dictBytes
      }
      const fcsSize = fcsFlag === 0 ? (singleSegment ? 1 : 0) : fcsFlag === 1 ? 2 : fcsFlag === 2 ? 4 : 8
      if (!need(fcsSize)) {
        truncated = true
        break
      }
      offset += fcsSize

      let last = false
      let guard = 0
      while (!last) {
        if (!need(3)) {
          truncated = true
          break
        }
        const header = buffer.readUIntLE(offset, 3)
        offset += 3
        last = (header & 1) !== 0
        const blockType = (header >>> 1) & 3
        const blockSize = header >>> 3
        if (blockType === 3) throw new Error('session log contains an invalid zstd block')
        const payloadBytes = blockType === 1 ? 1 : blockSize
        if (!need(payloadBytes)) {
          truncated = true
          break
        }
        offset += payloadBytes
        if (++guard > MAX_BLOCK_GUARD) throw new Error('session log block count is unreasonable')
      }
      if (truncated) break
      if (checksum) {
        if (!need(4)) {
          truncated = true
          break
        }
        offset += 4
      }

      const frame = buffer.subarray(start, offset)
      try {
        parts.push(zlib.zstdDecompressSync(frame))
      } catch (error) {
        throw new Error(`cannot decompress session log frame at byte ${start}: ${error && error.message}`)
      }
      frames += 1
    } else if ((magic & SKIPPABLE_MASK) === SKIPPABLE_MAGIC) {
      if (!need(4)) {
        truncated = true
        break
      }
      const length = buffer.readUInt32LE(offset)
      offset += 4
      if (!need(length)) {
        truncated = true
        break
      }
      offset += length
    } else {
      throw new Error(`unrecognized session log frame at byte ${start}`)
    }
  }

  return { text: Buffer.concat(parts).toString('utf8'), frames, truncated }
}

/**
 * Parse decompressed JSONL into the session header and event list.
 * @param {string} text decompressed session log text
 * @returns {{header: Record<string, unknown> | null, events: Array<Record<string, unknown>>}}
 */
export function parseSessionText(text) {
  let header = null
  const events = []
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    let value
    try {
      value = JSON.parse(line)
    } catch {
      continue
    }
    if (value && value.type === 'session') {
      header = value
      continue
    }
    const event = value && value.event ? value.event : value
    if (event && event.type) events.push(event)
  }
  return { header, events }
}

/**
 * Build the JSONL form used by `action=decode`: one session header followed by
 * the event lines.
 * @param {Record<string, unknown> | null} header
 * @param {Array<Record<string, unknown>>} events
 * @returns {string}
 */
export function buildSessionJsonl(header, events) {
  const lines = []
  if (header) lines.push(JSON.stringify({ ...header, type: 'session' }))
  for (const event of events) lines.push(JSON.stringify(event))
  return `${lines.join('\n')}\n`
}

/**
 * Summarize a session's compaction history and basic event counts.
 * @param {Record<string, unknown> | null} header session header
 * @param {Array<Record<string, unknown>>} events session events
 */
export function summarizeSession(header, events) {
  const compactions = []
  const counts = { events: events.length, turns: 0, assistantMessages: 0, toolResults: 0 }
  for (const event of events) {
    if (!event || !event.type) continue
    if (event.type === 'compaction/summary') {
      const data = event.data && typeof event.data === 'object' ? event.data : {}
      compactions.push({
        time: typeof event.time === 'number' ? event.time : null,
        shadowedTokens: Number(data.shadowedTokenCount) || 0,
        items: Array.isArray(data.shadowedSeqs) ? data.shadowedSeqs.length : 0,
      })
    } else if (event.type === 'turn/start') {
      counts.turns += 1
    } else if (event.type === 'assistant/message') {
      counts.assistantMessages += 1
    } else if (event.type === 'tool/result') {
      counts.toolResults += 1
    }
  }
  return {
    header: {
      id: header && typeof header.id === 'string' ? header.id : '',
      createdAt: header && typeof header.createdAt === 'number' ? header.createdAt : null,
      cwd: header && typeof header.cwd === 'string' ? header.cwd : '',
      agentPreset: header && typeof header.agentPreset === 'string' ? header.agentPreset : '',
      isSeeded: Boolean(header && header.isSeeded === true),
      parentSession: header && typeof header.parentSession === 'string' ? header.parentSession : '',
    },
    compactions,
    counts,
  }
}

/** Render one session summary as bounded text. */
function renderSummary(summary, source) {
  const lines = []
  const header = summary.header
  lines.push(`会话 ${header.id || '?'}`)
  if (header.cwd) lines.push(`cwd：${header.cwd}`)
  if (header.agentPreset) lines.push(`预设：${header.agentPreset}`)
  if (header.createdAt) lines.push(`创建：${new Date(header.createdAt).toISOString()}`)
  if (header.isSeeded) {
    lines.push(`继承：是${header.parentSession ? `（父 ${header.parentSession}）` : ''}；压缩计数含继承历史`)
  }
  lines.push(`压缩 ${summary.compactions.length} 次：`)
  if (summary.compactions.length === 0) {
    lines.push('- 无')
  } else {
    for (const compaction of summary.compactions) {
      const when = compaction.time === null ? '?' : new Date(compaction.time).toISOString()
      lines.push(`- ${when}  压缩 ${compaction.shadowedTokens} tokens / ${compaction.items} 条`)
    }
  }
  lines.push(
    `事件：turn/start ${summary.counts.turns}，assistant/message ${summary.counts.assistantMessages}，`
    + `tool/result ${summary.counts.toolResults}`,
  )
  lines.push(`数据来源：${source}`)
  return lines.join('\n')
}

/** Find the log file inside one session directory. */
function findLogInDir(dir) {
  let names
  try {
    names = fs.readdirSync(dir)
  } catch {
    return null
  }
  const logs = names.filter((entry) => /^session.*\.jsonl(\.zstd)?$/.test(entry))
  if (logs.length === 0) return null
  logs.sort((a, b) => Number(b.endsWith('.zstd')) - Number(a.endsWith('.zstd')))
  return path.join(dir, logs[0])
}

/**
 * Resolve a session argument to a log file. Accepts a full path, a session
 * directory, a session id with or without the `session-` prefix.
 */
function findSessionFile(target) {
  const resolved = path.resolve(target)
  if (fs.existsSync(resolved)) {
    const stat = fs.statSync(resolved)
    if (stat.isDirectory()) {
      const log = findLogInDir(resolved)
      if (log) return log
    } else if (stat.isFile()) {
      return resolved
    }
  }
  const id = target.startsWith('session-') ? target : `session-${target}`
  const root = sessionsRoot()
  let workspaces = []
  try {
    workspaces = fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory())
  } catch {
    workspaces = []
  }
  for (const workspace of workspaces) {
    const dir = path.join(root, workspace.name, id)
    if (!fs.existsSync(dir)) continue
    const log = findLogInDir(dir)
    if (log) return log
  }
  throw new Error(`找不到会话日志：${target}（可先用 action=list 查会话 id）`)
}

/** Read the first (header) frame from a log without loading the whole file. */
function readSessionHeader(file) {
  let descriptor
  try {
    descriptor = fs.openSync(file, 'r')
    const buffer = Buffer.alloc(HEADER_PREFIX_BYTES)
    const bytes = fs.readSync(descriptor, buffer, 0, buffer.length, 0)
    if (bytes <= 0) return null
    const decoded = decodeSessionLog(buffer.subarray(0, bytes))
    return parseSessionText(decoded.text).header
  } catch {
    return null
  } finally {
    if (descriptor !== undefined) {
      try {
        fs.closeSync(descriptor)
      } catch {
        // ignore close failure
      }
    }
  }
}

/** Pull a non-blank title string out of a projection snapshot. */
function titleOf(snapshot) {
  const title = snapshot && snapshot.values ? snapshot.values.title : undefined
  return typeof title === 'string' && title.trim() !== '' ? title : null
}

/**
 * Read one session's title from the projection registry (DSH 0.2.3-alpha.4+).
 *
 * Two-step read, matching DSH's own api-session: current Session format first,
 * then the lower format as a fallback. Both are zero-I/O views of the persisted
 * cache, so this costs nothing beyond the header `listSessions` already reads.
 *
 * The header must be passed UNCHANGED: the persisted provider matches a stored
 * record through `lifecycleIdentityOf(header)`, which reads `header.version` and
 * maps it to the record's `formatVersion`. A header rebuilt as
 * `{ formatVersion, createdAt, cwd, isSeeded }` loses `version`, never matches,
 * and silently yields no title (measured 0/47 that way, 47/47 with the raw
 * header). Never add a mapping here.
 */
function titleFromProjections(projections, header) {
  if (!projections || typeof projections.getProjectionsFromCache !== 'function' || !header) return null
  try {
    const snapshot = projections.getProjectionsFromCache(header, ['title'])
      ?? projections.getProjectionsFromCache(header, ['title'], { acceptLowerFormatVersion: true })
    return titleOf(snapshot)
  } catch {
    return null
  }
}

/**
 * Read one session's title from the legacy projection cache (DSH 0.2.3-alpha.3
 * and earlier). The same "hand back the header, never a copy" contract applies.
 * Kept so sessions still get titles on older DSH releases, which lack the
 * projection registry.
 */
function titleFromLegacyCache(cache, header) {
  if (!cache || typeof cache.cachedSnapshot !== 'function' || !header) return null
  try {
    return titleOf(cache.cachedSnapshot(header, ['title']))
  } catch {
    return null
  }
}

/**
 * Resolve one session's title across DSH releases: the projection registry
 * first, then the legacy cache. A brand-new session has no title row yet; a
 * missing service or a throwing call degrades to null.
 *
 * Exported for selftest, which locks the "hand back the header, never a copy"
 * contract for both paths.
 */
export function titleFromCache(projections, legacyCache, header) {
  return titleFromProjections(projections, header) ?? titleFromLegacyCache(legacyCache, header)
}

/** List recent sessions, newest first; `getTitle(header)` supplies each title. */
function listSessions(limit, getTitle) {
  const root = sessionsRoot()
  const sessions = []
  let workspaces = []
  try {
    workspaces = fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory())
  } catch {
    workspaces = []
  }
  for (const workspace of workspaces) {
    const workspacePath = path.join(root, workspace.name)
    let entries = []
    try {
      entries = fs.readdirSync(workspacePath, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.startsWith('session-')) continue
      const dir = path.join(workspacePath, entry.name)
      const log = findLogInDir(dir)
      if (!log) continue
      let updatedAt = 0
      try {
        updatedAt = fs.statSync(log).mtimeMs
      } catch {
        // keep 0
      }
      sessions.push({ id: entry.name, path: log, updatedAt })
    }
  }
  sessions.sort((a, b) => b.updatedAt - a.updatedAt)
  return sessions.slice(0, limit).map((session) => {
    const header = readSessionHeader(session.path)
    return {
      id: session.id,
      title: getTitle(header),
      cwd: header && typeof header.cwd === 'string' ? header.cwd : '',
      createdAt: header && typeof header.createdAt === 'number' ? header.createdAt : null,
      updatedAt: session.updatedAt,
      path: session.path,
    }
  })
}

/** Render the recent-session list. */
function renderList(sessions) {
  const lines = [`最近 ${sessions.length} 个会话（按更新时间，最多 20 个）：`]
  if (sessions.length === 0) lines.push('- 无')
  for (const session of sessions) {
    const updated = session.updatedAt ? new Date(session.updatedAt).toISOString() : '?'
    // The title cell never disappears: an empty one renders "(无标题)" so the
    // pipe-separated columns stay aligned and parseable.
    lines.push(`- ${session.id} | ${updated} | ${session.title || '(无标题)'} | ${session.cwd || '?'} | ${session.path}`)
  }
  return lines.join('\n')
}

/** Read a whole session log file into a summary. */
function summarizeFile(file) {
  const decoded = decodeSessionLog(fs.readFileSync(file))
  const parsed = parseSessionText(decoded.text)
  if (!parsed.header) throw new Error(`会话日志没有 session 头：${file}`)
  return { summary: summarizeSession(parsed.header, parsed.events), truncated: decoded.truncated }
}

const TEMP_DECODE_PREFIX = 'dsh-session-'
const TEMP_DECODE_SUFFIX = '.jsonl'
const DEFAULT_TEMP_LIMITS = { retentionHours: 24, maxFiles: 10, maxTotalMB: 256 }

/** Normalize the temp-file retention configuration. */
function normalizeTempLimits(rawConfig) {
  const config = rawConfig && typeof rawConfig === 'object' ? rawConfig : {}
  const retentionHours = Number(config.tempRetentionHours)
  const maxFiles = Number(config.tempMaxFiles)
  const maxTotalMB = Number(config.tempMaxTotalMB)
  return {
    retentionHours: Number.isFinite(retentionHours) && retentionHours > 0 ? retentionHours : DEFAULT_TEMP_LIMITS.retentionHours,
    maxFiles: Number.isFinite(maxFiles) && maxFiles >= 1 ? Math.floor(maxFiles) : DEFAULT_TEMP_LIMITS.maxFiles,
    maxTotalMB: Number.isFinite(maxTotalMB) && maxTotalMB > 0 ? maxTotalMB : DEFAULT_TEMP_LIMITS.maxTotalMB,
  }
}

/** Delete only this plugin's stale decoded temp files; never touch other temp files. */
export function pruneTempDecodedSessions(limits, dir = os.tmpdir()) {
  const cutoff = Date.now() - limits.retentionHours * 3600 * 1000
  const maxTotalBytes = limits.maxTotalMB * 1024 * 1024
  let names = []
  try {
    names = fs.readdirSync(dir)
  } catch {
    return { kept: 0, removed: 0 }
  }
  const files = []
  for (const name of names) {
    if (!name.startsWith(TEMP_DECODE_PREFIX) || !name.endsWith(TEMP_DECODE_SUFFIX)) continue
    const file = path.join(dir, name)
    try {
      const stat = fs.statSync(file)
      if (stat.isFile()) files.push({ file, mtimeMs: stat.mtimeMs, size: stat.size })
    } catch {
      // ignore files that disappear or cannot be read
    }
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs)
  let kept = 0
  let removed = 0
  let total = 0
  for (const entry of files) {
    const tooOld = entry.mtimeMs < cutoff
    const tooMany = kept >= limits.maxFiles
    const tooBig = total + entry.size > maxTotalBytes
    if (tooOld || tooMany || tooBig) {
      try {
        fs.unlinkSync(entry.file)
        removed += 1
      } catch {
        // ignore a file another process already removed
      }
    } else {
      kept += 1
      total += entry.size
    }
  }
  return { kept, removed }
}

/** Write a decoded JSONL to a temp file and return its bounded description. */
function writeDecodedSession(text, label, tempLimits) {
  pruneTempDecodedSessions(tempLimits || DEFAULT_TEMP_LIMITS)
  const safe = String(label || 'session').replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 80) || 'session'
  const outputPath = path.join(os.tmpdir(), `dsh-session-${safe}.jsonl`)
  fs.writeFileSync(outputPath, text)
  const bytes = Buffer.byteLength(text)
  const lines = text.split(/\r?\n/).filter((line) => line.length > 0).length
  return { path: outputPath, bytes, lines }
}

/** Render the decode result without dumping the log into model context. */
function renderDecode(label, output, source, truncated) {
  return [
    `已解码 ${label} → ${output.path}`,
    `${output.lines} 行 / ${output.bytes} 字节；来源：${source}${truncated ? '（末尾帧不完整）' : ''}`,
    '可继续用 read/grep 查看该文件。',
  ].join('\n')
}

/**
 * Register the global session_log tool. The description carries the behavioral
 * nudge, so no global system-prompt section is registered.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
export function apply(ctx, rawConfig) {
  const tempLimits = normalizeTempLimits(rawConfig)
  pruneTempDecodedSessions(tempLimits)
  // Resolve the title services lazily and once: their init is async (the
  // projection registry depends on sessionData, and the legacy cache opens a
  // storage domain), so either service may be unregistered when apply() runs.
  // The new registry is preferred; the legacy cache only serves older DSH
  // releases. A missing service only costs the title column, never a throw.
  let titleServicesResolved = false
  let projectionService
  let legacyCacheService
  const titleServices = () => {
    if (!titleServicesResolved) {
      titleServicesResolved = true
      try {
        projectionService = ctx.get('sessionProjections') || undefined
      } catch {
        projectionService = undefined
      }
      try {
        legacyCacheService = ctx.get('sessionProjectionCache') || undefined
      } catch {
        legacyCacheService = undefined
      }
    }
    return { projections: projectionService, legacyCache: legacyCacheService }
  }
  const ALLOWED_ARGS = new Set(['action', 'session', 'limit'])
  const toolDefinition = {
    name: 'session_log',
    description: '读取/解码 DSH 会话日志；查压缩历史、最近会话；decode 只给临时 JSONL 路径，不灌日志正文；需要查会话问题或解码日志时优先用本工具，不要临时写 zstd 解码脚本。',
    parameters: {
      action: {
        type: 'string',
        enum: ['summary', 'list', 'decode'],
        description: 'summary（默认）：统计压缩历史；list：列出最近会话；decode：导出解压后的 JSONL 临时文件。',
      },
      session: {
        type: 'string',
        description: 'current（默认）、会话 id（可带 session- 前缀）或 session.v4.jsonl.zstd 路径。',
      },
      limit: {
        type: 'integer',
        description: 'list 返回条数，1–20，默认 8。',
      },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args, exec) {
      if (!exec.agent) throw new Error('session_log 需要在一个 Agent 会话中调用')
      // Reject undeclared arguments instead of silently ignoring them: a caller
      // that passes `query` and gets the full list back reads that as "no match".
      for (const key of Object.keys(args ?? {})) {
        if (!ALLOWED_ARGS.has(key)) throw new Error(`未知参数：${key}（可用：action、session、limit）`)
      }
      const action = args.action || 'summary'
      if (action === 'list') {
        const limit = Math.min(20, Math.max(1, Number(args.limit) || 8))
        const services = titleServices()
        return renderList(listSessions(limit, (header) => titleFromCache(services.projections, services.legacyCache, header)))
      }

      const agent = exec.agent
      const target = (args.session || 'current').trim()
      const current = target === 'current' || target === agent.session.id
      let live
      if (!current && target.startsWith('session-')) {
        try {
          live = ctx.agents.get(target)
        } catch {
          live = undefined
        }
      }

      if (action === 'summary') {
        if (current) {
          return renderSummary(
            summarizeSession(agent.session.header, agent.session.snapshotEvents()),
            '当前会话（内存）',
          )
        }
        if (live) {
          return renderSummary(
            summarizeSession(live.session.header, live.session.snapshotEvents()),
            '活动会话（内存）',
          )
        }
        const file = findSessionFile(target)
        const { summary, truncated } = summarizeFile(file)
        return renderSummary(
          summary,
          truncated ? '会话日志（末尾帧不完整，可能仍在写入）' : '会话日志',
        )
      }

      if (action === 'decode') {
        if (current) {
          const session = agent.session
          const text = buildSessionJsonl(session.header, session.snapshotEvents())
          const output = writeDecodedSession(text, session.header && session.header.id, tempLimits)
          return renderDecode(
            session.header && session.header.id ? session.header.id : 'current',
            output,
            '当前会话（内存）',
            false,
          )
        }
        if (live) {
          const session = live.session
          const text = buildSessionJsonl(session.header, session.snapshotEvents())
          const output = writeDecodedSession(text, session.header && session.header.id, tempLimits)
          return renderDecode(
            session.header && session.header.id ? session.header.id : target,
            output,
            '活动会话（内存）',
            false,
          )
        }
        const file = findSessionFile(target)
        const decoded = decodeSessionLog(fs.readFileSync(file))
        const parsed = parseSessionText(decoded.text)
        if (!parsed.header) throw new Error(`会话日志没有 session 头：${file}`)
        const output = writeDecodedSession(decoded.text, parsed.header.id, tempLimits)
        return renderDecode(parsed.header.id, output, '会话日志', decoded.truncated)
      }

      throw new Error(`未知 action：${action}`)
    },
  }

  ctx.effect(() => ctx.tools.register(toolDefinition), 'session_log tool')
}
