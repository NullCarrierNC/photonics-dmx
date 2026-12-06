import { describe, expect, it } from '@jest/globals'
import { configRecoveryMessages, type ConfigRecoveryFile } from './configRecoveryMessages'

describe('configRecoveryMessages', () => {
  it('says nothing when no file was recovered', () => {
    expect(configRecoveryMessages([])).toEqual([])
  })

  it('reports a file replaced by defaults as backed up', () => {
    const [message] = configRecoveryMessages([{ fileName: 'lights.json', reason: 'parse' }])
    expect(message).toContain('saved as a backup')
    expect(message).toContain('lights.json')
  })

  it('reports a file left in place with how to get it back', () => {
    const messages = configRecoveryMessages([
      { fileName: 'prefs.json', reason: 'parse', leftInPlace: true },
    ])
    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain('prefs.json')
    expect(messages[0]).toMatch(/relaunch/i)
    expect(messages[0]).not.toContain('backup')
  })

  it('reports a file locked at launch as unread with defaults in use', () => {
    const messages = configRecoveryMessages([
      { fileName: 'prefs.json', reason: 'locked', leftInPlace: true },
    ])
    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain('prefs.json')
    expect(messages[0]).toMatch(/locked by another program/)
    expect(messages[0]).toContain('defaults are in use')
    expect(messages[0]).not.toMatch(/invalid|Repair it/)
  })

  it('reports a repaired file as keeping everything but the reset values', () => {
    const messages = configRecoveryMessages([
      { fileName: 'prefs.json', reason: 'repaired', message: 'Reset to default: clockRate' },
    ])
    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain('Everything else was kept')
    expect(messages[0]).toContain('clockRate')
    expect(messages[0]).not.toContain('backup')
  })

  it('reports dropped keys as unused by this version, apart from reset values', () => {
    const messages = configRecoveryMessages([
      { fileName: 'lightsLayout.json', reason: 'keysDropped', message: 'frontLights[0].spin' },
      {
        fileName: 'lightsLayout.json',
        reason: 'repaired',
        message: 'frontLights[1].channels.red',
      },
    ])
    expect(messages).toEqual([
      expect.stringContaining('went back to their defaults'),
      expect.stringMatching(/this version does not use.*frontLights\[0\]\.spin/),
    ])
    expect(messages[1]).not.toContain('defaults')
  })

  it('reports a removed entry as removed, apart from dropped keys', () => {
    const messages = configRecoveryMessages([
      {
        fileName: 'accessories.json',
        reason: 'entriesRemoved',
        message: 'Dropped an accessory that could not be read: accessories[0].channels',
      },
      { fileName: 'lightsLayout.json', reason: 'keysDropped', message: 'frontLights[0].spin' },
    ])
    expect(messages).toHaveLength(2)
    const removed = messages.find((m) => m.includes('accessories.json'))
    expect(removed).toMatch(/could not be read and were removed/)
    expect(removed).not.toMatch(/Every setting was kept|does not use/)
    expect(removed).not.toContain('spin')
  })

  it('reports the repairs to a newer version file as read here and left on disk', () => {
    const messages = configRecoveryMessages([
      {
        fileName: 'lights.json',
        reason: 'keysDropped',
        message: 'lights[0].futureField is not a fixture field',
        keptOnDisk: true,
      },
      {
        fileName: 'lights.json',
        reason: 'repaired',
        message: 'lights[0].channels.blue',
        keptOnDisk: true,
      },
      { fileName: 'lights.json', reason: 'newerVersion' },
    ])
    const repairs = messages.filter((m) => m.includes('futureField') || m.includes('blue'))
    expect(repairs).toHaveLength(1)
    expect(repairs[0]).toContain('kept as it is')
    expect(repairs[0]).not.toMatch(/removed|went back/)
  })

  it('reports values held at a safe value and keeps the rest', () => {
    const messages = configRecoveryMessages([
      { fileName: 'prefs.json', reason: 'failedClosed', message: 'level set to 0' },
    ])
    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain('safe value')
    expect(messages[0]).toContain('level set to 0')
    expect(messages[0]).toContain('Everything else was kept')
    expect(messages[0]).not.toMatch(/backup|defaults/)
  })

  it('reports a value held safe in a newer version file as read here and left on disk', () => {
    const messages = configRecoveryMessages([
      {
        fileName: 'prefs.json',
        reason: 'failedClosed',
        message: 'level set to 0',
        keptOnDisk: true,
      },
    ])
    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain('kept as it is')
    expect(messages[0]).toContain('level set to 0')
  })

  it('reports a file from a newer version as in use and not saved to', () => {
    const messages = configRecoveryMessages([{ fileName: 'prefs.json', reason: 'newerVersion' }])
    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain('newer version')
    expect(messages[0]).toContain('prefs.json')
    expect(messages[0]).not.toContain('backup')
  })

  it('reports a newer version file this version cannot read as kept, with defaults in use', () => {
    const messages = configRecoveryMessages([
      { fileName: 'lightsLayout.json', reason: 'newerVersion', leftInPlace: true },
    ])
    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain('cannot read')
    expect(messages[0]).toContain('defaults are in use')
    expect(messages[0]).toContain('lightsLayout.json')
    expect(messages[0]).not.toMatch(/relaunch/i)
  })

  it('reports a link to a missing file as using defaults until the file is back', () => {
    const messages = configRecoveryMessages([
      { fileName: 'dmxRigs.json', reason: 'linkTargetMissing', leftInPlace: true },
    ])
    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain('dmxRigs.json')
    expect(messages[0]).toMatch(/link to a file that is missing/)
    expect(messages[0]).not.toContain('moved aside')
  })

  it('reports a loop of links as using defaults with changes unsaved', () => {
    const messages = configRecoveryMessages([
      { fileName: 'prefs.json', reason: 'linkLoop', leftInPlace: true },
    ])
    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain('prefs.json')
    expect(messages[0]).toMatch(/link that loops/)
    expect(messages[0]).toMatch(/not saved/)
    expect(messages[0]).not.toMatch(/invalid|moved aside/)
  })

  it('names a file recovered for a reason it does not know without claiming defaults', () => {
    const fromMain: ConfigRecoveryFile[] = JSON.parse(
      '[{ "fileName": "prefs.json", "reason": "rewritten" }]',
    )

    const messages = configRecoveryMessages(fromMain)

    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain('prefs.json')
    expect(messages[0]).not.toMatch(/default/i)
  })

  it('gives each kind its own message when both happened', () => {
    expect(
      configRecoveryMessages([
        { fileName: 'lights.json', reason: 'schema' },
        { fileName: 'prefs.json', reason: 'repaired' },
      ]),
    ).toHaveLength(2)
  })
})
