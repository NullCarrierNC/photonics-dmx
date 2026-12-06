import React from 'react'
import { FiExternalLink } from 'react-icons/fi'

/** The icon that opens a surface in its own window. */
const PopOutButton: React.FC<{ onClick: () => void }> = ({ onClick }) => (
  <button
    type="button"
    onClick={onClick}
    title="Open in its own window"
    aria-label="Open in its own window"
    className="p-1.5 rounded-sm text-gray-600 dark:text-gray-300 hover:bg-gray-300 dark:hover:bg-gray-600 focus:outline-hidden focus:ring-2 focus:ring-blue-500">
    <FiExternalLink size={16} />
  </button>
)

export default PopOutButton
