import { describe, expect, it } from 'vitest'
import type { TranscriptTokenData } from '../types'
import type { ElevenLabsWord } from '../utils/elevenlabsFileApi'
import { buildFileSegmentsFromTokens, elevenlabsWordsToSegments } from './useFileTranscription'

const token = (text: string, startMs: number, endMs: number, speaker: string | undefined = '1'): TranscriptTokenData => (
  { text, isFinal: true, startMs, endMs, speaker, language: 'zh' }
)

const word = (text: string, start: number, end: number, speaker: string | null = 'speaker_0'): ElevenLabsWord => (
  { text, start, end, type: 'word', speaker_id: speaker, logprob: 0 }
)

describe('file transcription segments', () => {
  it('splits one Soniox speaker at a sentence end after a long pause', () => {
    const segments = buildFileSegmentsFromTokens([
      token('第一句。', 0, 1000),
      token('第二句', 4000, 5000),
    ])
    expect(segments.map((segment) => segment.text)).toEqual(['第一句。', '第二句'])
    expect(segments.map((segment) => segment.speakerId)).toEqual(['1', '1'])
    expect(segments[1].startMs).toBe(4000)
  })

  it('keeps a Soniox run together without a sentence end or with a short pause', () => {
    expect(buildFileSegmentsFromTokens([token('没说完，', 0, 1000), token('接着', 9000, 10000)])).toHaveLength(1)
    expect(buildFileSegmentsFromTokens([token('一句。', 0, 1000), token('又一句', 1500, 2500)])).toHaveLength(1)
  })

  it('still switches segment on a Soniox speaker change and keeps text contiguous', () => {
    const tokens = [
      token('甲。', 0, 500),
      token('乙。', 4000, 4500),
      token('丙', 4500, 5000, '2'),
    ]
    const segments = buildFileSegmentsFromTokens(tokens)
    expect(segments.map((segment) => segment.speakerId)).toEqual(['1', '1', '2'])
    expect(segments.map((segment) => segment.text).join('')).toBe('甲。乙。丙')
  })

  it('splits ElevenLabs words at a sentence end after a long pause', () => {
    const segments = elevenlabsWordsToSegments([
      word('你好。', 0, 1),
      word('再见', 5, 6),
    ])
    expect(segments.map((segment) => segment.text)).toEqual(['你好。', '再见'])
    expect(segments.map((segment) => segment.speakerId)).toEqual(['speaker_0', 'speaker_0'])
    expect(segments[1].startMs).toBe(5000)
  })

  it('keeps ElevenLabs speaker changes and short pauses behaving as before', () => {
    expect(elevenlabsWordsToSegments([word('一句。', 0, 1), word('又一句', 1.5, 2.5)])).toHaveLength(1)
    expect(elevenlabsWordsToSegments([word('甲', 0, 1), word('乙', 1, 2, 'speaker_1')]).map((s) => s.speakerId))
      .toEqual(['speaker_0', 'speaker_1'])
  })
})
