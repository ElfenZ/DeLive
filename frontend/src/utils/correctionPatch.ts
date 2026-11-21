import type {
  CorrectionIssueCategory,
  CorrectionPatchSafetyLimits,
  CorrectionShardPlan,
  ModelCorrectionPatch,
  ManualCorrectionBatchEdit,
  ManualCorrectionEdit,
  ResolvedCorrectionPatch,
} from '../types'

export const DEFAULT_CORRECTION_PATCH_LIMITS: CorrectionPatchSafetyLimits = {
  maxPatchTextLength: 1_000,
  maxPatchesPerShard: 100,
  maxCumulativeEditRatio: 0.2,
  maxNetLengthChangeRatio: 0.1,
}

export const DEFAULT_CORRECTION_CHUNK_SIZE = 4_000
export const DEFAULT_CORRECTION_CONTEXT_SIZE = 500

const VALID_OPERATIONS = new Set(['replace', 'insert', 'delete'])
const VALID_CATEGORIES = new Set<CorrectionIssueCategory>([
  'homophone',
  'proper-noun',
  'punctuation',
  'asr-substitution',
  'asr-omission',
  'asr-duplication',
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function extractStrictJson(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) throw new Error('AI returned an empty response')
  if (!trimmed.startsWith('```')) return trimmed

  const match = /^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```$/i.exec(trimmed)
  if (!match) throw new Error('AI response contains an invalid JSON code fence')
  return match[1]
}

export function parseModelCorrectionResponse(raw: string): ModelCorrectionPatch[] {
  let value: unknown
  try {
    value = JSON.parse(extractStrictJson(raw))
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('AI response')) throw error
    throw new Error('AI response is not valid JSON')
  }

  if (!isRecord(value) || Object.keys(value).length !== 1 || !Array.isArray(value.patches)) {
    throw new Error('AI response must be an object containing only a patches array')
  }

  return value.patches.map((item, index) => {
    if (!isRecord(item)) throw new Error(`Patch ${index + 1} must be an object`)
    const requiredKeys = ['op', 'oldText', 'replacement', 'before', 'after', 'category', 'reason']
    if (Object.keys(item).some((key) => !requiredKeys.includes(key)) || requiredKeys.some((key) => !(key in item))) {
      throw new Error(`Patch ${index + 1} has an invalid shape`)
    }
    if (!VALID_OPERATIONS.has(String(item.op))) throw new Error(`Patch ${index + 1} has an invalid operation`)
    if (!VALID_CATEGORIES.has(item.category as CorrectionIssueCategory)) {
      throw new Error(`Patch ${index + 1} has an invalid category`)
    }
    for (const key of ['oldText', 'replacement', 'before', 'after', 'reason']) {
      if (typeof item[key] !== 'string') throw new Error(`Patch ${index + 1}.${key} must be a string`)
    }
    return item as unknown as ModelCorrectionPatch
  })
}

function graphemeBoundaries(text: string): number[] {
  const Segmenter = (Intl as unknown as { Segmenter?: new (locale?: string, options?: { granularity: 'grapheme' }) => { segment: (value: string) => Iterable<{ index: number }> } }).Segmenter
  if (!Segmenter) {
    throw new Error('Intl.Segmenter is required for grapheme-safe correction')
  }
  const result = Array.from(
    new Segmenter(undefined, { granularity: 'grapheme' }).segment(text),
    (part) => part.index,
  )
  if (result[result.length - 1] !== text.length) result.push(text.length)
  return result
}

function graphemeBoundarySet(text: string): Set<number> {
  return new Set(graphemeBoundaries(text))
}

function boundaryAtOrBefore(boundaries: number[], target: number): number {
  let low = 0
  let high = boundaries.length - 1
  while (low <= high) {
    const middle = Math.floor((low + high) / 2)
    if (boundaries[middle] <= target) low = middle + 1
    else high = middle - 1
  }
  return boundaries[Math.max(0, high)]
}

function findNaturalBoundary(text: string, start: number, target: number, boundaries: number[]): number {
  const minimum = start + Math.floor((target - start) * 0.65)
  const candidates = ['\n\n', '\n', '。', '！', '？', '. ', '! ', '? ', ' ']
  for (const marker of candidates) {
    const index = text.lastIndexOf(marker, target - 1)
    if (index >= minimum) return boundaryAtOrBefore(boundaries, index + marker.length)
  }
  return boundaryAtOrBefore(boundaries, target)
}

export function createCorrectionShards(
  text: string,
  chunkSize = DEFAULT_CORRECTION_CHUNK_SIZE,
  contextSize = DEFAULT_CORRECTION_CONTEXT_SIZE,
): CorrectionShardPlan[] {
  if (!Number.isInteger(chunkSize) || chunkSize <= 0) throw new Error('chunkSize must be a positive integer')
  if (!Number.isInteger(contextSize) || contextSize < 0) throw new Error('contextSize must be a non-negative integer')
  if (!text) return []

  const boundaries = graphemeBoundaries(text)
  const shards: CorrectionShardPlan[] = []
  let coreStart = 0
  while (coreStart < text.length) {
    const target = Math.min(text.length, coreStart + chunkSize)
    let coreEnd = target === text.length ? target : findNaturalBoundary(text, coreStart, target, boundaries)
    if (coreEnd <= coreStart) coreEnd = boundaries.find((boundary) => boundary > coreStart) ?? text.length
    const contextStart = boundaryAtOrBefore(boundaries, Math.max(0, coreStart - contextSize))
    const contextEnd = boundaries.find((boundary) => boundary >= Math.min(text.length, coreEnd + contextSize)) ?? text.length
    shards.push({
      id: `shard-${shards.length + 1}`,
      index: shards.length,
      coreStart,
      coreEnd,
      contextStart,
      contextEnd,
    })
    coreStart = coreEnd
  }
  return shards
}

export async function sha256Utf8(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text)
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function allIndices(text: string, needle: string): number[] {
  if (!needle) return []
  const indices: number[] = []
  let offset = 0
  while (offset <= text.length - needle.length) {
    const index = text.indexOf(needle, offset)
    if (index < 0) break
    indices.push(index)
    offset = index + 1
  }
  return indices
}

function rejectedPatch(
  patch: ModelCorrectionPatch,
  shard: CorrectionShardPlan,
  sourceHash: string,
  index: number,
  reason: string,
): ResolvedCorrectionPatch {
  return {
    id: `${shard.id}-patch-${index + 1}`,
    shardId: shard.id,
    op: patch.op,
    sourceStart: shard.coreStart,
    sourceEnd: shard.coreStart,
    sourceText: '',
    replacement: patch.replacement.slice(0, DEFAULT_CORRECTION_PATCH_LIMITS.maxPatchTextLength),
    sourceTextHash: sourceHash,
    category: patch.category,
    reason: patch.reason.slice(0, DEFAULT_CORRECTION_PATCH_LIMITS.maxPatchTextLength),
    state: 'rejected',
    rejectionReason: reason,
    origin: 'ai',
    locationVerified: false,
    modelIntent: boundedModelIntent(patch),
  }
}

function boundedModelIntent(patch: ModelCorrectionPatch): ModelCorrectionPatch {
  const limit = DEFAULT_CORRECTION_PATCH_LIMITS.maxPatchTextLength
  return {
    ...patch,
    oldText: patch.oldText.slice(0, limit),
    replacement: patch.replacement.slice(0, limit),
    before: patch.before.slice(0, limit),
    after: patch.after.slice(0, limit),
    reason: patch.reason.slice(0, limit),
  }
}

function resolveOnePatch(
  transcript: string,
  shard: CorrectionShardPlan,
  patch: ModelCorrectionPatch,
  sourceHash: string,
  index: number,
  limits: CorrectionPatchSafetyLimits,
  boundaries: Set<number>,
): ResolvedCorrectionPatch {
  const reject = (reason: string) => rejectedPatch(patch, shard, sourceHash, index, reason)
  if (Math.max(patch.oldText.length, patch.replacement.length, patch.before.length, patch.after.length) > limits.maxPatchTextLength) {
    return reject('patch-text-limit')
  }
  if (!patch.reason.trim()) return reject('missing-reason')
  if ((patch.op === 'replace' || patch.op === 'delete') && !patch.oldText) return reject('missing-old-text')
  if (patch.op === 'insert' && !patch.replacement) return reject('missing-replacement')
  if (patch.op === 'delete' && patch.replacement) return reject('delete-has-replacement')
  if (patch.op === 'insert' && patch.oldText) return reject('insert-has-old-text')
  if (!patch.before && !patch.after) return reject('missing-anchor')
  if (patch.op === 'replace' && patch.oldText === patch.replacement) return reject('empty-operation')

  const needle = `${patch.before}${patch.oldText}${patch.after}`
  const matches = allIndices(transcript, needle).filter((start) => {
    const editStart = start + patch.before.length
    const editEnd = editStart + patch.oldText.length
    return editStart >= shard.coreStart && editEnd <= shard.coreEnd
  })
  if (matches.length === 0) return reject('anchor-not-found-or-outside-core')
  if (matches.length > 1) return reject('anchor-not-unique')

  const sourceStart = matches[0] + patch.before.length
  const sourceEnd = sourceStart + patch.oldText.length
  if (!boundaries.has(sourceStart) || !boundaries.has(sourceEnd)) {
    return reject('invalid-unicode-boundary')
  }
  if (transcript.slice(sourceStart, sourceEnd) !== patch.oldText) return reject('source-mismatch')
  return {
    id: `${shard.id}-patch-${index + 1}`,
    shardId: shard.id,
    op: patch.op,
    sourceStart,
    sourceEnd,
    sourceText: patch.oldText,
    replacement: patch.replacement,
    sourceTextHash: sourceHash,
    category: patch.category,
    reason: patch.reason,
    state: 'proposed',
    origin: 'ai',
    locationVerified: true,
    modelIntent: boundedModelIntent(patch),
  }
}

export function patchesConflict(left: ResolvedCorrectionPatch, right: ResolvedCorrectionPatch): boolean {
  if (left.state === 'rejected' || right.state === 'rejected') return false
  if (left.sourceStart === left.sourceEnd && right.sourceStart === right.sourceEnd) {
    return left.sourceStart === right.sourceStart
  }
  if (left.sourceStart === left.sourceEnd) {
    return left.sourceStart >= right.sourceStart && left.sourceStart <= right.sourceEnd
  }
  if (right.sourceStart === right.sourceEnd) {
    return right.sourceStart >= left.sourceStart && right.sourceStart <= left.sourceEnd
  }
  return left.sourceStart < right.sourceEnd && right.sourceStart < left.sourceEnd
}

export interface CorrectionPatchConflictPartition {
  accepted: ResolvedCorrectionPatch[]
  rejected: ResolvedCorrectionPatch[]
  all: ResolvedCorrectionPatch[]
}

export function partitionCorrectionPatchConflicts(
  patches: ResolvedCorrectionPatch[],
): CorrectionPatchConflictPartition {
  const conflicting = new Set<number>()
  for (let left = 0; left < patches.length; left += 1) {
    for (let right = left + 1; right < patches.length; right += 1) {
      if (patchesConflict(patches[left], patches[right])) {
        conflicting.add(left)
        conflicting.add(right)
      }
    }
  }
  const all = patches.map((patch, index) => conflicting.has(index)
    ? { ...patch, state: 'rejected' as const, rejectionReason: 'patch-conflict' }
    : patch)
  return {
    accepted: all.filter((patch) => patch.state !== 'rejected'),
    rejected: all.filter((patch) => patch.state === 'rejected'),
    all,
  }
}

export function resolveCorrectionPatches(
  transcript: string,
  shard: CorrectionShardPlan,
  patches: ModelCorrectionPatch[],
  sourceHash: string,
  limits: CorrectionPatchSafetyLimits = DEFAULT_CORRECTION_PATCH_LIMITS,
): ResolvedCorrectionPatch[] {
  if (patches.length > limits.maxPatchesPerShard) {
    return patches.map((patch, index) => rejectedPatch(patch, shard, sourceHash, index, 'patch-count-limit'))
  }
  const boundaries = graphemeBoundarySet(transcript)
  const resolved = patches.map((patch, index) => resolveOnePatch(
    transcript,
    shard,
    patch,
    sourceHash,
    index,
    limits,
    boundaries,
  ))
  return partitionCorrectionPatchConflicts(resolved).all
}

function validateResolvedPatchWithBoundaries(
  transcript: string,
  patch: ResolvedCorrectionPatch,
  expectedSourceHash: string,
  limits: CorrectionPatchSafetyLimits,
  boundaries: Set<number>,
): string | null {
  if (patch.state === 'rejected') return 'rejected-patch-requires-manual-recovery'
  if (patch.sourceTextHash !== expectedSourceHash) return 'source-hash-mismatch'
  if (!Number.isInteger(patch.sourceStart) || !Number.isInteger(patch.sourceEnd)
    || patch.sourceStart < 0 || patch.sourceEnd < patch.sourceStart || patch.sourceEnd > transcript.length) return 'invalid-source-range'
  if (!boundaries.has(patch.sourceStart) || !boundaries.has(patch.sourceEnd)) return 'invalid-unicode-boundary'
  if (transcript.slice(patch.sourceStart, patch.sourceEnd) !== patch.sourceText) return 'source-mismatch'
  if (Math.max(patch.sourceText.length, patch.replacement.length) > limits.maxPatchTextLength) return 'patch-text-limit'
  if (patch.op === 'insert' && (patch.sourceText || !patch.replacement)) return 'invalid-insert'
  if (patch.op === 'delete' && (!patch.sourceText || patch.replacement)) return 'invalid-delete'
  if (patch.op === 'replace' && (!patch.sourceText || !patch.replacement || patch.sourceText === patch.replacement)) return 'invalid-replace'
  return null
}

export function validateResolvedCorrectionPatch(
  transcript: string,
  patch: ResolvedCorrectionPatch,
  expectedSourceHash: string,
  limits: CorrectionPatchSafetyLimits = DEFAULT_CORRECTION_PATCH_LIMITS,
): string | null {
  return validateResolvedPatchWithBoundaries(
    transcript,
    patch,
    expectedSourceHash,
    limits,
    graphemeBoundarySet(transcript),
  )
}

export function updateCorrectionPatchReplacement(
  transcript: string,
  patch: ResolvedCorrectionPatch,
  replacement: string,
  expectedSourceHash: string,
  limits: CorrectionPatchSafetyLimits = DEFAULT_CORRECTION_PATCH_LIMITS,
): { patch?: ResolvedCorrectionPatch; error?: string } {
  if (patch.state === 'rejected') return { error: 'rejected-patch-requires-manual-recovery' }
  const op = patch.sourceText
    ? replacement ? 'replace' as const : 'delete' as const
    : 'insert' as const
  const nextPatch: ResolvedCorrectionPatch = {
    ...patch,
    op,
    replacement,
    state: 'proposed',
    rejectionReason: undefined,
  }
  const error = validateResolvedCorrectionPatch(
    transcript,
    nextPatch,
    expectedSourceHash,
    limits,
  )
  return error ? { error } : { patch: nextPatch }
}

export function findCorrectionSourceMatches(transcript: string, sourceText: string): number[] {
  const boundaries = graphemeBoundarySet(transcript)
  return allIndices(transcript, sourceText).filter((start) => boundaries.has(start) && boundaries.has(start + sourceText.length))
}

export class CorrectionConflictError extends Error {
  constructor(public readonly conflicts: ResolvedCorrectionPatch[]) {
    super('patch-conflict-confirmation-required')
    this.name = 'CorrectionConflictError'
  }
}

export function applyManualCorrectionBatchEdit(
  transcript: string,
  patches: ResolvedCorrectionPatch[],
  batch: ManualCorrectionBatchEdit,
  sourceHash: string,
  newPatchIds: readonly string[] | (() => string),
  state: 'proposed' | 'applied',
  limits: CorrectionPatchSafetyLimits = DEFAULT_CORRECTION_PATCH_LIMITS,
): ResolvedCorrectionPatch[] {
  const edits = batch.edits
  if (!edits.length) throw new Error('correction-batch-empty')
  if (edits.filter((edit) => edit.patchId).length > 1) throw new Error('multiple-patch-identity-bindings')
  if (edits.filter((edit) => edit.recoveredFromPatchId).length > 1) throw new Error('rejected-patch-already-recovered')

  const boundaries = graphemeBoundarySet(transcript)
  const operations = edits.map((edit) => edit.sourceText
    ? edit.replacement ? 'replace' as const : 'delete' as const
    : 'insert' as const)
  const provisionals: ResolvedCorrectionPatch[] = edits.map((edit, index) => ({
    id: `provisional-${index}`,
    shardId: 'manual',
    op: operations[index],
    sourceStart: edit.sourceStart,
    sourceEnd: edit.sourceEnd,
    sourceText: edit.sourceText,
    replacement: edit.replacement,
    sourceTextHash: sourceHash,
    category: 'asr-substitution',
    reason: 'Manual correction',
    state: 'proposed',
    origin: 'manual',
    locationVerified: true,
  }))
  for (const provisional of provisionals) {
    const error = validateResolvedPatchWithBoundaries(transcript, provisional, sourceHash, limits, boundaries)
    if (error) throw new Error(error)
  }
  for (let left = 0; left < provisionals.length; left += 1) {
    for (let right = left + 1; right < provisionals.length; right += 1) {
      const first = provisionals[left]
      const second = provisionals[right]
      if (first.sourceStart === second.sourceStart && first.sourceEnd === second.sourceEnd) {
        throw new Error('duplicate-edit-range')
      }
      if (patchesConflict(first, second)) throw new Error('overlapping-edit-ranges')
    }
  }

  const identityEdit = edits.find((edit) => edit.patchId)
  const current = identityEdit ? patches.find((patch) => patch.id === identityEdit.patchId) : undefined
  if (identityEdit && (!current || current.state === 'rejected')) throw new Error('patch-not-editable')
  if (current) {
    if (current.sourceTextHash !== sourceHash) throw new Error('source-hash-mismatch')
    if (transcript.slice(current.sourceStart, current.sourceEnd) !== current.sourceText) throw new Error('source-mismatch')
  }

  const recoveryEdit = edits.find((edit) => edit.recoveredFromPatchId)
  const rejected = recoveryEdit ? patches.find((patch) => patch.id === recoveryEdit.recoveredFromPatchId) : undefined
  if (recoveryEdit && (!rejected || rejected.state !== 'rejected')) throw new Error('rejected-patch-not-found')
  const linkedRecovery = rejected ? patches.find((patch) => patch.recoveredFromPatchId === rejected.id) : undefined
  if (linkedRecovery && recoveryEdit!.patchId !== linkedRecovery.id) throw new Error('rejected-patch-already-recovered')

  const ordered = edits
    .map((_, index) => index)
    .sort((left, right) => edits[left].sourceStart - edits[right].sourceStart
      || edits[left].sourceEnd - edits[right].sourceEnd
      || left - right)

  let identityPosition = -1
  if (current) {
    const selected = ordered.findIndex((index) => {
      const edit = edits[index]
      return edit.sourceStart === current.sourceStart && edit.sourceEnd === current.sourceEnd
    })
    identityPosition = selected >= 0 ? selected : 0
  }
  let recoveryPosition = -1
  if (rejected && !linkedRecovery) {
    const reliable = rejected.locationVerified
      ? ordered.findIndex((index) => edits[index].sourceStart === rejected.sourceStart && edits[index].sourceEnd === rejected.sourceEnd)
      : -1
    recoveryPosition = reliable >= 0 ? reliable : 0
  }
  if (rejected) {
    const binding = linkedRecovery ? recoveryEdit! : edits[ordered[recoveryPosition]]
    if (rejected.locationVerified && rejected.sourceStart === binding.sourceStart && rejected.sourceEnd === binding.sourceEnd) {
      if (rejected.sourceTextHash !== sourceHash) throw new Error('source-hash-mismatch')
      if (transcript.slice(rejected.sourceStart, rejected.sourceEnd) !== rejected.sourceText) throw new Error('source-mismatch')
    }
  }

  let freshIndex = 0
  const allocatePatchId = (): string => {
    if (typeof newPatchIds === 'function') return newPatchIds()
    const id = newPatchIds[freshIndex]
    freshIndex += 1
    if (!id) throw new Error('missing-new-patch-id')
    return id
  }

  const replacedIds = new Set<string>()
  const targets: ResolvedCorrectionPatch[] = ordered.map((editIndex, position) => {
    const edit = edits[editIndex]
    const identity = position === identityPosition && current ? current : undefined
    const sameRange = identity || patches.find((patch) => patch.state !== 'rejected'
      && patch.sourceStart === edit.sourceStart && patch.sourceEnd === edit.sourceEnd)
    const carriesRecovery = Boolean(rejected) && (linkedRecovery
      ? position === identityPosition
      : position === recoveryPosition)
    if (sameRange) replacedIds.add(sameRange.id)
    return {
      ...sameRange,
      id: identity ? identity.id : sameRange?.id || allocatePatchId(),
      shardId: sameRange?.shardId || 'manual',
      op: operations[editIndex],
      sourceStart: edit.sourceStart,
      sourceEnd: edit.sourceEnd,
      sourceText: edit.sourceText,
      replacement: edit.replacement,
      sourceTextHash: sourceHash,
      category: sameRange?.category || (carriesRecovery ? rejected?.category : undefined) || 'asr-substitution',
      reason: sameRange?.reason || (carriesRecovery ? rejected?.reason : undefined) || 'Manual correction',
      state,
      origin: 'manual',
      locationVerified: true,
      rejectionReason: undefined,
      recoveredFromPatchId: carriesRecovery && rejected ? rejected.id : sameRange?.recoveredFromPatchId,
    }
  })

  const conflicting = new Map<string, ResolvedCorrectionPatch>()
  for (const target of targets) {
    for (const patch of patches) {
      if (replacedIds.has(patch.id)) continue
      if (patch.state !== 'applied' && patch.state !== 'proposed') continue
      if (patchesConflict(patch, target)) conflicting.set(patch.id, patch)
    }
  }
  const conflicts = patches.filter((patch) => conflicting.has(patch.id))
  const next = patches
    .filter((patch) => !replacedIds.has(patch.id))
    .map((patch) => conflicting.has(patch.id) ? { ...patch, state: 'reverted' as const } : patch)
    .concat(targets)

  const active = next.filter((patch) => patch.state === 'proposed' || patch.state === 'applied')
  const shardCounts = new Map<string, number>()
  for (const item of active) {
    const count = (shardCounts.get(item.shardId) || 0) + 1
    if (count > limits.maxPatchesPerShard) throw new Error('patch-count-limit')
    shardCounts.set(item.shardId, count)
    const validationError = validateResolvedPatchWithBoundaries(transcript, item, sourceHash, limits, boundaries)
    if (validationError) throw new Error(validationError)
  }
  if (partitionCorrectionPatchConflicts(active).rejected.length) throw new Error('patch-conflict')
  const safetyError = validateCorrectionPatchSet(transcript, next, limits)
  if (safetyError) throw new Error(safetyError)

  const confirmed = new Set([
    ...(batch.confirmedConflictIds || []),
    ...edits.flatMap((edit) => edit.confirmedConflictIds || []),
  ])
  if (conflicts.some((patch) => !confirmed.has(patch.id))) throw new CorrectionConflictError(conflicts)
  return next
}

export function applyManualCorrectionEdit(
  transcript: string,
  patches: ResolvedCorrectionPatch[],
  edit: ManualCorrectionEdit,
  sourceHash: string,
  newPatchId: string,
  state: 'proposed' | 'applied',
  limits: CorrectionPatchSafetyLimits = DEFAULT_CORRECTION_PATCH_LIMITS,
): ResolvedCorrectionPatch[] {
  return applyManualCorrectionBatchEdit(
    transcript,
    patches,
    { edits: [edit], confirmedConflictIds: edit.confirmedConflictIds },
    sourceHash,
    [newPatchId],
    state,
    limits,
  )
}

export function validateCorrectionPatchSet(
  transcript: string,
  patches: ResolvedCorrectionPatch[],
  limits: CorrectionPatchSafetyLimits = DEFAULT_CORRECTION_PATCH_LIMITS,
): string | null {
  const active = patches.filter((patch) => patch.state === 'proposed' || patch.state === 'applied')
  const editedLength = active.reduce((total, patch) => total + Math.max(patch.sourceText.length, patch.replacement.length), 0)
  const netLength = active.reduce((total, patch) => total + patch.replacement.length - patch.sourceText.length, 0)
  const denominator = Math.max(1, transcript.length)
  if (editedLength / denominator > limits.maxCumulativeEditRatio) return 'cumulative-edit-ratio-limit'
  if (Math.abs(netLength) / denominator > limits.maxNetLengthChangeRatio) return 'net-length-change-ratio-limit'
  return null
}

export function materializeCorrection(transcript: string, patches: ResolvedCorrectionPatch[]): string {
  const active = patches
    .filter((patch) => patch.state === 'applied')
    .sort((left, right) => right.sourceStart - left.sourceStart || right.sourceEnd - left.sourceEnd)
  let output = transcript
  for (const patch of active) {
    if (output.slice(patch.sourceStart, patch.sourceEnd) !== patch.sourceText) {
      throw new Error(`Patch ${patch.id} does not match the canonical transcript`)
    }
    output = `${output.slice(0, patch.sourceStart)}${patch.replacement}${output.slice(patch.sourceEnd)}`
  }
  return output
}

export interface CorrectionDiffPart {
  type: 'unchanged' | 'removed' | 'added'
  text: string
  patchId?: string
}

export function buildCorrectionDiff(transcript: string, patches: ResolvedCorrectionPatch[]): CorrectionDiffPart[] {
  const active = patches
    .filter((patch) => patch.state === 'applied')
    .sort((left, right) => left.sourceStart - right.sourceStart || left.sourceEnd - right.sourceEnd)
  const result: CorrectionDiffPart[] = []
  let offset = 0
  for (const patch of active) {
    if (patch.sourceStart > offset) result.push({ type: 'unchanged', text: transcript.slice(offset, patch.sourceStart) })
    if (patch.sourceText) result.push({ type: 'removed', text: patch.sourceText, patchId: patch.id })
    if (patch.replacement) result.push({ type: 'added', text: patch.replacement, patchId: patch.id })
    offset = patch.sourceEnd
  }
  if (offset < transcript.length) result.push({ type: 'unchanged', text: transcript.slice(offset) })
  return result
}

export function setCorrectionPatchState(
  patches: ResolvedCorrectionPatch[],
  patchId: string,
  state: 'applied' | 'reverted',
): ResolvedCorrectionPatch[] {
  return patches.map((patch) => patch.id === patchId && patch.state !== 'rejected' ? { ...patch, state } : patch)
}

export function revertAllCorrectionPatches(patches: ResolvedCorrectionPatch[]): ResolvedCorrectionPatch[] {
  return patches.map((patch) => patch.state === 'applied' ? { ...patch, state: 'reverted' } : patch)
}
