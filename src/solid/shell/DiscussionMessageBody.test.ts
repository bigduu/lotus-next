import { expect, it } from "vitest"
import type { Element, Root } from "hast"
import { discussionMentionRecipients, type DiscussionMember, type DiscussionMessage } from "@services/discussions"
import { contentText, parseAssistantMarkdown } from "../markdown/markdownTree"
import { decorateDiscussionProse } from "./DiscussionMessageBody"

const reviewer = { id: "review", name: "Review Agent", role: "评审" }
const builder = { id: "build", name: "Build Agent", role: "Build" }

function messageWith(text: string, mentions?: DiscussionMember[]): DiscussionMessage {
  return {
    sequence: 1, created_at: "2026-12-07T12:00:00Z", author: builder, kind: "agent",
    post: { operation_id: "operation", text, mention: null }, mention_members: mentions,
  }
}

function discussionProse(message: DiscussionMessage, members: DiscussionMember[] = []) {
  const tree = parseAssistantMarkdown(message.post.text, false)
  decorateDiscussionProse(tree, message.post.text, discussionMentionRecipients(message, members))
  return tree
}

function elements(node: Root | Element): Element[] {
  return node.children.flatMap(child => child.type === "element" ? [child, ...elements(child)] : [])
}

function highlights(tree: Root) {
  return elements(tree).filter(node => node.tagName === "mark").map(contentText)
}

it("decorates an addressed role inline and prefixes only recipients absent from the prose", () => {
  const tree = discussionProse(messageWith("请 **＠评审** 复核，@Unknown 自行查阅。", [reviewer, builder]))
  expect(highlights(tree)).toEqual(["@Build Agent", "＠评审"])
})

it("keeps undirected aliases and code examples visually neutral", () => {
  const tree = discussionProse(messageWith("Send `@Review Agent` as an example to @Unknown.", [reviewer]))
  expect(highlights(tree)).toEqual(["@Review Agent"])
  expect(elements(tree).filter(node => node.tagName === "code").map(contentText)).toEqual(["@Review Agent"])

  const undirected = discussionProse(messageWith("请 @Review Agent 检查。"))
  expect(highlights(undirected)).toEqual([])
})

it("keeps discussion destinations copyable without creating links or loading images", () => {
  const tree = discussionProse(messageWith(
    "[@Review Agent](https://fixture.test/pr/1) ![Diagram](https://fixture.test/pixel.png) <https://fixture.test/log>",
    [reviewer],
  ))
  const nodes = elements(tree)
  const tags = nodes.map(node => node.tagName)
  expect(tags).not.toContain("img")
  expect(tags).not.toContain("a")
  expect(highlights(tree)).toEqual(["@Review Agent"])
  expect(contentText(nodes[0]!)).toBe(
    "@Review Agent @Review Agent (https://fixture.test/pr/1) Diagram (https://fixture.test/pixel.png) https://fixture.test/log",
  )
})

it("highlights a real point of address beside a Markdown-escaped mention", () => {
  const tree = discussionProse(messageWith("\\@Build is literal. Please @Build check.", [builder]))
  expect(highlights(tree)).toEqual(["@Build"])
  const paragraph = elements(tree)[0]!
  expect(paragraph.children[0]).toMatchObject({ type: "text", value: "@Build is literal. Please " })
  expect(contentText(paragraph)).toBe("@Build is literal. Please @Build check.")
})

it("prefers saved recipient aliases after a room member is renamed", () => {
  const message: DiscussionMessage = {
    sequence: 1, created_at: "2026-12-07T12:00:00Z", author: builder, kind: "agent",
    post: { operation_id: "operation", text: "@评审 看这里", mention: reviewer.id },
    mention_name: reviewer.name, mention_role: reviewer.role,
  }
  const members = [{ ...reviewer, name: "New name", role: "New role" }]
  const tree = discussionProse(message, members)
  expect(highlights(tree)).toEqual(["@评审"])
})

it("uses the saved name as a prefix when an old message has no saved role", () => {
  const message = messageWith("@Build was a literal example.")
  message.post.mention = reviewer.id
  message.mention_name = reviewer.name
  const tree = discussionProse(message, [{ ...reviewer, role: "Build" }])
  expect(highlights(tree)).toEqual(["@Review Agent"])
})

it("keeps rich fences as source snippets in shared discussions", () => {
  const tree = discussionProse(messageWith("```lotus-ui\n{}\n```\n\n```mermaid\ngraph LR\n```"))
  const snippets = elements(tree).filter(node => node.tagName === "code")
  expect(snippets.map(code => code.properties.className)).toEqual([[], []])
  expect(snippets.map(contentText)).toEqual(["{}\n", "graph LR\n"])
})
