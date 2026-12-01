/**
 * IPC channel definitions
 * Use these constants in both main (handlers) and renderer (ipcApi)
 */

// ---- Node cues ----
export const NODE_CUES = {
  SET_DEBUG: 'node-cues:set-debug',
  WATCH_EXECUTION: 'node-cues:watch-execution',
  LIST: 'node-cues:list',
  RELOAD: 'node-cues:reload',
  READ: 'node-cues:read',
  SAVE: 'node-cues:save',
  DELETE: 'node-cues:delete',
  VALIDATE: 'node-cues:validate',
  GET_CUE_TYPES: 'node-cues:get-cue-types',
  IMPORT_PICK: 'node-cues:import-pick',
  EXPORT: 'node-cues:export',
} as const

// ---- Effects ----
export const EFFECTS = {
  LIST: 'effects:list',
  RELOAD: 'effects:reload',
  READ: 'effects:read',
  SAVE: 'effects:save',
  DELETE: 'effects:delete',
  VALIDATE: 'effects:validate',
  IMPORT_PICK: 'effects:import-pick',
  EXPORT: 'effects:export',
} as const

// ---- Rigs (import / export) ----
export const RIGS = {
  EXPORT: 'rigs:export',
  IMPORT_PICK: 'rigs:import-pick',
} as const

// ---- Window ----
export const WINDOW = {
  OPEN_CUE_EDITOR: 'open-cue-editor-window',
  OPEN_AUDIO_PREVIEW: 'open-audio-preview-window',
  CLOSE_AUDIO_PREVIEW: 'close-audio-preview-window',
  OPEN_DMX_PREVIEW: 'open-dmx-preview-window',
  CLOSE_DMX_PREVIEW: 'close-dmx-preview-window',
  /** Which pop-out windows are open. */
  GET_POP_OUTS: 'window:get-pop-outs',
} as const

// ---- Shell ----
export const SHELL = {
  SHOW_ITEM_IN_FOLDER: 'shell:showItemInFolder',
  OPEN_PATH: 'shell:openPath',
} as const

// ---- Notices ----
/** The website notice feed: release notes, advisories and news. */
export const NOTICES = {
  GET_STATE: 'notices:get-state',
  CHECK_NOW: 'notices:check-now',
  MARK_READ: 'notices:mark-read',
  OPEN_LINK: 'notices:open-link',
  GET_IMAGE: 'notices:get-image',
  SET_ENABLED: 'notices:set-enabled',
} as const

// ---- Lifecycle ----
/** Controller-manager runtime lifecycle channels (used by renderer to disable actions outside `running`). */
export const LIFECYCLE = {
  GET_PHASE: 'lifecycle:get-phase',
  /** Re-run controller initialization after it failed, so the user can recover without relaunching. */
  RETRY_INIT: 'lifecycle:retry-init',
} as const

// ---- Cue / listeners ----
export const CUE = {
  DISABLE_YARG: 'disable-yarg',
  DISABLE_RB3: 'disable-rb3',
  RB3E_GET_MODE: 'rb3e-get-mode',
  RB3E_GET_STATS: 'rb3e-get-stats',
  GET_PACKET_FORMAT_WARNINGS: 'get-packet-format-warnings',
  GET_YARG_CUE_LIFETIME: 'get-yarg-cue-lifetime',
  YARG_LISTENER_ENABLED: 'yarg-listener-enabled',
  YARG_LISTENER_DISABLED: 'yarg-listener-disabled',
  RB3E_LISTENER_ENABLED: 'rb3e-listener-enabled',
  RB3E_LISTENER_DISABLED: 'rb3e-listener-disabled',
  SET_LISTEN_CUE_DATA: 'set-listen-cue-data',
} as const

// ---- Light / senders / simulation ----
export const LIGHT = {
  SENDER_ENABLE: 'sender-enable',
  SENDER_DISABLE: 'sender-disable',
  GET_SYSTEM_STATUS: 'get-system-status',
  GET_CUE_GROUPS: 'get-cue-groups',
  GET_NETWORK_INTERFACES: 'get-network-interfaces',
  START_TEST_EFFECT: 'start-test-effect',
  START_RB3_TEST_EFFECT: 'start-rb3-test-effect',
  SET_RB3_SIM_LED_STATE: 'set-rb3-sim-led-state',
  STOP_TEST_EFFECT: 'stop-test-effect',
  SIMULATE_BEAT: 'simulate-beat',
  SIMULATE_KEYFRAME: 'simulate-keyframe',
  SIMULATE_MEASURE: 'simulate-measure',
  SIMULATE_INSTRUMENT_NOTE: 'simulate-instrument-note',
  SIMULATE_STAR_POWER: 'simulate-star-power',
  SIMULATE_POST_PROCESSING: 'simulate-post-processing',
  GET_AVAILABLE_CUES: 'get-available-cues',
  GET_AVAILABLE_AUDIO_CUES: 'get-available-audio-cues',
  GET_AVAILABLE_RB3_CUES: 'get-available-rb3-cues',
  GET_AUDIO_CUE_GROUPS: 'get-audio-cue-groups',
  GET_CUE_SOURCE_GROUP: 'get-cue-source-group',
  SET_CUE_CONSISTENCY_WINDOW: 'set-cue-consistency-window',
  GET_CUE_CONSISTENCY_WINDOW: 'get-cue-consistency-window',
  GET_MOTION_CUE_MIN_HOLD_MS: 'get-motion-cue-min-hold-ms',
  SET_MOTION_CUE_MIN_HOLD_MS: 'set-motion-cue-min-hold-ms',
  GET_AUDIO_MOTION_CUE_MIN_HOLD_MS: 'get-audio-motion-cue-min-hold-ms',
  SET_AUDIO_MOTION_CUE_MIN_HOLD_MS: 'set-audio-motion-cue-min-hold-ms',
  GET_YARG_FALLBACK_CUE_TIME_MS: 'get-yarg-fallback-cue-time-ms',
  SET_YARG_FALLBACK_CUE_TIME_MS: 'set-yarg-fallback-cue-time-ms',
  GET_YARG_CUE_MAX_LIFETIME_MS: 'get-yarg-cue-max-lifetime-ms',
  SET_YARG_CUE_MAX_LIFETIME_MS: 'set-yarg-cue-max-lifetime-ms',
  GET_MOTION_CUE_PROBABILITY_PERCENT: 'get-motion-cue-probability-percent',
  SET_MOTION_CUE_PROBABILITY_PERCENT: 'set-motion-cue-probability-percent',
  GET_AUDIO_MOTION_CUE_PROBABILITY_PERCENT: 'get-audio-motion-cue-probability-percent',
  SET_AUDIO_MOTION_CUE_PROBABILITY_PERCENT: 'set-audio-motion-cue-probability-percent',
  GET_RB3_MOTION_CUE_PROBABILITY_PERCENT: 'get-rb3-motion-cue-probability-percent',
  SET_RB3_MOTION_CUE_PROBABILITY_PERCENT: 'set-rb3-motion-cue-probability-percent',
  GET_RB3_MOTION_CUE_MIN_HOLD_MS: 'get-rb3-motion-cue-min-hold-ms',
  SET_RB3_MOTION_CUE_MIN_HOLD_MS: 'set-rb3-motion-cue-min-hold-ms',
  GET_RB3_MOTION_CUE_DURATION: 'get-rb3-motion-cue-duration',
  SET_RB3_MOTION_CUE_DURATION: 'set-rb3-motion-cue-duration',
  GET_RB3_LIGHTING_SWITCH_TIMER: 'get-rb3-lighting-switch-timer',
  SET_RB3_LIGHTING_SWITCH_TIMER: 'set-rb3-lighting-switch-timer',
  SET_CUE_GROUP_SELECTION_MODE: 'set-cue-group-selection-mode',
  GET_CUE_GROUP_SELECTION_MODE: 'get-cue-group-selection-mode',
  SET_RB3_CUE_GROUP_SELECTION_MODE: 'set-rb3-cue-group-selection-mode',
  GET_RB3_CUE_GROUP_SELECTION_MODE: 'get-rb3-cue-group-selection-mode',
  GET_CONSISTENCY_STATUS: 'get-consistency-status',
  GET_YARG_MOTION_CUE_GROUPS: 'get-yarg-motion-cue-groups',
  GET_AUDIO_MOTION_CUE_GROUPS: 'get-audio-motion-cue-groups',
  GET_RB3_CUE_GROUPS: 'get-rb3-cue-groups',
  GET_RB3_MOTION_CUE_GROUPS: 'get-rb3-motion-cue-groups',
  GET_AVAILABLE_YARG_MOTION_CUES: 'get-available-yarg-motion-cues',
  GET_AVAILABLE_AUDIO_MOTION_CUES: 'get-available-audio-motion-cues',
  GET_AVAILABLE_RB3_MOTION_CUES: 'get-available-rb3-motion-cues',
  GET_YARG_MOTION_GROUP_SELECTION_MODE: 'get-yarg-motion-group-selection-mode',
  SET_YARG_MOTION_GROUP_SELECTION_MODE: 'set-yarg-motion-group-selection-mode',
  GET_AUDIO_MOTION_GROUP_SELECTION_MODE: 'get-audio-motion-group-selection-mode',
  SET_AUDIO_MOTION_GROUP_SELECTION_MODE: 'set-audio-motion-group-selection-mode',
  GET_RB3_MOTION_GROUP_SELECTION_MODE: 'get-rb3-motion-group-selection-mode',
  SET_RB3_MOTION_GROUP_SELECTION_MODE: 'set-rb3-motion-group-selection-mode',
  START_YARG_MOTION_CUE_SIMULATION: 'start-yarg-motion-cue-simulation',
  START_AUDIO_MOTION_CUE_SIMULATION: 'start-audio-motion-cue-simulation',
  GET_RUNNING_MOTION_CUE: 'get-running-motion-cue',
  START_RB3_MOTION_CUE_SIMULATION: 'start-rb3-motion-cue-simulation',
  STOP_MOTION_CUE_SIMULATION: 'stop-motion-cue-simulation',
  UPDATE_SACN_CONFIG: 'update-sacn-config',
  UPDATE_ARTNET_CONFIG: 'update-artnet-config',
  UPDATE_ENTTEC_CONFIG: 'update-enttec-config',
  GET_MASTER_OUTPUT: 'get-master-output',
  SET_MASTER_OUTPUT: 'set-master-output',
  CONSOLE_ENABLE: 'console-enable',
  GET_CONSOLE_ACTIVE: 'get-console-active',
  CONSOLE_DISABLE: 'console-disable',
  CONSOLE_SEND_DMX: 'console-send-dmx',
  CONSOLE_SET_FIXTURE_CONFIG: 'console-set-fixture-config',
  GET_ACCESSORY_STATES: 'get-accessory-states',
  TEST_ACCESSORY: 'test-accessory',
  ACCESSORY_KEY_EDGE: 'accessory-key-edge',
} as const

// ---- Config ----
export const CONFIG = {
  GET_LIGHT_LIBRARY: 'get-light-library',
  GET_MY_LIGHTS: 'get-my-lights',
  SAVE_MY_LIGHTS: 'save-my-lights',
  GET_ACCESSORIES: 'get-accessories',
  SAVE_ACCESSORIES: 'save-accessories',
  GET_DMX_RIGS: 'get-dmx-rigs',
  GET_DMX_RIG: 'get-dmx-rig',
  GET_ACTIVE_RIGS: 'get-active-rigs',
  SAVE_DMX_RIG: 'save-dmx-rig',
  DELETE_DMX_RIG: 'delete-dmx-rig',
  GET_APP_VERSION: 'get-app-version',
  GET_VALIDATION_ERRORS: 'get-validation-errors',
  /** Drain buffered config file parse/schema recovery events (see Phase 3). */
  GET_CORRUPT_RECOVERY_EVENTS: 'get-corrupt-recovery-events',
  GET_PREFS: 'get-prefs',
  SAVE_PREFS: 'save-prefs',
  GET_ENABLED_CUE_GROUPS: 'get-enabled-cue-groups',
  SET_ENABLED_CUE_GROUPS: 'set-enabled-cue-groups',
  GET_CLOCK_RATE: 'get-clock-rate',
  SET_CLOCK_RATE: 'set-clock-rate',
  GET_AUDIO_CONFIG: 'get-audio-config',
  SAVE_AUDIO_CONFIG: 'save-audio-config',
  GET_AUDIO_ENABLED: 'get-audio-enabled',
  SET_AUDIO_ENABLED: 'set-audio-enabled',
  GET_ENABLED_AUDIO_CUE_GROUPS: 'get-enabled-audio-cue-groups',
  SET_ENABLED_AUDIO_CUE_GROUPS: 'set-enabled-audio-cue-groups',
  GET_DISABLED_YARG_CUES: 'get-disabled-yarg-cues',
  SET_DISABLED_YARG_CUES: 'set-disabled-yarg-cues',
  GET_PREFERRED_YARG_CUES: 'get-preferred-yarg-cues',
  SET_PREFERRED_YARG_CUES: 'set-preferred-yarg-cues',
  GET_CUE_GROUP_WEIGHTS: 'get-cue-group-weights',
  SET_CUE_GROUP_WEIGHTS: 'set-cue-group-weights',
  GET_DISABLED_AUDIO_CUES: 'get-disabled-audio-cues',
  SET_DISABLED_AUDIO_CUES: 'set-disabled-audio-cues',
  GET_ENABLED_YARG_MOTION_CUE_GROUPS: 'get-enabled-yarg-motion-cue-groups',
  SET_ENABLED_YARG_MOTION_CUE_GROUPS: 'set-enabled-yarg-motion-cue-groups',
  GET_DISABLED_YARG_MOTION_CUES: 'get-disabled-yarg-motion-cues',
  SET_DISABLED_YARG_MOTION_CUES: 'set-disabled-yarg-motion-cues',
  GET_ENABLED_AUDIO_MOTION_CUE_GROUPS: 'get-enabled-audio-motion-cue-groups',
  SET_ENABLED_AUDIO_MOTION_CUE_GROUPS: 'set-enabled-audio-motion-cue-groups',
  GET_DISABLED_AUDIO_MOTION_CUES: 'get-disabled-audio-motion-cues',
  SET_DISABLED_AUDIO_MOTION_CUES: 'set-disabled-audio-motion-cues',
  GET_ENABLED_RB3_CUE_GROUPS: 'get-enabled-rb3-cue-groups',
  SET_ENABLED_RB3_CUE_GROUPS: 'set-enabled-rb3-cue-groups',
  GET_DISABLED_RB3_CUES: 'get-disabled-rb3-cues',
  SET_DISABLED_RB3_CUES: 'set-disabled-rb3-cues',
  GET_ENABLED_RB3_MOTION_CUE_GROUPS: 'get-enabled-rb3-motion-cue-groups',
  SET_ENABLED_RB3_MOTION_CUE_GROUPS: 'set-enabled-rb3-motion-cue-groups',
  GET_DISABLED_RB3_MOTION_CUES: 'get-disabled-rb3-motion-cues',
  SET_DISABLED_RB3_MOTION_CUES: 'set-disabled-rb3-motion-cues',
  GET_AUDIO_REACTIVE_CUES: 'get-audio-reactive-cues',
  SET_ACTIVE_AUDIO_CUE: 'set-active-audio-cue',
  GET_AUDIO_GAME_MODE: 'get-audio-game-mode',
  SET_AUDIO_GAME_MODE: 'set-audio-game-mode',
  GET_MOTION_ENABLED: 'get-motion-enabled',
  SET_MOTION_ENABLED: 'set-motion-enabled',
  GET_ACTIVE_AUDIO_MOTION_CUE: 'get-active-audio-motion-cue',
  SET_ACTIVE_AUDIO_MOTION_CUE: 'set-active-audio-motion-cue',
  GET_ACTIVE_YARG_MOTION_CUE: 'get-active-yarg-motion-cue',
  SET_ACTIVE_YARG_MOTION_CUE: 'set-active-yarg-motion-cue',
  GET_ACTIVE_RB3_MOTION_CUE: 'get-active-rb3-motion-cue',
  SET_ACTIVE_RB3_MOTION_CUE: 'set-active-rb3-motion-cue',
  GET_STAGE_KIT_PRIORITY: 'get-stage-kit-priority',
  SET_STAGE_KIT_PRIORITY: 'set-stage-kit-priority',
} as const

/**
 * Handle/invoke channel names merged by KEY for lookup convenience. Groups share key names
 * (LIST, EXPORT, SENDER_ENABLE, ...), so later spreads shadow earlier entries and this object's
 * VALUES are an incomplete channel set. Any complete-set consumer (e.g. the preload's runtime
 * allowlist) must use ALL_INVOKE_CHANNELS instead.
 */
export const CHANNELS = {
  ...NODE_CUES,
  ...EFFECTS,
  ...RIGS,
  ...WINDOW,
  ...SHELL,
  ...NOTICES,
  ...LIFECYCLE,
  ...CUE,
  ...LIGHT,
  ...CONFIG,
} as const

/** Every invokable channel group. Kept next to CHANNELS so a new group is added to both. */
const INVOKE_CHANNEL_GROUPS = [
  NODE_CUES,
  EFFECTS,
  RIGS,
  WINDOW,
  SHELL,
  NOTICES,
  LIFECYCLE,
  CUE,
  LIGHT,
  CONFIG,
] as const

/** The complete, collision-proof set of invoke channel VALUES (union across all groups). */
export const ALL_INVOKE_CHANNELS: readonly string[] = INVOKE_CHANNEL_GROUPS.flatMap((group) =>
  Object.values(group),
)

/**
 * Every renderer-to-main fire-and-forget channel, the keys of IpcSendMap. The preload forwards
 * `send` on these alone, so an invoke-only channel cannot be sent to.
 */
export const ALL_SEND_CHANNELS = [CUE.SET_LISTEN_CUE_DATA, LIGHT.CONSOLE_SEND_DMX] as const

/** Main process -> renderer (one-way send). Use when main calls webContents.send(). */
export const RENDERER_RECEIVE = {
  SENDER_START_FAILED: 'sender-start-failed',
  SENDER_ERROR: 'sender-error',
  SENDER_NETWORK_ERROR: 'sender-network-error',
  /**
   * A network sender's frames stopped reaching the network while it stays on, or started reaching
   * it again, or it went off with the failure still open.
   */
  SENDER_NETWORK_STATE: 'sender-network-state',
  YARG_ERROR: 'yarg-error',
  RB3_ERROR: 'rb3-error',
  /** Audio stayed off for a reason no switch press answered, such as a refused restore. */
  AUDIO_ERROR: 'audio-error',
  CONTROLLERS_RESTARTED: 'controllers-restarted',
  /**
   * A DMX rig was saved or deleted, so every window reads the rigs again. Sent before the restart
   * the write may start, and whether or not that restart succeeds.
   */
  DMX_RIGS_CHANGED: 'dmx-rigs:changed',
  /** Main wrote the light templates, so every window holding them takes the list it carries. */
  MY_LIGHTS_CHANGED: 'my-lights:changed',
  /**
   * A settings file recovery happened while the app runs. Collect it with
   * GET_CORRUPT_RECOVERY_EVENTS.
   */
  CONFIG_RECOVERY_QUEUED: 'config:recovery-queued',
  /** The notices to show changed: a check, one read, or notices turned on or off. */
  NOTICES_CHANGED: 'notices:changed',
  /**
   * Help, Check for Updates was chosen, so the main window shows its Notifications page and, once
   * it shows, checks for notices.
   */
  NOTICES_OPEN_PAGE: 'notices:open-page',
  /**
   * The packet format warnings main holds changed: YARG or RB3E is sending a format this build
   * does not recognise, or its stream reads again, or its listener stopped.
   */
  PACKET_FORMAT_WARNINGS: 'listener:packet-format-warnings',
  /**
   * Blackout was latched or released by a writer other than the sidebar, so every window can
   * follow. Main holds the authoritative state but answers SET_MASTER_OUTPUT only to the caller,
   * and the blackout shortcut writes from any window and from the main process itself.
   */
  MASTER_OUTPUT_CHANGED: 'master-output:changed',
  /**
   * Broadcast after SAVE_PREFS so all windows rebind the blackout shortcut (Preferences → all
   * windows). Carries the resolved key and scope together, since SAVE_PREFS takes a partial and a
   * window that missed an earlier change would otherwise apply half of this one.
   */
  BLACKOUT_SHORTCUT_CHANGED: 'blackout-shortcut:changed',
  /** The DMX accessory list was saved, so every window reads the new one. */
  ACCESSORIES_CHANGED: 'accessories:changed',
  /** An accessory started or ended a burst or cooldown. */
  ACCESSORY_STATES_CHANGED: 'accessories:states-changed',
  AUDIO_ENABLE: 'audio:enable',
  AUDIO_DISABLE: 'audio:disable',
  /** Broadcast after SET_AUDIO_ENABLED so all windows sync Enable Audio UI. */
  AUDIO_ENABLED_CHANGED: 'audio:enabled-changed',
  /** Broadcast on every YARG or RB3 listener start and stop, whatever caused it. */
  LISTENER_ENABLED_CHANGED: 'listener:enabled-changed',
  AUDIO_CONFIG_UPDATE: 'audio:config-update',
  AUDIO_GAME_MODE_UPDATE: 'audio:game-mode-update',
  /** YARG enabled groups or per-cue disables changed (Preferences or a cue save, all windows). */
  YARG_CUE_GROUPS_CHANGED: 'yarg:cue-groups-changed',
  /** Enabled audio cue groups or per-cue disables changed (Preferences → all windows). */
  AUDIO_CUE_GROUPS_CHANGED: 'audio:cue-groups-changed',
  /** YARG motion enabled groups or per-cue disables changed (Preferences → all windows). */
  YARG_MOTION_CUE_GROUPS_CHANGED: 'yarg-motion:cue-groups-changed',
  /** Audio motion enabled groups or per-cue disables changed (Preferences → all windows). */
  AUDIO_MOTION_CUE_GROUPS_CHANGED: 'audio-motion:cue-groups-changed',
  /** RB3 enabled groups or per-cue disables changed (Preferences → all windows). */
  RB3_CUE_GROUPS_CHANGED: 'rb3:cue-groups-changed',
  /** RB3 motion enabled groups or per-cue disables changed (Preferences → all windows). */
  RB3_MOTION_CUE_GROUPS_CHANGED: 'rb3-motion:cue-groups-changed',
  /** Global motion master toggle changed (YARG + audio motion handlers). */
  MOTION_ENABLED_CHANGED: 'motion:enabled-changed',
  /** Active audio motion program changed (manual/auto selection result). */
  AUDIO_MOTION_CUE_CHANGE: 'audio-motion:cue-active-change',
  /** Active YARG motion program changed (manual/auto selection result). */
  YARG_MOTION_CUE_CHANGE: 'yarg-motion:cue-active-change',
  /** Active RB3 motion program changed (manual/auto selection result). */
  RB3_MOTION_CUE_CHANGE: 'rb3-motion:cue-active-change',
  /** RB3 game-mode primary cue group changed (main process → renderer). */
  RB3_GAME_MODE_CUE_CHANGE: 'rb3:game-mode-cue-change',
  /** RB3 game-mode primary-cue switch window (deadline + pending Light-1 edge) for countdown UI. */
  RB3_GAME_MODE_DEADLINE: 'rb3:game-mode-deadline',
  /** YARG max cue time window (deadline + pending beat) for countdown UI. */
  YARG_CUE_LIFETIME_DEADLINE: 'yarg:cue-lifetime-deadline',
  /** Game Mode primary cue changed (main process → renderer). */
  AUDIO_GAME_MODE_CUE_CHANGE: 'audio:game-mode-cue-change',
  /** Game Mode next-cue switch window (deadline + pending beat) for countdown UI. */
  AUDIO_GAME_MODE_DEADLINE: 'audio:game-mode-deadline',
  /** Strobe cue firing state (main process → renderer, on transitions). */
  AUDIO_STROBE_STATE: 'audio:strobe-state',
  /** Mirrored AudioLightingData for Audio Preview window (main process → single target window). */
  AUDIO_DATA_MIRROR: 'audio:data-mirror',
  /** Which pop-out windows are open, after one opens or closes. */
  POP_OUTS_CHANGED: 'window:pop-outs-changed',
  CUE_STATE_UPDATE: 'cue-state-update',
  DMX_VALUES: 'dmx-values',
  CUE_HANDLED: 'cue-handled',
  NODE_CUES_CHANGED: 'node-cues:changed',
  EFFECTS_CHANGED: 'effects:changed',
  DEBUG_LOG: 'node-cues:debug-log',
  NODE_EXECUTION: 'node-cues:node-execution',
  NODE_CUE_RUNTIME_ERROR: 'node-cue:runtime-error',
  /** Controller-manager lifecycle phase changed (every transition between phases). */
  LIFECYCLE_PHASE_CHANGED: 'lifecycle:phase-changed',
  /** Main left DMX console mode without a page asking, with the reason to show the user. */
  CONSOLE_LEFT: 'console:left',
  /** Whether main holds the DMX console open or opening, on each change. */
  CONSOLE_ACTIVE_CHANGED: 'console:active-changed',
} as const

/** Renderer -> main (main process listens). Use when main calls ipcMain.on(). */
export const RENDERER_SEND = {
  AUDIO_DATA: 'audio:data',
  /** Whether the page holds unsaved changes, so a Quit can ask about it before closing anything. */
  UNSAVED_CHANGES: 'window:unsaved-changes',
  /** A page's warning or error, which main writes to the log file under the window it came from. */
  LOG_ENTRY: 'log:renderer-entry',
} as const
