import { ticketClient } from "@services/tickets/client"

// Keep the Ticket store's 1 MiB bound for both viewing and referencing a result.
export async function verifiedArtifact(hash: string) {
  const blob = await ticketClient.artifact(hash)
  if (!blob.size || blob.size > 1024 * 1024) throw new Error()
  const bytes = await blob.arrayBuffer()
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
  if (Array.from(digest, n => n.toString(16).padStart(2, "0")).join("") !== hash) throw new Error()
  return bytes
}
