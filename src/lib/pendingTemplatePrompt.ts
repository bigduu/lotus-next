// A picked template's task prompt is handed to createChat.send when it creates a
// new session. The send path composes it after the prompt-preset chip instead
// of replacing that base prompt. Sending is async, so reading cannot clear the
// task prompt before the backend acknowledges the request.

export type PendingTemplatePromptSnapshot = Readonly<{
  prompt: string
  revision: number
}>

let pendingTemplatePrompt: PendingTemplatePromptSnapshot | null = null
let pendingTemplatePromptRevision = 0

export const setPendingTemplatePrompt = (prompt: string | null): void => {
  if (prompt === null) {
    pendingTemplatePrompt = null
    return
  }

  pendingTemplatePromptRevision += 1
  pendingTemplatePrompt = Object.freeze({
    prompt,
    revision: pendingTemplatePromptRevision,
  })
}

/** Read the current handoff without consuming it before the send is acknowledged. */
export const peekPendingTemplatePrompt = (): PendingTemplatePromptSnapshot | null =>
  pendingTemplatePrompt

/**
 * Clear only the exact handoff that an acknowledged send used.
 *
 * The revision comparison prevents a late acknowledgement from clearing a
 * template that the user selected while the earlier request was in flight,
 * including when they selected the same template again.
 */
export const acknowledgePendingTemplatePrompt = (
  snapshot: PendingTemplatePromptSnapshot,
): boolean => {
  if (
    pendingTemplatePrompt?.revision !== snapshot.revision ||
    pendingTemplatePrompt.prompt !== snapshot.prompt
  ) {
    return false
  }

  pendingTemplatePrompt = null
  return true
}
