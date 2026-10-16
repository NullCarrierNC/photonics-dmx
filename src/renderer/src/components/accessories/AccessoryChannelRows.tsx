import React from 'react'
import { FiTrash2 } from 'react-icons/fi'
import { FIELD_CLASS } from '../controls/fieldClasses'

/** One editable row: its fields by key, each a whole number. */
type Row<K extends string> = Record<K, number>

interface AccessoryChannelRowsProps<K extends string> {
  title: string
  help: string
  rows: readonly Row<K>[]
  /** The columns after the channel, each with its heading. */
  columns: ReadonlyArray<{ key: K; label: string; max: number }>
  onChange: (rows: Row<K>[]) => void
  newRow: () => Row<K>
  addLabel: string
  /** Whether the last row may be removed. */
  allowEmpty: boolean
}

/** A small table of channel rows with whole-number fields. */
export function AccessoryChannelRows<K extends string>({
  title,
  help,
  rows,
  columns,
  onChange,
  newRow,
  addLabel,
  allowEmpty,
}: AccessoryChannelRowsProps<K>): React.JSX.Element {
  const set = (index: number, key: K, raw: string): void => {
    const value = raw === '' ? Number.NaN : Number(raw)
    onChange(rows.map((row, i) => (i === index ? { ...row, [key]: value } : row)))
  }

  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-semibold text-gray-800 dark:text-gray-200">{title}</legend>
      <p className="text-xs text-gray-500 dark:text-gray-400">{help}</p>
      {rows.length > 0 && (
        <table className="text-sm">
          <thead>
            <tr className="text-left text-gray-600 dark:text-gray-400">
              {columns.map((column) => (
                <th key={column.key} className="pr-2 font-medium">
                  {column.label}
                </th>
              ))}
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={index}>
                {columns.map((column) => (
                  <td key={column.key} className="pr-2 py-1">
                    <input
                      type="number"
                      min={column.key === 'channel' ? 1 : 0}
                      max={column.max}
                      step={1}
                      value={Number.isFinite(row[column.key]) ? row[column.key] : ''}
                      aria-label={`${title} ${index + 1} ${column.label}`}
                      onChange={(event) => set(index, column.key, event.target.value)}
                      className={`${FIELD_CLASS} w-24`}
                    />
                  </td>
                ))}
                <td>
                  <button
                    type="button"
                    disabled={!allowEmpty && rows.length === 1}
                    onClick={() => onChange(rows.filter((_, i) => i !== index))}
                    aria-label={`Remove ${title.toLowerCase()} ${index + 1}`}
                    className="p-2 text-gray-500 hover:text-red-600 disabled:opacity-40">
                    <FiTrash2 />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <button
        type="button"
        onClick={() => onChange([...rows, newRow()])}
        className="text-sm text-blue-600 dark:text-blue-400 hover:underline">
        {addLabel}
      </button>
    </fieldset>
  )
}
