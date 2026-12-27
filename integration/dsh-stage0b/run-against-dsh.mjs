#!/usr/bin/env node
/**
 * Runs the Stage-0b Vitest integration suite against a real DeepSeek Harness checkout
 * pointed to by `DSH_CHECKOUT`, cleaning up all temporary mirror files on exit so
 * the upstream checkout stays 100% git-clean.
 */
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const stage0bDir = dirname(fileURLToPath(import.meta.url))
const rawCheckout = process.env.DSH_CHECKOUT
if (!rawCheckout) {
  console.error('Error: DSH_CHECKOUT environment variable must point to a deepseek-harness checkout.')
  process.exit(2)
}

const dshRoot = resolve(rawCheckout)
const tsconfigBase = join(dshRoot, 'tsconfig.base.json')
const vitestEntry = join(dshRoot, 'node_modules', 'vitest', 'vitest.mjs')

if (!existsSync(tsconfigBase) || !existsSync(vitestEntry)) {
  console.error(`Error: "${dshRoot}" is missing tsconfig.base.json or installed vitest package.`)
  console.error('See integration/dsh-stage0b/README.md for filtered pnpm install instructions.')
  process.exit(2)
}

const toPosix = (p) => p.replace(/\\/g, '/')
const mirrorDirName = '.dsh-stage0b-run'
const mirrorDir = join(dshRoot, mirrorDirName)
const generatedConfigPath = join(mirrorDir, 'vitest.config.ts')

rmSync(mirrorDir, { recursive: true, force: true })
mkdirSync(mirrorDir, { recursive: true })

try {
  cpSync(join(stage0bDir, 'src'), join(mirrorDir, 'src'), { recursive: true })
  cpSync(join(stage0bDir, 'tests'), join(mirrorDir, 'tests'), { recursive: true })

  const configSource = `
import tsconfigPaths from 'vite-tsconfig-paths'
import { defineConfig } from 'vitest/config'
import { standardDecoratorPlugin, vitestExecArgv } from '${toPosix(join(dshRoot, 'vitest.shared.ts'))}'

export default defineConfig({
  root: '${toPosix(dshRoot)}',
  plugins: [
    tsconfigPaths({ projects: ['${toPosix(tsconfigBase)}'] }),
    standardDecoratorPlugin(),
  ],
  test: {
    pool: 'forks',
    execArgv: vitestExecArgv,
    include: ['${mirrorDirName}/tests/**/*.spec.ts'],
  },
})
`
  writeFileSync(generatedConfigPath, configSource, 'utf8')

  const extraArgs = process.argv.slice(2)
  const res = spawnSync(
    process.execPath,
    [vitestEntry, 'run', '--config', generatedConfigPath, ...extraArgs],
    {
      cwd: dshRoot,
      stdio: 'inherit',
    },
  )

  process.exitCode = res.status ?? 1
} finally {
  rmSync(mirrorDir, { recursive: true, force: true })
}
