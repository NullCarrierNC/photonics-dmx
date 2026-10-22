/**
 * Gives `development` in the repository at `dir` the upstream `origin/development` at `sha`, as a
 * clone has once its development is pushed.
 */
export function trackOrigin(git: (...args: string[]) => string, dir: string, sha: string): void {
  git('config', 'remote.origin.url', dir)
  git('config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*')
  git('update-ref', 'refs/remotes/origin/development', sha)
  git('config', 'branch.development.remote', 'origin')
  git('config', 'branch.development.merge', 'refs/heads/development')
}
