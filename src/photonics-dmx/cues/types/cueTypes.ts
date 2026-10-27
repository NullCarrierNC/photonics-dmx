/**
 * The cue data frame and cue catalogue, re-exported so every consumer keeps one import path.
 */

export {
  BEAT_TYPES,
  PAUSE_STATES,
  PLATFORM_VALUES,
  POST_PROCESSING_VALUES,
  SCENE_VALUES,
  SONG_SECTIONS,
  STROBE_STATES,
  VENUE_SIZES,
  defaultCueData,
} from './cueData'
export type { Beat, CueData, PostProcessing, SongSection, StrobeState } from './cueData'

export {
  CueType,
  MENU_SIDE_CUE_TYPES,
  NON_DRIVING_CUE_TYPES,
  STAR_POWER_CUE_TYPES,
  STROBE_CUE_TYPES,
  chopSpeed,
  cueTypeToStrobeSlot,
  isCueType,
  isHandlerOwnedCueType,
  isKeyframeCueType,
  isNonDrivingCueType,
  isStarPowerCueType,
  isStrobeCueType,
  lightingCueMap,
  runsOverLook,
  startsLook,
  strobeCueTypeOf,
  strobeStateOf,
} from './cueTypeCatalog'
export type { MotionCueRef, StrobeSlot, StrobeSpeedSlot } from './cueTypeCatalog'

export { CueTypeDescriptions, getCueTypeFromId } from './cueTypeDescriptions'

export {
  isLedOn,
  ledAggregateMask,
  ledBankNibbleAt,
  ledBanksEqual,
  ledColorAt,
  positionsToMask,
} from './ledBanks'

export {
  isPlayerStarPowerActive,
  isStarPowerActive,
  isStarPowerPlayer,
  parsePlayerStarPowerProperty,
  parseStarPowerEvent,
  PLAYER_STAR_POWER_PROPERTIES,
  PLAYER_STAR_POWER_READS,
  playerStarPowerProperty,
  STAR_POWER_PLAYERS,
  starPowerActiveEqual,
  starPowerEdges,
  starPowerPercent,
} from './starPower'
export type { StarPowerEvent, StarPowerPlayer } from './starPower'

export {
  DRUM_NOTE_MAP,
  DrumNoteType,
  INSTRUMENT_NOTE_MAP,
  InstrumentNoteType,
  isInstrumentEventTriggered,
  isVocalActive,
} from './noteEvents'
export type { DrumNote, InstrumentNote } from './noteEvents'
