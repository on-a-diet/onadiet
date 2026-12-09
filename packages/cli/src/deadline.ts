/**
 * The `--timeout` deadline. It measures work, not the wait for a person: while a question is on the screen
 * the clock is paused, so answering slowly never aborts the files that follow. One deadline serves the whole
 * run (every file and every `--to-total` pass), so the budget is shared, not reset per file.
 */
export interface Deadline {
  /** Aborts when the budget of working time is spent; `undefined` when no `--timeout` was given. */
  readonly signal: AbortSignal | undefined
  /** Stop the clock (a question is being asked). No effect once the deadline has fired. */
  pause(): void
  /** Start the clock again with what is left of the budget. */
  resume(): void
}

export function createDeadline(
  timeoutMs: number | undefined,
  now: () => number = Date.now,
): Deadline {
  if (timeoutMs === undefined) return { signal: undefined, pause: () => {}, resume: () => {} }
  const controller = new AbortController()
  let remaining = timeoutMs
  let timer: ReturnType<typeof setTimeout> | undefined
  let startedAt = 0

  const resume = (): void => {
    if (timer !== undefined || controller.signal.aborted) return
    startedAt = now()
    timer = setTimeout(
      () => controller.abort(new DOMException('The operation timed out.', 'TimeoutError')),
      Math.max(0, remaining),
    )
    timer.unref() // a pending deadline never keeps the process alive
  }
  const pause = (): void => {
    if (timer === undefined) return
    clearTimeout(timer)
    timer = undefined
    remaining -= now() - startedAt
  }
  resume()
  return { signal: controller.signal, pause, resume }
}
