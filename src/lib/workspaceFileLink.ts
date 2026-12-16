// Never resolve against window.location. The originating Host owns every read.
export function workspaceFileLink(href: string): string | undefined {
  if (!href || href !== href.trim() || /[?#]/.test(href) || href.startsWith("//")) return
  const local = /^file:\/\/\/(?!\/)/i.test(href)
  const drive = /^[a-z]:(?:\/|\\|%5c)/i.test(href)
  if (!local && !drive && !/^(?:\/|\.\.?\/)/.test(href)) return
  let path: string
  try { path = decodeURIComponent(local ? href.slice(7) : href) } catch { return }
  if (Array.from(path).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) return
  if (local && /^\/[a-z]:[\\/]/i.test(path)) path = path.slice(1)
  if (/^[a-z]:[\\/]/i.test(path)) path = path.replaceAll("\\", "/")
  if (path.includes("\\") || path.startsWith("//") || path.endsWith("/")) return
  if (local || drive) return path
  // Keep routes, static assets, site-relative docs and opaque links on the web path.
  if (/^\/(?:assets|images|icons|api)\//i.test(path)) return
  if (/^\.{1,2}\/.+\.[a-z\d_-]+$/i.test(path)) return path
  if (/^\/.+\.(?:txt|mdx?|markdown|rst|log|csv|tsv|jsonl?|toml|ya?ml|xml|sql|rs|py|tsx?|jsx?|mjs|cjs|s?css|go|swift|sh|bash|zsh|fish|c|h|cpp|hpp|cs|java|kt|rb|php|lua|vue|svelte|dart|diff|patch|pdf|png|jpe?g|gif|webp)$/i.test(path)) return path
}
