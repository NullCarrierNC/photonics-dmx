import React from 'react'
import type {
  NodeCueKind,
  NodeCueMode,
  LogicNode,
  LogicNodeMeta,
  NodeEffectType,
  NetEventNode,
  AudioEventNode,
} from '../../../../../photonics-dmx/cues/types/nodeCueTypes'
import type { EditorMode, NotesVariant } from '../lib/types'
import {
  getEffectTypesForCueKind,
  LOGIC_NODE_META,
} from '../../../../../photonics-dmx/cues/types/nodeCueTypes'
import { getDefaultEventOption } from '../lib/options'
import { logicTypesFor } from '../lib/logicNodeFactories'
import type { EventOption } from '../lib/types'
import { NODE_DRAG_MIME, serializeNodeDrag, type NodeDragPayload } from '../lib/nodeDragPayload'

const DRAG_CURSOR_CLASSES = 'cursor-grab active:cursor-grabbing'

const makeDragHandlers = (
  payload: NodeDragPayload,
): Pick<React.HTMLAttributes<HTMLButtonElement>, 'onDragStart'> & { draggable: true } => ({
  draggable: true,
  onDragStart: (event) => {
    event.dataTransfer.setData(NODE_DRAG_MIME, serializeNodeDrag(payload))
    event.dataTransfer.effectAllowed = 'copy'
  },
})

const LOGIC_CATEGORY_CLASSES: Record<LogicNodeMeta['category'], string> = {
  debug: 'border-red-400 bg-red-50 dark:bg-red-900/30 text-red-800 dark:text-red-100',
  array: 'border-teal-400 bg-teal-50 dark:bg-teal-900/30 text-teal-800 dark:text-teal-100',
  data: 'border-orange-800 bg-orange-50 dark:bg-orange-900/30 text-orange-800 dark:text-orange-100',
  general: 'border-amber-400 bg-amber-50 dark:bg-amber-900/30 text-amber-800 dark:text-amber-100',
}

const getLogicNodeButtonClasses = (category: LogicNodeMeta['category']): string =>
  `border-2 rounded-sm px-2 py-1 text-xs hover:opacity-80 transition-opacity ${DRAG_CURSOR_CLASSES} ${LOGIC_CATEGORY_CLASSES[category]}`

interface NodeCreationSectionsProps {
  activeMode: NodeCueMode
  cueKind: NodeCueKind
  editorMode: EditorMode
  addEventNode: (
    option: EventOption<NetEventNode['eventType'] | AudioEventNode['eventType']>,
  ) => void
  addActionNode: (effect: NodeEffectType) => void
  addLogicNode: (logicType: LogicNode['logicType']) => void
  addEventRaiserNode?: () => void
  addEventListenerNode?: () => void
  addEffectRaiserNode?: () => void
  addEffectListenerNode?: () => void
  addNotesNode?: (variant: NotesVariant) => void
}

const EventNodesSection: React.FC<{
  activeMode: NodeCueMode
  cueKind: NodeCueKind
  addEventNode: (
    option: EventOption<NetEventNode['eventType'] | AudioEventNode['eventType']>,
  ) => void
  addEventListenerNode?: () => void
}> = ({ activeMode, cueKind, addEventNode, addEventListenerNode }) => (
  <div>
    <h3 className="font-semibold text-sm mb-2">Event Listeners</h3>
    <div className="grid grid-cols-2 gap-2 text-xs">
      <button
        className={`border-2 border-blue-400 bg-blue-50 dark:bg-blue-900/40 text-blue-800 dark:text-blue-100 rounded-sm px-2 py-1 hover:opacity-80 transition-opacity ${DRAG_CURSOR_CLASSES}`}
        {...makeDragHandlers({ kind: 'system-event' })}
        onClick={() => addEventNode(getDefaultEventOption(activeMode, cueKind))}>
        System Event Listener
      </button>
      {addEventListenerNode && (
        <button
          className={`border-2 border-purple-400 bg-purple-50 dark:bg-purple-900/40 text-purple-800 dark:text-purple-100 rounded-sm px-2 py-1 hover:opacity-80 transition-opacity ${DRAG_CURSOR_CLASSES}`}
          {...makeDragHandlers({ kind: 'event-listener' })}
          onClick={() => addEventListenerNode()}>
          Custom Event Listener
        </button>
      )}
    </div>
  </div>
)

const EffectListenerSection: React.FC<{
  addEffectListenerNode: () => void
}> = ({ addEffectListenerNode }) => (
  <div>
    <h3 className="font-semibold text-sm mb-2">Effect Entry</h3>
    <div className="grid grid-cols-3 gap-2 text-xs">
      <button
        className={`border-2 border-cyan-500 bg-cyan-100 dark:bg-cyan-800/60 text-cyan-900 dark:text-cyan-50 rounded-sm px-2 py-1 hover:opacity-80 transition-opacity ${DRAG_CURSOR_CLASSES}`}
        {...makeDragHandlers({ kind: 'effect-listener' })}
        onClick={() => addEffectListenerNode()}>
        Effect Listener
      </button>
    </div>
  </div>
)

const ActionNodesSection: React.FC<{
  cueKind: NodeCueKind
  editorMode: EditorMode
  addActionNode: (effect: NodeEffectType) => void
}> = ({ cueKind, editorMode, addActionNode }) => {
  const effectTypes = getEffectTypesForCueKind(editorMode === 'effect' ? 'lighting' : cueKind)
  return (
    <div>
      <h3 className="font-semibold text-sm mb-2">Action Nodes</h3>
      <div className="grid grid-cols-3 gap-2 text-xs">
        {effectTypes.map((effect) => (
          <button
            key={effect}
            className={`border-2 border-gray-300 dark:border-gray-600 bg-gray-50 dark:bg-gray-800 text-gray-700 dark:text-gray-200 rounded-sm px-2 py-1 hover:opacity-80 transition-opacity ${DRAG_CURSOR_CLASSES}`}
            {...makeDragHandlers({ kind: 'action', effectType: effect })}
            onClick={() => addActionNode(effect)}>
            {effect}
          </button>
        ))}
      </div>
    </div>
  )
}

const LogicNodesSection: React.FC<{
  editorMode: EditorMode
  addLogicNode: (logicType: LogicNode['logicType']) => void
}> = ({ editorMode, addLogicNode }) => (
  <div>
    <h3 className="font-semibold text-sm mb-2">Logic Nodes</h3>
    <div className="grid grid-cols-3 gap-2 text-xs">
      {logicTypesFor(editorMode).map((logicType) => (
        <button
          key={logicType}
          className={getLogicNodeButtonClasses(LOGIC_NODE_META[logicType].category)}
          {...makeDragHandlers({ kind: 'logic', logicType })}
          onClick={() => addLogicNode(logicType)}>
          {LOGIC_NODE_META[logicType].label}
        </button>
      ))}
    </div>
  </div>
)

const RuntimeEventsSection: React.FC<{
  addEventRaiserNode: () => void
}> = ({ addEventRaiserNode }) => (
  <div>
    <h3 className="font-semibold text-sm mb-2">Runtime Events</h3>
    <div className="grid grid-cols-2 gap-2 text-xs">
      <button
        className={`border-2 border-purple-400 bg-purple-50 dark:bg-purple-900/40 text-purple-800 dark:text-purple-100 rounded-sm px-2 py-1 hover:opacity-80 transition-opacity ${DRAG_CURSOR_CLASSES}`}
        {...makeDragHandlers({ kind: 'event-raiser' })}
        onClick={() => addEventRaiserNode()}>
        Custom Event Raiser
      </button>
    </div>
  </div>
)

const EffectNodesSection: React.FC<{
  addEffectRaiserNode: () => void
}> = ({ addEffectRaiserNode }) => (
  <div>
    <h3 className="font-semibold text-sm mb-2">Effect Nodes</h3>
    <div className="grid grid-cols-2 gap-2 text-xs">
      <button
        className={`border-2 border-cyan-400 bg-cyan-50 dark:bg-cyan-900/40 text-cyan-800 dark:text-cyan-100 rounded-sm px-2 py-1 hover:opacity-80 transition-opacity ${DRAG_CURSOR_CLASSES}`}
        {...makeDragHandlers({ kind: 'effect-raiser' })}
        onClick={() => addEffectRaiserNode()}>
        Effect Raiser
      </button>
    </div>
  </div>
)

const NotesSection: React.FC<{
  addNotesNode: (variant: NotesVariant) => void
}> = ({ addNotesNode }) => (
  <div>
    <h3 className="font-semibold text-sm mb-2">Documentation</h3>
    <div className="grid grid-cols-3 gap-2 text-xs">
      <button
        className={`border-2 border-blue-400 bg-blue-400 dark:bg-blue-500 text-blue-950 dark:text-blue-950 rounded-sm px-2 py-1 hover:opacity-80 transition-opacity ${DRAG_CURSOR_CLASSES}`}
        {...makeDragHandlers({ kind: 'notes', variant: 'info' })}
        onClick={() => addNotesNode('info')}>
        Info
      </button>
      <button
        className={`border-2 border-yellow-500 bg-yellow-400 dark:bg-yellow-500 text-yellow-900 dark:text-yellow-950 rounded-sm px-2 py-1 hover:opacity-80 transition-opacity font-semibold ${DRAG_CURSOR_CLASSES}`}
        {...makeDragHandlers({ kind: 'notes', variant: 'notes' })}
        onClick={() => addNotesNode('notes')}>
        Notes
      </button>
      <button
        className={`border-2 border-red-400 bg-red-400 dark:bg-red-500 text-red-950 dark:text-red-950 rounded-sm px-2 py-1 hover:opacity-80 transition-opacity ${DRAG_CURSOR_CLASSES}`}
        {...makeDragHandlers({ kind: 'notes', variant: 'important' })}
        onClick={() => addNotesNode('important')}>
        Important
      </button>
    </div>
  </div>
)

const NodeCreationSections: React.FC<NodeCreationSectionsProps> = ({
  activeMode,
  cueKind,
  editorMode,
  addEventNode,
  addActionNode,
  addLogicNode,
  addEventRaiserNode,
  addEventListenerNode,
  addEffectRaiserNode,
  addEffectListenerNode,
  addNotesNode,
}) => {
  return (
    <div className="space-y-4">
      {editorMode === 'cue' && (
        <EventNodesSection
          activeMode={activeMode}
          cueKind={cueKind}
          addEventNode={addEventNode}
          addEventListenerNode={addEventListenerNode}
        />
      )}

      {editorMode === 'effect' && addEffectListenerNode && (
        <EffectListenerSection addEffectListenerNode={addEffectListenerNode} />
      )}

      <ActionNodesSection cueKind={cueKind} editorMode={editorMode} addActionNode={addActionNode} />

      <LogicNodesSection editorMode={editorMode} addLogicNode={addLogicNode} />

      {addEventRaiserNode && <RuntimeEventsSection addEventRaiserNode={addEventRaiserNode} />}

      {editorMode === 'cue' && addEffectRaiserNode && (
        <EffectNodesSection addEffectRaiserNode={addEffectRaiserNode} />
      )}

      {addNotesNode && <NotesSection addNotesNode={addNotesNode} />}
    </div>
  )
}

export default NodeCreationSections
