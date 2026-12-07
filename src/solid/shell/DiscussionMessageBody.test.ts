import { expect, it } from "vitest"
import type { Element, Root } from "hast"
import { discussionMentionRecipients, type DiscussionMessage } from "@services/discussions"
import { contentText, parseAssistantMarkdown } from "../markdown/markdownTree"
import { decorateDiscussionProse } from "./DiscussionMessageBody"

const reviewer = { id: "review", name: "Review Agent", role: "评审" }
const builder = { id: "build", name: "Build Agent", role: "Build" }

function elements(node: Root | Element): Element[] {
  return node.children.flatMap(child => child.type === "element" ? [child, ...elements(child)] : [])
}

function highlights(tree: Root) {
  return elements(tree).filter(node => node.tagName === "mark").map(contentText)
}

it("decorates an addressed role inline and prefixes only recipients absent from the prose", () => {
  const tree = parseAssistantMarkdown("请 **＠评审** 复核，@Unknown 自行查阅。", false)
  decorateDiscussionProse(tree, [reviewer, builder])
  expect(highlights(tree)).toEqual(["@Build Agent", "＠评审"])
})

it("keeps undirected aliases and code examples visually neutral", () => {
  const tree = parseAssistantMarkdown("Send `@Review Agent` as an example to @Unknown.", false)
  decorateDiscussionProse(tree, [reviewer])
  expect(highlights(tree)).toEqual(["@Review Agent"])
  expect(elements(tree).filter(node => node.tagName === "code").map(contentText)).toEqual(["@Review Agent"])

  const undirected = parseAssistantMarkdown("请 @Review Agent 检查。", false)
  decorateDiscussionProse(undirected, [])
  expect(highlights(undirected)).toEqual([])
})

it("renders discussion links and images without loading content from the room", () => {
  const tree = parseAssistantMarkdown("[@Review Agent](https://fixture.test) ![Diagram](https://fixture.test/pixel.png)", false)
  decorateDiscussionProse(tree, [reviewer])
  const tags = elements(tree).map(node => node.tagName)
  expect(tags).not.toContain("img")
  expect(tags).not.toContain("a")
  expect(highlights(tree)).toEqual(["@Review Agent"])
})

it("prefers saved recipient aliases after a room member is renamed", () => {
  const message: DiscussionMessage = {
    sequence: 1, created_at: "2026-12-07T12:00:00Z", author: builder, kind: "agent",
    post: { operation_id: "operation", text: "@评审 看这里", mention: reviewer.id },
    mention_name: reviewer.name, mention_role: reviewer.role,
  }
  const members = [{ ...reviewer, name: "New name", role: "New role" }]
  const tree = parseAssistantMarkdown(message.post.text, false)
  decorateDiscussionProse(tree, discussionMentionRecipients(message, members))
  expect(highlights(tree)).toEqual(["@评审"])
})
