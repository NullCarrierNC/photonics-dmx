/**
 * Counts `@typescript-eslint/no-explicit-any` reports under `src/` against
 * metrics/explicit-any-budget.txt, the tests apart from the rest, so neither count can grow without
 * a deliberate budget update. The ESLint config switches the rule off in tests, and the count
 * switches it on there. `--lint`, as `npm run lint:check` runs it, also lints the files a commit
 * would hold from the same ESLint run.
 */
import { runRuleBudget } from './ruleBudgetCore.mjs'

await runRuleBudget({
  ruleId: '@typescript-eslint/no-explicit-any',
  budgetFile: 'metrics/explicit-any-budget.txt',
  label: 'Explicit any',
  note: 'Lower these when reducing explicit any. Do not raise them without a deliberate pass.',
  tests: /\.test\.tsx?$|(?:^|\/)tests\/.+\.tsx?$/,
})
