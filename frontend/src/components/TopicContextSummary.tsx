import { useSettingsStore } from '../stores/settingsStore'
import { useTopicStore } from '../stores/topicStore'
import { useUIStore } from '../stores/uiStore'
import { resolveMeetingContextSnapshot } from '../utils/meetingContext'

export function TopicContextSummary({ providerId }: { providerId?: string }) {
  const settings = useSettingsStore((state) => state.settings)
  const { topics, activeProjectIds, defaultSaveProjectId } = useTopicStore()
  const { t } = useUIStore()
  const context = resolveMeetingContextSnapshot(topics, activeProjectIds, settings, defaultSaveProjectId)
  const soniox = (providerId || settings.currentVendor || 'soniox') === 'soniox'

  return (
    <details className="min-w-0 rounded-xl border border-border/70 bg-muted/20 p-3 text-xs text-muted-foreground">
      <summary className="cursor-pointer break-words font-medium text-foreground">
        {t.settings.topicContextSummaryTitle}: {' '}
        {context.topicBackgrounds.map((item) => item.topicName).join(' / ') || t.settings.topicContextNoBackground}
        {' | '}{t.settings.topicContextTerms.replace('{count}', String(context.glossary.length))}
        {!!context.diagnostics?.length && <span className="ml-2 text-amber-700 dark:text-amber-400">{t.settings.topicContextWarning}</span>}
      </summary>
      <div className="mt-3 space-y-2 break-words">
        <p>{t.settings.topicContextSummaryDesc}</p>
        <p>{t.settings.contextUseForAi}: {context.useForAiCorrection ? 'ON' : 'OFF'}</p>
        {soniox && <p>{t.settings.contextUseForSoniox}: {context.useForSoniox ? 'ON' : 'OFF'}</p>}
        {context.topicBackgrounds.map((item) => (
          <div key={item.resolvedFromId}>
            <p className="font-medium text-foreground">{item.topicName}</p>
            {item.resolvedFromId !== item.topicId && <p>{t.settings.topicContextInherited.replace('{name}', topics.find((topic) => topic.id === item.resolvedFromId)?.name || item.resolvedFromId)}</p>}
            <p className="whitespace-pre-wrap">{item.background}</p>
          </div>
        ))}
        {!!context.diagnostics?.length && <div role="status" className="rounded border border-amber-500/40 p-2">
          <p>{t.settings.topicContextWarning}</p>
          <ul className="list-inside list-disc">{context.diagnostics.map((message, index) => <li key={index}>{message}</li>)}</ul>
        </div>}
      </div>
    </details>
  )
}
