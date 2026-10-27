/**
 * Renderer-supplied IPC payloads MUST be treated as `unknown`. Validators return a
 * `ValidationResult<T>` whose success value is assignable to the corresponding
 * `IpcInvokeMap[Channel]['request']` for the channel that uses them. When you change a request type
 * in `ipcTypes.ts`, update the matching validator's return type so the contract stays narrow.
 *
 * The validators live in one module per payload family under `ipc/validation/`. This barrel is the
 * import surface for handlers, so a handler pulls every validator it needs from one place.
 */

export type { ValidationResult } from './validation/primitives'
export {
  isPlainObject,
  isNonEmptyString,
  validateHost,
  validateNumberInRange,
  validateStringUnion,
  validateOptionalStringArray,
} from './validation/primitives'

export type {
  YargAudioMotionSelectionMode,
  CueGroupSelectionMode,
  StageKitPriority,
} from './validation/cueValidation'
export {
  validateMotionSelectionMode,
  validateCueGroupSelectionMode,
  validateStageKitPriority,
  validateCueType,
  validateTestEffectPayload,
  validateSimulationContextPayload,
  validateInstrumentNotePayload,
  validateStarPowerPayload,
  validateAudioCueType,
  validateCueRefPayload,
  validateDisabledCuesMap,
  validatePreferredCueList,
  validateCueDomain,
  validateCueGroupWeightsPayload,
} from './validation/cueValidation'

export {
  validateSenderId,
  validateRigMirrorFlag,
  validateRigOutputs,
  validateSerialDevicePath,
  validateSenderEnablePayload,
  validateStoredArtNetConfig,
  validateStoredSacnConfig,
  validateMasterOutputPayload,
} from './validation/senderValidation'

export {
  validateLightingConfiguration,
  validateDmxRigPayload,
  validateDmxFixturesArray,
  validateRigId,
} from './validation/fixtureValidation'

export {
  validateNodeCueSavePayload,
  validateEffectSavePayload,
  validateCueTypesPayload,
  validateCueFilePath,
  validateCueFileCheckPayload,
  validateImportPickMode,
} from './validation/cueFileValidation'

export { validateOpenablePath, validatePathUnderAllowedRoots } from './validation/pathValidation'

export { validatePreferencesPayload } from './validation/prefsValidation'
export { validateDmxAccessoriesPayload } from './validation/accessoryValidation'
export { validatePreferencesSave } from './validation/prefsSaveValidation'

export {
  validateAudioConfigPayload,
  validateAudioGameModePayload,
} from '../../shared/audioValidation'
