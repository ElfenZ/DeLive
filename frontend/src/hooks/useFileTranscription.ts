import { useCallback, useEffect, useRef } from 'react'
import { useFileTranscriptionStore } from '../stores/fileTranscriptionStore'
import { useSettingsStore } from '../stores/settingsStore'
import { useSessionStore } from '../stores/sessionStore'
import { useTopicStore } from '../stores/topicStore'
import { managedAudioReference, reconcileJobAudio } from '../utils/managedMediaSchema'
import { reconcileManagedMedia } from '../utils/managedMediaReconciliation'
import { syncSessionFiles } from '../utils/sessionFileSync'
import { sessionRepository } from '../utils/sessionRepository'
import { getDeletedSessionSnapshots } from '../utils/deletedSessionStorage'
import { createDraftSession } from '../utils/sessionLifecycle'
import { useUIStore } from '../stores/uiStore'
import {
  formatFileSize,
  getMediaInputKind,
  type FileTranscriptionConfig,
  type FileTranscriptionJob,
} from '../types/fileTranscription'
import type { TranscriptTokenData, TranscriptSegment, TranscriptSpeaker } from '../types'
import { generateId } from '../utils/storageUtils'
import {
  uploadFile as sonioxUploadFile,
  createTranscription as sonioxCreateTranscription,
  waitForCompletion as sonioxWaitForCompletion,
  deleteTranscription as sonioxDeleteTranscription,
  deleteFile as sonioxDeleteFile,
  type SonioxTranscriptToken,
} from '../utils/sonioxAsyncApi'
import {
  transcribeFile as mistralTranscribeFile,
  type MistralTranscriptionSegment,
} from '../utils/mistralFileApi'
import {
  transcribeFile as groqTranscribeFile,
  type GroqTranscriptionWord,
  type GroqTranscriptionSegment as GroqSegment,
} from '../utils/groqFileApi'
import {
  transcribeFile as siliconflowTranscribeFile,
} from '../utils/siliconflowFileApi'
import {
  transcribeFile as cloudflareTranscribeFile,
} from '../utils/cloudflareFileApi'
import {
  uploadFile as gladiaUploadFile,
  createTranscription as gladiaCreateTranscription,
  waitForCompletion as gladiaWaitForCompletion,
  type GladiaUtterance,
} from '../utils/gladiaFileApi'
import {
  transcribeFile as elevenlabsTranscribeFile,
  type ElevenLabsWord,
} from '../utils/elevenlabsFileApi'
import {
  transcribeFile as deepgramTranscribeFile,
  type DeepgramFileWord,
  type DeepgramFileUtterance,
} from '../utils/deepgramFileApi'
import {
  uploadFile as assemblyaiUploadFile,
  createTranscription as assemblyaiCreateTranscription,
  waitForCompletion as assemblyaiWaitForCompletion,
  type AssemblyAIWord,
  type AssemblyAIUtterance,
} from '../utils/assemblyaiFileApi'
import {
  transcribeFile as volcTranscribeFile,
  type VolcWord,
  type VolcUtterance,
} from '../utils/volcFileApi'
import { parseSonioxConfig } from '../utils/sonioxConfig'
import { shouldSplitSameSpeakerRun } from '../utils/transcriptState'

/* ─── Soniox result conversion ──────────────────────────────── */

function sonioxTokenToStoredToken(t: SonioxTranscriptToken): TranscriptTokenData {
  return {
    text: t.text,
    isFinal: true,
    startMs: t.start_ms,
    endMs: t.end_ms,
    confidence: t.confidence,
    speaker: t.speaker,
    language: t.language,
  }
}

export function buildFileSegmentsFromTokens(tokens: TranscriptTokenData[]): TranscriptSegment[] {
  if (tokens.length === 0) return []
  const segments: TranscriptSegment[] = []
  let currentSegment: TranscriptSegment = {
    text: '',
    startMs: tokens[0].startMs,
    speakerId: tokens[0].speaker,
    language: tokens[0].language,
    isFinal: true,
  }

  for (const token of tokens) {
    const speakerChanged = token.speaker && token.speaker !== currentSegment.speakerId
    const runTooLong = !speakerChanged
      && shouldSplitSameSpeakerRun(currentSegment.text, currentSegment.endMs, token.startMs)
    if ((speakerChanged || runTooLong) && currentSegment.text.trim()) {
      segments.push({ ...currentSegment, text: currentSegment.text.trim() })
      currentSegment = {
        text: '',
        startMs: token.startMs,
        speakerId: speakerChanged ? token.speaker : currentSegment.speakerId,
        language: token.language,
        isFinal: true,
      }
    }
    currentSegment.text += token.text
    currentSegment.endMs = token.endMs
  }

  if (currentSegment.text.trim()) {
    segments.push({ ...currentSegment, text: currentSegment.text.trim() })
  }
  return segments
}

function extractSpeakers(tokens: TranscriptTokenData[]): TranscriptSpeaker[] {
  const ids = new Set<string>()
  for (const t of tokens) {
    if (t.speaker) ids.add(t.speaker)
  }
  return Array.from(ids).map((id) => ({ id, label: id }))
}

/* ─── Mistral result conversion ─────────────────────────────── */

function mistralSegmentToStoredSegment(seg: MistralTranscriptionSegment): TranscriptSegment {
  return {
    text: seg.text.trim(),
    startMs: Math.round(seg.start * 1000),
    endMs: Math.round(seg.end * 1000),
    speakerId: seg.speaker_id,
    isFinal: true,
  }
}

function mistralSegmentsToTokens(segments: MistralTranscriptionSegment[]): TranscriptTokenData[] {
  return segments.map((seg) => ({
    text: seg.text,
    isFinal: true,
    startMs: Math.round(seg.start * 1000),
    endMs: Math.round(seg.end * 1000),
    speaker: seg.speaker_id,
  }))
}

function extractSpeakersFromMistral(segments: MistralTranscriptionSegment[]): TranscriptSpeaker[] {
  const ids = new Set<string>()
  for (const seg of segments) {
    if (seg.speaker_id) ids.add(seg.speaker_id)
  }
  return Array.from(ids).map((id) => ({ id, label: id }))
}

/* ─── Groq result conversion ───────────────────────────────── */

function groqWordsToTokens(words: GroqTranscriptionWord[]): TranscriptTokenData[] {
  return words.map((w) => ({
    text: w.word,
    isFinal: true,
    startMs: Math.round(w.start * 1000),
    endMs: Math.round(w.end * 1000),
  }))
}

function groqSegmentsToStoredSegments(segments: GroqSegment[]): TranscriptSegment[] {
  return segments.map((seg) => ({
    text: seg.text.trim(),
    startMs: Math.round(seg.start * 1000),
    endMs: Math.round(seg.end * 1000),
    isFinal: true,
  }))
}

/* ─── Provider execution pipelines ──────────────────────────── */

interface TranscriptionResult {
  transcript: string
  tokens: TranscriptTokenData[]
  segments: TranscriptSegment[]
  speakers: TranscriptSpeaker[]
  durationMs: number
}

async function executeSoniox(
  file: File,
  config: FileTranscriptionConfig,
  apiKey: string,
  jobId: string,
  updateJob: (id: string, u: Record<string, unknown>) => void,
  signal: AbortSignal,
): Promise<TranscriptionResult> {
  let sonioxFileId: string | undefined
  let sonioxTranscriptionId: string | undefined
  try {
    updateJob(jobId, { status: 'uploading', progress: 10 })
    const fileInfo = await sonioxUploadFile(apiKey, file)
    sonioxFileId = fileInfo.id
    updateJob(jobId, { sonioxFileId, status: 'uploading', progress: 30 })

    updateJob(jobId, { status: 'transcribing', progress: 40 })
    const effectiveConfig = parseSonioxConfig({
      asyncModel: config.model,
      languageHints: config.languageHints,
      languageHintsStrict: config.languageHintsStrict,
      enableSpeakerDiarization: config.enableSpeakerDiarization,
      translationEnabled: config.translationEnabled,
      translationTargetLanguage: config.translationTargetLanguage,
    }, { meetingContext: config.meetingContext }).value
    const transcription = await sonioxCreateTranscription(apiKey, {
      fileId: fileInfo.id,
      config: effectiveConfig,
    })
    sonioxTranscriptionId = transcription.id
    updateJob(jobId, { sonioxTranscriptionId, progress: 50 })

    const result = await sonioxWaitForCompletion(
      apiKey,
      transcription.id,
      (status, audioDurationMs) => {
        const progressMap: Record<string, number> = { queued: 50, processing: 70, completed: 100 }
        updateJob(jobId, { progress: progressMap[status] ?? 60, audioDurationMs })
      },
      signal,
    )

    const storedTokens = result.tokens.map(sonioxTokenToStoredToken)
    const transcript = storedTokens.map((t) => t.text).join('')
    const segments = buildFileSegmentsFromTokens(storedTokens)
    const speakers = extractSpeakers(storedTokens)
    const durationMs = storedTokens.length > 0 ? (storedTokens[storedTokens.length - 1].endMs ?? 0) : 0
    return { transcript, tokens: storedTokens, segments, speakers, durationMs }
  } finally {
    try {
      if (sonioxTranscriptionId) await sonioxDeleteTranscription(apiKey, sonioxTranscriptionId)
      if (sonioxFileId) await sonioxDeleteFile(apiKey, sonioxFileId)
    } catch (cleanupErr) {
      console.warn('[FileTranscription] Soniox cleanup failed:', cleanupErr)
    }
  }
}

async function executeMistral(
  file: File,
  config: FileTranscriptionConfig,
  apiKey: string,
  jobId: string,
  updateJob: (id: string, u: Record<string, unknown>) => void,
  signal: AbortSignal,
): Promise<TranscriptionResult> {
  updateJob(jobId, { status: 'uploading', progress: 20 })

  updateJob(jobId, { status: 'transcribing', progress: 40 })
  const response = await mistralTranscribeFile(
    apiKey,
    file,
    {
      model: config.model || 'voxtral-mini-latest',
      language: config.languageHints?.[0],
      diarize: config.enableSpeakerDiarization,
      timestampGranularities: ['segment'],
    },
    signal,
  )

  updateJob(jobId, { progress: 90 })

  const hasSegments = response.segments && response.segments.length > 0

  let tokens: TranscriptTokenData[]
  let segments: TranscriptSegment[]
  let speakers: TranscriptSpeaker[]

  if (hasSegments) {
    tokens = mistralSegmentsToTokens(response.segments)
    segments = response.segments.map(mistralSegmentToStoredSegment)
    speakers = extractSpeakersFromMistral(response.segments)
  } else {
    tokens = [{
      text: response.text,
      isFinal: true,
      startMs: 0,
      endMs: (response.usage?.prompt_audio_seconds ?? 0) * 1000,
    }]
    segments = [{
      text: response.text.trim(),
      startMs: 0,
      endMs: (response.usage?.prompt_audio_seconds ?? 0) * 1000,
      isFinal: true,
    }]
    speakers = []
  }

  const durationMs = (response.usage?.prompt_audio_seconds ?? 0) * 1000

  return {
    transcript: response.text,
    tokens,
    segments,
    speakers,
    durationMs,
  }
}

async function executeGroq(
  file: File,
  config: FileTranscriptionConfig,
  apiKey: string,
  jobId: string,
  updateJob: (id: string, u: Record<string, unknown>) => void,
  signal: AbortSignal,
): Promise<TranscriptionResult> {
  updateJob(jobId, { status: 'uploading', progress: 20 })

  updateJob(jobId, { status: 'transcribing', progress: 40 })
  const response = await groqTranscribeFile(
    apiKey,
    file,
    {
      model: config.model || 'whisper-large-v3-turbo',
      language: config.languageHints?.[0],
      timestampGranularities: ['word', 'segment'],
    },
    signal,
  )

  updateJob(jobId, { progress: 90 })

  let tokens: TranscriptTokenData[]
  let segments: TranscriptSegment[]

  if (response.words && response.words.length > 0) {
    tokens = groqWordsToTokens(response.words)
  } else if (response.segments && response.segments.length > 0) {
    tokens = response.segments.map((seg) => ({
      text: seg.text,
      isFinal: true,
      startMs: Math.round(seg.start * 1000),
      endMs: Math.round(seg.end * 1000),
    }))
  } else {
    tokens = [{
      text: response.text,
      isFinal: true,
      startMs: 0,
      endMs: (response.duration ?? 0) * 1000,
    }]
  }

  if (response.segments && response.segments.length > 0) {
    segments = groqSegmentsToStoredSegments(response.segments)
  } else {
    segments = [{
      text: response.text.trim(),
      startMs: 0,
      endMs: (response.duration ?? 0) * 1000,
      isFinal: true,
    }]
  }

  const durationMs = (response.duration ?? 0) * 1000

  return {
    transcript: response.text,
    tokens,
    segments,
    speakers: [],
    durationMs,
  }
}

/* ─── ElevenLabs result conversion ─────────────────────────── */

function elevenlabsWordsToTokens(words: ElevenLabsWord[]): TranscriptTokenData[] {
  return words
    .filter((w) => w.type === 'word')
    .map((w) => ({
      text: w.text,
      isFinal: true,
      startMs: w.start != null ? Math.round(w.start * 1000) : 0,
      endMs: w.end != null ? Math.round(w.end * 1000) : 0,
      speaker: w.speaker_id ?? undefined,
    }))
}

export function elevenlabsWordsToSegments(words: ElevenLabsWord[]): TranscriptSegment[] {
  const segments: TranscriptSegment[] = []
  let current: TranscriptSegment | null = null

  for (const w of words) {
    if (w.type !== 'word') continue

    const speakerId = w.speaker_id ?? undefined
    const speakerChanged = current && speakerId !== current.speakerId
    const startMs = w.start != null ? Math.round(w.start * 1000) : undefined
    const runTooLong = Boolean(current) && !speakerChanged
      && shouldSplitSameSpeakerRun(current!.text, current!.endMs, startMs)

    if (!current || speakerChanged || runTooLong) {
      if (current && current.text.trim()) {
        segments.push({ ...current, text: current.text.trim() })
      }
      current = {
        text: '',
        startMs: w.start != null ? Math.round(w.start * 1000) : 0,
        speakerId,
        isFinal: true,
      }
    }

    current.text += w.text
    current.endMs = w.end != null ? Math.round(w.end * 1000) : undefined
  }

  if (current && current.text.trim()) {
    segments.push({ ...current, text: current.text.trim() })
  }

  return segments
}

function elevenlabsExtractSpeakers(words: ElevenLabsWord[]): TranscriptSpeaker[] {
  const ids = new Set<string>()
  for (const w of words) {
    if (w.speaker_id) ids.add(w.speaker_id)
  }
  return Array.from(ids).map((id) => ({ id, label: id }))
}

async function executeElevenLabs(
  file: File,
  config: FileTranscriptionConfig,
  apiKey: string,
  jobId: string,
  updateJob: (id: string, u: Record<string, unknown>) => void,
  signal: AbortSignal,
): Promise<TranscriptionResult> {
  updateJob(jobId, { status: 'uploading', progress: 20 })

  updateJob(jobId, { status: 'transcribing', progress: 40 })
  const response = await elevenlabsTranscribeFile(
    apiKey,
    file,
    {
      modelId: 'scribe_v2',
      languageCode: config.languageHints?.[0],
      diarize: config.enableSpeakerDiarization,
      timestampsGranularity: 'word',
    },
    signal,
  )

  updateJob(jobId, { progress: 90 })

  const tokens = elevenlabsWordsToTokens(response.words)
  const segments = elevenlabsWordsToSegments(response.words)
  const speakers = elevenlabsExtractSpeakers(response.words)
  const durationMs = (response.audio_duration_secs ?? 0) * 1000

  return {
    transcript: response.text,
    tokens,
    segments,
    speakers,
    durationMs,
  }
}

async function executeSiliconFlow(
  file: File,
  config: FileTranscriptionConfig,
  apiKey: string,
  jobId: string,
  updateJob: (id: string, u: Record<string, unknown>) => void,
  signal: AbortSignal,
): Promise<TranscriptionResult> {
  updateJob(jobId, { status: 'uploading', progress: 20 })

  updateJob(jobId, { status: 'transcribing', progress: 40 })
  const response = await siliconflowTranscribeFile(
    apiKey,
    file,
    {
      model: config.model || 'FunAudioLLM/SenseVoiceSmall',
      language: config.languageHints?.[0],
    },
    signal,
  )

  updateJob(jobId, { progress: 90 })

  const tokens: TranscriptTokenData[] = [{
    text: response.text,
    isFinal: true,
    startMs: 0,
    endMs: 0,
  }]

  const segments: TranscriptSegment[] = [{
    text: response.text.trim(),
    startMs: 0,
    endMs: 0,
    isFinal: true,
  }]

  return {
    transcript: response.text,
    tokens,
    segments,
    speakers: [],
    durationMs: 0,
  }
}

/* ─── Gladia result conversion ─────────────────────────────── */

function gladiaUtterancesToTokens(utterances: GladiaUtterance[]): TranscriptTokenData[] {
  const tokens: TranscriptTokenData[] = []
  for (const u of utterances) {
    if (u.words && u.words.length > 0) {
      for (const w of u.words) {
        tokens.push({
          text: w.word,
          isFinal: true,
          startMs: Math.round(w.start * 1000),
          endMs: Math.round(w.end * 1000),
          confidence: w.confidence,
          speaker: u.speaker != null ? `speaker_${u.speaker}` : undefined,
          language: u.language,
        })
      }
    } else {
      tokens.push({
        text: u.text,
        isFinal: true,
        startMs: Math.round(u.start * 1000),
        endMs: Math.round(u.end * 1000),
        confidence: u.confidence,
        speaker: u.speaker != null ? `speaker_${u.speaker}` : undefined,
        language: u.language,
      })
    }
  }
  return tokens
}

function gladiaUtterancesToSegments(utterances: GladiaUtterance[]): TranscriptSegment[] {
  return utterances.map((u) => ({
    text: u.text.trim(),
    startMs: Math.round(u.start * 1000),
    endMs: Math.round(u.end * 1000),
    speakerId: u.speaker != null ? `speaker_${u.speaker}` : undefined,
    language: u.language,
    isFinal: true,
  }))
}

function gladiaExtractSpeakers(utterances: GladiaUtterance[]): TranscriptSpeaker[] {
  const ids = new Set<string>()
  for (const u of utterances) {
    if (u.speaker != null) ids.add(`speaker_${u.speaker}`)
  }
  return Array.from(ids).map((id) => ({ id, label: id }))
}

async function executeGladia(
  file: File,
  config: FileTranscriptionConfig,
  apiKey: string,
  jobId: string,
  updateJob: (id: string, u: Record<string, unknown>) => void,
  signal: AbortSignal,
): Promise<TranscriptionResult> {
  updateJob(jobId, { status: 'uploading', progress: 10 })
  const uploadResult = await gladiaUploadFile(apiKey, file, signal)
  updateJob(jobId, { progress: 30 })

  updateJob(jobId, { status: 'transcribing', progress: 40 })
  const job = await gladiaCreateTranscription(
    apiKey,
    uploadResult.audio_url,
    {
      languages: config.languageHints,
      diarization: config.enableSpeakerDiarization,
    },
    signal,
  )
  updateJob(jobId, { gladiaTranscriptionId: job.id, progress: 50 })

  const result = await gladiaWaitForCompletion(
    apiKey,
    job.id,
    (status, audioDurationMs) => {
      const progressMap: Record<string, number> = { queued: 50, processing: 70, completed: 100 }
      updateJob(jobId, { progress: progressMap[status] ?? 60, audioDurationMs })
    },
    signal,
  )

  console.debug('[FileTranscription] Gladia raw result:', JSON.stringify(result, null, 2))

  const utterances = result.result?.transcription?.utterances ?? []
  const fullTranscript = result.result?.transcription?.full_transcript ?? ''

  if (!fullTranscript && utterances.length === 0) {
    const debugInfo = result.result
      ? `metadata: ${JSON.stringify(result.result.metadata)}`
      : `result is ${result.result === null ? 'null' : 'undefined'}`
    throw new Error(`Gladia 返回了空的转录结果 (${debugInfo})。请检查音频文件是否包含可识别的语音。`)
  }

  const tokens = gladiaUtterancesToTokens(utterances)
  const segments = gladiaUtterancesToSegments(utterances)
  const speakers = gladiaExtractSpeakers(utterances)
  const durationMs = result.result?.metadata?.audio_duration
    ? result.result.metadata.audio_duration * 1000
    : (tokens.length > 0 ? (tokens[tokens.length - 1].endMs ?? 0) : 0)

  return {
    transcript: fullTranscript,
    tokens,
    segments,
    speakers,
    durationMs,
  }
}

async function executeCloudflare(
  file: File,
  config: FileTranscriptionConfig,
  apiToken: string,
  accountId: string,
  jobId: string,
  updateJob: (id: string, u: Record<string, unknown>) => void,
  signal: AbortSignal,
): Promise<TranscriptionResult> {
  updateJob(jobId, { status: 'uploading', progress: 20 })

  updateJob(jobId, { status: 'transcribing', progress: 40 })
  const response = await cloudflareTranscribeFile(
    apiToken,
    accountId,
    file,
    {
      model: config.model,
      language: config.languageHints?.[0],
    },
    signal,
  )

  updateJob(jobId, { progress: 90 })

  let tokens: TranscriptTokenData[]
  let segments: TranscriptSegment[]

  if (response.words.length > 0) {
    tokens = response.words.map((w) => ({
      text: w.word,
      isFinal: true,
      startMs: Math.round(w.start * 1000),
      endMs: Math.round(w.end * 1000),
    }))
  } else {
    tokens = [{
      text: response.text,
      isFinal: true,
      startMs: 0,
      endMs: (response.duration ?? 0) * 1000,
    }]
  }

  if (response.segments.length > 0) {
    segments = response.segments.map((seg) => ({
      text: seg.text.trim(),
      startMs: Math.round(seg.start * 1000),
      endMs: Math.round(seg.end * 1000),
      isFinal: true,
    }))
  } else {
    segments = [{
      text: response.text.trim(),
      startMs: 0,
      endMs: (response.duration ?? 0) * 1000,
      isFinal: true,
    }]
  }

  const durationMs = (response.duration ?? 0) * 1000

  return {
    transcript: response.text,
    tokens,
    segments,
    speakers: [],
    durationMs,
  }
}

/* ─── Deepgram result conversion ───────────────────────────── */

function deepgramWordsToTokens(words: DeepgramFileWord[]): TranscriptTokenData[] {
  return words.map((w) => ({
    text: w.punctuated_word || w.word,
    isFinal: true,
    startMs: Math.round(w.start * 1000),
    endMs: Math.round(w.end * 1000),
    confidence: w.confidence,
    speaker: w.speaker != null ? String(w.speaker) : undefined,
  }))
}

function deepgramUtterancesToSegments(utterances: DeepgramFileUtterance[]): TranscriptSegment[] {
  return utterances.map((u) => ({
    text: u.transcript.trim(),
    startMs: Math.round(u.start * 1000),
    endMs: Math.round(u.end * 1000),
    isFinal: true,
    speakerId: u.speaker != null ? String(u.speaker) : undefined,
  }))
}

function deepgramExtractSpeakers(utterances: DeepgramFileUtterance[]): TranscriptSpeaker[] {
  const ids = new Set<number>()
  for (const u of utterances) {
    if (u.speaker != null) ids.add(u.speaker)
  }
  return Array.from(ids)
    .sort((a, b) => a - b)
    .map((id) => ({ id: String(id), label: `Speaker ${id}` }))
}

/* ─── AssemblyAI result conversion ──────────────────────────── */

function assemblyaiWordsToTokens(words: AssemblyAIWord[]): TranscriptTokenData[] {
  return words.map((w) => ({
    text: w.text,
    isFinal: true as const,
    startMs: w.start,
    endMs: w.end,
    confidence: w.confidence,
    speaker: w.speaker ?? undefined,
  }))
}

function assemblyaiUtterancesToSegments(utterances: AssemblyAIUtterance[]): TranscriptSegment[] {
  return utterances.map((u) => ({
    text: u.text,
    startMs: u.start,
    endMs: u.end,
    isFinal: true as const,
    speakerId: u.speaker,
  }))
}

function assemblyaiExtractSpeakers(utterances: AssemblyAIUtterance[]): TranscriptSpeaker[] {
  const speakerSet = new Set<string>()
  for (const u of utterances) {
    if (u.speaker) speakerSet.add(u.speaker)
  }
  return Array.from(speakerSet)
    .sort()
    .map((id) => ({ id, label: `Speaker ${id}` }))
}

async function executeAssemblyAI(
  file: File,
  config: FileTranscriptionConfig,
  apiKey: string,
  jobId: string,
  updateJob: (id: string, u: Record<string, unknown>) => void,
  signal: AbortSignal,
): Promise<TranscriptionResult> {
  updateJob(jobId, { status: 'uploading', progress: 10 })

  const uploadUrl = await assemblyaiUploadFile(apiKey, file, signal)
  console.debug('[AssemblyAI] File uploaded:', uploadUrl.substring(0, 60) + '...')

  updateJob(jobId, { status: 'transcribing', progress: 30 })

  const singleLang = config.languageHints?.length === 1 ? config.languageHints[0] : undefined

  const transcriptId = await assemblyaiCreateTranscription(
    apiKey,
    uploadUrl,
    {
      language_code: singleLang,
      speaker_labels: config.enableSpeakerDiarization,
      speech_model: config.model || undefined,
    },
    signal,
  )
  console.debug('[AssemblyAI] Transcription created:', transcriptId)

  updateJob(jobId, { progress: 40 })

  const result = await assemblyaiWaitForCompletion(apiKey, transcriptId, signal, (status) => {
    const progressMap: Record<string, number> = { queued: 40, processing: 60 }
    updateJob(jobId, { progress: progressMap[status] ?? 50 })
  })

  updateJob(jobId, { progress: 90 })
  console.debug('[AssemblyAI] Transcription completed. Text length:', result.text?.length ?? 0, 'Words:', result.words?.length ?? 0)

  const transcript = result.text ?? ''
  const words = result.words ?? []
  const utterances = result.utterances ?? []
  const durationMs = (result.audio_duration ?? 0) * 1000

  if (!transcript && words.length === 0) {
    console.warn('[AssemblyAI] Empty transcription result. Full response:', JSON.stringify(result))
    throw new Error('AssemblyAI returned an empty transcription result. Please check the audio file or try a different provider.')
  }

  const tokens: TranscriptTokenData[] = words.length > 0
    ? assemblyaiWordsToTokens(words)
    : [{ text: transcript, isFinal: true as const, startMs: 0, endMs: durationMs }]

  const segments: TranscriptSegment[] = utterances.length > 0
    ? assemblyaiUtterancesToSegments(utterances)
    : [{ text: transcript.trim(), startMs: 0, endMs: durationMs, isFinal: true as const }]

  const speakers = assemblyaiExtractSpeakers(utterances)

  return { transcript, tokens, segments, speakers, durationMs }
}

/* ─── Volcengine result conversion ──────────────────────────── */

function volcWordsToTokens(words: VolcWord[]): TranscriptTokenData[] {
  return words.map((w) => ({
    text: w.text,
    isFinal: true as const,
    startMs: w.start_time,
    endMs: w.end_time,
    confidence: w.confidence,
  }))
}

function volcUtterancesToSegments(utterances: VolcUtterance[]): TranscriptSegment[] {
  return utterances.map((u) => ({
    text: u.text,
    startMs: u.start_time,
    endMs: u.end_time,
    isFinal: true as const,
    speakerId: u.speaker,
  }))
}

function volcExtractSpeakers(utterances: VolcUtterance[]): TranscriptSpeaker[] {
  const speakerSet = new Set<string>()
  for (const u of utterances) {
    if (u.speaker) speakerSet.add(u.speaker)
  }
  return Array.from(speakerSet)
    .sort()
    .map((id) => ({ id, label: `Speaker ${id}` }))
}

async function executeVolc(
  file: File,
  config: FileTranscriptionConfig,
  appKey: string,
  accessKey: string,
  jobId: string,
  updateJob: (id: string, u: Record<string, unknown>) => void,
  signal: AbortSignal,
): Promise<TranscriptionResult> {
  updateJob(jobId, { status: 'uploading', progress: 20 })

  updateJob(jobId, { status: 'transcribing', progress: 40 })

  const response = await volcTranscribeFile(
    appKey,
    accessKey,
    file,
    {
      enableSpeakerInfo: config.enableSpeakerDiarization,
      enableItn: true,
      enablePunc: true,
      enableDdc: true,
    },
    signal,
  )

  updateJob(jobId, { progress: 90 })

  const transcript = response.result.text ?? ''
  const utterances = response.result.utterances ?? []
  const durationMs = response.audio_info.duration ?? 0

  console.debug('[Volcengine] Transcript length:', transcript.length, 'Utterances:', utterances.length, 'Duration:', durationMs)

  if (!transcript && utterances.length === 0) {
    console.warn('[Volcengine] Empty transcription result. Full response:', JSON.stringify(response))
    throw new Error('火山引擎返回了空的转录结果，请检查音频文件或尝试其他提供商。')
  }

  const allWords = utterances.flatMap((u) => u.words ?? [])
  const tokens: TranscriptTokenData[] = allWords.length > 0
    ? volcWordsToTokens(allWords)
    : [{ text: transcript, isFinal: true as const, startMs: 0, endMs: durationMs }]

  const segments: TranscriptSegment[] = utterances.length > 0
    ? volcUtterancesToSegments(utterances)
    : [{ text: transcript.trim(), startMs: 0, endMs: durationMs, isFinal: true as const }]

  const speakers = volcExtractSpeakers(utterances)

  return { transcript, tokens, segments, speakers, durationMs }
}

/* ─── Deepgram helpers ─────────────────────────────────────── */

function parseDeepgramResponse(response: import('../utils/deepgramFileApi').DeepgramFileTranscriptionResponse) {
  const channel = response.results.channels[0]
  const alt = channel?.alternatives[0]
  const transcript = alt?.transcript ?? ''
  const words = alt?.words ?? []
  const utterances = response.results.utterances ?? []

  const tokens: TranscriptTokenData[] = words.length > 0
    ? deepgramWordsToTokens(words)
    : transcript
      ? [{ text: transcript, isFinal: true as const, startMs: 0, endMs: (response.metadata.duration ?? 0) * 1000 }]
      : []

  const segments: TranscriptSegment[] = utterances.length > 0
    ? deepgramUtterancesToSegments(utterances)
    : transcript
      ? [{ text: transcript.trim(), startMs: 0, endMs: (response.metadata.duration ?? 0) * 1000, isFinal: true as const }]
      : []

  const speakers = deepgramExtractSpeakers(utterances)
  const durationMs = (response.metadata.duration ?? 0) * 1000

  return { transcript, tokens, segments, speakers, durationMs, words, utterances }
}

async function executeDeepgram(
  file: File,
  config: FileTranscriptionConfig,
  apiKey: string,
  jobId: string,
  updateJob: (id: string, u: Record<string, unknown>) => void,
  signal: AbortSignal,
): Promise<TranscriptionResult> {
  updateJob(jobId, { status: 'uploading', progress: 20 })

  const requestedModel = config.model || 'nova-3'

  updateJob(jobId, { status: 'transcribing', progress: 40 })
  let response = await deepgramTranscribeFile(
    apiKey,
    file,
    {
      model: requestedModel,
      diarize: config.enableSpeakerDiarization,
      punctuate: true,
      utterances: true,
      smartFormat: true,
    },
    signal,
  )

  updateJob(jobId, { progress: 80 })

  let parsed = parseDeepgramResponse(response)

  console.debug('[Deepgram] model:', requestedModel, 'transcript length:', parsed.transcript.length, 'words:', parsed.words.length)

  if (!parsed.transcript && parsed.words.length === 0 && requestedModel.startsWith('nova')) {
    console.warn('[Deepgram] Nova returned empty result, retrying with whisper-large model...')
    updateJob(jobId, { status: 'transcribing', progress: 50 })

    response = await deepgramTranscribeFile(
      apiKey,
      file,
      {
        model: 'whisper-large',
        diarize: config.enableSpeakerDiarization,
        punctuate: true,
        utterances: true,
        smartFormat: true,
      },
      signal,
    )

    updateJob(jobId, { progress: 90 })
    parsed = parseDeepgramResponse(response)
    console.debug('[Deepgram] whisper-large fallback result: transcript length:', parsed.transcript.length, 'words:', parsed.words.length)
  }

  if (!parsed.transcript && parsed.words.length === 0) {
    console.warn('[Deepgram] Empty transcription result after all attempts. Full response:', JSON.stringify(response))
    throw new Error('Deepgram returned an empty transcription result. Please check the audio file or try a different provider.')
  }

  return {
    transcript: parsed.transcript,
    tokens: parsed.tokens,
    segments: parsed.segments,
    speakers: parsed.speakers,
    durationMs: parsed.durationMs,
  }
}

/* ─── Main hook ─────────────────────────────────────────────── */

function getCurrentProviderSettings(config: FileTranscriptionConfig) {
  const providerId = config.provider
  const providerConfig = useSettingsStore.getState().getProviderConfig(providerId)
  const apiKey = providerConfig?.apiKey as string | undefined

  if (providerId === 'cloudflare') {
    const apiToken = providerConfig?.apiToken as string | undefined
    const accountId = providerConfig?.accountId as string | undefined
    if (!apiToken || !accountId) throw new Error('Cloudflare API Token 或 Account ID 未配置')
  } else if (providerId === 'volc') {
    const appKey = providerConfig?.appKey as string | undefined
    const accessKey = providerConfig?.accessKey as string | undefined
    if (!appKey || !accessKey) throw new Error('火山引擎 APP ID 或 Access Token 未配置')
  } else if (!apiKey) {
    throw new Error(`${providerId} API Key not configured`)
  }

  return { providerConfig, apiKey }
}

async function assertRetryRecordAvailable(sessionId: string) {
  if ((await getDeletedSessionSnapshots()).some(item => item.originalSessionId === sessionId)) {
    throw new Error('This record was deleted; import again as a new task.')
  }
}

async function executeWithCurrentProvider(
  file: File,
  config: FileTranscriptionConfig,
  jobId: string,
  updateJob: (id: string, updates: Record<string, unknown>) => void,
  signal: AbortSignal,
): Promise<TranscriptionResult> {
  const providerId = config.provider
  const { providerConfig, apiKey } = getCurrentProviderSettings(config)
  if (providerId === 'cloudflare' && file.size > 2 * 1024 * 1024) {
    throw new Error(`Cloudflare accepts files up to 2 MiB. The prepared audio is ${formatFileSize(file.size)}; choose another provider and retry.`)
  }

  if (providerId === 'groq') {
    return executeGroq(file, config, apiKey!, jobId, updateJob, signal)
  }
  if (providerId === 'mistral') {
    return executeMistral(file, config, apiKey!, jobId, updateJob, signal)
  }
  if (providerId === 'siliconflow') {
    return executeSiliconFlow(file, config, apiKey!, jobId, updateJob, signal)
  }
  if (providerId === 'cloudflare') {
    return executeCloudflare(
      file,
      config,
      providerConfig?.apiToken as string,
      providerConfig?.accountId as string,
      jobId,
      updateJob,
      signal,
    )
  }
  if (providerId === 'gladia') {
    return executeGladia(file, config, apiKey!, jobId, updateJob, signal)
  }
  if (providerId === 'elevenlabs') {
    return executeElevenLabs(file, config, apiKey!, jobId, updateJob, signal)
  }
  if (providerId === 'deepgram') {
    return executeDeepgram(file, config, apiKey!, jobId, updateJob, signal)
  }
  if (providerId === 'assemblyai') {
    return executeAssemblyAI(file, config, apiKey!, jobId, updateJob, signal)
  }
  if (providerId === 'volc') {
    return executeVolc(
      file,
      config,
      providerConfig?.appKey as string,
      providerConfig?.accessKey as string,
      jobId,
      updateJob,
      signal,
    )
  }
  return executeSoniox(file, config, apiKey!, jobId, updateJob, signal)
}

export function useFileTranscription() {
  const abortControllers = useRef<Map<string, AbortController>>(new Map())
  const { addJob, updateJob } = useFileTranscriptionStore()
  const jobs = useFileTranscriptionStore((s) => s.jobs)

  const runProvider = useCallback(async (
    jobId: string,
    file: File,
    config: FileTranscriptionConfig,
    controller: AbortController,
  ) => {
    try {
      if (controller.signal.aborted) return
      const result = await executeWithCurrentProvider(
        file,
        config,
        jobId,
        (id, updates) => updateJob(id, updates as Partial<FileTranscriptionJob>),
        controller.signal,
      )
      const job = useFileTranscriptionStore.getState().getJob(jobId)
      if (!job || controller.signal.aborted) return
      if (job.sessionId) await assertRetryRecordAvailable(job.sessionId)

      const now = Date.now()
      const isVideo = job.inputKind === 'video'
      const session = createDraftSession({
        id: job.sessionId,
        now: job.createdAt,
        title: job.fileName.replace(/\.[^.]+$/, ''),
        providerId: config.provider,
        projectIds: job.projectIds,
        defaultSaveProjectId: job.defaultSaveProjectId,
        sourceMeta: isVideo
          ? {
              captureMode: 'file',
              providerMode: 'unknown',
              platform: window.electronAPI?.platform || 'unknown',
              sourceKind: 'extracted-video-audio',
              audioPath: job.audioPath,
              audioFileName: job.audioFileName || 'source-audio.mp3',
              audioMimeType: job.audioMimeType || 'audio/mpeg',
              audioSize: job.audioSize,
              managedAsset: job.managedAsset,
              audioAvailable: job.audioAvailable,
              originalFileName: job.fileName,
              originalMimeType: job.mimeType,
              originalFileSize: job.fileSize,
              originalSourceId: job.originalSourceId,
              originalSourceRevision: job.originalSourceRevision,
              currentOriginalFileName: job.currentOriginalFileName,
            }
          : {
              captureMode: 'file',
              providerMode: 'unknown',
              platform: window.electronAPI?.platform || 'unknown',
              sourceKind: 'uploaded-audio',
              audioPath: job.audioPath,
              managedAsset: job.managedAsset,
              audioAvailable: job.audioAvailable,
              audioFileName: job.audioFileName,
              audioMimeType: job.audioMimeType || file.type || 'audio/mpeg',
              audioSize: job.audioSize ?? file.size,
              originalFileName: job.fileName,
              originalFileSize: job.fileSize,
              originalMimeType: job.mimeType,
              originalSourceId: job.originalSourceId,
              originalSourceRevision: job.originalSourceRevision,
              currentOriginalFileName: job.currentOriginalFileName,
            },
        meetingContext: config.meetingContext,
        recognitionConfig: config.recognitionConfig,
      })

      const completedSession = {
        ...session,
        transcript: result.transcript,
        tokens: result.tokens,
        segments: result.segments,
        speakers: result.speakers,
        duration: result.durationMs,
        status: 'completed' as const,
        updatedAt: now,
      }
      const nextSessions = await sessionRepository.importCompletedSession(completedSession)
      useSessionStore.setState({ sessions: nextSessions })
      await syncSessionFiles(session.id)
      void useSessionStore.getState().maybeStartAutoAiPostProcess(session.id)

      updateJob(jobId, {
        status: 'completed',
        progress: 100,
        provider: config.provider,
        config,
        sessionId: session.id,
        completedAt: Date.now(),
        audioDurationMs: result.durationMs,
        error: undefined,
        requiresSourceSelection: false,
      })
    } catch (error) {
      if (controller.signal.aborted) {
        updateJob(jobId, { status: 'cancelled', error: undefined })
      } else {
        updateJob(jobId, {
          status: 'error',
          error: error instanceof Error ? error.message : 'Unknown error',
        })
      }
    } finally {
      if (abortControllers.current.get(jobId) === controller) abortControllers.current.delete(jobId)
    }
  }, [updateJob])

  const readArchivedAudio = useCallback(async (sessionId: string, extractedVideo = false, jobId?: string): Promise<File> => {
    const result = await window.electronAPI?.readMediaAudio(sessionId)
    if (!result?.ok || !result.audio || !result.data) {
      throw new Error(result?.error || 'The extracted audio file is unavailable.')
    }
    if (extractedVideo && (result.audio.assetKind !== 'extracted-audio' || !result.audio.fileName.toLowerCase().endsWith('.mp3') || result.audio.mimeType !== 'audio/mpeg')) {
      throw new Error('Video retries require managed extracted MP3.')
    }
    if (jobId) {
      const job = useFileTranscriptionStore.getState().getJob(jobId)
      const patch = job && reconcileJobAudio(job, result.audio)
      if (!patch) throw new Error('Managed audio reference changed; verify this task before retrying.')
      updateJob(jobId, patch)
    }
    return new File([result.data], result.audio.fileName, { type: result.audio.mimeType })
  }, [updateJob])

  const runVideoPreparation = useCallback(async (
    jobId: string,
    sessionId: string,
    sourcePath: string,
    config: FileTranscriptionConfig,
    controller: AbortController,
  ) => {
    try {
      updateJob(jobId, { status: 'extracting', progress: 0, error: undefined })
      const result = await window.electronAPI?.extractMediaAudio({ taskId: jobId, sessionId, sourcePath })
      if (!result?.ok || !result.audio) {
        if (result?.code === 'MEDIA_EXTRACTION_CANCELLED' || controller.signal.aborted) {
          updateJob(jobId, { status: 'cancelled', error: undefined })
          return
        }
        throw new Error(result?.error || 'Audio extraction failed.')
      }

      updateJob(jobId, {
        status: 'audio-ready',
        progress: 100,
        audioPath: result.audio.path,
        audioFileName: result.audio.fileName,
        audioMimeType: result.audio.mimeType,
        audioSize: result.audio.size,
        managedAsset: managedAudioReference(result.audio),
        audioDurationMs: result.audio.durationMs,
        audioAvailable: true,
        requiresSourceSelection: false,
      })
      if (controller.signal.aborted) {
        updateJob(jobId, { status: 'cancelled' })
        return
      }
      const preparedFile = await readArchivedAudio(sessionId, true, jobId)
      if (controller.signal.aborted) return
      await runProvider(jobId, preparedFile, config, controller)
    } catch (error) {
      if (controller.signal.aborted) {
        updateJob(jobId, { status: 'cancelled', error: undefined })
      } else {
        updateJob(jobId, {
          status: 'error',
          error: error instanceof Error ? error.message : 'Audio extraction failed.',
        })
      }
    }
    finally { if (abortControllers.current.get(jobId) === controller) abortControllers.current.delete(jobId) }
  }, [readArchivedAudio, runProvider, updateJob])

  const runSelectedInput = useCallback(async (jobId: string, file: File, config: FileTranscriptionConfig, controller: AbortController) => {
    let token: string | undefined
    try {
      const job = useFileTranscriptionStore.getState().getJob(jobId)
      if (!job?.sessionId) throw new Error('Task record is unavailable')
      await assertRetryRecordAvailable(job.sessionId)
      if (getMediaInputKind(file) !== job.inputKind) throw new Error('Select the same input kind as the original task.')
      const api = window.electronAPI
      const nativePath = api?.getPathForFile(file) || undefined
      let input = file
      if (nativePath && api?.registerOriginalSource) {
        const registered = await api.registerOriginalSource(nativePath, job.sessionId)
        if (!registered.ok || !registered.source) throw new Error(registered.error || 'Original source registration failed')
        updateJob(jobId, { originalSourceId: registered.source.id, originalSourceRevision: registered.source.revision, currentOriginalFileName: registered.source.fileName })
        const lease = await api.acquireOriginalRead(registered.source.id, job.sessionId)
        if (!lease.ok || !lease.token) throw new Error(lease.error || 'Original source read is unavailable')
        token = lease.token
        if (controller.signal.aborted) return
        if (job.inputKind === 'audio') {
          const result = await api.readOriginalAudio(token)
          if (!result.ok || !result.data || !result.fileName) throw new Error(result.error || 'Original audio is unavailable')
          input = new File([result.data as BlobPart], result.fileName, { type: file.type || 'audio/mpeg' })
          updateJob(jobId, { audioPath: undefined, audioFileName: undefined, audioMimeType: undefined,
            audioSize: undefined, managedAsset: undefined, audioAvailable: false })
        }
      } else if (api) {
        throw new Error('Select the original through a native file input first.')
      }
      if (controller.signal.aborted) return
      await assertRetryRecordAvailable(job.sessionId)
      if (job.inputKind === 'audio') await runProvider(jobId, input, config, controller)
      else {
        if (!nativePath || !token || !api?.extractMediaAudio) throw new Error('Local video audio extraction requires a registered desktop original.')
        await runVideoPreparation(jobId, job.sessionId, nativePath, config, controller)
      }
    } catch (error) {
      updateJob(jobId, { status: controller.signal.aborted ? 'cancelled' : 'error', requiresSourceSelection: true,
        error: controller.signal.aborted ? undefined : error instanceof Error ? error.message : String(error) })
    } finally {
      try { if (token) await window.electronAPI?.releaseOriginalRead(token) }
      finally { if (abortControllers.current.get(jobId) === controller) abortControllers.current.delete(jobId) }
    }
  }, [runProvider, runVideoPreparation, updateJob])

  const submitFile = useCallback(async (file: File, config: FileTranscriptionConfig) => {
    config = structuredClone(config)
    getCurrentProviderSettings(config)
    const inputKind = getMediaInputKind(file)
    const sessionId = generateId()
    const jobId = addJob({
      projectIds: [...useTopicStore.getState().activeProjectIds],
      defaultSaveProjectId: useTopicStore.getState().defaultSaveProjectId || undefined,
      fileName: file.name,
      fileSize: file.size,
      mimeType: file.type || (inputKind === 'video' ? 'video/unknown' : 'audio/mpeg'),
      provider: config.provider,
      inputKind,
      config,
      sessionId,
      audioAvailable: false,
    })
    const controller = new AbortController()
    abortControllers.current.set(jobId, controller)

    void runSelectedInput(jobId, file, config, controller)
    return jobId
  }, [addJob, runSelectedInput])

  const retryJob = useCallback(async (jobId: string, overrideConfig?: FileTranscriptionConfig) => {
    const job = useFileTranscriptionStore.getState().getJob(jobId)
    if (!job?.sessionId || abortControllers.current.has(jobId)) return
    await assertRetryRecordAvailable(job.sessionId)
    if (abortControllers.current.has(jobId)) return
    const config = job.config ? structuredClone({ ...job.config, ...overrideConfig, meetingContext: job.config.meetingContext }) : undefined
    if (!config) return
    getCurrentProviderSettings(config)
    const controller = new AbortController()
    abortControllers.current.set(jobId, controller)
    updateJob(jobId, { status: 'audio-ready', provider: config.provider, config, progress: 100, error: undefined })
    try {
      const file = await readArchivedAudio(job.sessionId, job.inputKind === 'video', jobId)
      if (controller.signal.aborted) return
      void runProvider(jobId, file, config, controller)
    } catch (error) {
      abortControllers.current.delete(jobId)
      updateJob(jobId, { status: controller.signal.aborted ? 'cancelled' : 'error', audioAvailable: false, requiresSourceSelection: true,
        error: controller.signal.aborted ? undefined : error instanceof Error ? error.message : 'The original input is unavailable. Reselect it to retry.' })
    }
  }, [readArchivedAudio, runProvider, updateJob])

  const reselectOriginal = useCallback(async (jobId: string, file: File) => {
    const job = useFileTranscriptionStore.getState().getJob(jobId)
    if (!job?.sessionId || !job.config || abortControllers.current.has(jobId)) return
    await assertRetryRecordAvailable(job.sessionId)
    if (abortControllers.current.has(jobId)) return
    if (getMediaInputKind(file) !== job.inputKind) throw new Error('Select the same input kind as the original task.')
    const config = structuredClone(job.config)
    getCurrentProviderSettings(config)
    const controller = new AbortController()
    abortControllers.current.set(jobId, controller)
    updateJob(jobId, { status: 'queued', progress: 0, error: undefined })
    await runSelectedInput(jobId, file, config, controller)
  }, [runSelectedInput, updateJob])

  const revealAudio = useCallback(async (jobId: string) => {
    const job = useFileTranscriptionStore.getState().getJob(jobId)
    if (job?.sessionId) await window.electronAPI?.revealMediaAudio(job.sessionId)
  }, [])

  const clearSessionAudioMetadata = useCallback(async () => { await reconcileManagedMedia() }, [])

  const deleteAudio = useCallback(async (jobId: string) => {
    const job = useFileTranscriptionStore.getState().getJob(jobId)
    if (!job?.sessionId) return false
    const result = await window.electronAPI?.deleteMediaAudio(job.sessionId)
    if (!result?.ok) return false
    updateJob(jobId, {
      audioPath: undefined,
      audioFileName: undefined,
      audioMimeType: undefined,
      audioSize: undefined,
      audioAvailable: false,
      requiresSourceSelection: true,
      ...(job.status === 'completed' ? {} : { status: 'error', error: 'The extracted audio was deleted. Re-import the video to transcribe it again.' }),
    })
    await clearSessionAudioMetadata()
    return true
  }, [clearSessionAudioMetadata, updateJob])

  const deleteManagedAudio = useCallback(async (sessionId: string) => {
    const job = useFileTranscriptionStore.getState().jobs.find(item => item.sessionId === sessionId)
    if (job) return deleteAudio(job.id)
    const result = await window.electronAPI?.deleteMediaAudio(sessionId)
    if (!result?.ok) return false
    await clearSessionAudioMetadata()
    return true
  }, [clearSessionAudioMetadata, deleteAudio])

  const cancelJob = useCallback((jobId: string) => {
    const controller = abortControllers.current.get(jobId)
    if (controller) {
      controller.abort()
      abortControllers.current.delete(jobId)
    }
    void window.electronAPI?.cancelMediaExtraction(jobId)
    updateJob(jobId, { status: 'cancelled' })
  }, [updateJob])

  const openResult = useCallback((jobId: string) => {
    const job = useFileTranscriptionStore.getState().getJob(jobId)
    if (job?.sessionId) {
      useUIStore.getState().openReview(job.sessionId)
    }
  }, [])

  useEffect(() => window.electronAPI?.onMediaExtractionProgress((progress) => {
    const job = useFileTranscriptionStore.getState().getJob(progress.taskId)
    if (job?.status === 'extracting') updateJob(progress.taskId, { progress: progress.progress })
  }), [updateJob])

  useEffect(() => {
    void reconcileManagedMedia().catch((error: unknown) => console.warn('[FileTranscription] Audio cache reconciliation failed:', error))
  }, [])

  return { jobs, submitFile, retryJob, reselectOriginal, cancelJob, openResult, revealAudio, deleteAudio, deleteManagedAudio }
}
