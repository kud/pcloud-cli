import { DatabaseSync } from "node:sqlite"
import { afterEach, describe, expect, it } from "vitest"
import { readTransferTasks } from "./transfers.js"

const databases: DatabaseSync[] = []

const fixture = (): DatabaseSync => {
  const db = new DatabaseSync(":memory:")
  databases.push(db)
  db.exec(`
    CREATE TABLE syncfolder (id INTEGER PRIMARY KEY, localpath TEXT);
    CREATE TABLE task (
      id INTEGER PRIMARY KEY,
      name TEXT,
      syncid INTEGER,
      type INTEGER,
      inprogress INTEGER
    );
    CREATE TABLE setting (id TEXT PRIMARY KEY, value TEXT);
    INSERT INTO syncfolder (id, localpath) VALUES (1, '/tmp/pcloud-project');
    INSERT INTO task (id, name, syncid, type, inprogress) VALUES
      (10, 'queued.txt', 1, 3, 0),
      (11, 'upload.bin', 1, 2, 2),
      (12, 'orphaned.txt', 99, NULL, NULL);
    INSERT INTO setting (id, value) VALUES ('auth', 'SECRET-NEVER-EXPOSE');
  `)
  return db
}

afterEach(() => {
  while (databases.length) databases.pop()?.close()
})

describe("readTransferTasks", () => {
  it("returns active entries first and preserves the daemon's raw status/type", () => {
    const db = fixture()
    expect(readTransferTasks(db)).toEqual([
      {
        id: 11, name: "upload.bin", syncid: 1,
        localpath: "/tmp/pcloud-project", type: 2, inprogress: 2,
      },
      {
        id: 10, name: "queued.txt", syncid: 1,
        localpath: "/tmp/pcloud-project", type: 3, inprogress: 0,
      },
      {
        id: 12, name: "orphaned.txt", syncid: 99,
        localpath: null, type: null, inprogress: 0,
      },
    ])
  })

  it("returns an empty array when no tasks are queued", () => {
    const db = fixture()
    db.exec("DELETE FROM task")
    expect(readTransferTasks(db)).toEqual([])
  })

  it("does not expose sensitive settings or alter the source database", () => {
    const db = fixture()
    const before = (db.prepare("SELECT COUNT(*) AS n FROM task").get() as { n: number }).n
    const output = JSON.stringify(readTransferTasks(db))
    expect(output).not.toContain("SECRET-NEVER-EXPOSE")
    expect((db.prepare("SELECT COUNT(*) AS n FROM task").get() as { n: number }).n).toBe(before)
  })
})
