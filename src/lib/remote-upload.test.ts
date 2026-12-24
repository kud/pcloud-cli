import { afterEach, describe, expect, it, vi } from "vitest"
import { PCloudAPI } from "@kud/pcloud"
import { nameFromUrl, parseRemoteUrl, uploadFromUrl } from "./remote-upload.js"

type Seen = { url: string; method?: string; body: URLSearchParams }

const stubFetch = (reply: unknown) => {
  const seen: Seen[] = []
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      seen.push({
        url,
        method: init?.method,
        body: new URLSearchParams(String(init?.body ?? "")),
      })
      // The client reads the body as text and parses it itself.
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify(reply),
        json: async () => reply,
      } as Response
    }),
  )
  return seen
}

const sessionApi = () => {
  const client = new PCloudAPI("https://eapi.pcloud.com")
  client.setAuth("session-token")
  return client
}

afterEach(() => vi.unstubAllGlobals())

describe("parseRemoteUrl", () => {
  it("accepts http and https", () => {
    expect(parseRemoteUrl("https://example.com/a.zip").hostname).toBe(
      "example.com",
    )
    expect(parseRemoteUrl(" http://example.com/a ").protocol).toBe("http:")
  })

  it("refuses something that is not a URL", () => {
    expect(() => parseRemoteUrl("example.com/a.zip")).toThrow(/Not a URL/)
  })

  it("refuses schemes pCloud cannot fetch", () => {
    expect(() => parseRemoteUrl("file:///etc/passwd")).toThrow(/http and https/)
    expect(() => parseRemoteUrl("ftp://example.com/a")).toThrow(
      /http and https/,
    )
  })
})

describe("nameFromUrl", () => {
  it("uses the last path segment, decoded", () => {
    expect(nameFromUrl(new URL("https://x.org/dir/My%20File.pdf?v=2"))).toBe(
      "My File.pdf",
    )
  })

  it("falls back to the host for a bare domain", () => {
    expect(nameFromUrl(new URL("https://x.org/"))).toBe("x.org")
  })
})

describe("uploadFromUrl", () => {
  it("POSTs downloadfile with the URL, folder and credential in the body", async () => {
    const seen = stubFetch({
      result: 0,
      metadata: [{ name: "a.zip", fileid: 42, size: 2048 }],
    })

    await uploadFromUrl(sessionApi(), "https://example.com/a.zip", 7)

    expect(seen).toHaveLength(1)
    expect(seen[0]!.url).toBe("https://eapi.pcloud.com/downloadfile")
    expect(seen[0]!.method).toBe("POST")
    expect(seen[0]!.body.get("url")).toBe("https://example.com/a.zip")
    expect(seen[0]!.body.get("folderid")).toBe("7")
    expect(seen[0]!.body.get("auth")).toBe("session-token")
  })

  // A credential in the query string is recorded by every log in between.
  it("keeps the credential out of the URL", async () => {
    const seen = stubFetch({ result: 0, metadata: [] })
    await uploadFromUrl(sessionApi(), "https://example.com/a.zip", 7)
    expect(seen[0]!.url).not.toContain("session-token")
  })

  it("sends an OAuth access token when that is the credential held", async () => {
    const seen = stubFetch({ result: 0, metadata: [] })
    const client = new PCloudAPI("https://eapi.pcloud.com")
    client.setAccessToken("oauth-token")

    await uploadFromUrl(client, "https://example.com/a.zip", 7)

    expect(seen[0]!.body.get("access_token")).toBe("oauth-token")
    expect(seen[0]!.body.get("auth")).toBeNull()
  })

  it("returns the landed file's metadata", async () => {
    stubFetch({
      result: 0,
      metadata: [{ name: "a.zip", fileid: 42, size: 2048 }],
    })

    const { file } = await uploadFromUrl(
      sessionApi(),
      "https://example.com/a.zip",
      7,
    )

    expect(file).toEqual({
      url: "https://example.com/a.zip",
      name: "a.zip",
      fileid: 42,
      size: 2048,
    })
  })

  it("accepts metadata as a single object too", async () => {
    stubFetch({ result: 0, metadata: { name: "b.bin", fileid: 1, size: 3 } })
    const { file } = await uploadFromUrl(
      sessionApi(),
      "https://example.com/b.bin",
      7,
    )
    expect(file?.fileid).toBe(1)
  })

  it("passes a pCloud error back without inventing a file", async () => {
    stubFetch({ result: 2009, error: "File not found." })

    const { response, file } = await uploadFromUrl(
      sessionApi(),
      "https://example.com/missing",
      7,
    )

    expect(response.result).toBe(2009)
    expect(response.error).toBe("File not found.")
    expect(file).toBeUndefined()
  })

  it("makes no request for an invalid URL", async () => {
    const seen = stubFetch({ result: 0 })
    await expect(
      uploadFromUrl(sessionApi(), "not a url", 7),
    ).rejects.toThrow(/Not a URL/)
    expect(seen).toHaveLength(0)
  })
})
