import { constants } from "node:os"
import type { DatabaseSync } from "node:sqlite"
import { setImmediate, setTimeout } from "node:timers/promises"
import { snapshot } from "./sync.js"

// Read-only view of the daemon's task queue. A task is not necessarily a file
// transfer: until the task type codes are observed during real uploads and
// downloads, do not guess the direction or present a progress percentage.
export type TransferTask = {
  id: number
  name: string | null
  syncid: number | null
  localpath: string | null
  type: number | null
  inprogress: number | null
}

export type Capture = { capturedAt: string; tasks: TransferTask[] }

// The explicit column allowlist is intentional: the local database also holds
// authentication and Crypto data. Never select arbitrary columns or dump rows.
const COLUMNS = {
  task: ["id", "name", "syncid", "type", "inprogress"],
  syncfolder: ["id", "localpath"],
} as const

// The schema is pCloud's and undocumented, so a release may change it. Saying
// which part is missing beats a bare SQL error. Only real tables count: a view
// could put any other table's rows behind these names.
const assertSchema = (db: DatabaseSync): void => {
  Object.entries(COLUMNS).forEach(([table, columns]) => {
    const found = db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(table)
    if (!found) throw new Error(`it has no "${table}" table`)

    const present = new Set(
      db
        .prepare("SELECT name FROM pragma_table_info(?)")
        .all(table)
        .map((row) => String(row.name)),
    )
    const missing = columns.filter((column) => !present.has(column))
    if (missing.length) {
      throw new Error(
        `its "${table}" table has no ${missing.join(", ")} column`,
      )
    }
  })
}

const numberOrNull = (value: unknown): number | null =>
  value === null ? null : Number(value)

const textOrNull = (value: unknown): string | null =>
  value === null ? null : String(value)

export const readTransferTasks = (db: DatabaseSync): TransferTask[] => {
  assertSchema(db)

  return db
    .prepare(
      `SELECT task.id, task.name, task.syncid, syncfolder.localpath,
              task.type, task.inprogress
       FROM task
       LEFT JOIN syncfolder ON syncfolder.id = task.syncid
       ORDER BY task.inprogress DESC, task.id ASC`,
    )
    .all()
    .map((row) => ({
      id: Number(row.id),
      name: textOrNull(row.name),
      syncid: numberOrNull(row.syncid),
      localpath: textOrNull(row.localpath),
      type: numberOrNull(row.type),
      inprogress: numberOrNull(row.inprogress),
    }))
}

export const captureTasks = (dbPath: string): Capture => {
  const snap = snapshot(dbPath)
  try {
    const tasks = readTransferTasks(snap.db)
    return { capturedAt: new Date().toISOString(), tasks }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    // The daemon writes while we copy, so a damaged copy says nothing about the
    // health of the database itself.
    const hint = reason.includes("malformed")
      ? " (the copy may have been taken mid-write; try again)"
      : ""
    throw new Error(
      `Could not read the task queue from ${dbPath}: ${reason}${hint}`,
    )
  } finally {
    snap.close()
  }
}

// Names come from the cloud, shared folders included, so a control character in
// one must not reach the terminal as an escape sequence.
const printable = (text: string): string => text.replace(/\p{Cc}/gu, "?")

const raw = (label: string, value: number | null): string =>
  value === null ? `${label} not set` : `${label} ${value}`

const formatTask = (task: TransferTask): string[] => {
  const details = [
    raw("type", task.type),
    raw("inprogress", task.inprogress),
    task.syncid === null ? "no pair" : `pair #${task.syncid}`,
  ].join(" · ")
  const line = `  #${task.id}  ${printable(task.name ?? "(no name)")}  [${details}]`

  return task.localpath ? [line, `      ${printable(task.localpath)}`] : [line]
}

export const formatCapture = ({ capturedAt, tasks }: Capture): string[] => {
  const title = `pCloud Drive task queue  ${capturedAt}`

  // Only `task` is read, so an empty one must not read as "nothing is moving".
  if (tasks.length === 0) {
    return [
      title,
      "",
      "The task table is empty. No other table is read, so this does not show",
      "that nothing is transferring.",
      "",
    ]
  }

  return [
    title,
    "",
    ...tasks.flatMap(formatTask),
    "",
    "type and inprogress are raw values whose meaning is unverified; direction",
    "and progress are not shown.",
    "",
  ]
}

export const MIN_INTERVAL = 2
// Far below the 2^31 ms a timer can hold: past that, Node fires after 1 ms and
// the watch would copy the database in a tight loop.
export const MAX_INTERVAL = 3600

export const parseInterval = (text: string): number => {
  const seconds = Number(text)
  if (!(seconds >= MIN_INTERVAL && seconds <= MAX_INTERVAL)) {
    throw new Error(
      `--interval must be between ${MIN_INTERVAL} and ${MAX_INTERVAL} seconds`,
    )
  }
  return seconds
}

const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const

// Calls `show` once, or with an interval until a signal arrives. The pause
// starts after `show` returns, so refreshes cannot overlap.
//
// Holding a signal handler is what protects the temporary copy, which carries
// the whole database: Node then delivers the signal between turns of the event
// loop, after the synchronous capture has removed its files, instead of the
// process dying in the middle of it.
export const runCaptures = async (
  show: () => void,
  intervalSeconds: number | null,
): Promise<void> => {
  const controller = new AbortController()
  let received: NodeJS.Signals | undefined
  const stop = (signal: NodeJS.Signals): void => {
    received = signal
    controller.abort()
  }
  // A closed pipe (`… --watch --json | head -1`) ends the watch too; without
  // this it would go on copying the database for nobody.
  const hangUp = (): void => controller.abort()

  STOP_SIGNALS.forEach((signal) => process.on(signal, stop))
  process.stdout.on("error", hangUp)
  try {
    do {
      show()
      // A turn of the event loop, so a signal or pipe error raised during the
      // capture is seen before deciding whether to go on.
      await setImmediate()
      if (intervalSeconds === null || controller.signal.aborted) break
      await setTimeout(intervalSeconds * 1000, undefined, {
        signal: controller.signal,
      }).catch((error: unknown) => {
        if (!controller.signal.aborted) throw error
      })
    } while (!controller.signal.aborted)
  } finally {
    STOP_SIGNALS.forEach((signal) => process.removeListener(signal, stop))
    process.stdout.removeListener("error", hangUp)
  }

  // Ctrl-C is how a watch is meant to end; any other interruption is reported
  // the way the shell would have reported it.
  const expected = intervalSeconds !== null && received === "SIGINT"
  if (received && !expected) {
    process.exitCode = 128 + constants.signals[received]
  }
}
