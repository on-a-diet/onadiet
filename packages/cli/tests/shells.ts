import { existsSync } from 'node:fs'

/**
 * The path of an installed shell, from the first existing candidate. Locally a missing shell is `undefined`
 * and its tests skip; on CI (`ci` true) a missing shell throws, so the shell tests cannot be skipped silently.
 */
export function findShell(
  name: string,
  candidates: readonly string[],
  ci: boolean,
  exists: (path: string) => boolean = existsSync,
): string | undefined {
  const found = candidates.find(exists)
  if (found === undefined && ci) {
    throw new Error(
      `${name} is required on CI for the completion tests but was not found in: ${candidates.join(', ')}`,
    )
  }
  return found
}
