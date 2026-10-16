import { withNativeDialog } from '../../nativeDialogs'

/** Opens a native dialog that stays up until the returned function closes it. */
export function openNativeDialog(): () => Promise<void> {
  let close: () => void = () => {}
  const shown = withNativeDialog(
    () =>
      new Promise<void>((resolve) => {
        close = resolve
      }),
  )
  return async () => {
    close()
    await shown
  }
}
