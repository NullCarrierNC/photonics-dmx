import React from 'react'

type CueRegistryType = 'YARG' | 'RB3E'

interface CueSimulationGameTypeProps {
  value: CueRegistryType
  onChange: (registryType: CueRegistryType) => void
}

/** Picks which game's cue registry Cue Simulation drives. */
const CueSimulationGameType: React.FC<CueSimulationGameTypeProps> = ({ value, onChange }) => (
  <div>
    <label
      htmlFor="cue-sim-game-type"
      className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
      Game Type
    </label>
    <select
      id="cue-sim-game-type"
      value={value}
      onChange={(e) => onChange(e.target.value as CueRegistryType)}
      className="p-2 pr-8 border rounded-sm dark:bg-gray-700 dark:text-gray-200 h-10"
      style={{ width: '150px' }}>
      <option value="YARG">YARG</option>
      <option value="RB3E">RB3E</option>
    </select>
  </div>
)

export default CueSimulationGameType
