import { useState, useEffect, useRef } from 'react'
import { ChevronDown, ChevronRight, FolderOpen, X } from 'lucide-react'
import { useUIStore } from '../stores/uiStore'
import { useTopicStore } from '../stores/topicStore'
import { getProjectSubtreeIds } from '../utils/projectSchema'
import { normalizeTopicContext, resolveTopicContext } from '../utils/meetingContext'
import { GlossaryEditor } from './GlossaryEditor'
import type { AiGlossaryEntry, Topic, TopicContext } from '../types'
import { useDialogFocus } from '../hooks/useDialogFocus'

const EMOJI_PRESETS = [
  '📖', '📚', '🎓', '💼', '🎧', '🎤', '🎵', '📝',
  '💡', '🔬', '🩺', '⚖️', '🏗️', '🎨', '🌍', '💻',
  '📊', '🗣️', '🏋️', '🎯', '🚀', '☕', '🎬', '📱',
]

interface TopicDialogProps {
  open: boolean
  topic?: Topic | null
  onClose: () => void
  onSave: (name: string, emoji: string, description?: string, parentId?: string, context?: TopicContext, exportDirectoryToken?: string) => void
}

const DRAFT_TOPIC_ID = '__topic-draft__'

export function TopicDialog({ open, topic, onClose, onSave }: TopicDialogProps) {
  const { t } = useUIStore()
  const topics = useTopicStore((state) => state.topics)
  const [name, setName] = useState('')
  const [emoji, setEmoji] = useState(EMOJI_PRESETS[0])
  const [description, setDescription] = useState('')
  const [parentId, setParentId] = useState('')
  const [background, setBackground] = useState('')
  const [glossary, setGlossary] = useState<AiGlossaryEntry[]>([])
  const [contextExpanded, setContextExpanded] = useState(false)
  const [exportDirectory, setExportDirectory] = useState<{ token: string; path: string } | null>(null)
  const [directoryError, setDirectoryError] = useState('')
  const [error, setError] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  useDialogFocus(open, dialogRef, onClose)

  useEffect(() => {
    if (open) {
      setName(topic?.name ?? '')
      setEmoji(topic?.emoji ?? EMOJI_PRESETS[0])
      setDescription(topic?.description ?? '')
      setParentId(topic?.parentId ?? '')
      setBackground(topic?.context?.background ?? '')
      setGlossary(topic?.context?.glossary ?? [])
      setContextExpanded(Boolean(topic?.context?.background?.trim() || topic?.context?.glossary?.length))
      setError('')
      setExportDirectory(null)
      setDirectoryError('')
      setTimeout(() => inputRef.current?.focus(), 100)
    }
  }, [open, topic])

  if (!open) return null

  const isEdit = !!topic
  const canPickDirectory = !isEdit && Boolean(window.electronAPI?.pickTranscriptDirectoryDraft)
  const pickDirectory = async () => {
    setDirectoryError('')
    try {
      const result = await window.electronAPI!.pickTranscriptDirectoryDraft()
      if (!result) return
      if (!result.ok || !result.token || !result.path) throw new Error(result.error || 'unavailable')
      setExportDirectory({ token: result.token, path: result.path })
    } catch (err) {
      setDirectoryError(err instanceof Error ? err.message : String(err))
    }
  }
  const canSave = name.trim().length > 0
  const excludedParents = topic ? getProjectSubtreeIds(topics, topic.id) : new Set<string>()

  const draftId = topic?.id ?? DRAFT_TOPIC_ID
  const draftTopic: Topic = {
    id: draftId,
    name,
    emoji,
    description,
    parentId: parentId || undefined,
    context: {
      ...(background.trim() ? { background } : {}),
      ...(glossary.length ? { glossary } : {}),
    },
    createdAt: topic?.createdAt ?? 0,
    updatedAt: topic?.updatedAt ?? 0,
  }
  const draftTopics = topic
    ? topics.map((item) => (item.id === topic.id ? draftTopic : item))
    : [...topics, draftTopic]
  const resolved = resolveTopicContext(draftTopics, draftId)
  const inheritedBackground = !background.trim() && resolved.background && resolved.background.topicId !== draftId
    ? resolved.background.topicName
    : ''
  const hasOwnGlossary = glossary.some((entry) => entry.enabled !== false && entry.target.trim())
  const inheritedGlossary = !hasOwnGlossary && resolved.glossary && resolved.glossary.topicId !== draftId
    ? resolved.glossary.topicName
    : ''

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!canSave) return
    const normalized = normalizeTopicContext({
      ...(background.trim() ? { background } : {}),
      ...(glossary.length ? { glossary } : {}),
    })
    if (normalized.errors.length > 0) {
      setContextExpanded(true)
      setError(`${t.topics.contextValidationFailed}\n${normalized.errors.join('\n')}`)
      return
    }
    const context = normalized.value.background || normalized.value.glossary?.length
      ? normalized.value
      : undefined
    try {
      onSave(name.trim(), emoji, description.trim() || undefined, parentId || undefined, context, exportDirectory?.token)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        role="dialog"
        ref={dialogRef}
        aria-modal="true"
        aria-labelledby="topic-dialog-title"
        className="flex max-h-[85vh] w-full max-w-xl flex-col rounded-2xl border border-border bg-card text-card-foreground shadow-2xl dark:ring-1 dark:ring-white/[0.08]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-start justify-between gap-4 border-b border-border px-5 py-4">
          <h3 id="topic-dialog-title" className="text-base font-semibold tracking-tight text-foreground">
            {isEdit ? t.topics.editTopic : t.topics.newTopic}
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="rounded-lg p-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
            {error && <p role="alert" className="whitespace-pre-wrap text-sm text-destructive">{error}</p>}
            <label className="block space-y-1.5 text-sm">
              <span>{t.topics.parentProject}</span>
              <select value={parentId} onChange={(event) => setParentId(event.target.value)} className="w-full rounded-lg border border-input bg-background px-3 py-2">
                <option value="">{t.topics.rootProject}</option>
                {topics.filter((item) => !excludedParents.has(item.id)).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
            </label>
            <div>
              <label className="block text-sm font-medium text-foreground mb-1.5">{t.topics.topicEmoji}</label>
              <div className="flex flex-wrap gap-1.5">
                {EMOJI_PRESETS.map((e) => (
                  <button
                    key={e}
                    type="button"
                    onClick={() => setEmoji(e)}
                    className={`flex h-9 w-9 items-center justify-center rounded-lg text-lg transition-all ${
                      emoji === e
                        ? 'bg-primary/15 ring-2 ring-primary scale-110'
                        : 'hover:bg-muted'
                    }`}
                  >
                    {e}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label htmlFor="topic-name" className="block text-sm font-medium text-foreground mb-1.5">
                {t.topics.topicName}
              </label>
              <input
                ref={inputRef}
                id="topic-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t.topics.topicNamePlaceholder}
                maxLength={50}
                className="w-full rounded-lg border border-input bg-background px-3 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              />
            </div>

            <div>
              <label htmlFor="topic-desc" className="block text-sm font-medium text-foreground mb-1.5">
                {t.topics.topicDescription}
              </label>
              <textarea
                id="topic-desc"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder={t.topics.topicDescriptionPlaceholder}
                maxLength={200}
                rows={2}
                className="w-full resize-none rounded-lg border border-input bg-background px-3 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              />
            </div>

            {canPickDirectory && (
              <div className="space-y-1.5">
                <span className="block text-sm font-medium text-foreground">{t.topics.exportDirectoryLabel}</span>
                <div className="flex items-center gap-2 rounded-lg border border-input bg-background px-3 py-2">
                  <FolderOpen className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <span className={`min-w-0 flex-1 break-all text-xs ${exportDirectory ? 'font-mono text-foreground' : 'text-muted-foreground'}`}>
                    {exportDirectory?.path ?? t.topics.exportDirectoryUnset}
                  </span>
                  <button type="button" onClick={() => void pickDirectory()} className="shrink-0 text-xs text-primary hover:underline">
                    {exportDirectory ? t.topics.exportDirectoryChange : t.topics.exportDirectoryChoose}
                  </button>
                  {exportDirectory && (
                    <button type="button" onClick={() => setExportDirectory(null)} className="shrink-0 text-xs text-muted-foreground hover:underline">
                      {t.topics.exportDirectoryClear}
                    </button>
                  )}
                </div>
                {directoryError && <p role="alert" className="text-xs text-destructive">{directoryError}</p>}
                <p className="text-xs text-muted-foreground">{t.topics.exportDirectoryHint}</p>
              </div>
            )}

            <details
              open={contextExpanded}
              onToggle={(event) => setContextExpanded(event.currentTarget.open)}
              className="rounded-xl border border-border/70 bg-muted/20"
            >
              <summary className="flex w-full cursor-pointer list-none items-center gap-2 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-foreground transition-colors hover:bg-accent/50 [&::-webkit-details-marker]:hidden">
                {contextExpanded
                  ? <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
                  : <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />}
                {t.topics.contextSectionTitle}
              </summary>
              <div className="space-y-3 border-t border-border/70 px-3 py-3">
                  <p className="text-xs text-muted-foreground">{t.topics.contextSectionDesc}</p>
                  <div className="space-y-1.5">
                    <label htmlFor="topic-background" className="block text-xs font-medium text-muted-foreground">
                      {t.topics.contextBackgroundLabel}
                    </label>
                    <textarea
                      id="topic-background"
                      value={background}
                      onChange={(e) => setBackground(e.target.value)}
                      placeholder={t.topics.contextBackgroundPlaceholder}
                      rows={3}
                      className="w-full resize-y rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                    />
                    {inheritedBackground && (
                      <p className="text-xs text-muted-foreground">
                        {t.topics.contextBackgroundInherited.replace('{name}', inheritedBackground)}
                      </p>
                    )}
                  </div>
                  <GlossaryEditor
                    entries={glossary}
                    onChange={setGlossary}
                    title={t.topics.contextGlossaryTitle}
                    description={t.topics.contextGlossaryDesc}
                    sectionClassName="space-y-3 rounded-xl border border-border/70 bg-muted/20 p-3"
                  />
                  {inheritedGlossary && (
                    <p className="text-xs text-muted-foreground">
                      {t.topics.contextGlossaryInherited.replace('{name}', inheritedGlossary)}
                    </p>
                  )}
                </div>
            </details>
          </div>

          <div className="flex shrink-0 justify-end gap-3 border-t border-border px-5 py-3">
            <button
              type="button"
              onClick={onClose}
              className="inline-flex h-10 items-center justify-center rounded-lg border border-input bg-background px-4 text-sm font-medium transition-colors hover:bg-accent hover:text-accent-foreground"
            >
              {t.common.cancel}
            </button>
            <button
              type="submit"
              disabled={!canSave}
              className="inline-flex h-10 items-center justify-center rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isEdit ? t.common.save : t.common.create}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
