import React from 'react'

interface PoppedOutPlaceholderProps {
  /** What is showing in the other window, as the start of a sentence. */
  what: string
  onBringBack: () => void
  className?: string
}

/** Stands in for a surface while it shows in its own window. */
const PoppedOutPlaceholder: React.FC<PoppedOutPlaceholderProps> = ({
  what,
  onBringBack,
  className = '',
}) => (
  <div
    role="status"
    className={`mt-4 flex items-center justify-between gap-4 rounded-lg bg-gray-200 dark:bg-gray-700 px-4 py-3 text-sm text-gray-600 dark:text-gray-300 ${className}`}>
    <span>{what} is open in its own window.</span>
    <button
      type="button"
      onClick={onBringBack}
      className="px-3 py-1 rounded-sm bg-gray-300 dark:bg-gray-600 text-gray-800 dark:text-gray-100 hover:bg-gray-400 dark:hover:bg-gray-500">
      Bring back
    </button>
  </div>
)

export default PoppedOutPlaceholder
