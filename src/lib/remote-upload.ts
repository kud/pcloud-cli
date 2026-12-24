import type { PCloudAPI } from "@kud/pcloud"

// pCloud can fetch a file from a URL itself, server-side, so nothing passes
// through this machine: the `downloadfile` method takes the URL and a target
// folder, and answers once the file has landed, with its metadata.
//
// The method is not wrapped by @kud/pcloud, so this calls it through the
// client's generic post(). POST rather than request(): the credential then
// travels in the body, where access logs and proxies do not record it.

export type RemoteUploadResult = {
  url: string
  name: string
  fileid?: number
  size?: number
}

type FileMeta = { name?: string; fileid?: number; size?: number }

type DownloadFileResponse = {
  result: number
  error?: string
  metadata?: FileMeta | FileMeta[]
}

// pCloud would accept anything and report a vague failure later; a local
// check names the actual problem and spends no API call on it.
export const parseRemoteUrl = (raw: string): URL => {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new Error(`Not a URL: ${raw}`)
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new Error(`Only http and https URLs can be fetched: ${raw}`)
  return url
}

// The client keeps its credential private and adds it only inside its own
// wrapped methods. Reading it back, rather than re-deriving it from the token
// store and environment, guarantees the same credential the rest of the
// command used — including its precedence of access token over session.
const authParams = (api: PCloudAPI): Record<string, string> =>
  (
    api as unknown as { getAuthParams: () => Record<string, string> }
  ).getAuthParams()

export const uploadFromUrl = async (
  api: PCloudAPI,
  rawUrl: string,
  folderid: number,
): Promise<{ response: DownloadFileResponse; file?: RemoteUploadResult }> => {
  const url = parseRemoteUrl(rawUrl)
  const response = await api.post<DownloadFileResponse>("downloadfile", {
    ...authParams(api),
    url: url.toString(),
    folderid,
  })
  if (response.result !== 0) return { response }

  const meta = Array.isArray(response.metadata)
    ? response.metadata[0]
    : response.metadata
  return {
    response,
    file: {
      url: url.toString(),
      name: meta?.name ?? nameFromUrl(url),
      fileid: meta?.fileid,
      size: meta?.size,
    },
  }
}

// What the file will most likely be called, for the status line printed
// before pCloud has answered.
export const nameFromUrl = (url: URL): string => {
  const last = url.pathname.split("/").filter(Boolean).pop()
  return last ? decodeURIComponent(last) : url.hostname
}
