/**
 * Build the Host entry.
 *
 * DSH packages, including schemastery, resolve from the running installation,
 * so every `@deepseek-ai/*` import stays external.
 */
import { build } from 'esbuild'
import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)))

mkdirSync(resolve(ROOT, 'lib'), { recursive: true })

await build({
  entryPoints: [resolve(ROOT, 'src/index.ts')],
  outfile: resolve(ROOT, 'lib/index.js'),
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: ['node24'],
  sourcemap: true,
  external: ['@deepseek-ai/*'],
  logLevel: 'info',
})
