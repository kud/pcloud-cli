import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest"
import type { Command } from "commander"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const CLI = fileURLToPath(new URL("./cli.ts", import.meta.url))
const TSX = fileURLToPath(new URL("../node_modules/.bin/tsx", import.meta.url))

const home = mkdtempSync(join(tmpdir(), "pcloud-cli-upload-url-"))
const saved = { ...process.env }

const renderedNotes: string[] = []
const renderedOk: string[] = []

vi.mock("./render.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./render.js")>()
  return {
    ...actual,
    note: vi.fn((message: string) => {
      renderedNotes.push(message)
    }),
    ok: vi.fn((message: string) => {
      renderedOk.push(message)
    }),
  }
})

let program: Command

beforeAll(async () => {
  process.env.HOME = home
  process.env.PCLOUD_AUTH = "session-token"
  delete process.env.PCLOUD_ACCESS_TOKEN
  delete process.env.PCLOUD_CLIENT_ID
  delete process.env.PCLOUD_CLIENT_SECRET
  ;({ program } = await import("./cli.js"))
})

afterAll(() => {
  process.env = saved
  rmSync(home, { recursive: true, force: true })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  renderedNotes.length = 0
  renderedOk.length = 0
  process.env.PCLOUD_AUTH = "session-token"
  delete process.env.PCLOUD_ACCESS_TOKEN
})

type SeenRequest = {
  url: string
  method: string
  body: URLSearchParams
}

const stubFetch = (answers: Record<string, unknown>) => {
  const seen: SeenRequest[] = []
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const parsed = new URL(url)
      const method = parsed.pathname.slice(1)
      seen.push({
        url,
        method: init?.method ?? "GET",
        body: new URLSearchParams(String(init?.body ?? "")),
      })
      const body = answers[method] ?? { result: 0 }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify(body),
        json: async () => body,
      } as Response
    }),
  )
  return seen
}

const runCli = async (...args: string[]) => {
  const logs: string[] = []
  const errors: string[] = []
  let exitCode: number | undefined

  vi.spyOn(console, "log").mockImplementation((...parts) => {
    logs.push(parts.join(" "))
  })
  vi.spyOn(console, "error").mockImplementation((...parts) => {
    errors.push(parts.join(" "))
  })
  vi.spyOn(process, "exit").mockImplementation((code) => {
    exitCode = typeof code === "number" ? code : 1
    throw new Error(`process.exit(${exitCode})`)
  })

  try {
    await program.parseAsync(["upload-url", ...args], { from: "user" })
  } catch (error) {
    if (!(error instanceof Error) || !error.message.startsWith("process.exit("))
      throw error
  }

  return {
    exitCode,
    logs: logs.join("\n"),
    stderr: errors.join("\n"),
    notes: [...renderedNotes],
    ok: [...renderedOk],
  }
}

describe("upload-url command", () => {
  it("resolves a folder path, POSTs downloadfile with credential in body, and prints human status", async () => {
    const seen = stubFetch({
      stat: {
        result: 0,
        metadata: { folderid: 77, isfolder: true, name: "Documents" },
      },
      downloadfile: {
        result: 0,
        metadata: [
          {
            fileid: 901,
            name: "report.pdf",
            isfolder: false,
            parentfolderid: 77,
            size: 2048,
          },
        ],
      },
    })

    const res = await runCli("https://example.com/report.pdf", "/Documents")

    expect(res.exitCode).toBeUndefined()
    expect(seen).toHaveLength(2)
    expect(new URL(seen[0]!.url).pathname).toBe("/stat")

    const call = seen[1]!
    expect(call.url).toBe("https://eapi.pcloud.com/downloadfile")
    expect(call.method).toBe("POST")
    expect(call.url).not.toContain("session-token")
    expect(call.body.get("url")).toBe("https://example.com/report.pdf")
    expect(call.body.get("folderid")).toBe("77")
    expect(call.body.get("nopartial")).toBe("1")
    expect(call.body.get("auth")).toBe("session-token")

    expect(res.notes).toEqual([
      "Fetching report.pdf from example.com into /Documents…",
    ])
    expect(res.ok).toEqual([
      "https://example.com/report.pdf → /Documents/report.pdf (2 KB)",
    ])
  })

  it("accepts a numeric folder id without calling stat and emits clean JSON under --json", async () => {
    const seen = stubFetch({
      downloadfile: {
        result: 0,
        metadata: [
          {
            fileid: 902,
            name: "archive.tar.gz",
            isfolder: false,
            parentfolderid: 42,
            path: "/Backups/archive.tar.gz",
            size: 4096,
          },
        ],
      },
    })

    const res = await runCli(
      "https://example.com/archive.tar.gz",
      "42",
      "--json",
    )

    expect(res.exitCode).toBeUndefined()
    expect(seen).toHaveLength(1)
    expect(seen[0]!.method).toBe("POST")
    expect(seen[0]!.body.get("folderid")).toBe("42")
    // Under --json, no human pre-fetch status line or confirmation may be rendered.
    expect(res.notes).toEqual([])
    expect(res.ok).toEqual([])
    expect(JSON.parse(res.logs)).toEqual({
      source: "https://example.com/archive.tar.gz",
      target: "/Backups/archive.tar.gz",
      fileid: 902,
      name: "archive.tar.gz",
      isfolder: false,
      parentfolderid: 42,
      path: "/Backups/archive.tar.gz",
      size: 4096,
    })
  })

  it("omits the size suffix in human output when pCloud returns no size", async () => {
    stubFetch({
      downloadfile: {
        result: 0,
        metadata: { fileid: 903, name: "blob.bin", isfolder: false },
      },
    })

    const res = await runCli("https://example.com/blob.bin", "0")

    expect(res.exitCode).toBeUndefined()
    expect(res.ok).toEqual(["https://example.com/blob.bin → 0/blob.bin"])
  })

  it("works with an OAuth access token in the POST body", async () => {
    delete process.env.PCLOUD_AUTH
    process.env.PCLOUD_ACCESS_TOKEN = "oauth-secret"

    const seen = stubFetch({
      downloadfile: {
        result: 0,
        metadata: [{ fileid: 904, name: "a.bin", isfolder: false, size: 10 }],
      },
    })

    const res = await runCli("https://example.com/a.bin", "0", "--json")

    expect(res.exitCode).toBeUndefined()
    expect(seen).toHaveLength(1)
    expect(seen[0]!.url).not.toContain("oauth-secret")
    expect(seen[0]!.body.get("access_token")).toBe("oauth-secret")
    expect(seen[0]!.body.get("auth")).toBeNull()
  })

  it("rejects invalid or non-http(s) URLs before making any network call", async () => {
    const seen = stubFetch({})

    const bad = await runCli("example.com/a.zip", "/Documents")
    expect(bad.exitCode).toBe(1)
    expect(bad.stderr).toMatch(/Not a URL/)

    const fileUrl = await runCli("file:///etc/passwd", "/Documents")
    expect(fileUrl.exitCode).toBe(1)
    expect(fileUrl.stderr).toMatch(/http and https/)

    const ftpUrl = await runCli("ftp://example.com/a.zip", "/Documents")
    expect(ftpUrl.exitCode).toBe(1)
    expect(ftpUrl.stderr).toMatch(/http and https/)

    expect(seen).toHaveLength(0)
  })

  it("refuses a destination path that resolves to a file instead of a folder", async () => {
    const seen = stubFetch({
      stat: {
        result: 0,
        metadata: { fileid: 7, isfolder: false, name: "notes.md" },
      },
    })

    const res = await runCli("https://example.com/a.zip", "/notes.md")

    expect(res.exitCode).toBe(1)
    expect(res.stderr).toMatch(/is a file/)
    expect(seen).toHaveLength(1)
  })

  it("surfaces pCloud API errors on stderr and exits 1", async () => {
    stubFetch({
      downloadfile: { result: 2008, error: "User is over quota." },
    })

    const res = await runCli("https://example.com/huge.iso", "0")

    expect(res.exitCode).toBe(1)
    expect(res.stderr).toContain("User is over quota.")
  })
})

describe("upload-url subprocess checks", () => {
  // The URL is checked before any credential is looked up, so these run with no
  // login and touch no network: a typo should cost nothing but the error.
  const spawnUploadUrl = (args: string[]) => {
    const env = { ...process.env, HOME: home } as NodeJS.ProcessEnv
    delete env.PCLOUD_AUTH
    delete env.PCLOUD_ACCESS_TOKEN
    delete env.PCLOUD_CLIENT_ID
    delete env.PCLOUD_CLIENT_SECRET

    return spawnSync(TSX, [CLI, "upload-url", ...args], {
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 60_000,
    })
  }

  it("refuses malformed and non-http(s) URLs without credentials", () => {
    const bad = spawnUploadUrl(["example.com/a.zip", "/Downloads"])
    expect(bad.status).toBe(1)
    expect(bad.stderr).toMatch(/Not a URL/)

    const local = spawnUploadUrl(["file:///etc/passwd", "/Downloads"])
    expect(local.status).toBe(1)
    expect(local.stderr).toMatch(/http and https/)
  })

  it("appears in --help and prints its own help", () => {
    const rootHelp = spawnSync(TSX, [CLI, "--help"], { encoding: "utf8" })
    expect(rootHelp.stdout).toContain("upload-url")

    const cmdHelp = spawnUploadUrl(["--help"])
    expect(cmdHelp.status).toBe(0)
    expect(cmdHelp.stdout).toContain("<url>")
    expect(cmdHelp.stdout).toContain("<folder>")
    expect(cmdHelp.stdout).toContain("--json")
  })
})
