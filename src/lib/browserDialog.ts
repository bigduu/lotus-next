export const limitPromptText = (value: string): string => {
  if (value.length <= 4096) return value
  const bounded = value.slice(0, 4096)
  return /[\uD800-\uDBFF]$/.test(bounded) ? bounded.slice(0, -1) : bounded
}

export const dialogSourceOrigin = (rawUrl: string, fallback: string): string => {
  try {
    const url = new URL(rawUrl)
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : fallback
  } catch {
    return fallback
  }
}
