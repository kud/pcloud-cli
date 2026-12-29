import { createHash } from "node:crypto"
import { spawnSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { fileURLToPath, pathToFileURL } from "node:url"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

const CLI = fileURLToPath(new URL("./cli.ts", import.meta.url))
const TSX = new URL("../node_modules/tsx/dist/loader.mjs", import.meta.url)

// Loaded ahead of the CLI: raises a real signal the moment the database has been
// copied for reading, then stays busy, as the synchronous read would. It also
// answers every request locally, and can pose as a terminal for the browser.
const PRELOAD = `
import fs from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { basename, dirname } from "node:path"

const copy = fs.copyFileSync
let raised = false
fs.copyFileSync = (from, to, ...rest) => {
  copy(from, to, ...rest)
  if (raised || !basename(dirname(String(to))).startsWith("pcloud-cli-")) return
  raised = true
  fs.writeFileSync(process.env.RAISED, "")
  process.kill(process.pid, process.env.RAISE)
  const until = Date.now() + 100
  while (Date.now() < until);
}
syncBuiltinESMExports()

const request = globalThis.fetch
globalThis.fetch = async (input, init) =>
  /^https?:/.test(String(input?.url ?? input))
    ? new Response('{"result":0}')
    : request(input, init)

if (process.env.FAKE_TTY) {
  for (const stream of [process.stdin, process.stdout])
    Object.defineProperty(stream, "isTTY", { value: true })
  process.stdin.setRawMode = () => process.stdin
}
`

// One pair with no remote target, so that prune has something it would delete.
const SCHEMA = `
  CREATE TABLE syncfolder (id INTEGER PRIMARY KEY, folderid INTEGER, localpath TEXT);
  CREATE TABLE folder (id INTEGER PRIMARY KEY, parentfolderid INTEGER, name TEXT);
  CREATE TABLE task (id INTEGER PRIMARY KEY, syncid INTEGER, name TEXT,
    type INTEGER, itemid INTEGER, localitemid INTEGER, inprogress INTEGER);
  CREATE TABLE localfolder (syncid INTEGER);
  CREATE TABLE localfile (syncid INTEGER);
  CREATE TABLE syncedfolder (syncid INTEGER);
  CREATE TABLE syncfolderdelayed (syncid INTEGER);
  CREATE TABLE setting (id TEXT PRIMARY KEY, value TEXT);
  INSERT INTO syncfolder VALUES (1, NULL, '/nonexistent/pair');
  INSERT INTO task (id, syncid, name, itemid) VALUES (1, 1, 'stranded', 0);
`

let root: string
let home: string
let database: string
let preload: string

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "interrupt-"))
  home = join(root, "home")
  mkdirSync(join(home, ".pcloud"), { recursive: true })
  preload = join(root, "preload.mjs")
  writeFileSync(preload, PRELOAD)

  // The same fixture where the CLI looks by default, for the commands without
  // --db, and apart from it for those that write.
  database = join(root, "data.db")
  for (const path of [database, join(home, ".pcloud", "data.db")]) {
    const db = new DatabaseSync(path)
    db.exec(SCHEMA)
    db.close()
  }
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

const digest = (path: string): string =>
  createHash("sha256").update(readFileSync(path)).digest("hex")

const interrupt = (
  signal: NodeJS.Signals,
  args: string[],
  extra: NodeJS.ProcessEnv = {},
) => {
  const temporary = mkdtempSync(join(root, "tmp-"))
  const raised = join(temporary, "raised")
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    TMPDIR: temporary,
    RAISE: signal,
    RAISED: raised,
  }
  delete env.PCLOUD_AUTH
  delete env.PCLOUD_ACCESS_TOKEN
  delete env.PCLOUD_CLIENT_ID
  delete env.PCLOUD_CLIENT_SECRET
  Object.assign(env, extra)

  const result = spawnSync(
    process.execPath,
    [
      "--import",
      TSX.href,
      "--import",
      pathToFileURL(preload).href,
      CLI,
      ...args,
    ],
    { cwd: home, env, encoding: "utf8", timeout: 30_000 },
  )

  return {
    result,
    raised: existsSync(raised),
    left: readdirSync(temporary).filter((name) =>
      name.startsWith("pcloud-cli-"),
    ),
  }
}

const SIGNALS = ["SIGINT", "SIGTERM"] as const
const TOKEN = { PCLOUD_ACCESS_TOKEN: "fixture" }
const db = () => ["--db", database]

const COMMANDS: [string, () => string[], NodeJS.ProcessEnv?][] = [
  ["sync", () => ["sync", ...db()]],
  ["sync <id>", () => ["sync", "status", "1", ...db()]],
  ["sync --debug", () => ["sync", "status", "--debug", ...db()]],
  ["sync prune", () => ["sync", "prune", "1", "--apply", "--yes", ...db()]],
  [
    "sync clear-tasks",
    () => ["sync", "clear-tasks", "1", "--apply", "--yes", ...db()],
  ],
  ["sync add", () => ["sync", "add", "new", "--root", root, ...db()]],
  ["settings", () => ["settings"]],
  ["settings ignore", () => ["settings", "ignore"]],
  [
    "settings ignore add",
    () => ["settings", "ignore", "add", "a", "--apply", "--force", ...db()],
  ],
  [
    "settings ignore remove",
    () => ["settings", "ignore", "remove", "a", ...db()],
  ],
  ["settings ignore set", () => ["settings", "ignore", "set", "a", ...db()]],
  ["doctor, logged out", () => ["doctor", ...db()]],
  ["doctor, logged in", () => ["doctor", ...db()], TOKEN],
]

describe.each(SIGNALS)("%s while a snapshot is being read", (signal) => {
  it.each(COMMANDS)(
    "%s removes the copy, writes nothing and dies of the signal",
    (_, args, env) => {
      const before = digest(database)

      const run = interrupt(signal, args(), env)

      expect(run.raised).toBe(true)
      expect(run.left).toEqual([])
      expect(run.result.signal).toBe(signal)
      expect(digest(database)).toBe(before)
      expect(
        readdirSync(root).filter((name) => name.includes("backup")),
      ).toEqual([])
    },
    30_000,
  )

  it.each(["sync", "settings"])(
    "browse, on the %s screen, removes the copy and restores the terminal",
    (screen) => {
      const run = interrupt(signal, ["browse", "--screen", screen], {
        ...TOKEN,
        FAKE_TTY: "1",
        // Ink leaves the screen alone when it believes it is running in CI.
        CI: "false",
        CONTINUOUS_INTEGRATION: "false",
      })

      expect(run.raised).toBe(true)
      expect(run.left).toEqual([])
      expect(run.result.signal).toBe(signal)
      // Into the alternate screen, and out of it again.
      expect(run.result.stdout).toContain("\x1b[?1049h")
      expect(run.result.stdout).toContain("\x1b[?1049l")
    },
    30_000,
  )
})

describe("SIGHUP while a snapshot is being read", () => {
  it("removes the copy and dies of the signal", () => {
    const run = interrupt("SIGHUP", ["sync", ...db()])

    expect(run.raised).toBe(true)
    expect(run.left).toEqual([])
    expect(run.result.signal).toBe("SIGHUP")
  }, 30_000)
})

describe("transfers without --watch", () => {
  it.each([
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ] as const)(
    "exits after %s with %i",
    (signal, status) => {
      const run = interrupt(signal, ["transfers", ...db()])

      expect(run.raised).toBe(true)
      expect(run.left).toEqual([])
      expect(run.result.status).toBe(status)
    },
    30_000,
  )
})

describe("sync with an unknown id", () => {
  it("exits 1 and still removes the copy", () => {
    const temporary = mkdtempSync(join(root, "tmp-"))
    const result = spawnSync(
      process.execPath,
      ["--import", TSX.href, CLI, "sync", "status", "9", ...db()],
      {
        cwd: home,
        env: { ...process.env, HOME: home, TMPDIR: temporary },
        encoding: "utf8",
        timeout: 30_000,
      },
    )

    expect(result.status).toBe(1)
    expect(result.stderr).toContain("no sync pair with id 9")
    expect(
      readdirSync(temporary).filter((name) => name.startsWith("pcloud-cli-")),
    ).toEqual([])
  }, 30_000)
})
