import { describe, expect, it } from 'vitest'
import type { ManualCorrectionEdit, ModelCorrectionPatch } from '../types'
import {
  buildCorrectionDiff,
  applyManualCorrectionBatchEdit,
  applyManualCorrectionEdit,
  DEFAULT_CORRECTION_PATCH_LIMITS,
  findCorrectionSourceMatches,
  CorrectionConflictError,
  createCorrectionShards,
  materializeCorrection,
  parseModelCorrectionResponse,
  partitionCorrectionPatchConflicts,
  resolveCorrectionPatches,
  revertAllCorrectionPatches,
  setCorrectionPatchState,
  sha256Utf8,
  updateCorrectionPatchReplacement,
  validateResolvedCorrectionPatch,
} from './correctionPatch'

function modelPatch(overrides: Partial<ModelCorrectionPatch> = {}): ModelCorrectionPatch {
  return {
    op: 'replace',
    oldText: '侍应',
    replacement: '适应',
    before: '需要',
    after: '新的',
    category: 'homophone',
    reason: '同音误识别',
    ...overrides,
  }
}

describe('correctionPatch response parsing', () => {
  it('accepts a strict object and a single JSON code fence', () => {
    const body = JSON.stringify({ patches: [modelPatch()] })
    expect(parseModelCorrectionResponse(body)).toHaveLength(1)
    expect(parseModelCorrectionResponse(`\`\`\`json\n${body}\n\`\`\``)).toHaveLength(1)
  })

  it('rejects loose extraction, extra top-level keys, and legacy categories', () => {
    const body = JSON.stringify({ patches: [modelPatch()] })
    expect(() => parseModelCorrectionResponse(`prefix ${body}`)).toThrow(/JSON/)
    expect(() => parseModelCorrectionResponse(JSON.stringify({ patches: [], extra: true }))).toThrow(/only/)
    expect(() => parseModelCorrectionResponse(JSON.stringify({ patches: [modelPatch({ category: 'grammar' as never })] }))).toThrow(/category/)
  })
})

describe('correctionPatch sharding', () => {
  it('covers the source exactly once and keeps context read-only', () => {
    const text = '第一段。\r\n\r\n第二段很长，需要继续。🙂e\u0301结束。'
    const shards = createCorrectionShards(text, 12, 4)
    expect(shards[0].coreStart).toBe(0)
    expect(shards[shards.length - 1]?.coreEnd).toBe(text.length)
    for (let index = 1; index < shards.length; index += 1) {
      expect(shards[index - 1].coreEnd).toBe(shards[index].coreStart)
    }
    expect(shards.every((shard) => shard.contextStart <= shard.coreStart && shard.contextEnd >= shard.coreEnd)).toBe(true)
    expect(shards.some((shard) => text.charCodeAt(shard.coreEnd - 1) >= 0xd800 && text.charCodeAt(shard.coreEnd - 1) <= 0xdbff)).toBe(false)
  })
})

describe('correctionPatch resolution and materialization', () => {
  const transcript = '我们需要侍应新的工作方式。然后需要侍应新的变化。'
  const shard = createCorrectionShards(transcript, transcript.length, 0)[0]
  const sourceHash = 'source-hash'

  it('rejects a repeated full anchor instead of choosing the first match', () => {
    const [patch] = resolveCorrectionPatches(transcript, shard, [modelPatch()], sourceHash)
    expect(patch.state).toBe('rejected')
    expect(patch.rejectionReason).toBe('anchor-not-unique')
  })

  it('resolves replace, insert, and delete with exact adjacent anchors', () => {
    const patches = resolveCorrectionPatches(transcript, shard, [
      modelPatch({ before: '我们需要', after: '新的工作' }),
      modelPatch({ op: 'insert', oldText: '', replacement: '更', before: '然后需要', after: '侍应' }),
      modelPatch({ op: 'delete', oldText: '新的', replacement: '', before: '工作方式。然后需要侍应', after: '变化。', category: 'asr-duplication' }),
    ], sourceHash)
    expect(patches.every((patch) => patch.state === 'proposed')).toBe(true)
    const applied = patches.map((patch) => ({ ...patch, state: 'applied' as const }))
    expect(materializeCorrection(transcript, applied)).toBe('我们需要适应新的工作方式。然后需要更侍应变化。')
  })

  it('rejects overlapping edits as a complete conflict group', () => {
    const patches = resolveCorrectionPatches('abcdef', createCorrectionShards('abcdef', 6, 0)[0], [
      modelPatch({ oldText: 'bcd', replacement: 'X', before: 'a', after: 'ef' }),
      modelPatch({ oldText: 'cd', replacement: 'Y', before: 'ab', after: 'ef' }),
    ], sourceHash)
    expect(patches.map((patch) => patch.rejectionReason)).toEqual(['patch-conflict', 'patch-conflict'])
  })

  it('rejects same-boundary inserts across different shards', () => {
    const left = resolveCorrectionPatches('abcd', {
      id: 'left', index: 0, coreStart: 0, coreEnd: 2, contextStart: 0, contextEnd: 4,
    }, [modelPatch({ op: 'insert', oldText: '', replacement: 'X', before: 'ab', after: 'cd', category: 'asr-omission' })], sourceHash)[0]
    const right = resolveCorrectionPatches('abcd', {
      id: 'right', index: 1, coreStart: 2, coreEnd: 4, contextStart: 0, contextEnd: 4,
    }, [modelPatch({ op: 'insert', oldText: '', replacement: 'Y', before: 'ab', after: 'cd', category: 'asr-omission' })], sourceHash)[0]
    const partition = partitionCorrectionPatchConflicts([left, right])
    expect(partition.accepted).toHaveLength(0)
    expect(partition.rejected.map((patch) => patch.rejectionReason)).toEqual(['patch-conflict', 'patch-conflict'])
  })

  it.each([
    ['e\u0301', 1, 1],
    ['👍🏽', 2, 2],
    ['👩‍💻', 2, 2],
  ])('rejects patch boundaries inside a grapheme: %s', (text, start, end) => {
    const patch = {
      id: 'manual', shardId: 's', op: 'insert' as const, sourceStart: start, sourceEnd: end,
      sourceText: '', replacement: 'X', sourceTextHash: sourceHash, category: 'asr-omission' as const,
      reason: 'test', state: 'proposed' as const,
    }
    const result = updateCorrectionPatchReplacement(text, patch, 'X', sourceHash)
    expect(result.error).toBe('invalid-unicode-boundary')
  })

  it('allows a Review replacement edit and derives delete locally', () => {
    const [resolved] = resolveCorrectionPatches(transcript, shard, [modelPatch({ before: '我们需要', after: '新的工作' })], sourceHash)
    expect(updateCorrectionPatchReplacement(transcript, resolved, '适应', sourceHash).patch).toMatchObject({ op: 'replace', replacement: '适应' })
    expect(updateCorrectionPatchReplacement(transcript, resolved, '', sourceHash).patch).toMatchObject({ op: 'delete', replacement: '' })
    expect(updateCorrectionPatchReplacement(transcript, resolved, resolved.sourceText, sourceHash).error).toBe('invalid-replace')
  })

  it('supports real diff, single revert, restore, and restore-all', () => {
    const [resolved] = resolveCorrectionPatches(transcript, shard, [modelPatch({ before: '我们需要', after: '新的工作' })], sourceHash)
    const applied = [{ ...resolved, state: 'applied' as const }]
    expect(buildCorrectionDiff(transcript, applied).map((part) => part.type)).toContain('removed')
    const reverted = setCorrectionPatchState(applied, resolved.id, 'reverted')
    expect(materializeCorrection(transcript, reverted)).toBe(transcript)
    expect(materializeCorrection(transcript, setCorrectionPatchState(reverted, resolved.id, 'applied'))).toContain('适应')
    expect(materializeCorrection(transcript, revertAllCorrectionPatches(applied))).toBe(transcript)
  })

  it('hashes the exact raw UTF-8 transcript without normalization', async () => {
    expect(await sha256Utf8('a\r\n')).not.toBe(await sha256Utf8('a\n'))
    expect(await sha256Utf8('e\u0301')).not.toBe(await sha256Utf8('é'))
  })
})

describe('manual canonical correction safety', () => {
  const transcript = '我们需要侍应新的工作方式。然后需要侍应新的变化。'
  const edit = { sourceStart: 4, sourceEnd: 6, sourceText: '侍应', replacement: '适应' }

  it('retains bounded original model intent and explicitly marks unresolved coordinates', () => {
    const [rejected] = resolveCorrectionPatches(transcript, createCorrectionShards(transcript)[0], [modelPatch()], 'hash')
    expect(rejected).toMatchObject({ state: 'rejected', origin: 'ai', locationVerified: false, modelIntent: modelPatch() })
    expect(updateCorrectionPatchReplacement(transcript, rejected, '适应', 'hash').error).toContain('manual-recovery')
    expect(validateResolvedCorrectionPatch(transcript, rejected, 'hash')).toContain('manual-recovery')
    const [bounded] = resolveCorrectionPatches(transcript, createCorrectionShards(transcript)[0], [modelPatch({ before: 'a'.repeat(1001) })], 'hash')
    expect(bounded.modelIntent?.before).toHaveLength(1000)
  })

  it('returns all repeated word locations, never chooses the first, and ignores partial graphemes', () => {
    expect(findCorrectionSourceMatches(transcript, '侍应')).toEqual([4, 17])
    expect(findCorrectionSourceMatches('e\u0301e\u0301', 'e')).toEqual([])
    expect(findCorrectionSourceMatches('👍🏽👍🏽', '👍')).toEqual([])
    expect(findCorrectionSourceMatches('👩‍💻👩‍💻', '👩‍💻')).toEqual([0, 5])
  })

  it('supports canonical replacement, deletion and explicit insertion without modifying input patches', () => {
    const next = applyManualCorrectionEdit(transcript, [], edit, 'hash', 'manual', 'applied')
    expect(next[0]).toMatchObject({ origin: 'manual', locationVerified: true, op: 'replace' })
    const deleted = applyManualCorrectionEdit(transcript, next, { ...edit, patchId: 'manual', replacement: '' }, 'hash', 'ignored', 'applied')
    expect(deleted).toHaveLength(1)
    expect(deleted[0].op).toBe('delete')
    expect(next[0].replacement).toBe('适应')
    const inserted = applyManualCorrectionEdit(transcript, [], { sourceStart: 0, sourceEnd: 0, sourceText: '', replacement: '今天' }, 'hash', 'insert', 'applied')
    expect(materializeCorrection(transcript, inserted)).toBe(`今天${transcript}`)
  })

  it.each([
    [{ ...edit, replacement: '侍应' }, 'invalid-replace'],
    [{ ...edit, sourceText: 'wrong' }, 'source-mismatch'],
    [{ ...edit, sourceStart: -1 }, 'invalid-source-range'],
    [{ ...edit, sourceEnd: 4.5 }, 'invalid-source-range'],
    [{ ...edit, replacement: 'x'.repeat(1001) }, 'patch-text-limit'],
  ])('rejects invalid manual edits before changing the set', (input, error) => {
    expect(() => applyManualCorrectionEdit(transcript, [], input, 'hash', 'm', 'applied')).toThrow(error)
  })

  it('rejects split emoji, aggregate/net safety excess and stale hashes', () => {
    expect(() => applyManualCorrectionEdit('a👍🏽'.repeat(10), [], { sourceStart: 2, sourceEnd: 2, sourceText: '', replacement: 'x' }, 'hash', 'm', 'applied')).toThrow('invalid-unicode-boundary')
    expect(() => applyManualCorrectionEdit('abcd', [], { sourceStart: 0, sourceEnd: 2, sourceText: 'ab', replacement: 'xy' }, 'hash', 'm', 'applied')).toThrow('cumulative-edit-ratio-limit')
    expect(() => applyManualCorrectionEdit('a'.repeat(20), [], { sourceStart: 0, sourceEnd: 0, sourceText: '', replacement: 'xyz' }, 'hash', 'm', 'applied')).toThrow('net-length-change-ratio-limit')
    const next = applyManualCorrectionEdit(transcript, [], edit, 'hash', 'm', 'applied')
    expect(() => applyManualCorrectionEdit(transcript, next, { sourceStart: 17, sourceEnd: 19, sourceText: '侍应', replacement: '适应' }, 'new-hash', 'n', 'applied')).toThrow('source-hash-mismatch')
  })

  it('keeps reliably located conflict rejections distinct from historical placeholders and links manual recovery once', () => {
    const [resolved] = resolveCorrectionPatches(transcript, createCorrectionShards(transcript)[0], [modelPatch({ before: '我们需要', after: '新的工作' })], 'hash')
    const rejected = { ...resolved, state: 'rejected' as const, rejectionReason: 'patch-conflict' }
    expect(rejected.locationVerified).toBe(true)
    const recovered = applyManualCorrectionEdit(transcript, [rejected], { ...edit, recoveredFromPatchId: rejected.id }, 'hash', 'm', 'applied')
    expect(recovered[0]).toBe(rejected)
    expect(recovered[1].recoveredFromPatchId).toBe(rejected.id)
    expect(() => applyManualCorrectionEdit(transcript, recovered, { ...edit, recoveredFromPatchId: rejected.id }, 'hash', 'n', 'applied')).toThrow('already-recovered')
  })

  it('cancels conflicts without mutation and atomically reverts exact confirmed conflicts on retry', () => {
    const next = applyManualCorrectionEdit(transcript, [], edit, 'hash', 'm', 'applied')
    const conflict = { sourceStart: 3, sourceEnd: 6, sourceText: '要侍应', replacement: '要适应' }
    expect(() => applyManualCorrectionEdit(transcript, next, conflict, 'hash', 'n', 'applied')).toThrow(CorrectionConflictError)
    expect(next[0].state).toBe('applied')
    const confirmed = applyManualCorrectionEdit(transcript, next, { ...conflict, confirmedConflictIds: ['m'] }, 'hash', 'n', 'applied')
    expect(confirmed.map((patch) => patch.state)).toEqual(['reverted', 'applied'])
    expect(materializeCorrection(transcript, confirmed)).toContain('要适应')
    const sameRange = applyManualCorrectionEdit(transcript, next, { ...edit, replacement: '适配' }, 'hash', 'other', 'applied')
    expect(sameRange).toHaveLength(1)
    expect(sameRange[0].id).toBe('m')
  })
  it('rechecks the hash and original text before trusting a verified rejection or existing edit range', () => {
    const [resolved] = resolveCorrectionPatches(transcript, createCorrectionShards(transcript)[0], [modelPatch({ before: '我们需要', after: '新的工作' })], 'hash')
    const rejected = { ...resolved, state: 'rejected' as const, rejectionReason: 'patch-conflict' }
    expect(() => applyManualCorrectionEdit(transcript, [{ ...rejected, sourceTextHash: 'expired' }], { ...edit, recoveredFromPatchId: rejected.id }, 'hash', 'm', 'applied')).toThrow('source-hash-mismatch')
    expect(() => applyManualCorrectionEdit(transcript, [{ ...rejected, sourceText: 'wrong' }], { ...edit, recoveredFromPatchId: rejected.id }, 'hash', 'm', 'applied')).toThrow('source-mismatch')
    expect(() => applyManualCorrectionEdit(transcript, [{ ...resolved, sourceTextHash: 'expired' }], { ...edit, patchId: resolved.id }, 'hash', 'm', 'applied')).toThrow('source-hash-mismatch')
  })
})

describe('manual canonical correction batch', () => {
  const batchTranscript = '我们需要侍应新的工作方式。然后需要侍应新的变化。'
  const relaxedLimits = { ...DEFAULT_CORRECTION_PATCH_LIMITS, maxCumulativeEditRatio: 1, maxNetLengthChangeRatio: 1 }
  const edit = (sourceStart: number, sourceEnd: number, replacement: string, extra: Partial<ManualCorrectionEdit> = {}): ManualCorrectionEdit => ({
    sourceStart,
    sourceEnd,
    sourceText: batchTranscript.slice(sourceStart, sourceEnd),
    replacement,
    ...extra,
  })

  it('replaces every selected location with the shared value in canonical order', () => {
    const next = applyManualCorrectionBatchEdit(batchTranscript, [], {
      edits: [edit(17, 19, '适应'), edit(4, 6, '适应')],
    }, 'hash', ['m1', 'm2'], 'applied')
    expect(next.map((patch) => [patch.id, patch.sourceStart, patch.state])).toEqual([['m1', 4, 'applied'], ['m2', 17, 'applied']])
    expect(next.every((patch) => patch.origin === 'manual' && patch.locationVerified === true)).toBe(true)
    expect(materializeCorrection(batchTranscript, next)).toBe('我们需要适应新的工作方式。然后需要适应新的变化。')
  })

  it('deletes and replaces different selected locations in one batch', () => {
    const next = applyManualCorrectionBatchEdit(batchTranscript, [], {
      edits: [edit(4, 6, ''), edit(17, 19, '适应')],
    }, 'hash', ['d1', 'r1'], 'applied')
    expect(next.map((patch) => patch.op)).toEqual(['delete', 'replace'])
    expect(materializeCorrection(batchTranscript, next)).toBe('我们需要新的工作方式。然后需要适应新的变化。')
  })

  it('reuses one same-range id and moves the edited identity to the first sorted target', () => {
    const first = applyManualCorrectionBatchEdit(batchTranscript, [], { edits: [edit(4, 6, '适应')] }, 'hash', ['m1'], 'applied')
    const updated = applyManualCorrectionBatchEdit(batchTranscript, first, { edits: [edit(4, 6, '适配')] }, 'hash', ['unused'], 'applied')
    expect(updated).toHaveLength(1)
    expect(updated[0]).toMatchObject({ id: 'm1', replacement: '适配', op: 'replace' })
    const kept = applyManualCorrectionBatchEdit(batchTranscript, updated, {
      edits: [edit(4, 6, '适配', { patchId: 'm1' }), edit(17, 19, '适应')],
    }, 'hash', ['n1'], 'applied')
    expect(kept.map((patch) => patch.id)).toEqual(['m1', 'n1'])
    expect(kept).toHaveLength(2)
    const moved = applyManualCorrectionBatchEdit(batchTranscript, updated, {
      edits: [edit(0, 2, '咱们'), edit(17, 19, '适应', { patchId: 'm1' })],
    }, 'hash', ['m2'], 'applied')
    expect(moved.map((patch) => [patch.id, patch.sourceStart, patch.sourceEnd])).toEqual([['m1', 0, 2], ['m2', 17, 19]])
    expect(materializeCorrection(batchTranscript, moved)).toBe('咱们需要侍应新的工作方式。然后需要适应新的变化。')
  })

  it('rejects empty, duplicate and overlapping selections instead of silently changing fewer locations', () => {
    expect(() => applyManualCorrectionBatchEdit(batchTranscript, [], { edits: [] }, 'hash', [], 'applied')).toThrow('correction-batch-empty')
    expect(() => applyManualCorrectionBatchEdit(batchTranscript, [], {
      edits: [edit(4, 6, '适应'), edit(4, 6, '适应')],
    }, 'hash', ['a', 'b'], 'applied')).toThrow('duplicate-edit-range')
    expect(() => applyManualCorrectionBatchEdit(batchTranscript, [], {
      edits: [edit(4, 6, '适应'), edit(5, 7, '应变')],
    }, 'hash', ['a', 'b'], 'applied')).toThrow('overlapping-edit-ranges')
    expect(() => applyManualCorrectionBatchEdit(batchTranscript, [], {
      edits: [edit(4, 6, '适应'), edit(4, 4, '开端')],
    }, 'hash', ['a', 'b'], 'applied')).toThrow('overlapping-edit-ranges')
  })

  it('validates canonical ranges, grapheme boundaries, source text and limits per item', () => {
    const emoji = '甲👍🏽乙'
    const valid = applyManualCorrectionBatchEdit(emoji, [], {
      edits: [{ sourceStart: 1, sourceEnd: 5, sourceText: '👍🏽', replacement: '好' }],
    }, 'hash', ['u1'], 'applied', relaxedLimits)
    expect(valid[0].replacement).toBe('好')
    expect(() => applyManualCorrectionBatchEdit(emoji, [], {
      edits: [{ sourceStart: 1, sourceEnd: 3, sourceText: '👍', replacement: '好' }],
    }, 'hash', ['u2'], 'applied')).toThrow('invalid-unicode-boundary')
    expect(() => applyManualCorrectionBatchEdit('e\u0301x', [], {
      edits: [{ sourceStart: 0, sourceEnd: 1, sourceText: 'e', replacement: 'é' }],
    }, 'hash', ['u3'], 'applied')).toThrow('invalid-unicode-boundary')
    expect(applyManualCorrectionBatchEdit('e\u0301x', [], {
      edits: [{ sourceStart: 0, sourceEnd: 2, sourceText: 'e\u0301', replacement: 'é' }],
    }, 'hash', ['u4'], 'applied', relaxedLimits)[0].replacement).toBe('é')
    expect(() => applyManualCorrectionBatchEdit(batchTranscript, [], {
      edits: [{ sourceStart: 0, sourceEnd: 0, sourceText: '', replacement: '' }],
    }, 'hash', ['x'], 'applied')).toThrow('invalid-insert')
    expect(() => applyManualCorrectionBatchEdit(batchTranscript, [], {
      edits: [edit(4, 6, '侍应')],
    }, 'hash', ['x'], 'applied')).toThrow('invalid-replace')
    expect(() => applyManualCorrectionBatchEdit(batchTranscript, [], {
      edits: [{ sourceStart: 4, sourceEnd: 6, sourceText: 'wrong', replacement: '适应' }],
    }, 'hash', ['x'], 'applied')).toThrow('source-mismatch')
    expect(() => applyManualCorrectionBatchEdit(batchTranscript, [], {
      edits: [{ sourceStart: 4.5, sourceEnd: 6, sourceText: '侍应', replacement: '适应' }],
    }, 'hash', ['x'], 'applied')).toThrow('invalid-source-range')
    expect(() => applyManualCorrectionBatchEdit(batchTranscript, [], {
      edits: [edit(4, 6, 'x'.repeat(1001))],
    }, 'hash', ['x'], 'applied')).toThrow('patch-text-limit')
  })

  it('collects and deduplicates external conflicts, then atomically reverts exactly the confirmed ids', () => {
    const existing = applyManualCorrectionBatchEdit(batchTranscript, [], {
      edits: [edit(4, 10, '侍应新的任务')],
    }, 'hash', ['e1'], 'applied', relaxedLimits)
    const targets = [edit(4, 6, '适应'), edit(8, 10, '任务')]
    let captured: unknown
    try {
      applyManualCorrectionBatchEdit(batchTranscript, existing, { edits: targets }, 'hash', ['t1', 't2'], 'applied', relaxedLimits)
    } catch (error) {
      captured = error
    }
    expect(captured).toBeInstanceOf(CorrectionConflictError)
    expect((captured as CorrectionConflictError).conflicts.map((patch) => patch.id)).toEqual(['e1'])
    expect(existing[0].state).toBe('applied')
    const confirmed = applyManualCorrectionBatchEdit(batchTranscript, existing, {
      edits: targets,
      confirmedConflictIds: ['e1'],
    }, 'hash', ['t1', 't2'], 'applied', relaxedLimits)
    expect(confirmed.map((patch) => [patch.id, patch.state])).toEqual([['e1', 'reverted'], ['t1', 'applied'], ['t2', 'applied']])
    expect(materializeCorrection(batchTranscript, confirmed)).toBe('我们需要适应新的任务方式。然后需要侍应新的变化。')
  })

  it('validates the prospective final set before confirmation and never mutates its inputs', () => {
    const transcript = 'a'.repeat(20)
    const existing = applyManualCorrectionBatchEdit(transcript, [], {
      edits: [{ sourceStart: 0, sourceEnd: 4, sourceText: 'aaaa', replacement: 'bbbb' }],
    }, 'hash', ['e1'], 'applied', relaxedLimits)
    const before = JSON.stringify(existing)
    expect(() => applyManualCorrectionBatchEdit(transcript, existing, {
      edits: [{ sourceStart: 10, sourceEnd: 14, sourceText: 'aaaa', replacement: 'bbbb' }],
    }, 'hash', ['t1'], 'applied')).toThrow('cumulative-edit-ratio-limit')
    expect(JSON.stringify(existing)).toBe(before)
    expect(() => applyManualCorrectionBatchEdit('abcd', [], {
      edits: [{ sourceStart: 0, sourceEnd: 2, sourceText: 'ab', replacement: 'xy' }, { sourceStart: 2, sourceEnd: 4, sourceText: 'cd', replacement: 'zw' }],
    }, 'hash', ['x', 'y'], 'applied')).toThrow('cumulative-edit-ratio-limit')
    expect(() => applyManualCorrectionBatchEdit(transcript, [], {
      edits: [{ sourceStart: 0, sourceEnd: 0, sourceText: '', replacement: 'xyz' }],
    }, 'hash', ['n1'], 'applied')).toThrow('net-length-change-ratio-limit')
    expect(() => applyManualCorrectionBatchEdit(transcript, existing, {
      edits: [{ sourceStart: 0, sourceEnd: 5, sourceText: 'aaaaa', replacement: 'ccccc' }],
    }, 'hash', ['unsafe'], 'applied')).toThrow('cumulative-edit-ratio-limit')
    expect(JSON.stringify(existing)).toBe(before)
  })

  it('validates balanced final length changes rather than rejecting an unsafe intermediate set', () => {
    const transcript = 'a'.repeat(100)
    const limits = { ...DEFAULT_CORRECTION_PATCH_LIMITS, maxCumulativeEditRatio: 0.5, maxNetLengthChangeRatio: 0.05 }
    const growth = { sourceStart: 0, sourceEnd: 1, sourceText: 'a', replacement: 'x'.repeat(12) }
    const shrink = { sourceStart: 10, sourceEnd: 22, sourceText: 'a'.repeat(12), replacement: 'b' }
    expect(() => applyManualCorrectionEdit(transcript, [], growth, 'hash', 'growth', 'applied', limits)).toThrow('net-length-change-ratio-limit')
    const next = applyManualCorrectionBatchEdit(transcript, [], { edits: [growth, shrink] }, 'hash', ['growth', 'shrink'], 'applied', limits)
    expect(next).toHaveLength(2)
    expect(materializeCorrection(transcript, next)).toHaveLength(transcript.length)
  })

  it('preserves same-range shard, category, reason and recovered provenance when manually updated', () => {
    const [existing] = applyManualCorrectionBatchEdit(batchTranscript, [], { edits: [edit(4, 6, '适应')] }, 'hash', ['existing'], 'applied')
    const original = { ...existing, shardId: 'original-shard', category: 'proper-noun' as const, reason: 'Original reason', recoveredFromPatchId: 'rejected-original', origin: 'ai' as const, locationVerified: false, rejectionReason: 'old reason' }
    const next = applyManualCorrectionBatchEdit(batchTranscript, [original], { edits: [edit(4, 6, '适配'), edit(17, 19, '适应')] }, 'hash', ['new'], 'applied')
    expect(next.find((patch) => patch.id === original.id)).toMatchObject({ shardId: original.shardId, category: original.category, reason: original.reason, recoveredFromPatchId: original.recoveredFromPatchId, origin: 'manual', locationVerified: true, rejectionReason: undefined })
    expect(original.origin).toBe('ai')
    expect(original.rejectionReason).toBe('old reason')
  })

  it('links a new recovery to exactly one target and refuses a second recovery of the same rejection', () => {
    const [resolved] = resolveCorrectionPatches(batchTranscript, createCorrectionShards(batchTranscript)[0], [modelPatch({ before: '我们需要', after: '新的工作' })], 'hash')
    const rejected = { ...resolved, state: 'rejected' as const, rejectionReason: 'patch-conflict' }
    const recovered = applyManualCorrectionBatchEdit(batchTranscript, [rejected], {
      edits: [edit(17, 19, '适应', { recoveredFromPatchId: rejected.id }), edit(4, 6, '适应')],
    }, 'hash', ['r1', 'r2'], 'applied', relaxedLimits)
    expect(recovered[0]).toBe(rejected)
    expect(recovered.filter((patch) => patch.recoveredFromPatchId === rejected.id)).toHaveLength(1)
    expect(recovered.find((patch) => patch.recoveredFromPatchId === rejected.id)).toMatchObject({ sourceStart: 4, sourceEnd: 6 })
    const linked = applyManualCorrectionBatchEdit(batchTranscript, recovered, {
      edits: [edit(4, 6, '适配', { patchId: 'r1' })],
    }, 'hash', ['unused'], 'applied', relaxedLimits)
    expect(linked.find((patch) => patch.id === 'r1')).toMatchObject({ replacement: '适配', recoveredFromPatchId: rejected.id })
    expect(() => applyManualCorrectionBatchEdit(batchTranscript, recovered, {
      edits: [edit(4, 6, '适应', { recoveredFromPatchId: rejected.id })],
    }, 'hash', ['r3'], 'applied', relaxedLimits)).toThrow('rejected-patch-already-recovered')
    expect(() => applyManualCorrectionBatchEdit(batchTranscript, recovered.map((patch) => patch.recoveredFromPatchId ? { ...patch, state: 'reverted' as const } : patch), {
      edits: [edit(17, 19, '适应', { recoveredFromPatchId: rejected.id })],
    }, 'hash', ['r4'], 'applied', relaxedLimits)).toThrow('rejected-patch-already-recovered')
    expect(() => applyManualCorrectionBatchEdit(batchTranscript, [rejected], {
      edits: [
        edit(4, 6, '适应', { recoveredFromPatchId: rejected.id }),
        edit(17, 19, '适应', { recoveredFromPatchId: rejected.id }),
      ],
    }, 'hash', ['r1', 'r2'], 'applied', relaxedLimits)).toThrow('rejected-patch-already-recovered')
  })

  it('rebinds the recovery to the first sorted target when no reliable range is selected and skips unverified placeholders', () => {
    const [resolved] = resolveCorrectionPatches(batchTranscript, createCorrectionShards(batchTranscript)[0], [modelPatch({ before: '我们需要', after: '新的工作' })], 'hash')
    const rejected = { ...resolved, state: 'rejected' as const, rejectionReason: 'patch-conflict' }
    const elsewhere = applyManualCorrectionBatchEdit(batchTranscript, [rejected], {
      edits: [edit(17, 19, '适应', { recoveredFromPatchId: rejected.id }), edit(0, 2, '咱们')],
    }, 'hash', ['e1', 'e2'], 'applied', relaxedLimits)
    const flagged = elsewhere.filter((patch) => patch.recoveredFromPatchId === rejected.id)
    expect(flagged).toHaveLength(1)
    expect(flagged[0].sourceStart).toBe(0)
    const historic = { ...rejected, locationVerified: false, sourceStart: 0, sourceEnd: 0, sourceText: '', sourceTextHash: 'other' }
    const bound = applyManualCorrectionBatchEdit(batchTranscript, [historic], {
      edits: [edit(17, 19, '适应', { recoveredFromPatchId: historic.id })],
    }, 'hash', ['h1'], 'applied', relaxedLimits)
    expect(bound.find((patch) => patch.recoveredFromPatchId === historic.id)?.sourceStart).toBe(17)
    expect(() => applyManualCorrectionBatchEdit(batchTranscript, [{ ...rejected, sourceTextHash: 'expired' }], {
      edits: [edit(4, 6, '适应', { recoveredFromPatchId: rejected.id })],
    }, 'hash', ['x'], 'applied', relaxedLimits)).toThrow('source-hash-mismatch')
    expect(() => applyManualCorrectionBatchEdit(batchTranscript, [{ ...rejected, sourceText: 'wrong' }], {
      edits: [edit(4, 6, '适应', { recoveredFromPatchId: rejected.id })],
    }, 'hash', ['x'], 'applied', relaxedLimits)).toThrow('source-mismatch')
  })

  it('rejects ambiguous identity bindings and stale edited targets', () => {
    expect(() => applyManualCorrectionBatchEdit(batchTranscript, [], {
      edits: [edit(4, 6, '适应', { patchId: 'a' }), edit(17, 19, '适应', { patchId: 'b' })],
    }, 'hash', ['x', 'y'], 'applied')).toThrow('multiple-patch-identity-bindings')
    expect(() => applyManualCorrectionBatchEdit(batchTranscript, [], {
      edits: [edit(4, 6, '适应', { patchId: 'missing' })],
    }, 'hash', ['x'], 'applied')).toThrow('patch-not-editable')
    const applied = applyManualCorrectionBatchEdit(batchTranscript, [], { edits: [edit(4, 6, '适应')] }, 'hash', ['m1'], 'applied')
    expect(() => applyManualCorrectionBatchEdit(batchTranscript, applied, {
      edits: [edit(4, 6, '适配', { patchId: 'm1' })],
    }, 'new-hash', ['m2'], 'applied')).toThrow('source-hash-mismatch')
  })
})
