import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { buildSessionJsonl, decodeSessionLog, parseSessionText, pruneTempDecodedSessions, summarizeSession, titleFromCache } from './index.js'

if (typeof zlib.zstdCompressSync !== 'function') {
  throw new Error('this Node build lacks zlib.zstdCompressSync')
}

const header = {
  type: 'session',
  version: 4,
  id: 'session-selftest',
  createdAt: 1700000000000,
  cwd: 'C:\\selftest',
  agentPreset: 'standard',
}
const compaction = {
  type: 'compaction/summary',
  seq: 3,
  time: 1700000001000,
  data: { shadowedTokenCount: 1234, shadowedSeqs: [1, 2, 3] },
}
const turn = { type: 'turn/start', seq: 4, time: 1700000002000, data: { turn: 1 } }
const assistant = { type: 'assistant/message', seq: 5, time: 1700000003000, data: {} }

const lines = [header, compaction, turn, assistant]
const frames = lines.map((value) => zlib.zstdCompressSync(Buffer.from(`${JSON.stringify(value)}\n`, 'utf8')))
const buffer = Buffer.concat(frames)

const decoded = decodeSessionLog(buffer)
assert.equal(decoded.frames, 4)
assert.equal(decoded.truncated, false)

const parsed = parseSessionText(decoded.text)
assert.equal(parsed.header.id, 'session-selftest')
assert.equal(parsed.header.cwd, 'C:\\selftest')
assert.equal(parsed.events.length, 3)

const summary = summarizeSession(parsed.header, parsed.events)
assert.equal(summary.compactions.length, 1)
assert.equal(summary.compactions[0].shadowedTokens, 1234)
assert.equal(summary.compactions[0].items, 3)
assert.equal(summary.counts.turns, 1)
assert.equal(summary.counts.assistantMessages, 1)

const truncated = decodeSessionLog(buffer.subarray(0, buffer.length - 5))
assert.equal(truncated.truncated, true)
assert.ok(truncated.frames >= 3)
const truncatedParsed = parseSessionText(truncated.text)
assert.equal(truncatedParsed.header.id, 'session-selftest')
assert.equal(summarizeSession(truncatedParsed.header, truncatedParsed.events).compactions.length, 1)

const skippable = Buffer.alloc(8)
skippable.writeUInt32LE(0x184d2a50, 0)
skippable.writeUInt32LE(0, 4)
const withSkippable = decodeSessionLog(Buffer.concat([skippable, buffer]))
assert.equal(withSkippable.frames, 4)
assert.equal(parseSessionText(withSkippable.text).header.id, 'session-selftest')

const exported = buildSessionJsonl(header, [compaction, turn, assistant])
const exportedLines = exported.trim().split(/\r?\n/)
assert.equal(exportedLines.length, 4)
assert.equal(JSON.parse(exportedLines[0]).type, 'session')
assert.equal(JSON.parse(exportedLines[1]).type, 'compaction/summary')

// v0.1.6: list titles across DSH releases. The new projection registry
// (`sessionProjections.getProjectionsFromCache`) is tried first with a two-step
// format read, then the legacy cache (`cachedSnapshot`) for DSH releases before
// 0.2.3-alpha.4. The persisted provider derives `formatVersion` from
// `header.version` itself, so either path must receive the header object
// unchanged: rebuilding it as { formatVersion, createdAt, cwd, isSeeded } drops
// `version` and silently matches nothing (0/47 sessions in the real store).
const titleSnapshot = { asOfSeq: 7, values: { title: '接手 DshPlugin' }, meta: {} }
let newCalls
let legacyCalled

// New API, current format hit: first call has no options; legacy stays unused.
newCalls = []
const newProjections = {
  getProjectionsFromCache(headerArg, keys, options) {
    newCalls.push({ headerArg, keys, options })
    return titleSnapshot
  },
}
legacyCalled = 0
const unusedLegacy = {
  cachedSnapshot() {
    legacyCalled += 1
    return { asOfSeq: 1, values: { title: '旧版标签' } }
  },
}
assert.equal(titleFromCache(newProjections, unusedLegacy, parsed.header), '接手 DshPlugin')
assert.equal(newCalls.length, 1, 'current format answers in one call')
assert.equal(newCalls[0].headerArg, parsed.header, 'the header object itself must be passed')
assert.equal(Object.hasOwn(newCalls[0].headerArg, 'formatVersion'), false, 'do not rebuild the header')
assert.equal(newCalls[0].headerArg.version, 4, 'the provider reads header.version')
assert.deepEqual(newCalls[0].keys, ['title'])
assert.equal(newCalls[0].options, undefined, 'first read must not request the lower format')
assert.equal(legacyCalled, 0, 'legacy cache is not consulted when the new API answers')

// New API, lower format fallback: first call misses, second call with
// acceptLowerFormatVersion: true answers.
newCalls = []
const fallbackProjections = {
  getProjectionsFromCache(headerArg, keys, options) {
    newCalls.push({ headerArg, keys, options })
    return options && options.acceptLowerFormatVersion
      ? { asOfSeq: 5, values: { title: '低格式标题' }, meta: {} }
      : undefined
  },
}
assert.equal(titleFromCache(fallbackProjections, undefined, parsed.header), '低格式标题')
assert.equal(newCalls.length, 2, 'the lower format is only read after a miss')
assert.equal(newCalls[0].options, undefined)
assert.deepEqual(newCalls[1].options, { acceptLowerFormatVersion: true })
assert.equal(newCalls[1].headerArg, parsed.header, 'the header object itself must be passed on the fallback too')

// Legacy API only (DSH before 0.2.3-alpha.4): the new service is missing, the
// old cache answers with the same header contract.
let seenMeta
let seenKeys
const legacyCache = {
  cachedSnapshot(meta, keys) {
    seenMeta = meta
    seenKeys = keys
    return { asOfSeq: 7, values: { title: '旧版标题' } }
  },
}
assert.equal(titleFromCache(undefined, legacyCache, parsed.header), '旧版标题')
assert.equal(seenMeta, parsed.header, 'the header object itself must be passed')
assert.equal(Object.hasOwn(seenMeta, 'formatVersion'), false, 'do not rebuild the header')
assert.equal(seenMeta.version, 4, 'the cache reads header.version')
assert.deepEqual(seenKeys, ['title'])
assert.equal(titleFromCache({ getProjectionsFromCache: () => undefined }, legacyCache, parsed.header), '旧版标题', 'a new-API miss falls back to the legacy cache')
assert.equal(titleFromCache({ getProjectionsFromCache: () => { throw new Error('boom') } }, legacyCache, parsed.header), '旧版标题', 'a new-API failure falls back to the legacy cache')

// Every degradation path yields null instead of throwing.
assert.equal(titleFromCache(undefined, undefined, parsed.header), null)
assert.equal(titleFromCache({}, {}, parsed.header), null)
assert.equal(titleFromCache(newProjections, legacyCache, null), null)
assert.equal(titleFromCache({ getProjectionsFromCache: () => undefined }, undefined, parsed.header), null)
assert.equal(titleFromCache({ getProjectionsFromCache: () => ({ asOfSeq: 1, values: { title: null } }) }, undefined, parsed.header), null)
assert.equal(titleFromCache({ getProjectionsFromCache: () => ({ asOfSeq: 1, values: { title: '   ' } }) }, undefined, parsed.header), null)
assert.equal(titleFromCache({ getProjectionsFromCache: () => { throw new Error('boom') } }, undefined, parsed.header), null)
assert.equal(titleFromCache(undefined, { cachedSnapshot: () => undefined }, parsed.header), null)
assert.equal(titleFromCache(undefined, { cachedSnapshot: () => ({ asOfSeq: 1, values: { title: '   ' } }) }, parsed.header), null)
assert.equal(titleFromCache(undefined, { cachedSnapshot: () => { throw new Error('boom') } }, parsed.header), null)
assert.equal(titleFromCache({ cachedSnapshot: () => ({ asOfSeq: 1, values: { title: '错位对象' } }) }, undefined, parsed.header), null, 'an old-API-only object in the new slot is ignored')

const cleanupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-session-selftest-cleanup-'))
try {
  const oldFile = path.join(cleanupDir, 'dsh-session-old.jsonl')
  const newFile = path.join(cleanupDir, 'dsh-session-new.jsonl')
  const foreignFile = path.join(cleanupDir, 'keep-me.jsonl')
  fs.writeFileSync(oldFile, 'old')
  fs.writeFileSync(newFile, 'new')
  fs.writeFileSync(foreignFile, 'keep')
  const oldTime = new Date(Date.now() - 48 * 3600 * 1000)
  fs.utimesSync(oldFile, oldTime, oldTime)

  const pruned = pruneTempDecodedSessions({ retentionHours: 24, maxFiles: 10, maxTotalMB: 256 }, cleanupDir)
  assert.equal(pruned.removed, 1)
  assert.equal(pruned.kept, 1)
  assert.equal(fs.existsSync(oldFile), false)
  assert.equal(fs.existsSync(newFile), true)
  assert.equal(fs.existsSync(foreignFile), true)

  const aFile = path.join(cleanupDir, 'dsh-session-a.jsonl')
  const bFile = path.join(cleanupDir, 'dsh-session-b.jsonl')
  fs.writeFileSync(aFile, 'a')
  fs.writeFileSync(bFile, 'b')
  const aTime = new Date(Date.now() - 3600 * 1000)
  fs.utimesSync(aFile, aTime, aTime)

  const limited = pruneTempDecodedSessions({ retentionHours: 240, maxFiles: 1, maxTotalMB: 256 }, cleanupDir)
  assert.equal(limited.kept, 1)
  const remaining = fs.readdirSync(cleanupDir).filter((name) => name.startsWith('dsh-session-'))
  assert.deepEqual(remaining, ['dsh-session-b.jsonl'])
  assert.equal(fs.existsSync(foreignFile), true)
} finally {
  fs.rmSync(cleanupDir, { recursive: true, force: true })
}

console.log('selftest: passed (multi-frame, truncation, skippable, summary, jsonl, temp prune, dual-path list title)')
