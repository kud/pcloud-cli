import { describe, expect, it } from "vitest"
import { nameFromUrl, parseRemoteUrl, targetPath } from "./remote-upload.js"

describe("parseRemoteUrl", () => {
  it("accepts http and https, trimming surrounding whitespace", () => {
    expect(parseRemoteUrl("https://example.com/a.zip").hostname).toBe(
      "example.com",
    )
    expect(parseRemoteUrl("  http://example.com/a  ").protocol).toBe("http:")
    expect(parseRemoteUrl("HTTPS://EXAMPLE.COM/File.PDF").protocol).toBe(
      "https:",
    )
  })

  it("percent-encodes spaces so pCloud does not split the URL on whitespace", () => {
    const url = parseRemoteUrl("https://example.com/my report.pdf")
    expect(url.toString()).toBe("https://example.com/my%20report.pdf")
  })

  it("refuses strings that are not URLs", () => {
    expect(() => parseRemoteUrl("example.com/a.zip")).toThrow(/Not a URL/)
    expect(() => parseRemoteUrl("")).toThrow(/Not a URL/)
    expect(() => parseRemoteUrl("   ")).toThrow(/Not a URL/)
    expect(() => parseRemoteUrl("https://")).toThrow(/Not a URL/)
  })

  it("refuses schemes pCloud cannot fetch", () => {
    expect(() => parseRemoteUrl("file:///etc/passwd")).toThrow(/http and https/)
    expect(() => parseRemoteUrl("ftp://example.com/a")).toThrow(
      /http and https/,
    )
    expect(() => parseRemoteUrl("javascript:alert(1)")).toThrow(
      /http and https/,
    )
    expect(() => parseRemoteUrl("data:text/plain,hello")).toThrow(
      /http and https/,
    )
  })
})

describe("nameFromUrl", () => {
  it("uses the last path segment, decoded", () => {
    expect(nameFromUrl(new URL("https://x.org/dir/My%20File.pdf?v=2"))).toBe(
      "My File.pdf",
    )
    expect(nameFromUrl(new URL("https://x.org/a.tar.gz?token=1#top"))).toBe(
      "a.tar.gz",
    )
  })

  it("handles trailing slashes and falls back to the host for a bare domain", () => {
    expect(nameFromUrl(new URL("https://x.org/dir/"))).toBe("dir")
    expect(nameFromUrl(new URL("https://x.org/"))).toBe("x.org")
  })

  it("falls back to the raw segment on malformed percent-encoding", () => {
    expect(nameFromUrl(new URL("https://x.org/%E0%A4%A.bin"))).toBe(
      "%E0%A4%A.bin",
    )
  })
})

describe("targetPath", () => {
  it("joins a folder path and filename without double slashes", () => {
    expect(targetPath("/Documents", { name: "a.zip" })).toBe("/Documents/a.zip")
    expect(targetPath("/Documents/", { name: "a.zip" })).toBe(
      "/Documents/a.zip",
    )
    expect(targetPath("/", { name: "a.zip" })).toBe("/a.zip")
  })

  it("prefers an absolute path from pCloud metadata when available", () => {
    expect(
      targetPath("42", { name: "a.zip", path: "/Documents/a.zip" }),
    ).toBe("/Documents/a.zip")
  })

  it("ignores non-absolute paths from pCloud metadata", () => {
    expect(
      targetPath("/Documents", { name: "a.zip", path: "\\a.zip" }),
    ).toBe("/Documents/a.zip")
    expect(targetPath("42", { name: "a.zip" })).toBe("42/a.zip")
  })
})
