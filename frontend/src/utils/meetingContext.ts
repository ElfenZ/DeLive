import type {
  AiGlossaryEntry,
  AppSettings,
  MeetingContextConfig,
  MeetingContextSnapshot,
  Topic,
  TopicContext,
} from '../types'

export const MEETING_CONTEXT_SCHEMA_VERSION = 2 as const
export const MAX_MEETING_BACKGROUND_CODE_POINTS = 4_000
export const MAX_CORRECTION_GUIDANCE_CODE_POINTS = 2_000
export const MAX_GLOSSARY_ENTRIES = 100
export const MAX_GLOSSARY_SOURCE_CODE_POINTS = 200
export const MAX_GLOSSARY_TARGET_CODE_POINTS = 200
export const MAX_GLOSSARY_NOTE_CODE_POINTS = 500
export const MAX_GLOSSARY_SERIALIZED_CHARACTERS = 8_000
export const MAX_SONIOX_CONTEXT_CHARACTERS = 10_000
export const MAX_CORRECTION_REFERENCE_CHARACTERS = 16_000

export const DEFAULT_MEETING_CONTEXT: MeetingContextConfig = {
  background: '',
  correctionGuidance: '',
  useForAiCorrection: true,
  useForSoniox: false,
}

export interface NormalizationResult<T> {
  value: T
  errors: string[]
}

export class MeetingContextValidationError extends Error {
  constructor(public readonly errors: string[]) {
    super(errors.join('\n'))
    this.name = 'MeetingContextValidationError'
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export function unicodeCodePointLength(value: string): number {
  return Array.from(value).length
}

function normalizedText(
  value: unknown,
  maxCodePoints: number,
  field: string,
  errors: string[],
): string {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') {
    errors.push(`${field} must be a string`)
    return ''
  }
  const trimmed = value.trim()
  if (unicodeCodePointLength(trimmed) > maxCodePoints) {
    errors.push(`${field} exceeds ${maxCodePoints} Unicode code points`)
    return ''
  }
  return trimmed
}

export function normalizeMeetingContextConfig(value: unknown): NormalizationResult<MeetingContextConfig> {
  const record = isRecord(value) ? value : {}
  const errors: string[] = []
  return {
    value: {
      background: normalizedText(
        record.background,
        MAX_MEETING_BACKGROUND_CODE_POINTS,
        'Meeting background',
        errors,
      ),
      correctionGuidance: normalizedText(
        record.correctionGuidance,
        MAX_CORRECTION_GUIDANCE_CODE_POINTS,
        'Correction guidance',
        errors,
      ),
      useForAiCorrection: typeof record.useForAiCorrection === 'boolean'
        ? record.useForAiCorrection
        : DEFAULT_MEETING_CONTEXT.useForAiCorrection,
      useForSoniox: typeof record.useForSoniox === 'boolean'
        ? record.useForSoniox
        : DEFAULT_MEETING_CONTEXT.useForSoniox,
    },
    errors,
  }
}

export interface NormalizeGlossaryOptions {
  includeDisabled?: boolean
}

export function normalizeGlossaryEntries(
  value: unknown,
  options: NormalizeGlossaryOptions = {},
): NormalizationResult<AiGlossaryEntry[]> {
  if (value === undefined || value === null) return { value: [], errors: [] }
  if (!Array.isArray(value)) return { value: [], errors: ['Glossary must be an array'] }

  const errors: string[] = []
  const normalized: AiGlossaryEntry[] = []
  const seen = new Set<string>()
  const sourceTargets = new Map<string, string>()

  if (value.length > MAX_GLOSSARY_ENTRIES) {
    errors.push(`Glossary exceeds ${MAX_GLOSSARY_ENTRIES} entries`)
  }

  value.slice(0, MAX_GLOSSARY_ENTRIES).forEach((rawEntry, index) => {
    if (!isRecord(rawEntry)) {
      errors.push(`Glossary entry ${index + 1} must be an object`)
      return
    }

    const enabled = typeof rawEntry.enabled === 'boolean' ? rawEntry.enabled : true
    if (!enabled && !options.includeDisabled) return

    const entryErrors: string[] = []
    const source = normalizedText(
      rawEntry.source,
      MAX_GLOSSARY_SOURCE_CODE_POINTS,
      `Glossary entry ${index + 1} source`,
      entryErrors,
    )
    const target = normalizedText(
      rawEntry.target,
      MAX_GLOSSARY_TARGET_CODE_POINTS,
      `Glossary entry ${index + 1} target`,
      entryErrors,
    )
    const note = normalizedText(
      rawEntry.note,
      MAX_GLOSSARY_NOTE_CODE_POINTS,
      `Glossary entry ${index + 1} note`,
      entryErrors,
    )

    if (!target) entryErrors.push(`Glossary entry ${index + 1} target is required`)
    errors.push(...entryErrors)
    if (entryErrors.length > 0) return

    const sourceKey = source.toLocaleLowerCase()
    const targetKey = target.toLocaleLowerCase()
    if (sourceKey && enabled) {
      const previousTarget = sourceTargets.get(sourceKey)
      if (previousTarget && previousTarget !== targetKey) {
        errors.push(`Glossary source ${JSON.stringify(source)} maps to multiple targets`)
        return
      }
      sourceTargets.set(sourceKey, targetKey)
    }

    const dedupeKey = sourceKey ? `mapping\u0000${sourceKey}\u0000${targetKey}` : `term\u0000${targetKey}`
    if (seen.has(dedupeKey)) return
    seen.add(dedupeKey)
    normalized.push({
      id: typeof rawEntry.id === 'string' && rawEntry.id.trim() ? rawEntry.id.trim() : `glossary-${index + 1}`,
      ...(source ? { source } : {}),
      target,
      ...(note ? { note } : {}),
      enabled,
    })
  })

  if (JSON.stringify(normalized).length > MAX_GLOSSARY_SERIALIZED_CHARACTERS) {
    errors.push(`Glossary exceeds ${MAX_GLOSSARY_SERIALIZED_CHARACTERS} serialized characters`)
  }

  return { value: normalized, errors }
}

export function assertValidMeetingContext(
  config: unknown,
  glossary: unknown,
  options: NormalizeGlossaryOptions = {},
): { config: MeetingContextConfig; glossary: AiGlossaryEntry[] } {
  const normalizedConfig = normalizeMeetingContextConfig(config)
  const normalizedGlossary = normalizeGlossaryEntries(glossary, options)
  const errors = [...normalizedConfig.errors, ...normalizedGlossary.errors]
  if (errors.length > 0) throw new MeetingContextValidationError(errors)
  return { config: normalizedConfig.value, glossary: normalizedGlossary.value }
}

export function resolveMeetingContextSnapshot(
  topics: Topic[],
  selectedTopicIds: string[],
  settings: AppSettings,
  defaultSaveProjectId?: string | null,
): MeetingContextSnapshot {
  const config = normalizeMeetingContextConfig(settings.meetingContext)
  const global = normalizeGlossaryEntries(settings.aiPostProcess?.glossary)
  const diagnostics = [...config.errors, ...global.errors]
  const ids = [...new Set(selectedTopicIds)]
  if (defaultSaveProjectId && ids.includes(defaultSaveProjectId)) {
    ids.splice(ids.indexOf(defaultSaveProjectId), 1)
    ids.unshift(defaultSaveProjectId)
  }
  const topicBackgrounds: MeetingContextSnapshot['topicBackgrounds'] = []
  const backgroundSources = new Set<string>()
  const glossarySources = new Set<string>()
  const candidates: AiGlossaryEntry[] = []
  for (const id of ids) {
    const resolved = resolveTopicContext(topics, id)
    if (resolved.background && !backgroundSources.has(resolved.background.topicId)) {
      backgroundSources.add(resolved.background.topicId)
      topicBackgrounds.push({
        topicId: id,
        topicName: topics.find((topic) => topic.id === id)?.name || id,
        resolvedFromId: resolved.background.topicId,
        background: resolved.background.background,
      })
    }
    const inheritedGlossary = resolved.glossary
    if (inheritedGlossary && !glossarySources.has(inheritedGlossary.topicId)) {
      glossarySources.add(inheritedGlossary.topicId)
      candidates.push(...inheritedGlossary.glossary.map((entry) => ({
        ...entry, id: `${inheritedGlossary.topicId}:${entry.id}`,
      })))
    }
  }
  // Higher-priority topic entries precede global entries; first source mapping wins.
  candidates.push(...global.value)
  const glossary: AiGlossaryEntry[] = []
  const mappings = new Map<string, string>()
  const seen = new Set<string>()
  for (const entry of candidates) {
    const source = entry.source?.toLocaleLowerCase()
    const target = entry.target.toLocaleLowerCase()
    if (source && mappings.has(source) && mappings.get(source) !== target) {
      diagnostics.push(`Conflicting glossary mapping omitted: ${entry.source} -> ${entry.target}`)
      continue
    }
    const key = source ? `mapping\u0000${source}\u0000${target}` : `term\u0000${target}`
    if (seen.has(key)) continue
    if (glossary.length >= MAX_GLOSSARY_ENTRIES
      || JSON.stringify([...glossary, entry]).length > MAX_GLOSSARY_SERIALIZED_CHARACTERS) {
      diagnostics.push(`Glossary budget exceeded; omitted: ${entry.target}`)
      continue
    }
    seen.add(key)
    if (source) mappings.set(source, target)
    glossary.push({ ...entry })
  }
  const snapshot: MeetingContextSnapshot = {
    schemaVersion: MEETING_CONTEXT_SCHEMA_VERSION,
    correctionGuidance: config.value.correctionGuidance,
    useForAiCorrection: config.value.useForAiCorrection,
    useForSoniox: config.value.useForSoniox,
    topicBackgrounds,
    glossary,
  }
  diagnostics.push(...projectSonioxContext(snapshot).diagnostics)
  // Preview uses all terms; per-shard relevance filtering may free additional AI budget.
  const referenceSize = JSON.stringify({ glossary, topicBackgrounds, guidance: snapshot.correctionGuidance })
    .replace(/[<>&]/g, '\\u0000').length + 500
  if (snapshot.useForAiCorrection && referenceSize > MAX_CORRECTION_REFERENCE_CHARACTERS) {
    diagnostics.push('AI reference budget may be exceeded; later backgrounds or preferences may be omitted per shard')
  }
  if (diagnostics.length) snapshot.diagnostics = diagnostics
  return snapshot
}

export function normalizeTopicContext(value: unknown): NormalizationResult<TopicContext> {
  if (value === undefined) return { value: {}, errors: [] }
  if (!isRecord(value)) return { value: {}, errors: ['Topic context must be an object'] }
  const errors: string[] = []
  const background = normalizedText(value.background, MAX_MEETING_BACKGROUND_CODE_POINTS, 'Topic background', errors)
  const glossary = normalizeGlossaryEntries(value.glossary, { includeDisabled: true })
  return { value: { ...(background ? { background } : {}), ...(glossary.value.length ? { glossary: glossary.value } : {}) }, errors: [...errors, ...glossary.errors] }
}

export function resolveTopicContext(topics: Topic[], topicId: string): {
  background?: { topicId: string; topicName: string; background: string }
  glossary?: { topicId: string; topicName: string; glossary: AiGlossaryEntry[] }
} {
  const result: ReturnType<typeof resolveTopicContext> = {}
  const visited = new Set<string>()
  let topic = topics.find((item) => item.id === topicId)
  while (topic && !visited.has(topic.id)) {
    visited.add(topic.id)
    const context = normalizeTopicContext(topic.context).value
    if (!result.background && context.background) {
      result.background = { topicId: topic.id, topicName: topic.name, background: context.background }
    }
    const glossary = context.glossary?.filter((entry) => entry.enabled !== false)
    if (!result.glossary && glossary?.length) {
      result.glossary = { topicId: topic.id, topicName: topic.name, glossary }
    }
    topic = topics.find((item) => item.id === topic?.parentId)
  }
  return result
}

export function normalizeMeetingContextSnapshot(value: unknown): NormalizationResult<MeetingContextSnapshot> {
  const record = isRecord(value) ? value : {}
  const normalizedConfig = normalizeMeetingContextConfig(record)
  const normalizedGlossary = normalizeGlossaryEntries(record.glossary)
  const errors = [...normalizedConfig.errors, ...normalizedGlossary.errors]
  const topicBackgrounds: MeetingContextSnapshot['topicBackgrounds'] = []
  if (record.schemaVersion === 2 && Array.isArray(record.topicBackgrounds)) {
    for (const item of record.topicBackgrounds.slice(0, 100)) {
      if (!isRecord(item)) continue
      const background = normalizedText(item.background, MAX_MEETING_BACKGROUND_CODE_POINTS, 'Topic background', errors)
      if (background) topicBackgrounds.push({
        topicId: typeof item.topicId === 'string' ? item.topicId : '',
        topicName: typeof item.topicName === 'string' ? item.topicName : '',
        resolvedFromId: typeof item.resolvedFromId === 'string' ? item.resolvedFromId : '',
        background,
      })
    }
  } else if (normalizedConfig.value.background) {
    topicBackgrounds.push({ topicId: '', topicName: 'Legacy background', resolvedFromId: '', background: normalizedConfig.value.background })
  }
  return {
    value: {
      schemaVersion: MEETING_CONTEXT_SCHEMA_VERSION,
      correctionGuidance: normalizedConfig.value.correctionGuidance,
      useForAiCorrection: normalizedConfig.value.useForAiCorrection,
      useForSoniox: normalizedConfig.value.useForSoniox,
      topicBackgrounds,
      glossary: normalizedGlossary.value,
      ...(Array.isArray(record.diagnostics) ? { diagnostics: record.diagnostics.filter((item): item is string => typeof item === 'string').slice(0, 100).map((item) => item.slice(0, 500)) } : {}),
    },
    errors,
  }
}

export function getSonioxContext(snapshot: MeetingContextSnapshot): { text?: string; terms?: string[] } | undefined {
  return projectSonioxContext(snapshot).context
}

function projectSonioxContext(snapshot: MeetingContextSnapshot): {
  context?: { text?: string; terms?: string[] }; diagnostics: string[]
} {
  const diagnostics: string[] = []
  if (!snapshot.useForSoniox) return { diagnostics }
  const seenTerms = new Set<string>()
  const context: { text?: string; terms?: string[] } = {}
  for (const entry of snapshot.glossary) {
    const target = entry.target.trim()
    const key = target.toLocaleLowerCase()
    if (entry.enabled === false || !target || seenTerms.has(key)) continue
    seenTerms.add(key)
    const next = [...(context.terms || []), target]
    if (JSON.stringify({ terms: next }).length > MAX_SONIOX_CONTEXT_CHARACTERS) {
      diagnostics.push(`Soniox context budget exceeded; omitted term: ${target}`)
      continue
    }
    context.terms = next
  }
  for (const item of snapshot.topicBackgrounds) {
    const block = item.topicId && item.topicName ? `[${item.topicName}]\n${item.background}` : item.background
    const text = context.text ? `${context.text}\n\n${block}` : block
    if (JSON.stringify({ ...context, text }).length > MAX_SONIOX_CONTEXT_CHARACTERS) {
      diagnostics.push(`Soniox context budget exceeded; omitted background: ${item.topicName}`)
      continue
    }
    context.text = text
  }
  return { context: context.text || context.terms ? context : undefined, diagnostics }
}
