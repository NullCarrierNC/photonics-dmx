# Electron Main Process

Entry point and orchestration for the Photonics DMX desktop app. Runs in the Node.js main process.

## Entry

- `index.ts` - App entry, global error handling, lifecycle (SIGINT/SIGTERM)
- `application.ts` - `Application` class: wires WindowManager + ControllerManager, sets up IPC and menu
- `menu.ts` - `setupMenu()` builds the application menu
- `rendererSessionSecurity.ts` - Content security policy and navigation deny for renderer sessions
- `logging/fileLogSink.ts` - Daily log files under `{appData}/Photonics.rocks/logs`, with pruning
- `logging/logsDirectory.ts` - The folder the daily log files are written to
- `logging/homeFolderMask.ts` - Writes the home folder as `~` in log lines, in each form a line carries it
- `debuggingSwitches.ts` - Stops a packaged build launched with a DevTools or Node inspector switch
- `rendererScheme.ts`, `rendererOrigin.ts` - The `photonics://` scheme the built renderer loads from, and the check that a page is on it or on the dev server
- `externalLinks.ts` - `openExternalLink`: https links on the hosts the app links to open in the system browser
- `notices/` - The website notice feed: bounded fetch, validation, the disk cache, and which notices apply to this build
- `diagnostics/` - A worker that logs when the main thread stops answering, with where it is stuck
- `blackoutShortcut.ts` - The system-wide blackout key, held only while no Photonics window has focus
- `accessoryKeyShortcuts.ts` - The system-wide key triggers of enabled accessories, held the same way
- `focusGatedShortcuts.ts` - OS-level shortcuts held only while no Photonics window has focus
- `heldKeyFilter.ts` - Tells a fresh press of a system-wide key from the OS repeating a held one
- `nativeDialogs.ts` - Tracks open native dialogs, so a held shortcut gives a dialog the keys it answers to
- `powerAndSession.ts` - Blocks idle sleep while a wire output is on, and holds every wire output dark through sleep and a Windows session end
- `windowBounds.ts` - Keeps a restored window where the user can reach it on a display
- `packagedSmoke.ts` - The launch check CI runs on a packaged build
- `wireCheck/` - Runs an `npm run wire:check` scenario through the real config load and cue handlers, recording what the publisher sends

## Key Components

| Component           | Role                                                                                                        |
| ------------------- | ----------------------------------------------------------------------------------------------------------- |
| `Application`       | Creates WindowManager and ControllerManager; initializes on `app.whenReady()`                               |
| `WindowManager`     | Main, cue editor, audio and DMX preview windows; pop-out state; unsaved-changes prompt; state persistence   |
| `ControllerManager` | Facade over the controller object graph and its lifecycle; the surface IPC handlers and the Application use |

## Controllers

`ControllerManager` is the entry point. The object graph, the lifecycle phases, and the build,
restart and teardown routines each live in their own module.

| Controller                    | Role                                                                                                                                              |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ControllerManager`           | Facade: exposes the graph's objects, serializes lifecycle operations, and holds the restart listeners                                             |
| `ControllerGraph`             | Owns the built objects: per-rig `RigChain[]`, `ChainFanout`, shared `Clock`, `DmxPublisher`, per-domain cue handlers, NodeCueLoader, EffectLoader |
| `ControllerLifecycle`         | Lifecycle phase state machine and the operation queue; raises `LifecycleAbortedError`                                                             |
| `controllerWiring.ts`         | `buildControllerCollaborators` constructs the collaborators the graph and controllers share                                                       |
| `controllerRestart.ts`        | `runControllerRestart` rebuilds the graph and restores listeners and senders                                                                      |
| `controllerShutdown.ts`       | `runControllerShutdown` tears the graph down on app exit                                                                                          |
| `ListenerCoordinator`         | YARG and RB3 listener, cue handler and processor coordination; `decorateCueRuntime` wraps a domain's runtime                                      |
| `ListenerLifecycleController` | Composes `ListenerCoordinator` and `AudioController`                                                                                              |
| `SenderLifecycleController`   | SenderManager wiring, persisted output restore after restarts, sender errors                                                                      |
| `RegistryInitializer`         | Cue/effect loader startup, registry hydration, validation error fan-out                                                                           |
| `ConsoleModeController`       | Exclusive DMX console buffer mode and console channel updates                                                                                     |
| `AudioController`             | Takes the capture window's frames on `RENDERER_SEND.AUDIO_DATA` and validates them, pushes audio enable/disable, config and strobe state out      |
| `MotionCueSimulator`          | Motion cue state for Cue Simulation, reset when the graph rebuilds                                                                                |
| `TestEffectRunner`            | Interval-driven cue firing for Cue Simulation, one per net domain via `getTestEffectRunner(domain)`                                               |
| `cueRuntimeDomains.ts`        | Per-domain wiring rows: which registry, handler and motion preferences each net cue mode uses                                                     |
| `cueDomainBindings.ts`        | Applies cue-domain preferences to the registries: enabled groups, disabled cues, consistency window                                               |
| `cueGroupReconcile.ts`        | Reconciles persisted group ids against the groups a registry actually holds                                                                       |
| `senderErrorHandler`          | Logs a sender error, auto-disables the sender, and notifies the renderer                                                                          |
| `RestartState`                | The restart in flight and the follow-up queued behind it, each with the fault count it is judged from                                             |
| `SimulationParticipants`      | The simulations an input stops before it takes the rig chains; a failed stop is logged and the rest still stop                                    |
| `chainBlackout.ts`            | `clearAndBlackOutChains` clears every chain's running effects and blacks it out when an input stops                                               |
| `consoleRendererBinding.ts`   | Leaves console mode when the page that opened it reloads, navigates or stops running                                                              |
| `lagCompensation.ts`          | `resolveLagCompensationMs` picks the stored audio or video delay for whatever is driving the rig                                                  |
| `noRigChain.ts`               | The light-less chain the graph runs while no rig is active, and the refusal an input gets then                                                    |
| `rb3DirectRigFit.ts`          | Why RB3 direct mode cannot run on the active rigs, and the warning naming the lights it leaves out                                                |
| `uncaughtFault.ts`            | `holdFailedAfterFault`: holds the graph failed and the rig dark after an uncaught exception, each step bounded                                    |

Audio capture itself runs in the renderer. `AudioController` consumes the frames it sends and
mirrors them to the audio preview window through `WindowManager.broadcastAudioMirror`.

`RigChain.ts` and `ChainFanout.ts` here re-export the classes from
`src/photonics-dmx/controllers/`.

## IPC Handlers

Handlers are registered in `ipc/index.ts`. Domain split:

| Handler                  | Channels                    | Purpose                                                                                                                                                     |
| ------------------------ | --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `config-handlers`        | CONFIG, RIGS                | Composes `ipc/config/*`: lights and rigs (including rig import/export), preferences and diagnostics, cue selection, audio and motion                        |
| `light-handlers`         | LIGHT                       | Composes `sender-handlers`, `simulation-handlers`, `cue-group-handlers`, `cue-selection-prefs-handlers`, `motion-group-handlers`, `motion-runtime-handlers` |
| `console-handlers`       | LIGHT (console)             | Console-mode toggles and channel updates; registered separately in `ipc/index.ts`                                                                           |
| `cue-handlers`           | CUE                         | Per-domain listener toggles, RB3E mode and stats, packet format warnings, cue style, listen-cue-data                                                        |
| `node-cue-handlers`      | NODE_CUES                   | Node cue CRUD, import/export, validate, list, reload, cue types, debug toggle                                                                               |
| `effect-handlers`        | EFFECTS                     | Effect CRUD, import/export, validate                                                                                                                        |
| `shell-handlers`         | SHELL                       | Open folder, open path                                                                                                                                      |
| `window-handlers`        | WINDOW                      | Open the cue editor, open and close the audio and DMX preview windows, pop-out state, unsaved-changes reports                                               |
| `lifecycle-handlers`     | LIFECYCLE                   | Lifecycle phase (get + push) and retrying initialization after a failed startup                                                                             |
| `master-output-handlers` | LIGHT (master output)       | Master dimmer, blackout and strobe gate get and set; a blackout change goes to every window                                                                 |
| `accessory-handlers`     | CONFIG, LIGHT (accessories) | Accessory list get and save, Test button and key trigger presses, accessory states                                                                          |
| `notice-handlers`        | NOTICES                     | Notice state, check now, mark read, enable, images and links reached by notice id                                                                           |
| `log-handlers`           | RENDERER_SEND (log entry)   | Writes a page's warning or error through main's logger under its window's label                                                                             |

Simulation handlers cover the beat, keyframe, measure, instrument note and post-processing events
Cue Simulation drives, alongside the test effect runners.

Channels are defined in `src/shared/ipcChannels.ts`. Payload types come from the
`src/shared/ipcTypes.ts` barrel over `src/shared/ipc/*.ts`.

Renderer input is validated before use: `inputValidation.ts` is a barrel over `ipc/validation/*`
(primitives, preferences, cues and cue files, fixtures, accessories, paths, senders and USB sender
settings) and the audio checks in `src/shared/audioValidation.ts`, which the prefs load also runs.
`ipcResult.ts` holds the success/error result shape, `mockCueData.ts` builds the cue data Cue
Simulation sends.

The other modules in `ipc/`:

| Module                       | Role                                                                                            |
| ---------------------------- | ----------------------------------------------------------------------------------------------- |
| `handleInvoke.ts`            | Registers an invoke handler so an unexpected throw answers as an IPC failure                    |
| `senderOrigin.ts`            | The check every IPC message passes: it must come from a frame showing a Photonics page          |
| `persistedPayload.ts`        | The size bounds on invoke arguments written to disk and on files an import reads                |
| `importFile.ts`              | `readImportFile` reads and parses a picked import file, refusing one over the cap unread        |
| `audioLightingValidation.ts` | Validates the capture window's audio frames before they reach the audio cue processor           |
| `cueStateUpdates.ts`         | Which cue state updates go to the renderer: a change, and a repeat every 100 ms                 |
| `simulationRefusal.ts`       | Why a simulation request is refused: a live input, the console, a held fault, a restart, no rig |
| `motionSimulationEvents.ts`  | Tells the renderer a simulated motion cue started or stopped in a domain                        |
| `previewStreamViewers.ts`    | The pages showing the IPC preview stream, which stays on while any page wants it                |

## Utilities

- `senderErrorTracking.ts` - Debounce/dedup for sender errors; clears on sender re-enable
- `utils/windowUtils.ts` - `sendToAllWindows` for main to renderer broadcasts, plus
  `mainRuntimeBroadcaster` and `hasBrowserWindows`
- `utils/copyDefaultData.ts` - Copies the bundled default cues and effects into the app data folder
- `utils/nodeExecutionTelemetry.ts` - Node execution messages for the cue editor's live highlighting,
  collected only while a window watches or the debug switch is on, sent as one batch per frame
- `utils/rendererGone.ts` - `onRendererGone` runs once when a page reloads, navigates, closes or
  stops running

## Tests

`tests/` covers the controllers, the IPC handlers, and the tooling (including the size budget the
`metrics/` files record).

## Related

- Preload: `src/preload/`
- Renderer: `src/renderer/`
- Core engine: `src/photonics-dmx/`
- Config: `src/services/configuration/`
