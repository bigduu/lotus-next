import { createMemo } from "solid-js"
import type { Element, ElementContent, Root, Text } from "hast"
import { discussionMentionRecipients, type DiscussionMember, type DiscussionMessage } from "@services/discussions"
import { cn } from "@/lib/utils"
import { LazyMarkdownProse } from "../markdown/LazyAssistantMarkdown"

const textNode = (value: string): Text => ({ type: "text", value })
const mentionMark = (label: string): Element => ({
  type: "element", tagName: "mark", properties: {}, children: [textNode(label)],
})

function mentionAliases(recipients: readonly DiscussionMember[]) {
  const aliases = new Map<string, DiscussionMember | null>()
  for (const recipient of recipients) {
    for (const source of [recipient.name, recipient.role]) {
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
    .map(alias => alias.replace(/[.*+?^\${}()|[\]\\]/g, "\\$&"))
  return choices.length ? new RegExp(
    `(?<![A-Za-z0-9._%+@＠/\\\\-])[@＠](${choices.join("|")})(?![\\p{L}\\p{N}_@＠-]|[.%+][A-Za-z0-9])`, "giu",
  ) : undefined
}

export function decorateDiscussionProse(tree: Root, recipients: readonly DiscussionMember[]) {
  const aliases = mentionAliases(recipients)
  const mentions = mentionPattern(aliases.keys())
  const inline = new Set<string>()

  const decorateText = (value: string): ElementContent[] => {
    if (!mentions) return [textNode(value)]
    const parts: ElementContent[] = []
    let end = 0
    for (const match of value.matchAll(mentions)) {
      const recipient = aliases.get(match[1]!.toLowerCase())
      if (!recipient) continue
      const start = match.index
      if (start > end) parts.push(textNode(value.slice(end, start)))
      parts.push(mentionMark(match[0]))
      inline.add(recipient.id)
      end = start + match[0].length
    }
    if (end < value.length) parts.push(textNode(value.slice(end)))
    return parts
  }

  function visit(parent: Root | Element, canHighlight: boolean) {
    for (let index = 0; index < parent.children.length; index++) {
      const child = parent.children[index]!
      if (child.type === "text" && canHighlight) {
        const parts = decorateText(child.value)
        parent.children.splice(index, 1, ...parts)
        index += parts.length - 1
      } else if (child.type === "element") {
        if (child.tagName === "img") {
          parent.children.splice(index, 1, textNode(String(child.properties.alt ?? "")))
        } else if (child.tagName === "a") {
          child.tagName = "span"
          child.properties = {}
          visit(child, false)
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
    class={cn("discussion-message-body mt-1 prose-sm text-[15px] leading-6 prose-p:whitespace-pre-line prose-li:py-0", props.class)}
    decorateProse={tree => decorateDiscussionProse(tree, recipients())}
  >{props.message.post.text}</LazyMarkdownProse>
}
