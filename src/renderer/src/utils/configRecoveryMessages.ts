import type { ConfigCorruptInfo } from '../../../services/configuration/configCorruptTypes'
import { createLogger } from '../../../shared/logger'

const log = createLogger('configRecoveryMessages')

/** A stored settings file the main process could not use as it was, and what it did about it. */
export type ConfigRecoveryFile = Omit<ConfigCorruptInfo, 'filePath'>

type RecoveryKind =
  | 'replaced'
  | 'leftInPlace'
  | 'locked'
  | 'missingTarget'
  | 'linkLoop'
  | 'repaired'
  | 'failedClosed'
  | 'keysDropped'
  | 'entriesRemoved'
  | 'readDifferently'
  | 'newer'
  | 'newerUnreadable'
  | 'unrecognised'

function recoveryKind(file: ConfigRecoveryFile): RecoveryKind {
  const reason = file.reason
  switch (reason) {
    case 'read':
    case 'parse':
    case 'schema':
      return file.leftInPlace === true ? 'leftInPlace' : 'replaced'
    case 'repaired':
    case 'failedClosed':
    case 'keysDropped':
    case 'entriesRemoved':
      return file.keptOnDisk === true ? 'readDifferently' : reason
    case 'locked':
      return 'locked'
    case 'linkLoop':
      return 'linkLoop'
    case 'newerVersion':
      return file.leftInPlace === true ? 'newerUnreadable' : 'newer'
    case 'linkTargetMissing':
      return 'missingTarget'
    default: {
      // A reason main adds fails this check at compile time. One outside the union at run time
      // is named with a message that claims nothing about defaults.
      const unrecognised: never = reason
      log.warn(`${file.fileName} was recovered for an unknown reason: ${String(unrecognised)}`)
      return 'unrecognised'
    }
  }
}

/** Each kind's message in the order they are shown, and whether it lists each file's details. */
const RECOVERY_MESSAGES: ReadonlyArray<{ kind: RecoveryKind; text: string; details: boolean }> = [
  {
    kind: 'replaced',
    text: 'A local settings file was invalid. Defaults were restored and your original file was saved as a backup.',
    details: false,
  },
  {
    kind: 'leftInPlace',
    text: 'A local settings file was invalid and could not be moved aside, so defaults are in use. Repair it and relaunch to load it, or leave it and the next save moves it aside.',
    details: false,
  },
  {
    kind: 'locked',
    text: 'A local settings file is locked by another program or cannot be read, so defaults are in use. The next change loads it once it can be read, or moves it aside if it still cannot.',
    details: false,
  },
  {
    kind: 'missingTarget',
    text: 'A local settings file is a link to a file that is missing, so defaults are in use. Restore the file and relaunch to load it, or leave it and the next save writes it.',
    details: false,
  },
  {
    kind: 'linkLoop',
    text: 'A local settings file is a link that loops, so defaults are in use and changes are not saved. Point the link at the file and relaunch to load it.',
    details: false,
  },
  {
    kind: 'repaired',
    text: 'Some saved settings were invalid and went back to their defaults. Everything else was kept.',
    details: true,
  },
  {
    kind: 'failedClosed',
    text: 'Some saved settings were invalid and were set to a safe value until you change them. Everything else was kept.',
    details: true,
  },
  {
    kind: 'keysDropped',
    text: 'Some saved settings held entries this version does not use, and they were removed. Every setting was kept.',
    details: true,
  },
  {
    kind: 'entriesRemoved',
    text: 'Some saved entries could not be read and were removed. Everything else was kept.',
    details: true,
  },
  {
    kind: 'readDifferently',
    text: 'A settings file saved by a newer version of Photonics holds values this version reads differently. The file is kept as it is.',
    details: true,
  },
  {
    kind: 'newer',
    text: 'A settings file was saved by a newer version of Photonics. Its settings are in use, but changes are not saved while this version runs.',
    details: false,
  },
  {
    kind: 'newerUnreadable',
    text: 'A settings file was saved by a newer version of Photonics that this version cannot read, so defaults are in use. The file is kept as it is and changes are not saved while this version runs.',
    details: false,
  },
  {
    kind: 'unrecognised',
    text: 'A local settings file could not be used as it was saved.',
    details: true,
  },
]

/** What to tell the user about settings files recovered at startup, one message per kind. */
export function configRecoveryMessages(files: readonly ConfigRecoveryFile[]): string[] {
  const classified = files.map((file) => ({ file, kind: recoveryKind(file) }))
  return RECOVERY_MESSAGES.flatMap(({ kind, text, details }) => {
    const ofKind = classified.filter((entry) => entry.kind === kind).map((entry) => entry.file)
    if (ofKind.length === 0) return []
    const list = ofKind
      .map((f) => (details && f.message ? `${f.fileName}: ${f.message}` : f.fileName))
      .join(', ')
    return [`${text} (${list})`]
  })
}
