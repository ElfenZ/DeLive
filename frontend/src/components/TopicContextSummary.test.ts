import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppSettings, Topic } from '../types'
import { getDefaultSettings } from '../utils/storageShared'
import { TopicContextSummary } from './TopicContextSummary'

const state = vi.hoisted(() => ({
  settings: {} as AppSettings,
  topics: [] as Topic[],
  activeProjectIds: ['child'],
  defaultSaveProjectId: 'child',
}))

vi.mock('../stores/settingsStore', () => ({
  useSettingsStore: <T,>(selector: (value: { settings: AppSettings }) => T) => selector(state),
}))
vi.mock('../stores/topicStore', () => ({ useTopicStore: () => state }))
vi.mock('../stores/uiStore', () => ({
  useUIStore: () => ({ t: { settings: {
    topicContextSummaryTitle: 'Context', topicContextNoBackground: 'No background',
    topicContextTerms: '{count} terms', topicContextSummaryDesc: 'Resolved from selected topics',
    topicContextInherited: 'Inherited from {name}', topicContextWarning: 'Context warning',
    contextUseForAi: 'AI destination', contextUseForSoniox: 'Soniox destination',
  } } }),
}))

describe('topic context preview', () => {
  beforeEach(() => {
    state.settings = getDefaultSettings()
    state.settings.meetingContext = { useForAiCorrection: true, useForSoniox: true, correctionGuidance: '', background: 'Legacy global facts' }
    state.settings.aiPostProcess!.glossary = [{ id: 'global', target: 'DIFY' }]
    state.activeProjectIds = ['child']
    state.topics = [
      { id: 'parent', name: 'Parent', emoji: '', createdAt: 1, updatedAt: 1, context: {
        background: 'Inherited domain facts', glossary: [
          { id: 'active', target: 'Special product' }, { id: 'off', target: 'Disabled product', enabled: false },
        ],
      } },
      { id: 'child', parentId: 'parent', name: 'Child', emoji: '', createdAt: 1, updatedAt: 1 },
    ]
  })

  it('shows effective background, inheritance, enabled term count and independent destinations read-only', () => {
    const html = renderToStaticMarkup(createElement(TopicContextSummary))
    expect(html).toContain('Child')
    expect(html).toContain('Inherited from Parent')
    expect(html).toContain('Inherited domain facts')
    expect(html).toContain('2 terms')
    expect(html).toContain('Soniox destination')
    expect(html).not.toContain('Legacy global facts')
    expect(html).not.toMatch(/<(textarea|input|button)\b/)
  })

  it('does not advertise ASR context to other providers or reuse legacy global facts without topics', () => {
    state.activeProjectIds = []
    const html = renderToStaticMarkup(createElement(TopicContextSummary, { providerId: 'whisper' }))
    expect(html).toContain('No background')
    expect(html).toContain('1 terms')
    expect(html).not.toContain('Soniox destination')
    expect(html).not.toContain('Legacy global facts')
  })

  it('shows a conflict warning in the summary even before details are expanded', () => {
    state.settings.aiPostProcess!.glossary = [{ id: 'global', source: 'word', target: 'Global' }]
    state.topics[0].context!.glossary = [{ id: 'topic', source: 'word', target: 'Topic' }]
    const html = renderToStaticMarkup(createElement(TopicContextSummary))
    expect(html.slice(0, html.indexOf('</summary>'))).toContain('Context warning')
    expect(html).toContain('Conflicting glossary mapping omitted')
    expect(html).toContain('role="status"')
  })
})
