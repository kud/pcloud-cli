import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

let root: string

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "pcloud-cli-signals-"))
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

const source = (name: string): string =>
  JSON.stringify(fileURLToPath(new URL(name, import.meta.url)))

const tsx = fileURLToPath(
  new URL("../../node_modules/tsx/dist/loader.mjs", import.meta.url),
)

// node with the tsx loader rather than the tsx binary, which would put a parent
// process between the signal and the code under test.
const run = (body: string) => {
  const script = join(root, "script.mts")
  writeFileSync(script, body)
  return spawnSync(process.execPath, ["--import", tsx, script], {
    encoding: "utf8",
    timeout: 30_000,
  })
}

// Signals itself, then stays busy, as synchronous work on a snapshot would.
const interrupt = `() => {
  process.kill(process.pid, "SIGTERM")
  const until = Date.now() + 100
  while (Date.now() < until);
}`

describe("deliverSignals", () => {
  it.each([
    ["while the program loads", "await work()"],
    [
      "from an I/O callback",
      `const { readFile } = await import("node:fs")
       await new Promise((done) => readFile(import.meta.filename, () => done(work())))`,
    ],
  ])("sees a signal raised %s", (_, call) => {
    const result = run(
      `import { deliverSignals, holdSignals } from ${source("./signals.ts")}
       const work = async () => {
         const held = holdSignals()
         ;(${interrupt})()
         await deliverSignals()
         held.release()
         process.stdout.write(String(held.received()))
       }
       ${call}`,
    )

    expect(result.stdout).toBe("SIGTERM")
  })
})
