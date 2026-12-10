import { createMemo, Show } from "solid-js"
import type { Element, ElementContent, Root, Text } from "hast"
import {
  discussionMentionRecipients, type DiscussionMember, type DiscussionMentionRecipient, type DiscussionMessage,
} from "@services/discussions"
import { cn } from "@/lib/utils"
import { LazyMarkdownProse } from "../markdown/LazyAssistantMarkdown"
import "./discussion.css"

const textNode = (value: string): Text => ({ type: "text", value })
const mentionMark = (label: string): Element => ({
  type: "element", tagName: "mark", properties: {}, children: [textNode(label)],
})

function mentionAliases(recipients: readonly DiscussionMentionRecipient[]) {
  const aliases = new Map<string, DiscussionMentionRecipient | null>()
  for (const recipient of recipients) {
    for (const source of recipient.aliases) {
      const alias = source.trim().toLowerCase()
      if (!alias) continue
      const previous = aliases.get(alias)
      if (previous === undefined) aliases.set(alias, recipient)
      else if (previous?.id !== recipient.id) aliases.set(alias, null)
    }
  }
  return aliases
}

function mentionPattern(aliases: Iterable<string>) {
  const choices = [...aliases].sort((left, right) => right.length - left.length)
    .map(alias => alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  return choices.length ? new RegExp(
    `(?<![A-Za-z0-9._%+@＠/\\\\-])[@＠](${choices.join("|")})(?![\\p{L}\\p{N}_@＠-]|[.%+][A-Za-z0-9])`, "giu",
  ) : undefined
}

function mentionSourceOffsets(node: Text, source: string) {
  const start = node.position?.start.offset
  const end = node.position?.end.offset
  const offsets = new Map<number, number>()
  if (start === undefined || end === undefined) return offsets
  const original = [...source.slice(start, end).matchAll(/[@＠]/gu)]
  const rendered = [...node.value.matchAll(/[@＠]/gu)]
  // Entities can introduce new markers. In that case the recipient label still identifies the target.
  if (original.length !== rendered.length) return offsets
  for (const [index, marker] of rendered.entries()) {
    const raw = original[index]!
    const offset = start + raw.index
    if (raw[0] !== marker[0] || (offset > 0 && /[A-Za-z0-9._%+@＠/\\-]/u.test(source[offset - 1]!))) continue
    offsets.set(marker.index, offset)
  }
  return offsets
}

function destinationSuffix(label: string, destination: unknown) {
  return typeof destination === "string" && destination && destination !== label && destination !== "mailto:" + label
    ? " (" + destination + ")" : ""
}

export function decorateDiscussionProse(tree: Root, source: string, recipients: readonly DiscussionMentionRecipient[]) {
  const aliases = mentionAliases(recipients)
  const mentions = mentionPattern(aliases.keys())
  const inline = new Set<string>()

  const decorateText = (node: Text): ElementContent[] => {
    const value = node.value
    if (!mentions || !/[@＠]/u.test(value)) return [node]
    const offsets = mentionSourceOffsets(node, source)
    const parts: ElementContent[] = []
    let end = 0
    for (const match of value.matchAll(mentions)) {
      const recipient = aliases.get(match[1]!.toLowerCase())
      if (!recipient) continue
      const start = match.index
      const sourceStart = offsets.get(start)
      if (sourceStart === undefined || !source.startsWith(match[0], sourceStart)) continue
      if (start > end) parts.push(textNode(value.slice(end, start)))
      parts.push(mentionMark(match[0]))
      inline.add(recipient.id)
      end = start + match[0].length
    }
    if (end === 0) return [node]
    if (end < value.length) parts.push(textNode(value.slice(end)))
    return parts
  }

  function visit(parent: Root | Element, canHighlight: boolean) {
    for (let index = 0; index < parent.children.length; index++) {
      const child = parent.children[index]!
      if (child.type === "text" && canHighlight) {
        const parts = decorateText(child)
        parent.children.splice(index, 1, ...parts)
        index += parts.length - 1
      } else if (child.type === "element") {
        if (child.tagName === "img") {
          const { alt, src } = child.properties
          const label = typeof alt === "string" ? alt : ""
          const destination = typeof src === "string" ? src : ""
          parent.children.splice(index, 1, textNode(label ? label + destinationSuffix(label, destination) : destination))
        } else if (child.tagName === "a") {
          const footnote = "dataFootnoteRef" in child.properties || "dataFootnoteBackref" in child.properties
          const destination = footnote ? undefined : child.properties.href
          const first = child.children[0]
          const label = child.children.length === 1 && first?.type === "text" ? first.value : ""
          child.tagName = "span"
          child.properties = {}
          visit(child, false)
          const suffix = destinationSuffix(label, destination)
          if (suffix) child.children.push(textNode(suffix))
        } else if (child.tagName === "pre") {
          // Discussion posts are shared text. Show Mermaid source like any other snippet.
          for (const code of child.children) {
            if (code.type === "element" && code.tagName === "code") {
              const classes = Array.isArray(code.properties.className) ? code.properties.className : []
              code.properties.className = classes.filter(name => String(name).toLowerCase() !== "language-mermaid")
            }
          }
        } else if (child.tagName !== "code") {
          visit(child, canHighlight && child.tagName !== "blockquote")
        }
      }
    }
  }

  visit(tree, true)
  const labels = recipients.filter(recipient => !inline.has(recipient.id))
    .flatMap(recipient => [mentionMark(`@${recipient.name}`), textNode(" ")])
  if (!labels.length) return
  const first = tree.children[0]
  if (first?.type === "element" && first.tagName === "p") first.children.unshift(...labels)
  else tree.children.unshift({ type: "element", tagName: "p", properties: {}, children: labels })
}

export function DiscussionMessageBody(props: {
  message: DiscussionMessage
  members: readonly DiscussionMember[]
  class?: string
}) {
  const recipients = createMemo(() => discussionMentionRecipients(props.message, props.members))
  return <LazyMarkdownProse
    class={cn("discussion-message-body mt-1.5 text-[15px] leading-[1.65]", props.class)}
    decorateProse={tree => decorateDiscussionProse(tree, props.message.post.text, recipients())}
  >{props.message.post.text}</LazyMarkdownProse>
}

export function DiscussionMessageHeading(props: {
  author: string
  role?: string
  badge?: string
  createdAt: string
  time: string
  own: boolean
}) {
  return <header class={cn("flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5 text-xs text-muted-foreground", props.own && "justify-end")}>
    <span class="min-w-0 text-sm font-semibold text-foreground [overflow-wrap:anywhere]">{props.author}</span>
    <Show when={props.badge}><span class="rounded bg-muted px-1.5 py-0.5">{props.badge}</span></Show>
    <Show when={props.role}>
      <span class="min-w-0 max-w-full truncate" title={props.role}>{props.role}</span>
    </Show>
    <time class="shrink-0 tabular-nums" datetime={props.createdAt}>{props.time}</time>
  </header>
}
