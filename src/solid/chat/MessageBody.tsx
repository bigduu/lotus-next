import { AttachmentImage } from "@/solid/chat/AttachmentImage"
import { For, Show } from "solid-js"
import { Inbox } from "@lucide/solid"
import { isDeliveredMessage, messageOccurrenceKey, type Message, type MessageImage } from "@shared/types/chatMessages"
import { cn } from "@/lib/utils"
import { readLocalImage } from "@shared/services/FileOperationsService"
import { LazyAssistantMarkdown } from "../markdown/LazyAssistantMarkdown"
import { createUiText } from "../shell/uiText"

// Reserve the same action rail before and after a user message enters history.
// The overflow menu and optional quote each take 1.75rem. Desktop adds copy
// and fork, with a 0.125rem gap between adjacent controls.
export const userMessageLayout = (canQuote: boolean) => cn("user-row grid min-w-0 items-end gap-1",
  canQuote ? "user-can-quote grid-cols-[minmax(0,1fr)_3.625rem] md:grid-cols-[minmax(0,1fr)_7.375rem]"
    : "grid-cols-[minmax(0,1fr)_1.75rem] md:grid-cols-[minmax(0,1fr)_5.5rem]")

function Images(props: { images?: MessageImage[]; onPreview: (src: string) => void }) {
  return <Show when={props.images?.length}>
    <div class="mt-2 flex flex-wrap gap-2">
      <For each={props.images} keyed={(image) => image.id}>{(entry) => {
        const src = () => {
          const image = entry()
          if (image.url) return image.url
          if (!image.base64) return undefined
          return image.base64.startsWith("data:") ? image.base64 : `data:${image.type || "image/png"};base64,${image.base64}`
        }
        return <Show when={src()}>
          {(value) => (
            <button type="button" class="overflow-hidden rounded-md border" onClick={() => props.onPreview(value())}>
              <AttachmentImage class="max-h-48 max-w-48 object-contain" src={value()} alt={entry().name} loading="lazy" />
            </button>
          )}
        </Show>
      }}</For>
    </div>
  </Show>
}

export function MessageBody(props: {
  message: Message
  theme: "light" | "dark"
  isStreaming?: boolean
  onOpenLink: (url: string) => void
  onPreviewImage: (src: string) => void
}) {
  const text = createUiText()
  const assistantText = () => {
    const message = props.message
    return message.role === "assistant" && (message.type === "text" || message.type === "workflow_result")
      ? message.content : undefined
  }
  const assistantImages = () => {
    const message = props.message
    return message.role === "assistant" && message.type === "text" ? message.images : undefined
  }
  const user = () => props.message.role === "user" ? props.message : undefined
  const delivery = () => isDeliveredMessage(props.message) ? props.message.delivery : undefined
  const toolResult = () => {
    const message = props.message
    return message.role === "assistant" && message.type === "tool_result" ? message : undefined
  }
  const toolCalls = () => {
    const message = props.message
    return message.role === "assistant" && message.type === "tool_call" ? message.toolCalls : []
  }

  return (
    <article data-message-role={props.message.role} data-message-source={delivery()?.kind}
      class={cn("min-w-0 overflow-hidden rounded-2xl px-3.5 py-2 text-base leading-7 [overflow-wrap:anywhere]",
        user() && !delivery() && "user-message-surface ml-auto w-fit max-w-[85%]",
        delivery() && "mr-auto w-fit max-w-[92%] rounded-xl bg-muted/40 text-sm leading-6")}>
      <Show when={delivery()}>{(entry) => {
        const labels = {
          session: "session_delivery_peer",
          child: "session_delivery_child",
          discussion: "session_delivery_discussion",
          runtime: "session_delivery_runtime",
        } as const
        const from = () => {
          const source = entry()
          if (source.kind === "discussion") {
            return [source.groupTitle && `#${source.groupTitle}`, source.agentName].filter(Boolean).join(" · ")
          }
          return "sessionId" in source ? source.sessionId : ""
        }
        const sourceLabel = () => {
          const source = entry()
          return text(source.kind === "discussion" && source.participation
            ? "discussion_participation_delivery" : labels[source.kind])
        }
        return <div class="mb-1 flex flex-wrap items-center gap-x-2 text-xs leading-5 text-muted-foreground">
          <Inbox class="size-3.5 shrink-0 text-teal-600 dark:text-teal-400" aria-hidden="true" />
          <span class="font-medium text-foreground">{sourceLabel()}</span>
          <Show when={from()}>{detail => <span class="min-w-0">{detail()}</span>}</Show>
        </div>
      }}</Show>
      <Show when={user()}>{(entry) => {
        const fileReference = () => "paths" in entry()
        const content = () => {
          const message = entry()
          const source = delivery()
          if (source?.kind === "discussion" && source.participation === "joined") return text("discussion_participation_joined")
          return source?.displayText ?? ("paths" in message ? message.displayText : message.content)
        }
        const reference = () => {
          const message = entry()
          return "inReplyTo" in message ? message.inReplyTo : null
        }
        const images = () => {
          const message = entry()
          return "images" in message ? message.images : undefined
        }
        return (
          <>
            <Show when={reference()}>
              <div class="mb-1 text-xs" data-testid="message-request-reference">{text("ticket_referenced_request__7209ca36")}{reference()}</div>
            </Show>
            <div class="whitespace-pre-wrap break-words" data-user-file-reference={fileReference() ? "" : undefined}>
              {content()}
            </div>
            <Images images={images()} onPreview={props.onPreviewImage} />
          </>
        )
      }}</Show>
      <Show when={assistantText()}>
        {(content) => (
          <LazyAssistantMarkdown allowJsx={props.message.role === "assistant" && props.message.type === "text"} messageId={messageOccurrenceKey(props.message)} linkCards={!props.isStreaming} theme={props.theme} text={text} isStreaming={props.isStreaming} onOpenLink={props.onOpenLink}
            onPreviewImage={props.onPreviewImage} readImage={readLocalImage}>
            {content()}
          </LazyAssistantMarkdown>
        )}
      </Show>
      <Images images={assistantImages()} onPreview={props.onPreviewImage} />
      <For each={toolCalls()} keyed={(call) => call.toolCallId}>{(call) => (
        <details class="mb-1 px-2 py-1.5 text-sm text-muted-foreground">
          <summary class="cursor-pointer">{call().toolName}</summary>
          <pre class="overflow-auto whitespace-pre-wrap text-xs">{call().streamingOutput || JSON.stringify(call().parameters, null, 2)}</pre>
        </details>
      )}</For>
      <Show when={toolResult()}>
        {(result) => (
          <Show when={result().result.display_preference !== "Hidden"}>
            <details open={result().result.display_preference === "Default"} class="px-2 py-1.5 text-sm text-muted-foreground">
              <summary class="cursor-pointer">{result().toolName}</summary>
              <pre class="max-h-72 overflow-auto whitespace-pre-wrap text-xs">{result().result.result}</pre>
              <Images images={result().images} onPreview={props.onPreviewImage} />
            </details>
          </Show>
        )}
      </Show>
    </article>
  )
}
