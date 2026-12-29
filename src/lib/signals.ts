import { setImmediate } from "node:timers/promises"

// The temporary copy of the database carries the whole of it, and a process with
// no handler dies in the middle of the synchronous work that would remove it.
// Holding a handler makes Node deliver the signal between turns of the event
// loop instead, once that work has finished.
const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const

export const holdSignals = (onStop: () => void = () => {}) => {
  let received: NodeJS.Signals | undefined
  const stop = (signal: NodeJS.Signals): void => {
    received = signal
    onStop()
  }
  STOP_SIGNALS.forEach((signal) => process.on(signal, stop))

  return {
    received: (): NodeJS.Signals | undefined => received,
    release: (): void => {
      STOP_SIGNALS.forEach((signal) => process.removeListener(signal, stop))
    },
  }
}

// Lets a signal raised during synchronous work reach its handler. Two turns,
// because from an I/O callback, or while the program is still loading, the first
// one ends before the loop has looked for signals again.
export const deliverSignals = async (): Promise<void> => {
  await setImmediate()
  await setImmediate()
}
