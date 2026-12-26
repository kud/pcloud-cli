import { describe, expect, it } from "vitest"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

// bin.ts is what `pcloud` runs. The other subprocess tests start cli.ts
// directly, so without these a launcher that runs nothing would pass them all.
const BIN = fileURLToPath(new URL("./bin.ts", import.meta.url))
const TSX = fileURLToPath(new URL("../node_modules/.bin/tsx", import.meta.url))

// An empty HOME and cwd keep stored tokens and any .env out of the subprocess.
const runBin = (...args: string[]) => {
  const home = mkdtempSync(join(tmpdir(), "pcloud-cli-bin-"))
  try {
    return spawnSync(TSX, [BIN, ...args], {
      cwd: home,
      env: { ...process.env, HOME: home },
      encoding: "utf8",
      timeout: 60_000,
    })
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

describe("the pcloud launcher", () => {
  it("runs the command it is given", () => {
    const { status, stdout } = runBin("mkdir", "--help")
    expect(status).toBe(0)
    expect(stdout).toContain("--json")
  })

  it("prints the version", () => {
    expect(runBin("--version").stdout).toMatch(/^\d+\.\d+\.\d+/)
  })
})
