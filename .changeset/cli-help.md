---
'onadiet': minor
---

A readable `diet --help`, `diet <command> --help`, `diet help [command]` and `-v, --version`. Breaking for scripts: error messages moved from standard output to standard error (read them with `2>&1`; with `--json` the error object stays on standard output), and a usage error is the message plus one pointer line instead of the whole help screen. `diet checkup` now loads each engine and exits 2 when one cannot load. `run` resolves to `{ code, output, errorOutput }`, `CliPorts` gains required `stdoutIsTerminal`, and `HELP` is removed. Help, version, completion and usage errors no longer load the engines.
