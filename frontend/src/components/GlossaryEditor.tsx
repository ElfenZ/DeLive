import { Plus, Sparkles, Trash2 } from 'lucide-react'
import { Switch } from './ui'
import { useUIStore } from '../stores/uiStore'
import { generateId } from '../utils/storage'
import type { AiGlossaryEntry } from '../types'

interface GlossaryEditorProps {
  entries: AiGlossaryEntry[]
  onChange: (entries: AiGlossaryEntry[]) => void
  title?: string
  description?: string
  sectionClassName?: string
}

export function GlossaryEditor({ entries, onChange, title, description, sectionClassName }: GlossaryEditorProps) {
  const { t, language } = useUIStore()
  const isZh = language === 'zh'

  const addEntry = () => {
    onChange([
      ...entries,
      { id: generateId(), source: '', target: '', note: '', enabled: true },
    ])
  }

  const patchEntry = (id: string, patch: Partial<AiGlossaryEntry>) => {
    onChange(entries.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)))
  }

  const deleteEntry = (id: string) => {
    onChange(entries.filter((entry) => entry.id !== id))
  }

  return (
    <section className={sectionClassName ?? 'workspace-panel-muted p-4 space-y-3'}>
      <div className="flex items-center justify-between gap-3">
        <div>
          <label className="text-sm font-medium leading-none flex items-center gap-2">
            <Sparkles className="w-3.5 h-3.5 text-muted-foreground" />
            {title ?? t.settings.correctionGlossaryTitle}
          </label>
          <p className="text-xs text-muted-foreground mt-2">
            {description ?? t.settings.correctionGlossaryDesc}
          </p>
        </div>
        <button
          type="button"
          onClick={addEntry}
          className="inline-flex h-8 items-center justify-center gap-1.5 rounded-md border border-input bg-background px-3 text-xs font-medium transition-colors hover:bg-accent"
        >
          <Plus className="w-3.5 h-3.5" />
          {t.settings.correctionGlossaryAdd}
        </button>
      </div>

      {entries.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">
          {t.settings.correctionGlossaryEmpty}
        </p>
      ) : (
        <div className="space-y-2">
          {entries.map((entry) => (
            <div key={entry.id} className="space-y-2 rounded-lg bg-muted/50 p-2">
              <div className="flex items-center justify-between gap-3 px-1">
                <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                  {entry.source?.trim()
                    ? t.settings.correctionGlossaryMappingMode
                    : t.settings.correctionGlossaryCandidateMode}
                </span>
                <span className="text-[11px] text-muted-foreground">
                  {entry.source?.trim()
                    ? t.settings.correctionGlossaryMappingHint
                    : t.settings.correctionGlossaryCandidateHint}
                </span>
              </div>
              <div className="grid grid-cols-[auto_1fr_1fr_auto] gap-2 sm:grid-cols-[auto_1fr_1fr_1fr_auto]">
                <Switch
                  checked={entry.enabled !== false}
                  onChange={(val) => patchEntry(entry.id, { enabled: val })}
                  aria-label={isZh ? '启用词汇条目' : 'Enable glossary entry'}
                />
                <input
                  type="text"
                  value={entry.source || ''}
                  onChange={(e) => patchEntry(entry.id, { source: e.target.value })}
                  placeholder={t.settings.correctionGlossarySourcePlaceholder}
                  aria-label={t.settings.correctionGlossarySourcePlaceholder}
                  className="h-8 min-w-0 rounded-md border border-input bg-background px-2 text-xs"
                />
                <input
                  type="text"
                  value={entry.target}
                  onChange={(e) => patchEntry(entry.id, { target: e.target.value })}
                  placeholder={t.settings.correctionGlossaryTargetPlaceholder}
                  aria-label={t.settings.correctionGlossaryTargetPlaceholder}
                  className="h-8 min-w-0 rounded-md border border-input bg-background px-2 text-xs"
                />
                <input
                  type="text"
                  value={entry.note || ''}
                  onChange={(e) => patchEntry(entry.id, { note: e.target.value })}
                  placeholder={t.settings.correctionGlossaryNotePlaceholder}
                  aria-label={t.settings.correctionGlossaryNotePlaceholder}
                  className="col-span-3 h-8 min-w-0 rounded-md border border-input bg-background px-2 text-xs sm:col-span-1"
                />
                <button
                  type="button"
                  onClick={() => deleteEntry(entry.id)}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
                  title={isZh ? '删除' : 'Delete'}
                  aria-label={isZh ? '删除词汇条目' : 'Delete glossary entry'}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
