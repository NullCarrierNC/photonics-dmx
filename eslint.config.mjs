import { defineConfig } from 'eslint/config'
import tseslint from '@electron-toolkit/eslint-config-ts'
import prettier from '@electron-toolkit/eslint-config-prettier'
import reactHooks from 'eslint-plugin-react-hooks'
import tsParser from '@typescript-eslint/parser'

/**
 * A branch of `cond ? a : b` whose condition compares `process.platform`, alone or as the left side
 * of `||` or `&&`, as in `process.platform === 'win32' ? it.skip : it`.
 */
const PLATFORM_CHOICE = [
  "ConditionalExpression[test.left.object.name='process'][test.left.property.name='platform']",
  "ConditionalExpression[test.left.left.object.name='process'][test.left.left.property.name='platform']",
]
  .map((choice) => `${choice} > MemberExpression`)
  .join(', ')

const TEST_FN = '/^(describe|it|test)$/'
/** A member read on `describe`, `it` or `test`, directly, through a modifier or an object. */
const ON_TEST_FN = `:matches([object.name=${TEST_FN}], [object.object.name=${TEST_FN}], [object.property.name=${TEST_FN}])`
/** A member named `key`, as `.key` or `['key']`. */
const NAMED = (key) => `:matches([property.name='${key}'], [property.value='${key}'])`

export default defineConfig([
  // scripts/ holds local-only generators the repository does not carry, so lint leaves it alone and
  // gives the same answer on every machine.
  { ignores: ['out/', 'dist/', 'node_modules/', 'scripts/'] },
  tseslint.configs.recommended,
  {
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'semi': ['error', 'never'],
      '@typescript-eslint/semi': ['error', 'never'],
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/explicit-function-return-type': 'off',
      '@typescript-eslint/no-empty-function': 'off',
      'no-console': 'error',
    },
  },
  {
    // Rules that need the type checker, so only the sources a tsconfig covers.
    files: ['src/**/*.ts', 'src/**/*.tsx'],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        // Named rather than discovered, because the test sources sit in their own project and the
        // other two exclude them.
        project: ['./tsconfig.node.json', './tsconfig.web.json', './tsconfig.test.json'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // Every promise gets an answer at its call site. Await it, or catch it where it can reject.
      // void is for the sites that have no better answer: the caller is a frame, a timer or an
      // effect body that cannot await, and the callee already reports its own failure. A promise
      // returned into a callback typed void is the same unanswered promise, so those sites void it
      // explicitly too.
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': [
        'error',
        { checksVoidReturn: true, checksConditionals: true },
      ],
    },
  },
  {
    // Source reads time through monotonicNowMs, the one clock Jest fake timers and the cue
    // simulator's VirtualTime both steer.
    files: ['src/**/*.ts', 'src/**/*.tsx'],
    ignores: [
      'src/shared/time.ts',
      'src/photonics-dmx/sim/VirtualTime.ts',
      '**/*.test.ts',
      '**/*.test.tsx',
      '**/tests/**',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: ['perf_hooks', 'node:perf_hooks'].map((name) => ({
            name,
            importNames: ['performance'],
            message: 'Read time through monotonicNowMs in src/shared/time.ts.',
          })),
        },
      ],
      'no-restricted-properties': [
        'error',
        {
          object: 'performance',
          property: 'now',
          message: 'Read time through monotonicNowMs in src/shared/time.ts.',
        },
      ],
    },
  },
  {
    files: ['src/shared/logger.ts'],
    rules: {
      'no-console': 'off',
    },
  },
  {
    files: [
      'src/photonics-dmx/tests/**',
      '**/*.test.ts',
      '**/*.test.tsx',
      '**/*.spec.ts',
      '**/*.spec.tsx',
    ],
    rules: {
      'no-console': 'off',
    },
  },
  {
    files: ['tools/**'],
    rules: {
      'no-console': 'off',
    },
  },
  {
    files: ['**/*.test.ts', '**/*.test.tsx', '**/tests/**/*.ts', '**/tests/**/*.tsx'],
    rules: {
      '@typescript-eslint/no-empty-function': 'off',
      '@typescript-eslint/no-explicit-any': 'off',
      // A focused or skipped test leaves tests unrun while the suite passes, however it is reached.
      // The one skip allowed is a branch of a choice that starts with `process.platform`. The test
      // functions keep their own names, so each skip and focus is a member read the selectors see.
      'no-restricted-syntax': [
        'error',
        ...[
          `MemberExpression${NAMED('only')}${ON_TEST_FN}`,
          `MemberExpression${NAMED('skip')}${ON_TEST_FN}:not(${PLATFORM_CHOICE})`,
          `VariableDeclarator[init.name=${TEST_FN}] > ObjectPattern > Property:matches([key.name=/^(only|skip)$/], [key.value=/^(only|skip)$/])`,
          `VariableDeclarator[id.type='Identifier'][init.name=${TEST_FN}]`,
          `ImportSpecifier[imported.name=${TEST_FN}]:not([local.name=${TEST_FN}])`,
          'CallExpression > Identifier.callee[name=/^(xit|xdescribe|xtest|fit|fdescribe)$/]',
          'MemberExpression > Identifier.object[name=/^(xit|xdescribe|xtest|fit|fdescribe)$/]',
        ].map((selector) => ({
          selector,
          message: 'A focused or skipped test leaves tests unrun. Remove the focus or skip.',
        })),
      ],
    },
  },
  prettier,
])
