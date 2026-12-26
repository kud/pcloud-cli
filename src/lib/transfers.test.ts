import { createHash } from "node:crypto"
import { spawnSync } from "node:child_process"
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { fileURLToPath } from "node:url"
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest"
import {
  captureTasks,
  formatCapture,
  parseInterval,
  readTransferTasks,
  runCaptures,
} from "./transfers.js"

const SECRET = "SECRET-NEVER-EXPOSE"

const SCHEMA = `
  CREATE TABLE syncfolder (id INTEGER PRIMARY KEY, localpath TEXT);
  CREATE TABLE task (
    id INTEGER PRIMARY KEY,
    name TEXT,
    syncid INTEGER,
    type INTEGER,
    inprogress INTEGER
  );
  CREATE TABLE setting (id TEXT PRIMARY KEY, value TEXT);
  CREATE TABLE cryptofilekey (fileid INTEGER PRIMARY KEY, enckey TEXT);
  INSERT INTO syncfolder (id, localpath) VALUES (1, '/tmp/pcloud-project');
  INSERT INTO task (id, name, syncid, type, inprogress) VALUES
    (10, 'queued.txt', 1, 3, 0),
    (11, 'upload.bin', 1, 2, 2),
    (12, 'orphaned.txt', 99, NULL, NULL);
  INSERT INTO setting (id, value) VALUES ('auth', '${SECRET}');
  INSERT INTO cryptofilekey (fileid, enckey) VALUES (1, '${SECRET}');
`

const databases: DatabaseSync[] = []
const saved = process.env.TMPDIR
let root: string
let scratch: string

const open = (path: string): DatabaseSync => {
  const db = new DatabaseSync(path)
  databases.push(db)
  return db
}

const fixture = (path = ":memory:"): DatabaseSync => {
  const db = open(path)
  db.exec(SCHEMA)
  return db
}

const digest = (path: string): string =>
  createHash("sha256").update(readFileSync(path)).digest("hex")

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "pcloud-cli-transfers-"))
  // The snapshot copies go to os.tmpdir(), so an empty one of our own shows
  // whether any was left behind.
  scratch = mkdtempSync(join(root, "tmp-"))
  process.env.TMPDIR = scratch
})

afterEach(() => {
  while (databases.length) databases.pop()?.close()
  expect(readdirSync(scratch)).toEqual([])
})

afterAll(() => {
  if (saved === undefined) delete process.env.TMPDIR
  else process.env.TMPDIR = saved
  rmSync(root, { recursive: true, force: true })
})

describe("readTransferTasks", () => {
  it("orders by the raw inprogress value and passes the codes through", () => {
    expect(readTransferTasks(fixture())).toEqual([
      {
        id: 11,
        name: "upload.bin",
        syncid: 1,
        localpath: "/tmp/pcloud-project",
        type: 2,
        inprogress: 2,
      },
      {
        id: 10,
        name: "queued.txt",
        syncid: 1,
        localpath: "/tmp/pcloud-project",
        type: 3,
        inprogress: 0,
      },
      {
        id: 12,
        name: "orphaned.txt",
        syncid: 99,
        localpath: null,
        type: null,
        inprogress: null,
      },
    ])
  })

  it("returns an empty array when no tasks are queued", () => {
    const db = fixture()
    db.exec("DELETE FROM task")
    expect(readTransferTasks(db)).toEqual([])
  })

  it("does not expose credential or Crypto rows", () => {
    expect(JSON.stringify(readTransferTasks(fixture()))).not.toContain(SECRET)
  })

  it.each([
    ["DROP TABLE task", 'it has no "task" table'],
    ["DROP TABLE syncfolder", 'it has no "syncfolder" table'],
    [
      "ALTER TABLE task DROP COLUMN inprogress",
      'its "task" table has no inprogress column',
    ],
    [
      "DROP TABLE task; CREATE VIEW task AS SELECT 1 AS id, value AS name, 1 AS syncid, 1 AS type, 1 AS inprogress FROM setting",
      'it has no "task" table',
    ],
  ])("refuses a different schema: %s", (change, message) => {
    const db = fixture()
    db.exec(change)
    expect(() => readTransferTasks(db)).toThrow(message)
  })
})

describe("captureTasks", () => {
  it("reads rows still in the -wal and leaves the source files alone", () => {
    const path = join(root, "live.db")
    const writer = fixture(path)
    writer.exec("PRAGMA journal_mode = WAL")
    writer.exec("INSERT INTO task (id, name) VALUES (13, 'in-wal.txt')")
    const before = [path, `${path}-wal`].map(digest)

    const { tasks } = captureTasks(path)

    expect(tasks.map((task) => task.name)).toContain("in-wal.txt")
    expect([path, `${path}-wal`].map(digest)).toEqual(before)
  })

  it("names the file it looked for when there is none", () => {
    const path = join(root, "absent.db")
    expect(() => captureTasks(path)).toThrow(`No pCloud database at ${path}`)
    expect(existsSync(path)).toBe(false)
  })

  it("says so when the file is not a database", () => {
    const path = join(root, "noise.db")
    writeFileSync(path, "not a database ".repeat(100))
    expect(() => captureTasks(path)).toThrow(
      `Could not read the task queue from ${path}`,
    )
  })

  it("removes the copy when the copy itself fails", () => {
    // A directory passes the existence check and then cannot be copied.
    expect(() => captureTasks(root)).toThrow()
  })
})

describe("formatCapture", () => {
  const capturedAt = "2026-01-01T00:00:00.000Z"

  it("shows codes raw, without claiming a state or a direction", () => {
    const text = formatCapture({
      capturedAt,
      tasks: readTransferTasks(fixture()),
    }).join("\n")

    expect(text).toContain("#11  upload.bin  [type 2 · inprogress 2 · pair #1]")
    expect(text).toContain("[type not set · inprogress not set · pair #99]")
    expect(text).toContain("meaning is unverified")
    expect(text).not.toMatch(/\b(queued|in progress|uploading|downloading) /)
  })

  it("does not let an empty task table read as nothing transferring", () => {
    expect(formatCapture({ capturedAt, tasks: [] }).join(" ")).toContain(
      "does not show that nothing is transferring",
    )
  })

  it("strips control characters from names and paths", () => {
    const text = formatCapture({
      capturedAt,
      tasks: [
        {
          id: 1,
          name: "a\x1b[2Jb",
          syncid: null,
          localpath: "/x\ny",
          type: 0,
          inprogress: 0,
        },
      ],
    }).join("\n")

    expect(text).toContain("a?[2Jb")
    expect(text).toContain("/x?y")
  })
})

describe("parseInterval", () => {
  it("accepts 2 to 3600 seconds", () => {
    expect(["2", "5", "3600"].map(parseInterval)).toEqual([2, 5, 3600])
  })

  it.each(["1", "0", "", "abc", "Infinity", "3601", "1e13"])(
    "refuses %j",
    (text) => {
      expect(() => parseInterval(text)).toThrow("between 2 and 3600")
    },
  )
})

describe("runCaptures", () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it("shows once without an interval", async () => {
    const show = vi.fn()
    await runCaptures(show, null)
    expect(show).toHaveBeenCalledTimes(1)
  })

  it("waits the whole interval after a refresh before the next one", async () => {
    const starts: number[] = []
    const show = vi.fn(() => {
      starts.push(Date.now())
      if (starts.length === 3) process.emit("SIGINT", "SIGINT")
    })

    await runCaptures(show, 0.05)

    expect(show).toHaveBeenCalledTimes(3)
    expect(starts[1]! - starts[0]!).toBeGreaterThanOrEqual(45)
    expect(process.listenerCount("SIGINT")).toBe(0)
  })

  // A real signal, raised in a subprocess while the synchronous capture runs:
  // the case where a process without a handler would die holding the copy.
  it.each([
    ["SIGINT", "null", 130],
    ["SIGINT", "60", 0],
    ["SIGTERM", "60", 143],
    ["SIGHUP", "60", 129],
  ])(
    "%s mid-capture (interval %s) lets cleanup run, then exits %i",
    (signal, interval, status) => {
      const script = join(root, "interrupted.mts")
      const marker = join(root, "cleaned")
      const module = fileURLToPath(new URL("./transfers.ts", import.meta.url))
      writeFileSync(
        script,
        `import { writeFileSync } from "node:fs"
         import { runCaptures } from ${JSON.stringify(module)}
         await runCaptures(() => {
           try {
             process.kill(process.pid, "${signal}")
             const until = Date.now() + 100
             while (Date.now() < until);
           } finally {
             writeFileSync(${JSON.stringify(marker)}, "done")
           }
         }, ${interval})`,
      )
      rmSync(marker, { force: true })

      const tsx = fileURLToPath(
        new URL("../../node_modules/tsx/dist/loader.mjs", import.meta.url),
      )
      // node with the tsx loader rather than the tsx binary, which would put a
      // parent process between the signal and the code under test.
      const result = spawnSync(process.execPath, ["--import", tsx, script], {
        env: { ...process.env, TMPDIR: root },
        timeout: 30_000,
      })

      expect(existsSync(marker)).toBe(true)
      expect(result.status).toBe(status)
    },
  )
})
