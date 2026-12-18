import type { DatabaseSync } from "node:sqlite"

// Read-only view of the daemon's task queue. A task is not necessarily a file
// transfer: until the task type codes are observed during real uploads and
// downloads, do not guess the direction or present a progress percentage.
export type TransferTask = {
  id: number
  name: string | null
  syncid: number | null
  localpath: string | null
  type: number | null
  inprogress: number
}

type TaskRow = {
  id: number
  name: string | null
  syncid: number | null
  localpath: string | null
  type: number | null
  inprogress: number | null
}

// The explicit column allowlist is intentional: the local database also holds
// authentication and Crypto data. Never select arbitrary columns or dump rows.
export const readTransferTasks = (db: DatabaseSync): TransferTask[] => {
  const rows = db
    .prepare(
      `SELECT task.id, task.name, task.syncid, syncfolder.localpath,
              task.type, task.inprogress
       FROM task
       LEFT JOIN syncfolder ON syncfolder.id = task.syncid
       ORDER BY task.inprogress DESC, task.id ASC`,
    )
    .all() as unknown as TaskRow[]

  return rows.map((row) => ({
    id: Number(row.id),
    name: row.name === null ? null : String(row.name),
    syncid: row.syncid === null ? null : Number(row.syncid),
    localpath: row.localpath === null ? null : String(row.localpath),
    type: row.type === null ? null : Number(row.type),
    inprogress: Number(row.inprogress ?? 0),
  }))
}
