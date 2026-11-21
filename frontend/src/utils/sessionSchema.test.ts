import { describe, expect, it } from 'vitest'
import { CURRENT_SESSION_SCHEMA_VERSION, normalizeTranscriptSession } from './sessionSchema'

describe('sessionSchema', () => {
  it('round-trips optional manual/rejected evidence without trusting historical placeholder locations', () => {
    const rejected = {
      id: 'rejected', shardId: 's', op: 'replace', sourceStart: 0, sourceEnd: 0, sourceText: '', replacement: 'new',
      sourceTextHash: 'hash', category: 'homophone', reason: 'Original AI reason', state: 'rejected', rejectionReason: 'anchor-not-unique',
    }
    const source = {
      id: 'manual', title: 'Manual', date: '2026-10-07', time: '10:00', createdAt: 1, updatedAt: 1, transcript: 'old text',
      correction: {
        status: 'done', mode: 'quick', published: {
          id: 'publication', formatVersion: 1, revision: 2, baseTranscriptHash: 'hash', outputTextHash: 'out', correctedText: 'new text',
          model: 'manual', completedAt: 1, stats: { applied: 1, reverted: 0, rejected: 2 }, patches: [
            rejected,
            { ...rejected, id: 'new-rejected', origin: 'ai', locationVerified: false, modelIntent: {
              op: 'replace', oldText: 'old', replacement: 'new', before: '', after: ' text', category: 'homophone', reason: 'intent', apiKey: 'drop',
            } },
            { ...rejected, id: 'manual-patch', sourceEnd: 3, sourceText: 'old', state: 'applied', rejectionReason: undefined,
              origin: 'manual', locationVerified: true, recoveredFromPatchId: 'rejected' },
          ],
        },
      },
    }
    const normalized = normalizeTranscriptSession(source as never)
    expect(normalized.correction?.published?.patches[0].locationVerified).toBeUndefined()
    expect(normalized.correction?.published?.patches[1]).toMatchObject({ origin: 'ai', locationVerified: false, modelIntent: { oldText: 'old', after: ' text' } })
    expect(normalized.correction?.published?.patches[1].modelIntent).not.toHaveProperty('apiKey')
    expect(normalized.correction?.published?.patches[2]).toMatchObject({ origin: 'manual', locationVerified: true, recoveredFromPatchId: 'rejected' })
    expect(normalizeTranscriptSession(JSON.parse(JSON.stringify(normalized)))).toEqual(normalized)
    expect(normalized.schemaVersion).toBe(CURRENT_SESSION_SCHEMA_VERSION)
  })
  it('normalizes ask history entries and citations', () => {
    const normalized = normalizeTranscriptSession({
      id: 'session-1',
      title: 'Session',
      date: '2026-03-10',
      time: '12:00',
      createdAt: 1,
      updatedAt: 2,
      transcript: 'Hello world',
      askHistory: [
        {
          id: 'turn-1',
          conversationId: 'conv-1',
          question: 'What happened?',
          answer: 'The team agreed to ship.',
          status: 'success',
          createdAt: 100,
          answeredAt: 200,
          citations: [
            { quote: 'We should ship it this week.', speakerLabel: 'Alice' },
          ],
        },
      ],
    })

    expect(normalized.askHistory).toEqual([
      {
        id: 'turn-1',
        conversationId: 'conv-1',
        question: 'What happened?',
        answer: 'The team agreed to ship.',
        status: 'success',
        createdAt: 100,
        answeredAt: 200,
        citations: [
          { quote: 'We should ship it this week.', speakerLabel: 'Alice' },
        ],
        sourceKind: 'legacy-unknown',
      },
    ])
  })

  it('normalizes mind map payloads', () => {
    const normalized = normalizeTranscriptSession({
      id: 'session-2',
      title: 'Mind Map Session',
      date: '2026-03-10',
      time: '12:10',
      createdAt: 1,
      updatedAt: 2,
      transcript: 'Hello world',
      mindMap: {
        markdown: '# Root\n## Branch',
        title: 'Root',
        status: 'success',
        generatedAt: 111,
        updatedAt: 222,
      },
    })

    expect(normalized.mindMap).toEqual({
      markdown: '# Root\n## Branch',
      title: 'Root',
      status: 'success',
      generatedAt: 111,
      updatedAt: 222,
      sourceKind: 'legacy-unknown',
    })
  })

  it('preserves source audio metadata and supports old sessions without it', () => {
    const normalized = normalizeTranscriptSession({
      id: 'session-3',
      title: 'Audio Session',
      date: '2026-07-05',
      time: '21:40',
      createdAt: 1,
      updatedAt: 2,
      transcript: 'Hello world',
      sourceMeta: {
        captureMode: 'microphone',
        platform: 'win32',
        providerMode: 'realtime',
        sourceKind: 'recording-audio',
        audioPath: 'C:/Users/test/AppData/Roaming/DeLive/media/session/source-audio.wav',
        audioMimeType: 'audio/wav',
        audioFileName: 'source-audio.wav',
        audioSize: 1234,
        captureAudioSource: 'microphone',
      },
    })

    expect(normalized.sourceMeta).toEqual({
      captureMode: 'microphone',
      platform: 'win32',
      providerMode: 'realtime',
      sourceId: undefined,
      sourceLabel: undefined,
      sourceKind: 'recording-audio',
      audioPath: 'C:/Users/test/AppData/Roaming/DeLive/media/session/source-audio.wav',
      audioMimeType: 'audio/wav',
      audioFileName: 'source-audio.wav',
      audioSize: 1234,
      captureAudioSource: 'microphone',
    })

    const oldSession = normalizeTranscriptSession({
      id: 'session-4',
      title: 'Old Session',
      date: '2026-07-05',
      time: '21:41',
      createdAt: 1,
      updatedAt: 2,
      transcript: 'Old transcript',
    })
    expect(oldSession.sourceMeta).toBeUndefined()
  })

  it('preserves extracted video audio metadata without accepting unknown fields', () => {
    const normalized = normalizeTranscriptSession({
      id: 'video-session',
      title: 'Video Session',
      createdAt: 1,
      updatedAt: 2,
      transcript: 'Transcript',
      sourceMeta: {
        captureMode: 'file',
        sourceKind: 'extracted-video-audio',
        audioPath: 'C:/Users/test/AppData/Roaming/DeLive/media/video-session/source-audio.mp3',
        audioMimeType: 'audio/mpeg',
        audioFileName: 'source-audio.mp3',
        audioSize: 2048,
        originalFileName: 'meeting.mkv',
        originalMimeType: 'video/x-matroska',
        originalFileSize: 50_000,
        apiKey: 'must-not-survive',
      } as never,
    })

    expect(normalized.sourceMeta).toEqual(expect.objectContaining({
      sourceKind: 'extracted-video-audio',
      audioFileName: 'source-audio.mp3',
      audioSize: 2048,
      originalFileName: 'meeting.mkv',
      originalMimeType: 'video/x-matroska',
      originalFileSize: 50_000,
    }))
    expect(normalized.sourceMeta).not.toHaveProperty('apiKey')
  })

  it('migrates v3 corrected text to an immutable legacy result idempotently', () => {
    const normalized = normalizeTranscriptSession({
      id: 'legacy-correction',
      schemaVersion: 3,
      title: 'Legacy',
      date: '2026-07-16',
      time: '12:00',
      createdAt: 1,
      updatedAt: 2,
      transcript: 'original',
      correction: {
        status: 'done',
        mode: 'quick',
        correctedText: 'corrected',
        model: 'legacy-model',
      },
    })
    expect(normalized.schemaVersion).toBe(CURRENT_SESSION_SCHEMA_VERSION)
    expect(normalized.correction?.legacy).toEqual(expect.objectContaining({ correctedText: 'corrected', source: 'v3-corrected-text' }))
    expect(normalized.correction?.published).toBeUndefined()
    expect(normalizeTranscriptSession(normalized)).toEqual(normalized)
  })

  it('drops corrupted drafts without activating partial progress', () => {
    const normalized = normalizeTranscriptSession({
      id: 'broken-draft',
      title: 'Broken',
      date: '2026-07-16',
      time: '12:00',
      createdAt: 1,
      updatedAt: 2,
      transcript: 'original',
      correction: {
        status: 'detecting',
        mode: 'review',
        draft: { runId: 'x', status: 'running' },
      } as never,
    })
    expect(normalized.correction?.draft).toBeUndefined()
    expect(normalized.correction?.status).toBe('error')
  })

  it('drops an otherwise valid draft when any persisted patch is corrupted', () => {
    const normalized = normalizeTranscriptSession({
      id: 'partially-corrupted-draft', title: 'Broken patch', date: '2026-07-16', time: '12:00',
      createdAt: 1, updatedAt: 2, transcript: 'original',
      correction: {
        status: 'detecting', mode: 'review',
        draft: {
          runId: 'run', revision: 1, trigger: 'manual-review', mode: 'review', status: 'running',
          baseTranscriptHash: 'hash', requestedAt: 1, updatedAt: 2,
          config: {
            model: 'm', baseUrl: 'http://localhost/v1', promptLanguage: 'zh', promptVersion: 'patch-v1', schemaVersion: '1',
            structuredOutput: 'prompt-json', temperature: 0.1, glossary: [], background: '', correctionGuidance: '', chunkSize: 4000, contextSize: 500,
            concurrency: 1, safetyLimits: { maxPatchTextLength: 1000, maxPatchesPerShard: 100, maxCumulativeEditRatio: 0.2, maxNetLengthChangeRatio: 0.1 },
            credentialRef: 'ai-post-process',
          },
          shards: [],
          proposedPatches: [
            { id: 'invalid-patch', op: 'replace' } as never,
          ],
          rejectedPatches: [],
        },
      },
    })
    expect(normalized.correction?.draft).toBeUndefined()
    expect(normalized.correction?.status).toBe('error')
  })

  it('drops semantically invalid active patches even when their shape is complete', () => {
    const invalidPatch = {
      id: 'semantic-invalid', shardId: 'shard-1', op: 'insert', sourceStart: 0, sourceEnd: 3,
      sourceText: 'bad', replacement: 'new', sourceTextHash: 'hash', category: 'asr-omission',
      reason: 'invalid insert', state: 'proposed',
    }
    const normalized = normalizeTranscriptSession({
      id: 'semantic-invalid-draft', title: 'Broken semantic patch', date: '2026-07-16', time: '12:00',
      createdAt: 1, updatedAt: 2, transcript: 'bad source',
      correction: {
        status: 'detecting', mode: 'review',
        draft: {
          runId: 'run', revision: 1, trigger: 'manual-review', mode: 'review', status: 'ready-for-review',
          baseTranscriptHash: 'hash', requestedAt: 1, updatedAt: 2,
          config: {
            model: 'm', baseUrl: 'http://localhost/v1', promptLanguage: 'zh', promptVersion: 'patch-v1', schemaVersion: '1',
            structuredOutput: 'prompt-json', temperature: 0.1, glossary: [], chunkSize: 4000, contextSize: 500,
            concurrency: 1, safetyLimits: { maxPatchTextLength: 1000, maxPatchesPerShard: 100, maxCumulativeEditRatio: 0.2, maxNetLengthChangeRatio: 0.1 },
            credentialRef: 'ai-post-process',
          },
          shards: [{ id: 'shard-1', index: 0, coreStart: 0, coreEnd: 10, contextStart: 0, contextEnd: 10, status: 'completed', attempt: 1, draftRevision: 1, patches: [invalidPatch] }],
          proposedPatches: [invalidPatch], rejectedPatches: [],
        },
      },
    } as never)
    expect(normalized.correction?.draft).toBeUndefined()
    expect(normalized.correction?.status).toBe('error')
  })

  it('preserves legacy correction drafts as unverified and round-trips new transport progress fields', () => {
    const normalized = normalizeTranscriptSession({
      id: 'legacy-valid-draft', title: 'Legacy draft', date: '2026-08-27', time: '10:00',
      createdAt: 1, updatedAt: 2, transcript: 'content',
      correction: {
        status: 'detecting', mode: 'review',
        draft: {
          runId: 'run', revision: 1, trigger: 'manual-review', mode: 'review', status: 'queued',
          baseTranscriptHash: 'hash', requestedAt: 1, updatedAt: 2,
          config: {
            model: 'm', baseUrl: 'http://localhost/v1', promptLanguage: 'zh', promptVersion: 'patch-v1', schemaVersion: '1',
            structuredOutput: 'prompt-json', temperature: 0.1, glossary: [], background: '', correctionGuidance: '', chunkSize: 4000, contextSize: 500,
            concurrency: 1, safetyLimits: { maxPatchTextLength: 1000, maxPatchesPerShard: 100, maxCumulativeEditRatio: 0.2, maxNetLengthChangeRatio: 0.1 },
            credentialRef: 'ai-post-process',
          },
          shards: [{
            id: 'shard-1', index: 0, coreStart: 0, coreEnd: 7, contextStart: 0, contextEnd: 7,
            status: 'retrying', attempt: 2, draftRevision: 1, stage: 'retry-countdown', nextRetryAt: 100,
            timeoutKind: 'idle', timeoutMs: 60_000,
          }],
          proposedPatches: [], rejectedPatches: [],
        },
      },
    })
    expect(normalized.correction?.draft?.config.configIdentity).toBeUndefined()
    expect(normalized.correction?.draft?.config.transport).toBeUndefined()
    expect(normalized.correction?.draft?.config.provider).toBe('openai-compatible')
    expect(normalized.correction?.draft?.config.thinkingMode).toBe('default')
    expect(normalized.correction?.draft?.shards[0]).toMatchObject({
      stage: 'retry-countdown', nextRetryAt: 100, timeoutKind: 'idle', timeoutMs: 60_000,
    })
    expect(normalizeTranscriptSession(normalized)).toEqual(normalized)
  })

  it('round-trips valid automatic workflow state without creating it for old sessions', () => {
    const normalized = normalizeTranscriptSession({
      id: 'workflow-session', title: 'Workflow', date: '2026-07-18', time: '10:00',
      schemaVersion: 4, createdAt: 1, updatedAt: 2, transcript: 'content',
      autoPostProcessWorkflow: {
        version: 1,
        status: 'waiting-review',
        step: 'correction',
        correctionMode: 'review',
        titleAtStart: 'Workflow',
        startedAt: 10,
        updatedAt: 20,
      },
    })
    expect(normalized.schemaVersion).toBe(CURRENT_SESSION_SCHEMA_VERSION)
    expect(normalized.autoPostProcessWorkflow).toEqual({
      version: 1,
      status: 'waiting-review',
      step: 'correction',
      correctionMode: 'review',
      titleAtStart: 'Workflow',
      startedAt: 10,
      updatedAt: 20,
      completedAt: undefined,
      exportPath: undefined,
      exportedAt: undefined,
      error: undefined,
    })
    expect(normalizeTranscriptSession({
      id: 'old-session', title: 'Old', date: '2026-07-18', time: '10:00',
      schemaVersion: 4, createdAt: 1, updatedAt: 2, transcript: 'content',
    }).autoPostProcessWorkflow).toBeUndefined()
  })

  it('round-trips completed export workflow metadata', () => {
    const normalized = normalizeTranscriptSession({
      id: 'export-workflow', title: 'Export', date: '2026-07-28', time: '16:00',
      schemaVersion: 6, createdAt: 1, updatedAt: 2, transcript: 'content',
      autoPostProcessWorkflow: {
        version: 1, status: 'completed', step: 'export', correctionMode: 'quick',
        titleAtStart: 'Export', startedAt: 10, updatedAt: 20, completedAt: 30,
        exportPath: 'D:\\Exports\\export.md', exportedAt: 29,
      },
    })
    expect(normalized.schemaVersion).toBe(CURRENT_SESSION_SCHEMA_VERSION)
    expect(normalized.autoPostProcessWorkflow).toEqual(expect.objectContaining({
      status: 'completed', step: 'export', exportPath: 'D:\\Exports\\export.md', exportedAt: 29,
    }))
  })

  it('drops malformed automatic workflow state', () => {
    const normalized = normalizeTranscriptSession({
      id: 'bad-workflow', title: 'Bad', date: '2026-07-18', time: '10:00',
      createdAt: 1, updatedAt: 2, transcript: 'content',
      autoPostProcessWorkflow: { version: 1, status: 'running' } as never,
    })
    expect(normalized.autoPostProcessWorkflow).toBeUndefined()

    const invalidCombination = normalizeTranscriptSession({
      id: 'bad-combination', title: 'Bad', date: '2026-07-18', time: '10:00',
      createdAt: 1, updatedAt: 2, transcript: 'content',
      autoPostProcessWorkflow: {
        version: 1,
        status: 'completed',
        step: 'correction',
        correctionMode: 'quick',
        titleAtStart: 'Bad',
        startedAt: 1,
        updatedAt: 2,
      },
    })
    expect(invalidCombination.autoPostProcessWorkflow).toBeUndefined()
  })

  it('round-trips credential-free v2 meeting and Soniox recognition snapshots', () => {
    const normalized = normalizeTranscriptSession({
      id: 'context-session', title: 'Context', date: '2026-07-19', time: '10:00',
      createdAt: 1, updatedAt: 2, transcript: 'content',
      meetingContext: {
        schemaVersion: 2,
        topicBackgrounds: [
          { topicId: 'child', topicName: 'Child topic', resolvedFromId: 'parent', background: 'Parent meeting background' },
        ],
        correctionGuidance: 'Keep DeLive case',
        useForAiCorrection: true,
        useForSoniox: true,
        glossary: [{ id: 'term', target: 'TypeScript' }],
      },
      recognitionConfig: {
        schemaVersion: 1,
        providerId: 'soniox',
        model: 'stt-rt-v5',
        apiKey: 'must-be-dropped',
        soniox: {
          model: 'stt-rt-v5',
          languageHints: ['zh', 'en'],
          languageHintsStrict: true,
          enableSpeakerDiarization: true,
          enableEndpointDetection: true,
          endpointSensitivity: 0,
          maxEndpointDelayMs: 1500,
          endpointLatencyAdjustmentLevel: 2,
          context: { text: '[Child topic]\nParent meeting background', terms: ['TypeScript'] },
          api_key: 'must-also-be-dropped',
        },
      } as never,
    })
    expect(normalized.meetingContext?.schemaVersion).toBe(2)
    expect(normalized.meetingContext?.topicBackgrounds).toEqual([
      { topicId: 'child', topicName: 'Child topic', resolvedFromId: 'parent', background: 'Parent meeting background' },
    ])
    expect(normalized.meetingContext).not.toHaveProperty('background')
    expect(normalized.meetingContext?.glossary).toEqual([
      { id: 'term', target: 'TypeScript', enabled: true },
    ])
    expect(normalized.recognitionConfig?.soniox).toEqual(expect.objectContaining({
      endpointSensitivity: 0,
      maxEndpointDelayMs: 1500,
      endpointLatencyAdjustmentLevel: 2,
      context: { text: '[Child topic]\nParent meeting background', terms: ['TypeScript'] },
    }))
    expect(JSON.stringify(normalized.recognitionConfig)).not.toContain('must-be-dropped')
    expect(normalizeTranscriptSession(JSON.parse(JSON.stringify(normalized)))).toEqual(normalized)
  })

  it('migrates legacy v1 meeting snapshots into a single labeled topic background', () => {
    const normalized = normalizeTranscriptSession({
      id: 'legacy-context-session', title: 'Legacy context', date: '2026-07-19', time: '10:00',
      createdAt: 1, updatedAt: 2, transcript: 'content',
      meetingContext: {
        schemaVersion: 1,
        background: 'Legacy global background',
        correctionGuidance: 'Legacy guidance',
        useForAiCorrection: true,
        useForSoniox: true,
        glossary: [{ id: 'legacy', source: 'difine', target: 'Dify' }],
      } as never,
    })
    expect(normalized.meetingContext?.schemaVersion).toBe(2)
    expect(normalized.meetingContext?.topicBackgrounds).toEqual([
      { topicId: '', topicName: 'Legacy background', resolvedFromId: '', background: 'Legacy global background' },
    ])
    expect(normalized.meetingContext).not.toHaveProperty('background')
    expect(normalized.meetingContext?.correctionGuidance).toBe('Legacy guidance')
    expect(normalized.meetingContext?.useForSoniox).toBe(true)
    expect(normalized.meetingContext?.glossary).toEqual([
      { id: 'legacy', source: 'difine', target: 'Dify', enabled: true },
    ])
  })

  it('drops invalid topic background entries and records no stray legacy background', () => {
    const normalized = normalizeTranscriptSession({
      id: 'invalid-context-session', title: 'Invalid context', date: '2026-07-19', time: '10:00',
      createdAt: 1, updatedAt: 2, transcript: 'content',
      meetingContext: {
        schemaVersion: 2,
        topicBackgrounds: [
          { topicId: 'ok', topicName: 'Ok', resolvedFromId: 'ok', background: '  Valid background  ' },
          { topicId: 'empty', topicName: 'Empty', resolvedFromId: 'empty', background: '   ' },
          { topicId: 'wrong', topicName: 'Wrong', resolvedFromId: 'wrong', background: 42 },
          'not-an-object',
        ],
        correctionGuidance: '',
        useForAiCorrection: false,
        useForSoniox: false,
        glossary: [],
      } as never,
    })
    expect(normalized.meetingContext?.topicBackgrounds).toEqual([
      { topicId: 'ok', topicName: 'Ok', resolvedFromId: 'ok', background: 'Valid background' },
    ])
    expect(normalized.meetingContext).not.toHaveProperty('background')
  })

  it('round-trips correction snapshots with topic backgrounds and keeps legacy background for compatibility', () => {
    const draftBase = {
      runId: 'run', revision: 1, trigger: 'manual-review', mode: 'review', status: 'queued',
      baseTranscriptHash: 'hash', requestedAt: 1, updatedAt: 2, shards: [],
      proposedPatches: [], rejectedPatches: [],
    }
    const configBase = {
      model: 'm', baseUrl: 'http://localhost/v1', promptLanguage: 'zh', promptVersion: 'patch-v3-topic-context',
      schemaVersion: '2', structuredOutput: 'prompt-json', temperature: 0.1, glossary: [],
      background: '', correctionGuidance: 'Keep case', chunkSize: 4000, contextSize: 500,
      concurrency: 1, safetyLimits: { maxPatchTextLength: 1000, maxPatchesPerShard: 100, maxCumulativeEditRatio: 0.2, maxNetLengthChangeRatio: 0.1 },
      credentialRef: 'ai-post-process',
    }
    const withTopics = normalizeTranscriptSession({
      id: 'correction-topic-snapshot', title: 'Topic snapshot', date: '2026-07-19', time: '10:00',
      createdAt: 1, updatedAt: 2, transcript: 'content',
      correction: {
        status: 'detecting', mode: 'review',
        draft: {
          ...draftBase,
          config: {
            ...configBase,
            topicBackgrounds: [
              { topicId: 'topic-1', topicName: 'Topic 1', resolvedFromId: 'topic-1', background: 'Topic one background' },
            ],
          },
        },
      },
    } as never)
    expect(withTopics.correction?.draft?.config.topicBackgrounds).toEqual([
      { topicId: 'topic-1', topicName: 'Topic 1', resolvedFromId: 'topic-1', background: 'Topic one background' },
    ])

    const legacy = normalizeTranscriptSession({
      id: 'correction-legacy-snapshot', title: 'Legacy snapshot', date: '2026-07-19', time: '10:00',
      createdAt: 1, updatedAt: 2, transcript: 'content',
      correction: {
        status: 'detecting', mode: 'review',
        draft: {
          ...draftBase,
          config: { ...configBase, promptVersion: 'patch-v2-context', background: 'Old plain background' },
        },
      },
    } as never)
    expect(legacy.correction?.draft?.config.background).toBe('Old plain background')
    expect(legacy.correction?.draft?.config).not.toHaveProperty('topicBackgrounds')
  })
})
