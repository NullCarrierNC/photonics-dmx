// DOM matchers (toBeInTheDocument, toBeDisabled, ...) for every renderer suite. The jest-globals
// entry point, because the suites import `expect` from '@jest/globals' and only this build extends
// that expect and declares its types.
import '@testing-library/jest-dom/jest-globals'

// jsdom has no PointerEvent, and without one a fired pointer event carries no button.
if (typeof window !== 'undefined') {
  window.PointerEvent ??= class extends MouseEvent {} as typeof PointerEvent
}
