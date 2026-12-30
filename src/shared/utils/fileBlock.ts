/** A snapshot is a message, never a path grant. Use the same quoting in both composers. */
export function fileBlock(name: string, content: string) {
  let length = 3
  for (const match of content.matchAll(/`+/g)) length = Math.max(length, match[0].length + 1)
  const fence = "`".repeat(length)
  return `[File] ${JSON.stringify(name)}\n${fence}text\n${content}\n${fence}`
}
