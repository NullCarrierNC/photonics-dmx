/**
 * The process environment without git's own `GIT_*` variables, for a test that runs git in a
 * repository of its own, so a GIT_DIR a hook or a rebase exports never points git elsewhere.
 */
export function gitFreeEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')),
  )
}
