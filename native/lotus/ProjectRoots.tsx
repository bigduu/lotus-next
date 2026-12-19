import { projectText, type ProjectMessage } from "./locales/project"
import { supervisorLabels } from "./SupervisorLabels"
import { text } from "./preferences"
import { Button, Modal, SelectField, TextField } from "../lotus-kit"
import { Text, View, signal, cleanup } from "nsh"
import { hostPath, ensure, projectErrorKey, type ProjectClient, type ProjectManifest } from "./ProjectService"

interface Preferences {
  default_root?: string | null
  project_roots?: Record<string, string>
}
function readRoot(prefs: Preferences, id?: string) {
  const path = id ? prefs.project_roots?.[id] : prefs.default_root
  ensure(path == null || hostPath(path))
  return path ?? ""
}
export async function checkRoot(api: ProjectClient, path: string, validation: boolean) {
  ensure(hostPath(path))
  if (!validation) return path
  const result = await api.call<{ path: string }>("worktrees/validate-root", "POST", { root: path })
  if (!hostPath(result.path)) throw Error("folder")
  return result.path
}
export function ProjectRoots(props: {
  api: ProjectClient
  project: ProjectManifest
  disabled: boolean
  validation: boolean
  updated: () => void
}) {
  const { api, project } = props
  const show = signal(false),
    busy = signal(false),
    error = signal<ProjectMessage>(""),
    scope = signal("project"),
    value = signal(""),
    canonical = signal<string | null>(null),
    prefs = signal<Preferences | null>(null),
    submitted = signal(false)
  const id = () => (scope() === "project" ? project.id : undefined)
  const prior = () => (prefs() ? readRoot(prefs()!, id()) : "")
  const disabled = () =>
    busy() ||
    props.disabled ||
    !prefs() ||
    submitted() ||
    value().trim() === prior() ||
    !!(value().trim() && !hostPath(value().trim()))
  let alive = true
  cleanup(() => {
    alive = false
  })
  function choose(key: string) {
    scope.set(key)
    value.set(prior())
    error.set("")
    canonical.set(null)
  }
  async function open() {
    if (busy() || props.disabled || show()) return
    show.set(true)
    busy.set(true)
    submitted.set(false)
    error.set("")
    canonical.set(null)
    prefs.set(null)
    value.set("")
    try {
      const result = await api.call<Preferences>("worktrees/preferences")
      if (!alive) return
      readRoot(result, project.id)
      readRoot(result)
      prefs.set(result)
      choose("project")
    } catch (e) {
      if (alive) error.set(projectErrorKey(e))
    } finally {
      if (alive) busy.set(false)
    }
  }
  async function save() {
    if (disabled()) return
    busy.set(true)
    error.set("")
    const target = id()
    try {
      const root = canonical()
      if (root === null) {
        const checked = value().trim() ? await checkRoot(api, value().trim(), props.validation) : ""
        if (!alive) return
        if (checked === prior()) throw Error("conflict")
        canonical.set(checked)
        return
      }
      await api.owner()
      const manifest = await api.manifest(project.id)
      const current = await api.call<Preferences>("worktrees/preferences")
      if (!alive) return
      if (
        manifest.revision !== project.revision ||
        manifest.status !== "active" ||
        readRoot(current, target) !== prior()
      )
        throw Error("conflict")
      submitted.set(true)
      const result = await api.call<Preferences>("worktrees/preferences", "PUT", {
        root: root || null,
        ...(target ? { project_id: target } : {}),
      })
      const next = readRoot(result, target)
      ensure(props.validation ? next === root : !!root === !!next)
      if (alive) {
        show.set(false)
        props.updated()
      }
    } catch (e) {
      if (alive) error.set(projectErrorKey(e, submitted()))
    } finally {
      if (alive) busy.set(false)
    }
  }
  return (
    <View>
      <Button
        compact
        id="tree-settings"
        label={projectText("rootSettings")}
        onPress={() => void open()}
        disabled={props.disabled}
      />
      <If when={show()}>
        <Modal
          title={projectText("treeRoot")}
          action={canonical() === null ? projectText("reviewChanges") : supervisorLabels.confirmSave}
          disabled={disabled()}
          danger={canonical() !== null && !id()}
          cancel={() => {
            if (!busy()) show.set(false)
          }}
          confirm={() => void save()}
        >
          <If when={!!prefs() && canonical() === null}>
            <SelectField
              id="tree-scope"
              label={projectText("scope")}
              value={scope()}
              options={[
                { value: "project", label: projectText("thisProject") + " · " + project.name },
                { value: "global", label: projectText("defaultFolder") },
              ]}
              disabled={busy()}
              onChange={choose}
            />
            <TextField
              testID="tree-root"
              accessibilityLabel={projectText("treeRoot")}
              placeholder={projectText("absoluteHint")}
              value={value()}
              readonly={busy()}
              onChange={(e) => value.set(e.value)}
            />
            <Text class="text-sm text-muted-foreground">
              {id() ? projectText("fallbackRoot") : projectText("projectRootHint")}
            </Text>
          </If>
          <If when={canonical() !== null}>
            <Text class="text-sm text-foreground">
              {id() ? projectText("thisProject") + " · " + project.name : projectText("withoutRoot")}
            </Text>
            <Text class="text-sm text-muted-foreground">
              {projectText("oldFolder") + " · " + (prior() || text("not_set_2f5f1d6f"))}
            </Text>
            <Text class="text-sm text-foreground">
              {canonical() ? projectText("newFolder") + " · " + canonical() : projectText("clearRoot")}
            </Text>
            <Text class="text-sm text-muted-foreground">{projectText("keepFiles")}</Text>
          </If>
          <If when={busy()}>
            <Text class="text-sm text-muted-foreground">{projectText("processing")}</Text>
          </If>
          <If when={!!error()}>
            <Text class="text-sm text-destructive" testID="tree-settings-error">
              {projectText(error())}
            </Text>
          </If>
        </Modal>
      </If>
    </View>
  )
}

export async function bindDraftWorktree(
  api: ProjectClient,
  p: ProjectManifest,
  repository: string,
  root: string,
  name: string,
  branch: string,
  created: string,
) {
  const separator = root.startsWith("/") ? "/" : "\\"
  const expected = root.replace(/[/\\]+$/, "") + separator + name
  ensure(created === expected)
  const current = await api.manifest(p.id)
  if (current.status !== "active" || !current.new_chat_worktree || current.revision !== p.revision)
    throw Error("conflict")
  const inventory = await api.inventory(p.id)
  const checkout = inventory.repositories
    .find((r) => r.path === repository && !r.error)
    ?.worktrees.find((t) => t.path === created && t.branch === branch)
  ensure(
    checkout &&
      checkout.path_encoding !== "escaped" &&
      checkout.openable !== false &&
      !checkout.error &&
      !checkout.locked &&
      !checkout.prunable &&
      checkout.occupied === false,
  )
  if (
    checkout.project_owned === true ||
    current.project_path === created ||
    current.workspace_bindings.some((w) => w.path === created)
  )
    return
  const result = await api.mutate({ type: "bind", project: current, path: created })
  ensure(result.status === "active" && result.workspace_bindings.some((w) => w.path === created))
}
