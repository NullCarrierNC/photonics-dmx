/**
 * Packages the app unsigned. Every packaging script runs electron-builder through this, with the
 * rules in packageUnsignedCore.cjs, and `--check` runs its refusals without packaging.
 *
 * Usage: node tools/package-unsigned.mjs [--check] <electron-builder arguments>
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const { packageUnsigned } = require('./packageUnsignedCore.cjs')

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

process.exit(
  packageUnsigned({
    args: process.argv.slice(2),
    env: process.env,
    configText: readFileSync(join(root, 'electron-builder.yml'), 'utf8'),
    packageJson: JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')),
    node: process.execPath,
    builderCli: require.resolve('electron-builder/cli.js'),
    packageCheck: join(root, 'tools', 'packaged-files-check.mjs'),
    run: (command, args, env) => {
      const result = spawnSync(command, args, { cwd: root, env, stdio: 'inherit' })
      if (result.error) {
        console.error(`${args[0]} could not start: ${result.error.message}`)
        return 1
      }
      return result.status ?? 1
    },
    error: (line) => console.error(line),
  }),
)
