import type { DiscussionBinding } from "@services/discussions"
import type { ProjectManifest } from "@services/project"
import type { ChatItem } from "@shared/types/chatMessages"
import { getProjectSections, getSessionSection, type ProjectSectionPreferences } from "@/lib/projectSidebarPreferences"
import { isDefaultSupervisor } from "@/lib/supervisor"

export const discussionSessionPageSize = 5

export function eligibleDiscussionSessions(sessions: readonly ChatItem[], binding?: DiscussionBinding) {
  const linked = new Set(binding?.local_members.map(member => member.session_id))
  return sessions.filter(entry => entry.kind === "root" && !entry.parentSessionId && !isDefaultSupervisor(entry) && !linked.has(entry.id))
}

/** Match the sidebar's verified Discussion origin (never infer it from the selected session). */
export function discussionOriginProject(binding: DiscussionBinding, sessions: readonly ChatItem[],
  projects: Readonly<Record<string, ProjectManifest>>) {
  const origin = binding.local_members.find(link => link.member_id === binding.member.id)
  if (!origin?.session_birth) return undefined
  const entry = eligibleDiscussionSessions(sessions).find(session => session.id === origin.session_id)
  const project = entry?.createdAtExact === origin.session_birth ? entry?.config?.projectId?.trim() : undefined
  return project && Object.hasOwn(projects, project) ? project : undefined
}

const recentTime = (entry: ChatItem) => Math.max(entry.createdAt, Date.parse(entry.lastActivityAt ?? entry.updatedAt ?? "") || 0)

export function discussionSessionChoices(
  sessions: readonly ChatItem[], projects: Readonly<Record<string, ProjectManifest>>,
  sections: ProjectSectionPreferences,
) {
  return sessions.map(entry => {
    const projectId = entry.config?.projectId?.trim() || null
    const project = projectId ? projects[projectId] : undefined
    const sectionId = projectId ? getSessionSection(sections, projectId, entry.id, project?.section) : null
    const sectionName = projectId && sectionId
      ? getProjectSections(sections, projectId, project?.section).find(section => section.id === sectionId)?.name
      : undefined
    return { id: entry.id, title: entry.title, projectId, projectName: project?.name, sectionId, sectionName, recent: recentTime(entry) }
  }).sort((first, second) => second.recent - first.recent || first.title.localeCompare(second.title) || first.id.localeCompare(second.id))
}

export type DiscussionSessionChoice = ReturnType<typeof discussionSessionChoices>[number]

export function findDiscussionSessions(choices: readonly DiscussionSessionChoice[], query: string,
  project: string | null | undefined, section: string | null | undefined, currentId?: string) {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/u).filter(Boolean)
  const matches = choices.filter(choice => {
    if ((project !== undefined && choice.projectId !== project) || (section !== undefined && choice.sectionId !== section)) return false
    const haystack = [choice.title, choice.projectName, choice.sectionName].join(" ").toLocaleLowerCase()
    return terms.every(term => haystack.includes(term))
  })
  const current = !terms.length && matches.find(choice => choice.id === currentId)
  return current ? [current, ...matches.filter(choice => choice !== current)] : matches
}
