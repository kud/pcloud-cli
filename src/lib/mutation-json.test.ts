import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

// Exercising the CLI's actual Commander parser catches a flag that looks
// present in source but was accidentally registered on the wrong command.
const cli = fileURLToPath(new URL("../cli.ts", import.meta.url))

const apiMutations = [
  "mkdir",
  "rmdir",
  "copy-file",
  "move-file",
  "rename-file",
  "delete-file",
  "revert-revision",
  "share-folder",
  "accept-share",
  "decline-share",
  "remove-share",
  "delete-publink",
] as const

describe("API mutation --json flags", () => {
  it.each(apiMutations)("%s exposes --json in its own help", (name) => {
    const help = execFileSync(
      process.execPath,
      ["--import", "tsx", cli, name, "--help"],
      { encoding: "utf8", timeout: 15_000 },
    )
    expect(help).toContain("--json")
  })
})
