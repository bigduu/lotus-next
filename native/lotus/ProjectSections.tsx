import { projectText, type ProjectMessage } from "./locales/project"
import { text } from "./preferences"
import { signal, Text, View } from "nsh"
import { Button, Card, Modal, TextField, typography } from "../lotus-kit"
import { ensure, projectErrorKey, type ProjectClient, type ProjectManifest } from "./ProjectService"
import { normalizeLabel, projectSnapshot } from "./SessionPlacement"
import type { ProjectSidebar } from "../../src/services/project/types"

type Edit = { create: string } | { remove: string }
const legacy = (project: ProjectManifest) =>
  project.section && !project.sidebar?.hidden_legacy ? [{ id: "legacy", name: project.section }] : []
const sections = (project: ProjectManifest) => [...legacy(project), ...(project.sidebar?.sections ?? [])]

function same(a: ProjectSidebar, b: ProjectSidebar) {
  return (
    a.hidden_legacy === b.hidden_legacy &&
    a.sections.length === b.sections.length &&
    a.sections.every(({ id, name }, i) => b.sections[i].id === id && b.sections[i].name === name) &&
    Object.keys(a.session_sections).length === Object.keys(b.session_sections).length &&
    Object.entries(a.session_sections).every(
      ([id, value]) => Object.hasOwn(b.session_sections, id) && b.session_sections[id] === value,
    )
  )
}

export async function saveSection(api: ProjectClient, project: ProjectManifest, edit: Edit) {
  const previous = projectSnapshot(project.id, project)
  await api.owner()
  const current = projectSnapshot(project.id, await api.manifest(project.id))
  if (
    previous.revision !== current.revision ||
    previous.legacy !== current.legacy ||
    !same(previous.sidebar, current.sidebar)
  )
    throw Error("conflict")
  const before = current.sidebar
  let sidebar: ProjectSidebar
  if ("create" in edit) {
    const name = normalizeLabel(edit.create)
    ensure(name && !sections(project).some((s) => s.name.toLocaleLowerCase() === name.toLocaleLowerCase()))
    sidebar = { ...before, sections: [...before.sections, { id: "section:" + crypto.randomUUID(), name }] }
  } else {
    ensure(sections(project).some((s) => s.id === edit.remove))
    sidebar = {
      sections: before.sections.filter((s) => s.id !== edit.remove),
      hidden_legacy: before.hidden_legacy || edit.remove === "legacy",
      session_sections: Object.fromEntries(
        Object.entries(before.session_sections).map(([id, group]) => [id, group === edit.remove ? null : group]),
      ),
    }
  }
  const saved = projectSnapshot(
    project.id,
    await api.call("projects/" + encodeURIComponent(project.id), "PATCH", { sidebar }, previous.revision),
  )
  ensure(saved.revision === previous.revision + 1 && same(saved.sidebar, sidebar))
  const manifest = await api.manifest(project.id)
  const result = projectSnapshot(project.id, manifest)
  ensure(result.revision === saved.revision && same(result.sidebar, sidebar))
  return manifest
}

export function ProjectSections(props: {
  api: ProjectClient
  project: ProjectManifest
  disabled: boolean
  lock: (value: boolean) => void
  saved: (updated: ProjectManifest) => void
}) {
  const title = signal("")
  const removing = signal<{ id: string; name: string } | null>(null)
  const error = signal<ProjectMessage>("")
  const duplicate = () =>
    sections(props.project).some((s) => s.name.toLocaleLowerCase() === title().trim().toLocaleLowerCase())
  const writable = () => !props.disabled && props.project.status === "active" && props.project.sidebar !== undefined
  async function apply(change: Edit) {
    if (!writable()) return
    props.lock(true)
    removing.set(null)
    error.set("")
    try {
      props.saved(await saveSection(props.api, props.project, change))
      if ("create" in change) title.set("")
    } catch (e) {
      error.set(projectErrorKey(e, true))
    } finally {
      props.lock(false)
    }
  }
  return (
    <Card>
      <Text class={typography.subtitle}>{projectText("groups")}</Text>
      <If
        when={props.project.sidebar !== undefined}
        else={<Text class={typography.muted}>{projectText("noGroupsSupport")}</Text>}
      >
        <View class="flex-row items-center gap-2">
          <View class="min-w-0 flex-1">
            <TextField
              testID="section-name"
              placeholder={projectText("groupName")}
              accessibilityLabel={projectText("groupName")}
              value={title()}
              readonly={!writable()}
              onChange={(e) => title.set(e.value)}
            />
          </View>
          <Button
            id="section-create"
            variant="primary"
            label={text("create_cde2cd07")}
            disabled={!writable() || !normalizeLabel(title()) || duplicate()}
            onPress={() => void apply({ create: title() })}
          />
        </View>
        <If when={duplicate()}>
          <Text class={typography.muted}>{projectText("duplicateGroup")}</Text>
        </If>
        <Each of={sections(props.project)} key={(s) => s.id}>
          {(section) => (
            <View class="flex-row items-center gap-2 border-t border-border pt-2">
              <Text class="min-w-0 flex-1 text-sm text-foreground">{section().name}</Text>
              <Button
                id={"section-remove-" + section().id}
                label={text("remove_6135d415")}
                compact
                disabled={!writable()}
                onPress={() => removing.set(section())}
              />
            </View>
          )}
        </Each>
        <If when={!sections(props.project).length}>
          <Text class={typography.muted}>{projectText("noGroups")}</Text>
        </If>
      </If>
      <If when={!!error()}>
        <Text testID="section-error" class="text-sm text-destructive">
          {projectText(error())}
        </Text>
      </If>
      <If when={!!removing()}>
        <Modal
          title={projectText("removeGroup")}
          subject={removing()?.name}
          description={projectText("keepSessions")}
          danger
          action={text("remove_6135d415")}
          disabled={!writable()}
          cancel={() => removing.set(null)}
          confirm={() => void apply({ remove: removing()!.id })}
        />
      </If>
    </Card>
  )
}
