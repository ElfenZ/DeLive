/**
 * A directory picked in the new-topic dialog is held by the main process until the topic exists.
 * The renderer only carries the opaque token; failures after creation are reported without
 * undoing the topic, because the directory can be chosen again in topic management.
 */
export async function bindTopicExportDirectory(
  token: string | undefined,
  topicId: string,
  failureTemplate: string,
): Promise<void> {
  if (!token) return
  let message = ''
  try {
    const result = await window.electronAPI?.bindTranscriptDirectoryDraft?.(token, topicId)
    if (!result?.ok) message = result?.error || 'unavailable'
  } catch (error) {
    message = error instanceof Error ? error.message : String(error)
  }
  if (message) window.alert(failureTemplate.replace('{error}', message))
}
