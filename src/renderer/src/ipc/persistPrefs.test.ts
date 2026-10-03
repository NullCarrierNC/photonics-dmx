import { describe, expect, it, jest } from '@jest/globals'
import { persistSetting } from './persistPrefs'

describe('persistSetting', () => {
  it('counts a write that landed as saved and says the change did not take effect', async () => {
    const report = jest.fn<(message: string) => void>()

    const result = await persistSetting(
      async () => ({ success: true as const, applyError: 'publisher gone' }),
      'the output rate',
      report,
    )

    expect(result).toEqual({ success: true, applyError: 'publisher gone' })
    expect(report).toHaveBeenCalledWith('Saved, but the change did not take effect. publisher gone')
  })

  it('reports nothing for a write that landed and applied', async () => {
    const report = jest.fn<(message: string) => void>()

    await persistSetting(async () => ({ success: true as const }), 'the output rate', report)

    expect(report).not.toHaveBeenCalled()
  })
})
