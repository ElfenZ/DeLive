import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { bindTopicExportDirectory } from './topicExportDirectory'

const template = 'created, but the directory failed: {error}'

describe('bindTopicExportDirectory', () => {
  const bind = vi.fn()
  const alert = vi.fn()

  beforeEach(() => {
    bind.mockReset()
    alert.mockReset()
    vi.stubGlobal('window', { electronAPI: { bindTranscriptDirectoryDraft: bind }, alert })
  })
  afterEach(() => { vi.unstubAllGlobals() })

  it('does nothing when no directory was picked', async () => {
    await bindTopicExportDirectory(undefined, 'topic-1', template)
    expect(bind).not.toHaveBeenCalled()
    expect(alert).not.toHaveBeenCalled()
  })

  it('binds the picked token to the new topic and stays quiet on success', async () => {
    bind.mockResolvedValue({ ok: true })
    await bindTopicExportDirectory('token-1', 'topic-1', template)
    expect(bind).toHaveBeenCalledWith('token-1', 'topic-1')
    expect(alert).not.toHaveBeenCalled()
  })

  it('reports a rejected binding without throwing', async () => {
    bind.mockResolvedValue({ ok: false, error: 'expired' })
    await expect(bindTopicExportDirectory('token-1', 'topic-1', template)).resolves.toBeUndefined()
    expect(alert).toHaveBeenCalledWith('created, but the directory failed: expired')
  })

  it('reports an IPC failure without throwing', async () => {
    bind.mockRejectedValue(new Error('ipc down'))
    await expect(bindTopicExportDirectory('token-1', 'topic-1', template)).resolves.toBeUndefined()
    expect(alert).toHaveBeenCalledWith('created, but the directory failed: ipc down')
  })
})
