import { expect, type Page } from "@playwright/test"
import type { DiscussionMembership } from "../../src/services/discussionGuests.js"
import type { DiscussionBinding, DiscussionMember, DiscussionMessage } from "../../src/services/discussions.js"
import { installArtifactRuntime, standaloneScenario } from "./artifactRuntime.js"

const room = "31aa20b7-62ad-49a9-969e-757c27fdf071"
const title = "分页发布交接"
const guestToken = "bdg1_" + "c".repeat(64)
const agents = [
  { id: "builder", name: "实现 Agent", role: "接口与数据迁移" },
  { id: "reviewer", name: "评审 Agent", role: "回归验证" },
  { id: "release", name: "发布 Agent", role: "发布与回滚" },
] as const satisfies readonly DiscussionMember[]
const guest = { id: "guest", name: "Lin", role: "", guest_kind: "human" } as const
const binding: DiscussionBinding = { group_id: room, title, member: agents[0], can_add_members: false,
  can_manage_members: false, local_members: [{ member_id: agents[0].id, session_id: "all-surface-session", session_birth: "2026-09-03T00:00:00Z" }] }
const membership: DiscussionMembership = { group_id: room, title, member: guest,
  permissions: { read: true, post: true, invite: false } }

const opener = "请 @评审 Agent 接手分页发布的最后一轮验证。今天的改动把 listSessions 的分页状态挪到统一的 CursorWindow，旧客户端仍可继续使用 offset 查询。"
const checkpoint = "下一步请先读下面两项，再决定是否开启灰度。"
const firstCheck = "在 macOS 和 Linux 各拉取两页，确认空页、重复游标和断线重试都不会重复显示记录。"
const secondCheck = "保存两次请求的 cursor_before、cursor_after 和 request_id，结果记到发布记录。"
const handoffEnd = "发布记录在 https://fixture.test/releases/pagination 。确认两项完成后，再通知发布 Agent。"

export const paragraph = "我会把灰度留在两台 fixture 节点，等回归记录齐全后再扩大。关闭 feature flag 就能回到旧实现，已经写入的 cursor_checkpoint 仍然可读。发布时要在同一张记录里写下开始时间、验证人、版本和停止条件，值班同事可以直接接续。"

export function messagesFor(format: "plain" | "markdown"): DiscussionMessage[] {
  const plain = [opener, checkpoint, "", `1. ${firstCheck}`, `2. ${secondCheck}`, "", handoffEnd].join("\n")
  const markdown = [opener, "", `**${checkpoint}**`, "", `1. ${firstCheck}`,
    `2. ${secondCheck.replace("request_id", "`request_id`")}`, "", handoffEnd].join("\n")
  const review = "我会先复现重复游标，再检查缓存命中与恢复顺序。报告会包含实际和预期的响应，便于实现组独立核对。如果发现空页之后还有结果，我会保留请求原文和产生问题的 fixture。"
  const detail = "待确认的记录包含长标识 SessionCursorVerificationBoundaryForArchivedWorkspaceAndRepeatedOffsetWithoutFallback，窄窗口也应该能看完整。"
  const table = ["| 场景 | 预期 |", "| --- | --- |",
    "| reconnect | Cursor checkpoint remains readable |", "| retry | The second page retains every previously displayed row |"].join("\n")
  const texts = [format === "markdown" ? markdown : plain,
    format === "plain" ? `${review}\n\n${detail}` : `${review}\n\n${detail}\n\n${table}\n\n\`\`\`text\ncheck --route /api/v1/sessions --checkpoint ${"review_cursor_".repeat(13)}\n\`\`\``,
    paragraph]
  return texts.map((text, index) => ({ sequence: index + 1, created_at: `2026-12-05T05:2${index}:00Z`,
    author: agents[index]!, kind: "agent", post: { operation_id: `handoff-${index}`, text, mention: null },
    ...(index === 0 ? { mention_members: [agents[1]] } : {}) }))
}

function readRoom(messages: readonly DiscussionMessage[], after: string | null) {
  return { group_id: room, title, members: [...agents, guest], last_sequence: messages.at(-1)?.sequence ?? 0,
    messages: messages.filter(message => message.sequence > Number(after)) }
}

export async function openReadingRoom(page: Page, surface: "owner" | "guest", messages: DiscussionMessage[]) {
  await page.addInitScript(({ group, token }) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
    localStorage.setItem("lotus_next_last_session", "all-surface-session")
    localStorage.setItem(`lotus_discussion_guest_v1:${group}`, token)
  }, { group: room, token: guestToken })
  if (surface === "guest") {
    await page.route(`**/api/guest/v1/discussions/${room}**`, route => {
      const url = new URL(route.request().url())
      return route.fulfill({ json: url.pathname.endsWith("/membership") ? membership : readRoom(messages, url.searchParams.get("after")) })
    })
    await page.goto(`/?discussion=guest&room=${room}`)
  } else {
    await installArtifactRuntime(page, standaloneScenario, [], { sessionFeatures: ["agent_discussions_v1"] })
    await page.route(/\/api\/v1\/discussions(?:[/?]|$)/, route => {
      const url = new URL(route.request().url())
      return route.fulfill({ json: url.pathname.endsWith("/discussions") ? [binding] : readRoom(messages, url.searchParams.get("after")) })
    })
    await page.goto(standaloneScenario.entryUrl)
    await expect(page.getByRole("heading", { name: "All-surface acceptance" })).toBeVisible()
    const menu = page.getByRole("button", { name: "菜单", exact: true })
    if (await menu.isVisible()) await menu.click()
    await page.getByRole("button", { name: title, exact: true }).click()
  }
  await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible()
  return page.locator(surface === "owner" ? "[data-discussion-message]" : "[data-discussion-guest-message]")
}
