import React, { useRef, useState } from 'react'
import type { EffectMode, NodeCueMode } from '../../../../../photonics-dmx/cues/types/nodeCueTypes'
import { CueFileField, CueFileModal, GroupIdField, isGroupIdTaken } from './CueFileModal'

type Props = {
  isOpen: boolean
  isEffectMode: boolean
  mode: NodeCueMode | EffectMode
  sourceBasename: string
  defaultGroupId: string
  existingGroupIds: ReadonlySet<string>
  existingFilenamesLower: ReadonlySet<string>
  onCancel: () => void
  /** Resolves once the import has answered, and Import holds until then. */
  onSave: (filename: string, groupId: string) => Promise<void>
}

function ensureJsonBasename(raw: string): string {
  const stripped = raw.trim().replace(/^.*[/\\]/, '')
  if (!stripped) {
    return 'imported.json'
  }
  return stripped.toLowerCase().endsWith('.json') ? stripped : `${stripped}.json`
}

const ImportCueFileModal: React.FC<Props> = ({
  isOpen,
  isEffectMode,
  mode,
  sourceBasename,
  defaultGroupId,
  existingGroupIds,
  existingFilenamesLower,
  onCancel,
  onSave,
}) => {
  const [filename, setFilename] = useState(() => ensureJsonBasename(sourceBasename))
  const [groupId, setGroupId] = useState(() => defaultGroupId)
  const [importing, setImporting] = useState(false)
  const importingRef = useRef(false)

  const normalizedFilename = ensureJsonBasename(filename)
  const filenameTaken = existingFilenamesLower.has(normalizedFilename.toLowerCase())
  const groupIdTaken = isGroupIdTaken(groupId, existingGroupIds)
  const fileTypeLabel = isEffectMode ? 'Effect' : 'Cue'

  if (!isOpen) return null

  const submit = (): void => {
    if (importingRef.current) return
    importingRef.current = true
    setImporting(true)
    void onSave(normalizedFilename, groupId.trim()).finally(() => {
      importingRef.current = false
      setImporting(false)
    })
  }

  return (
    <CueFileModal
      title={`Import ${fileTypeLabel} File (${mode.toUpperCase()})`}
      actionLabel="Import"
      canSubmit={!importing && Boolean(groupId.trim()) && !filenameTaken && !groupIdTaken}
      onSubmit={submit}
      onCancel={onCancel}>
      <CueFileField
        label="Save as filename"
        required
        hint="Default is the imported file name. `.json` is added if omitted."
        error={
          filenameTaken &&
          `A ${fileTypeLabel.toLowerCase()} file with this name already exists. Choose a different filename.`
        }>
        {(inputProps) => (
          <input
            type="text"
            value={filename}
            onChange={(e) => setFilename(e.target.value)}
            spellCheck={false}
            {...inputProps}
          />
        )}
      </CueFileField>

      <GroupIdField
        label={`${fileTypeLabel} group ID`}
        value={groupId}
        onChange={setGroupId}
        taken={groupIdTaken}
        fileKind={fileTypeLabel.toLowerCase()}
        mode={mode}
        hint="A new ID avoids registry conflicts with existing groups. You can edit it before saving."
      />
    </CueFileModal>
  )
}

export default ImportCueFileModal
