// Local helpers for `pcloud upload-url`. The actual server-side transfer lives
// in `@kud/pcloud`'s `PCloudAPI.uploadFromUrl`, which POSTs `downloadfile` with
// `nopartial: 1` and keeps credentials in the request body. These checks run
// before authentication so a typo or unsupported scheme costs no lookup or
// network round-trip.

export const parseRemoteUrl = (raw: string): URL => {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new Error(`Not a URL: ${raw}`)
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`Only http and https URLs can be fetched: ${raw}`)
  }
  return url
}

// Best-effort filename for the pre-fetch status line before pCloud answers.
export const nameFromUrl = (url: URL): string => {
  const last = url.pathname.split("/").filter(Boolean).pop()
  if (!last) return url.hostname
  try {
    return decodeURIComponent(last)
  } catch {
    return last
  }
}

// pCloud's `downloadfile` metadata may include an absolute path, a non-standard
// relative/backslash path, or omit `path` altogether. Prefer a clean absolute
// path when present (particularly useful when the folder was given as a numeric
// id), and otherwise compose it from the folder argument and returned name.
export const targetPath = (
  folder: string,
  file: { name: string; path?: string },
): string => {
  if (file.path?.startsWith("/")) return file.path
  return `${folder.replace(/\/+$/, "")}/${file.name}`
}
