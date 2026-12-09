/**
 * Output names — pure functions, no I/O. The default name carries the plan, always (the default plan too), so
 * runs with different plans sit side by side: `report.pdf` → `report-keto-diet.pdf`, a folder `photos` →
 * `photos-keto-diet`. A renamed output adds `-2`, `-3`, … before the extension (a file) or after the name
 * (a folder).
 */
import { basename, dirname, extname, join, resolve } from 'node:path'
import type { DietPlan } from '@onadiet/core'

/** The plan label in a folder name when the plan is chosen by `--to-total` after the name is settled. */
export const BUDGET_LABEL = 'total'

/** `report.pdf` + plan → `<dir>/report-<plan>-diet<ext>` beside the input; `ext` follows the output bytes. */
export function defaultFilePath(file: string, plan: string, ext: string): string {
  return join(dirname(file), `${basename(file, extname(file))}-${plan}-diet${ext}`)
}

/** The same name inside `outDir` (`--out`): the original name, no suffix — it is a separate folder. */
export function inFolderPath(file: string, outDir: string, ext: string): string {
  return join(outDir, `${basename(file, extname(file))}${ext}`)
}

/** `photos` + plan → the absolute sibling `<parent>/photos-<plan>-diet`. Resolved first so `diet .` names a
 * real sibling, not an in-tree path. */
export function defaultFolderPath(dir: string, plan: DietPlan | typeof BUDGET_LABEL): string {
  const abs = resolve(dir)
  return join(dirname(abs), `${basename(abs)}-${plan}-diet`)
}

/** The `n`th renamed form of an output path: `a-keto-diet.pdf` → `a-keto-diet-2.pdf`; a folder (`isFolder`)
 * gets the suffix at the end. */
export function numbered(path: string, n: number, isFolder: boolean): string {
  if (isFolder) return `${path}-${n}`
  const ext = extname(path)
  return `${path.slice(0, path.length - ext.length)}-${n}${ext}`
}

/** `today 09:41` for a time on the same local day as `nowMs`, else `2026-12-01 09:41`. */
export function formatWhen(mtimeMs: number, nowMs: number): string {
  const when = new Date(mtimeMs)
  const now = new Date(nowMs)
  const two = (n: number): string => String(n).padStart(2, '0')
  const clock = `${two(when.getHours())}:${two(when.getMinutes())}`
  const sameDay =
    when.getFullYear() === now.getFullYear() &&
    when.getMonth() === now.getMonth() &&
    when.getDate() === now.getDate()
  return sameDay
    ? `today ${clock}`
    : `${when.getFullYear()}-${two(when.getMonth() + 1)}-${two(when.getDate())} ${clock}`
}
