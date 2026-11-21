import { describe, expect, it } from 'vitest'
import type { AppSettings, Topic, TopicContext } from '../types'
import {
  DEFAULT_MEETING_CONTEXT,
  MAX_CORRECTION_GUIDANCE_CODE_POINTS,
  MAX_GLOSSARY_ENTRIES,
  MAX_GLOSSARY_SERIALIZED_CHARACTERS,
  MAX_MEETING_BACKGROUND_CODE_POINTS,
  MAX_SONIOX_CONTEXT_CHARACTERS,
  MeetingContextValidationError,
  assertValidMeetingContext,
  getSonioxContext,
  normalizeGlossaryEntries,
  normalizeMeetingContextConfig,
  normalizeMeetingContextSnapshot,
  normalizeTopicContext,
  resolveMeetingContextSnapshot,
  resolveTopicContext,
  unicodeCodePointLength,
} from './meetingContext'

const settings = (overrides: Partial<AppSettings> = {}): AppSettings => ({ apiKey: '', languageHints: [], ...overrides })

const topic = (id: string, parentId?: string, context?: TopicContext): Topic =>
  ({ id, name: id, emoji: '', parentId, context, createdAt: 1, updatedAt: 1 })

const glossaryOf = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, index) => ({ id: `${prefix}${index}`, target: `${prefix}-term-${index}` }))

describe('meeting context normalization', () => {
  it('counts Unicode code points instead of UTF-16 code units', () => {
    expect(unicodeCodePointLength('A😀中')).toBe(3)
  })

  it('uses safe defaults and rejects over-budget values without truncation', () => {
    expect(normalizeMeetingContextConfig(undefined).value).toEqual(DEFAULT_MEETING_CONTEXT)

    const result = normalizeMeetingContextConfig({
      background: 'x'.repeat(MAX_MEETING_BACKGROUND_CODE_POINTS + 1),
      correctionGuidance: 'y'.repeat(MAX_CORRECTION_GUIDANCE_CODE_POINTS + 1),
      useForAiCorrection: false,
      useForSoniox: true,
    })
    expect(result.value.background).toBe('')
    expect(result.value.correctionGuidance).toBe('')
    expect(result.value.useForAiCorrection).toBe(false)
    expect(result.value.useForSoniox).toBe(true)
    expect(result.errors).toHaveLength(2)
  })

  it('supports mappings and target-only candidate terms', () => {
    expect(normalizeGlossaryEntries([
      { id: '1', source: ' difine ', target: ' Dify ', note: ' product ' },
      { id: '2', source: '', target: ' TypeScript ' },
      { id: '3', target: 'typescript' },
      { id: '4', source: 'ignored', target: 'Ignored', enabled: false },
    ])).toEqual({
      errors: [],
      value: [
        { id: '1', source: 'difine', target: 'Dify', note: 'product', enabled: true },
        { id: '2', target: 'TypeScript', enabled: true },
      ],
    })
  })

  it('reports conflicting mappings for the same normalized source', () => {
    const result = normalizeGlossaryEntries([
      { id: '1', source: 'delive', target: 'DeLive' },
      { id: '2', source: 'DELIVE', target: 'D-Live' },
    ])
    expect(result.errors).toEqual(['Glossary source "DELIVE" maps to multiple targets'])
    expect(() => assertValidMeetingContext(DEFAULT_MEETING_CONTEXT, [
      { id: '1', source: 'delive', target: 'DeLive' },
      { id: '2', source: 'DELIVE', target: 'D-Live' },
    ])).toThrow(MeetingContextValidationError)
  })

  it('resolves topic background and glossary from independent nearest non-empty ancestors', () => {
    const topics = [
      topic('root', undefined, { background: 'Root BG', glossary: [{ id: 'r1', target: 'RootTerm' }] }),
      topic('mid', 'root', { background: 'Mid BG' }),
      topic('leaf', 'mid', { glossary: [{ id: 'l1', target: 'LeafTerm' }] }),
    ]
    expect(resolveTopicContext(topics, 'leaf')).toEqual({
      background: { topicId: 'mid', topicName: 'mid', background: 'Mid BG' },
      glossary: { topicId: 'leaf', topicName: 'leaf', glossary: [{ id: 'l1', target: 'LeafTerm', enabled: true }] },
    })
    expect(resolveTopicContext(topics, 'root')).toEqual({
      background: { topicId: 'root', topicName: 'root', background: 'Root BG' },
      glossary: { topicId: 'root', topicName: 'root', glossary: [{ id: 'r1', target: 'RootTerm', enabled: true }] },
    })
    expect(resolveTopicContext(topics, 'unknown')).toEqual({})
  })

  it('ignores the legacy global background and keeps correction guidance global', () => {
    const legacySettings = settings({
      meetingContext: { background: 'Global legacy', correctionGuidance: 'Keep case', useForAiCorrection: false, useForSoniox: true },
    })
    const bare = resolveMeetingContextSnapshot([], [], legacySettings)
    expect(bare).toEqual({
      schemaVersion: 2,
      correctionGuidance: 'Keep case',
      useForAiCorrection: false,
      useForSoniox: true,
      topicBackgrounds: [],
      glossary: [],
    })
    expect(getSonioxContext(bare)).toBeUndefined()

    const snapshot = resolveMeetingContextSnapshot([topic('t', undefined, { background: 'Topic BG' })], ['t'], legacySettings)
    expect(snapshot.topicBackgrounds).toEqual([{ topicId: 't', topicName: 't', resolvedFromId: 't', background: 'Topic BG' }])
    expect(getSonioxContext(snapshot)).toEqual({ text: '[t]\nTopic BG' })
    expect(snapshot).not.toHaveProperty('diagnostics')
  })

  it('combines selected topics, de-duplicates shared ancestors and puts the default save topic first', () => {
    const topics = [
      topic('p', undefined, { background: 'Parent BG', glossary: [{ id: 'p1', target: 'ParentTerm' }] }),
      topic('a', 'p', { glossary: [{ id: 'a1', target: 'AlphaTerm' }] }),
      topic('b', 'p', { background: 'B BG' }),
      topic('c', 'p'),
    ]
    const snapshot = resolveMeetingContextSnapshot(topics, ['a', 'b', 'c'], settings())
    expect(snapshot.topicBackgrounds).toEqual([
      { topicId: 'a', topicName: 'a', resolvedFromId: 'p', background: 'Parent BG' },
      { topicId: 'b', topicName: 'b', resolvedFromId: 'b', background: 'B BG' },
    ])
    expect(snapshot.glossary.map((entry) => entry.target)).toEqual(['AlphaTerm', 'ParentTerm'])
    expect(snapshot.glossary.find((entry) => entry.target === 'ParentTerm')?.id).toBe('p:p1')

    const ordered = resolveMeetingContextSnapshot(topics, ['a', 'b'], settings(), 'b')
    expect(ordered.topicBackgrounds.map((item) => item.topicId)).toEqual(['b', 'a'])
  })

  it('resolves only global glossary when no topic is selected', () => {
    const snapshot = resolveMeetingContextSnapshot(
      [topic('t', undefined, { background: 'Topic BG' })],
      [],
      settings({ aiPostProcess: { glossary: [{ id: 'g1', target: 'GlobalTerm' }] } }),
    )
    expect(snapshot.topicBackgrounds).toEqual([])
    expect(snapshot.glossary).toEqual([{ id: 'g1', target: 'GlobalTerm', enabled: true }])
  })

  it('lets topic glossary entries beat conflicting global mappings and reports diagnostics', () => {
    const snapshot = resolveMeetingContextSnapshot(
      [topic('t', undefined, { glossary: [{ id: '1', source: 'delive', target: 'DeLive' }] })],
      ['t'],
      settings({
        meetingContext: { correctionGuidance: '', useForAiCorrection: true, useForSoniox: true },
        aiPostProcess: { glossary: [{ id: 'g1', source: 'DELIVE', target: 'D-Live' }, { id: 'g2', target: 'TypeScript' }] },
      }),
    )
    expect(snapshot.glossary).toEqual([
      { id: 't:1', source: 'delive', target: 'DeLive', enabled: true },
      { id: 'g2', target: 'TypeScript', enabled: true },
    ])
    expect(snapshot.diagnostics).toEqual(['Conflicting glossary mapping omitted: DELIVE -> D-Live'])
  })

  it('uses the default-save topic to resolve conflicts between topics without mutating selection', () => {
    const topics = ['a', 'b'].map((id) => topic(id, undefined, {
      glossary: [{ id, source: 'shared', target: id.toUpperCase() }],
    }))
    const selected = ['a', 'b']
    const snapshot = resolveMeetingContextSnapshot(topics, selected, settings(), 'b')
    expect(snapshot.glossary.map((entry) => entry.target)).toEqual(['B'])
    expect(snapshot.diagnostics).toEqual(['Conflicting glossary mapping omitted: shared -> A'])
    expect(selected).toEqual(['a', 'b'])
  })

  it('inherits past disabled-only term lists and terminates safely on malformed parent cycles', () => {
    const topics = [
      topic('root', 'child', { glossary: [{ id: 'r', target: 'Root' }] }),
      topic('child', 'root', { glossary: [{ id: 'off', target: 'Disabled', enabled: false }] }),
    ]
    expect(resolveTopicContext(topics, 'child')).toEqual({
      glossary: { topicId: 'root', topicName: 'root', glossary: [{ id: 'r', target: 'Root', enabled: true }] },
    })
  })

  it('bounds the merged glossary with diagnostics instead of blocking', () => {
    const capped = resolveMeetingContextSnapshot(
      [topic('t', undefined, { glossary: glossaryOf('topic', MAX_GLOSSARY_ENTRIES) })],
      ['t'],
      settings({ aiPostProcess: { glossary: glossaryOf('global', 2) } }),
    )
    expect(capped.glossary).toHaveLength(MAX_GLOSSARY_ENTRIES)
    expect(capped.glossary[0]).toMatchObject({ id: 't:topic0', target: 'topic-term-0' })
    expect(capped.diagnostics).toEqual([
      'Glossary budget exceeded; omitted: global-term-0',
      'Glossary budget exceeded; omitted: global-term-1',
    ])

    const longEntries = Array.from({ length: 50 }, (_, index) => ({
      id: `long-${index}`,
      target: 'x'.repeat(190) + index.toString().padStart(5, '0'),
    }))
    const truncated = resolveMeetingContextSnapshot([topic('T', undefined, { glossary: longEntries })], ['T'], settings())
    expect(truncated.glossary).toHaveLength(33)
    expect(JSON.stringify(truncated.glossary).length).toBeLessThanOrEqual(MAX_GLOSSARY_SERIALIZED_CHARACTERS)
    expect(truncated.diagnostics?.some((item) => item.startsWith('Glossary budget exceeded'))).toBe(true)
  })

  it('migrates legacy v1 snapshots to v2 topic backgrounds without credentials', () => {
    const migrated = normalizeMeetingContextSnapshot({
      schemaVersion: 1,
      background: ' Legacy BG ',
      correctionGuidance: 'Keep',
      useForAiCorrection: true,
      useForSoniox: false,
      glossary: [{ id: '1', target: 'Dify' }],
      apiKey: 'secret-key',
      webdav: { password: 'secret-password' },
      diagnostics: ['kept', 42],
    })
    expect(migrated.errors).toEqual([])
    expect(migrated.value).toEqual({
      schemaVersion: 2,
      correctionGuidance: 'Keep',
      useForAiCorrection: true,
      useForSoniox: false,
      topicBackgrounds: [{ topicId: '', topicName: 'Legacy background', resolvedFromId: '', background: 'Legacy BG' }],
      glossary: [{ id: '1', target: 'Dify', enabled: true }],
      diagnostics: ['kept'],
    })
    expect(JSON.stringify(migrated.value)).not.toContain('secret')
  })

  it('passes through v2 topic backgrounds while dropping blanks and over-budget items', () => {
    const result = normalizeMeetingContextSnapshot({
      schemaVersion: 2,
      topicBackgrounds: [
        { topicId: 'a', topicName: 'A', resolvedFromId: 'p', background: ' A BG ' },
        { topicId: 'b', topicName: 'B', resolvedFromId: 'b', background: '   ' },
        { topicId: 'c', topicName: 'C', resolvedFromId: 'c', background: 'x'.repeat(MAX_MEETING_BACKGROUND_CODE_POINTS + 1) },
      ],
      glossary: [],
    })
    expect(result.value.topicBackgrounds).toEqual([{ topicId: 'a', topicName: 'A', resolvedFromId: 'p', background: 'A BG' }])
    expect(result.errors).toEqual(['Topic background exceeds 4000 Unicode code points'])
  })

  it('normalizes topic context while keeping disabled entries validated', () => {
    expect(normalizeTopicContext(undefined)).toEqual({ value: {}, errors: [] })
    expect(normalizeTopicContext('nonsense')).toEqual({ value: {}, errors: ['Topic context must be an object'] })
    expect(normalizeTopicContext({
      background: ' bg ',
      glossary: [{ id: 'g1', target: 'Term', enabled: false }, { id: 'g2', source: 'a', target: 'A' }],
    })).toEqual({
      value: {
        background: 'bg',
        glossary: [{ id: 'g1', target: 'Term', enabled: false }, { id: 'g2', source: 'a', target: 'A', enabled: true }],
      },
      errors: [],
    })
    expect(normalizeTopicContext({ glossary: [{ id: 'g3', target: '', enabled: false }] })).toEqual({
      value: {},
      errors: ['Glossary entry 1 target is required'],
    })
    expect(normalizeTopicContext({ background: 'x'.repeat(MAX_MEETING_BACKGROUND_CODE_POINTS + 1) })).toEqual({
      value: {},
      errors: ['Topic background exceeds 4000 Unicode code points'],
    })
  })

  it('sends only glossary targets to Soniox and drops overflowing background blocks whole', () => {
    const termsOnly = resolveMeetingContextSnapshot(
      [topic('t', undefined, { glossary: [{ id: '1', source: 'difine', target: 'Dify', note: 'private note' }] })],
      ['t'],
      settings({ meetingContext: { correctionGuidance: '', useForAiCorrection: true, useForSoniox: true } }),
    )
    expect(getSonioxContext(termsOnly)).toEqual({ terms: ['Dify'] })
    expect(JSON.stringify(getSonioxContext(termsOnly))).not.toContain('difine')
    expect(JSON.stringify(getSonioxContext(termsOnly))).not.toContain('private')

    const off = resolveMeetingContextSnapshot([topic('t', undefined, { background: 'Topic BG' })], ['t'], settings())
    expect(getSonioxContext(off)).toBeUndefined()

    const topics = ['t1', 't2', 't3'].map((id) => topic(id, undefined, { background: 'x'.repeat(MAX_MEETING_BACKGROUND_CODE_POINTS) }))
    const snapshot = resolveMeetingContextSnapshot(topics, ['t1', 't2', 't3'], settings({
      meetingContext: { correctionGuidance: '', useForAiCorrection: true, useForSoniox: true },
    }))
    const context = getSonioxContext(snapshot)
    expect(context?.text).toContain('[t1]')
    expect(context?.text).toContain('[t2]')
    expect(context?.text).not.toContain('[t3]')
    expect(unicodeCodePointLength(context?.text || '')).toBeLessThan(MAX_SONIOX_CONTEXT_CHARACTERS)
    expect(JSON.stringify(context).length).toBeLessThanOrEqual(MAX_SONIOX_CONTEXT_CHARACTERS)
    expect(snapshot.diagnostics).toEqual(['Soniox context budget exceeded; omitted background: t3'])
  })
})
