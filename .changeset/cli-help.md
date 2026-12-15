---
'onadiet': minor
---

A readable `diet --help` rendered from the CLI spec, `diet <command> --help`, and `-v, --version`. Errors go to standard error and standard output stays empty (with `--json` the error object stays on standard output); a usage error is the message plus one line pointing to help. `run` resolves to `{ code, output, errorOutput }` and `HELP` is removed. Help, version, completion and usage errors no longer load the engines.
