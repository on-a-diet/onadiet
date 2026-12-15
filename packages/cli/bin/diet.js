#!/usr/bin/env node
import { run, nodePorts } from '../dist/index.js'

// A reader that goes away early (`diet --help | head -1`) makes a write fail with EPIPE; that is not an error.
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (error) => {
    if (error.code !== 'EPIPE') throw error
  })
}

const result = await run(process.argv.slice(2), nodePorts)
// Set exitCode and let the streams flush naturally — a synchronous process.exit() can truncate a piped write.
process.exitCode = result.code
if (result.output !== '') process.stdout.write(result.output)
if (result.errorOutput !== '') process.stderr.write(result.errorOutput)
