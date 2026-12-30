import { describe, expect, it } from "vitest"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"

const CLI = fileURLToPath(new URL("./cli.ts", import.meta.url))
const TSX = fileURLToPath(new URL("../node_modules/.bin/tsx", import.meta.url))

// The URL is checked before any credential is looked up, so these run with no
// login and touch no network: a typo should cost nothing but the error.
const run = (args: string[]) =>
  spawnSync(TSX, [CLI, "upload-url", ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 60_000,
  })

describe("upload-url argument checks", () => {
  it("refuses something that is not a URL", () => {
    const { status, stderr } = run(["example.com/a.zip", "/Downloads"])
    expect(status).toBe(1)
    expect(stderr).toMatch(/Not a URL/)
  })

  it("refuses a scheme pCloud cannot fetch", () => {
    const { status, stderr } = run(["file:///etc/passwd", "/Downloads"])
    expect(status).toBe(1)
    expect(stderr).toMatch(/http and https/)
  })

  it("is listed in --help", () => {
    const { stdout } = spawnSync(TSX, [CLI, "--help"], { encoding: "utf8" })
    expect(stdout).toContain("upload-url")
  })
})
