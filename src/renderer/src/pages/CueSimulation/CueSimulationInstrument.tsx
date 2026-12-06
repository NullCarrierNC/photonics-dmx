import React from 'react'
import { useAtom } from 'jotai'
import { atomWithStorage, createJSONStorage } from 'jotai/utils'
import { FaChevronCircleDown, FaChevronCircleRight } from 'react-icons/fa'
import { InstrumentNoteType, DrumNoteType } from '../../../../photonics-dmx/cues/types/cueTypes'

type InstrumentType = 'guitar' | 'bass' | 'keys' | 'drums'

interface CueSimulationInstrumentProps {
  selectedInstrument: InstrumentType
  onInstrumentChange: (instrument: InstrumentType) => void
  onSimulateNote: (noteType: string) => void
  disabled: boolean
  /** Further controls shown in the row after the notes, such as the star power toggles. */
  children?: React.ReactNode
}

const DRUM_NOTE_BUTTON_CLASS =
  'px-3 py-1 text-xs rounded-sm hover:opacity-80 disabled:opacity-50 disabled:cursor-not-allowed'
const INSTRUMENT_NOTE_BUTTON_CLASS =
  'px-3 py-1 text-xs rounded-sm hover:opacity-80 disabled:opacity-50 disabled:cursor-not-allowed'

function drumNoteClass(note: string): string {
  const base = `${DRUM_NOTE_BUTTON_CLASS} `
  if (note === DrumNoteType.GreenDrum || note === DrumNoteType.GreenCymbal)
    return base + 'bg-green-500 text-white'
  if (note === DrumNoteType.RedDrum) return base + 'bg-red-500 text-white'
  if (note === DrumNoteType.YellowDrum || note === DrumNoteType.YellowCymbal)
    return base + 'bg-yellow-500 text-white'
  if (note === DrumNoteType.BlueDrum || note === DrumNoteType.BlueCymbal)
    return base + 'bg-blue-500 text-white'
  if (note === DrumNoteType.Kick) return base + 'bg-orange-500 text-white'
  return base + 'bg-gray-200 dark:bg-gray-600 text-gray-800 dark:text-gray-200'
}

function instrumentNoteClass(note: string): string {
  const base = `${INSTRUMENT_NOTE_BUTTON_CLASS} `
  if (note === InstrumentNoteType.Green) return base + 'bg-green-500 text-white'
  if (note === InstrumentNoteType.Red) return base + 'bg-red-500 text-white'
  if (note === InstrumentNoteType.Yellow) return base + 'bg-yellow-500 text-white'
  if (note === InstrumentNoteType.Blue) return base + 'bg-blue-500 text-white'
  if (note === InstrumentNoteType.Orange) return base + 'bg-orange-500 text-white'
  if (note === InstrumentNoteType.Open) return base + 'bg-gray-500 text-white'
  return base + 'bg-gray-200 dark:bg-gray-600 text-gray-800 dark:text-gray-200'
}

const DRUM_NOTES = [
  DrumNoteType.GreenDrum,
  DrumNoteType.RedDrum,
  DrumNoteType.YellowDrum,
  DrumNoteType.BlueDrum,
  DrumNoteType.GreenCymbal,
  DrumNoteType.YellowCymbal,
  DrumNoteType.BlueCymbal,
  DrumNoteType.Kick,
]

/** Whether the panel is open, kept between visits and app restarts. */
const instrumentOpenAtom = atomWithStorage<boolean>(
  'photonics.cueSim.instrumentOpen',
  false,
  createJSONStorage<boolean>(() => localStorage),
)

const INSTRUMENT_NOTES = [
  InstrumentNoteType.Green,
  InstrumentNoteType.Red,
  InstrumentNoteType.Yellow,
  InstrumentNoteType.Blue,
  InstrumentNoteType.Orange,
]

/**
 * Instrument selector and note simulation buttons for Cue Simulation, in a collapsible panel, with
 * the controls given as children, such as the star power toggles, on a row below them.
 */
export const CueSimulationInstrument: React.FC<CueSimulationInstrumentProps> = ({
  selectedInstrument,
  onInstrumentChange,
  onSimulateNote,
  disabled,
  children,
}) => {
  const [isOpen, setIsOpen] = useAtom(instrumentOpenAtom)

  return (
    <div className="mt-6 bg-white dark:bg-gray-700 rounded-lg shadow-xs border border-gray-200 dark:border-gray-600">
      <button
        type="button"
        aria-expanded={isOpen}
        className="w-full px-4 py-3 text-left font-medium text-gray-900 dark:text-gray-100 hover:bg-gray-50 dark:hover:bg-gray-600 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:ring-inset rounded-t-lg flex items-center justify-between"
        onClick={() => setIsOpen((open) => !open)}>
        <span>Instruments &amp; Star Power</span>
        {isOpen ? <FaChevronCircleDown size={20} /> : <FaChevronCircleRight size={20} />}
      </button>
      {isOpen && (
        <div className="px-4 pb-4">
          <div className="mt-3 flex flex-wrap items-end gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                Instrument
              </label>
              <select
                value={selectedInstrument}
                onChange={(e) => onInstrumentChange(e.target.value as InstrumentType)}
                className="p-2 border rounded-sm dark:bg-gray-700 dark:text-gray-200"
                style={{ width: '150px' }}
                disabled={disabled}>
                <option value="bass">Bass</option>
                <option value="drums">Drums</option>
                <option value="guitar">Guitar</option>
                <option value="keys">Keys</option>
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                Notes
              </label>
              <div className="flex flex-wrap gap-2">
                {selectedInstrument === 'drums'
                  ? DRUM_NOTES.map((note) => (
                      <button
                        key={note}
                        onClick={() => onSimulateNote(note)}
                        className={drumNoteClass(note)}
                        disabled={disabled}>
                        {note}
                      </button>
                    ))
                  : INSTRUMENT_NOTES.map((note) => (
                      <button
                        key={note}
                        onClick={() => onSimulateNote(note)}
                        className={instrumentNoteClass(note)}
                        disabled={disabled}>
                        {note}
                      </button>
                    ))}
              </div>
            </div>
          </div>
          {children && <div className="mt-4 flex flex-wrap items-end gap-4">{children}</div>}
        </div>
      )}
    </div>
  )
}

export default CueSimulationInstrument
