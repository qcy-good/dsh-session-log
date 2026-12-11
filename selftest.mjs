import assert from 'node:assert/strict'
import zlib from 'node:zlib'
import { buildSessionJsonl, decodeSessionLog, parseSessionText, summarizeSession } from './index.js'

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

console.log('selftest: 8 passed')
