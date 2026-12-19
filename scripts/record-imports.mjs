/*
 * A Node loader that records every module specifier a process imports, one per line, into the file named by
 * the ONADIET_IMPORT_LOG environment variable. The package smoke test (`smoke.cjs`) runs the built `diet` with
 * `node --import scripts/record-imports.mjs` to prove which packages a command loads, by what was loaded
 * rather than by how long it took.
 *
 * One file plays both parts: as the `--import` preload on the main thread it registers itself as the loader,
 * and as that loader (on the loader's own thread) it exports the `resolve` hook.
 */
import { appendFileSync } from 'node:fs'
import { register } from 'node:module'
import { isMainThread } from 'node:worker_threads'

if (isMainThread) register(import.meta.url)

export async function resolve(specifier, context, nextResolve) {
  appendFileSync(process.env.ONADIET_IMPORT_LOG, `${specifier}\n`)
  return nextResolve(specifier, context)
}
