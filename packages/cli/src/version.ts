/** The package version, read from `package.json` when the bundle is built; the one place it is stored. */
import pkg from '../package.json'

export const VERSION: string = pkg.version
