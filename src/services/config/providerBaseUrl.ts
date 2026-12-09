import { isApiError } from "@services/api"

export type ProviderBaseUrlIssue = "invalid-url" | "unsupported-parts"

export function validateProviderBaseUrl(value: string): ProviderBaseUrlIssue | undefined {
  const baseUrl = value.trim()
  if (!baseUrl) return undefined

  let url: URL
  try {
    url = new URL(baseUrl)
  } catch {
    return "invalid-url"
  }
  if (!url.hostname || (url.protocol !== "http:" && url.protocol !== "https:")) {
    return "invalid-url"
  }
  // The URL accessors return empty strings for a bare query or fragment delimiter.
  if (url.username || url.password || baseUrl.includes("?") || baseUrl.includes("#")) {
    return "unsupported-parts"
  }
}

export function providerBaseUrlIssueFromResponse(error: unknown): ProviderBaseUrlIssue | undefined {
  if (!isApiError(error) || error.status !== 400 || !error.body) return undefined

  let response: { error?: { message?: unknown } } | null
  try {
    response = JSON.parse(error.body)
  } catch {
    return undefined
  }

  // Match the secret-free messages emitted by Bamboo's provider URL validator.
  switch (response?.error?.message) {
    case "Bad request: provider base URL is invalid":
    case "Bad request: provider base URL must be an absolute HTTP(S) URL":
    case "Bad request: provider base URL is empty or non-canonical":
    case "Bad request: provider base URL must be a string":
      return "invalid-url"
    case "Bad request: provider base URL must not contain userinfo, query parameters, or a fragment":
      return "unsupported-parts"
  }
}
