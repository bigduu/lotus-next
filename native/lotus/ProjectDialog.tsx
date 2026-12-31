import { projectText, type ProjectMessage } from "./locales/project"
import { text } from "./preferences"
import { Button, Modal, SelectField, TextField } from "../lotus-kit"
import { bindDraftWorktree, checkRoot } from "./ProjectRoots"
import { Scroll, Text, View, signal } from "nsh"
import {
  hostPath,
  projectErrorKey,
  type Inventory,
  type ProjectClient,
  type ProjectEvent,
  type ProjectManifest,
} from "./ProjectService"
import type { BrowseFolderResponse } from "../../src/services/workspace/types"

type Action = "create" | "edit" | "archive" | "unarchive" | "bind" | "unbind" | "workspace" | "tree" | "chat"
export type ProjectPrompt = {
  type: Action
  project?: ProjectManifest
  path?: string
  inventory?: Inventory
  validation?: boolean
  newDraft?: boolean
}
const titles = {
  get create() {
    return text("new_project_0e1a7040")
  },
  get edit() {
    return text("edit_project_577feeef")
  },
  get archive() {
    return projectText("archiveProject")
  },
  get unarchive() {
    return text("restore_project_52a1d56b")
  },
  get bind() {
    return projectText("linkWorkspace")
  },
  get unbind() {
    return projectText("unlinkWorkspace")
  },
  get workspace() {
    return projectText("chooseWorkspace")
  },
  get tree() {
    return projectText("createGit")
  },
  get chat() {
    return projectText("useWorkspace")
  },
}
export function ProjectDialog(props: {
  prompt: ProjectPrompt
  client: ProjectClient
  close: () => void
  updated: (p: ProjectManifest) => void
  created: (path: string) => void
  draft: (id: string, path: string) => void
}) {
  const { type, project: p, path: target, inventory } = props.prompt
  const changesName = type === "create" || type === "edit",
    needsPath = changesName || type === "bind" || type === "workspace" || type === "tree"
  const repos = (inventory?.repositories ?? [])
    .filter((r) => !r.error && hostPath(r.path))
    .map((r) => ({ value: r.path, label: r.path }))
  const repo = signal(
    repos.find((r) => r.value === p?.project_path)?.value ?? (repos.length === 1 ? repos[0].value : ""),
  )
  const auto = !!props.prompt.newDraft
  const generated = auto
    ? "chat-" + new Date().toISOString().slice(0, 10).replaceAll("-", "") + "-" + crypto.randomUUID().slice(0, 6)
    : ""
  const name = signal(type === "edit" ? p?.name || "" : generated),
    section = signal(p?.section ?? ""),
    notes = signal(p?.description ?? "")
  const path = signal(
    type === "edit" ? p?.project_path || "" : type === "tree" ? inventory?.default_root || "" : target || "",
  )
  const treeMode = signal(p?.new_chat_worktree ? "tree" : "root"),
    preview = signal(""),
    submitted = signal(false)
  let created = ""
  const branch = signal(auto ? "chat/" + generated : ""),
    error = signal<ProjectMessage>(""),
    unlinked = signal(""),
    busy = signal(false),
    folder = signal<BrowseFolderResponse | null>(null)
  const chooser = () => folder() !== null
  const complete = () =>
    !busy() &&
    !submitted() &&
    (!needsPath || hostPath(path().trim())) &&
    (!changesName || !!name().trim()) &&
    (type !== "tree" ||
      (!!repo() &&
        /^[a-zA-Z0-9_-]{1,80}$/.test(name().trim()) &&
        !!branch().trim() &&
        branch().trim() !== "HEAD" &&
        !branch().trim().startsWith("-"))) &&
    (type !== "edit" ||
      path().trim() !== p?.project_path ||
      name().trim() !== p?.name ||
      section().trim() !== (p?.section ?? "") ||
      (treeMode() === "tree") !== (p?.new_chat_worktree === true) ||
      notes() !== (p?.description ?? ""))
  async function browse(where?: string) {
    if (busy()) return
    unlinked.set("")
    error.set("")
    busy.set(true)
    try {
      folder.set(await props.client.folder(where))
    } catch (e) {
      error.set(projectErrorKey(e))
    } finally {
      busy.set(false)
    }
  }
  const close = () => {
    if (busy()) return
    unlinked.set("")
    error.set("")
    if (chooser()) folder.set(null)
    else props.close()
  }
  const perform = async () => {
    if (busy()) return
    if (chooser()) {
      path.set(folder()!.current_path)
      close()
      return
    }
    if (!complete()) return
    unlinked.set("")
    error.set("")
    busy.set(true)
    const title = name().trim(),
      destination = path().trim()
    try {
      if (type === "workspace") {
        props.draft("", await props.client.validate(destination))
        return
      }
      if (type === "chat") {
        props.draft(p!.id, destination)
        return
      }
      if (type === "tree") {
        if (!preview()) {
          preview.set(await checkRoot(props.client, destination, !!props.prompt.validation))
          return
        }
        const latest = await props.client.inventory(p!.id)
        if (!latest.repositories.some((r) => r.path === repo() && !r.error)) throw Error("conflict")
        submitted.set(true)
        created = await props.client.createTree(p!, repo(), preview(), title, branch().trim())
        if (auto) {
          await bindDraftWorktree(props.client, p!, repo(), preview(), title, branch().trim(), created)
          props.draft(p!.id, created)
        } else props.created(created)
        return
      }
      let action: ProjectEvent
      if (type === "create") action = { type, name: title, path: destination }
      else if (type === "edit")
        action = {
          type,
          project: p!,
          changes: {
            ...((treeMode() === "tree") !== (p!.new_chat_worktree === true)
              ? { new_chat_worktree: treeMode() === "tree" }
              : {}),
            ...(title !== p!.name ? { name: title } : {}),
            ...(destination !== p!.project_path ? { project_path: destination } : {}),
            ...(notes() !== (p!.description ?? "") ? { description: notes().trim() || null } : {}),
            ...(section().trim() !== (p!.section ?? "") ? { section: section().trim() || null } : {}),
          },
        }
      else if (type === "bind" || type === "unbind")
        action = { type, project: p!, path: destination, label: type === "bind" ? title || undefined : undefined }
      else action = { type, project: p! }
      props.updated(await props.client.mutate(action))
    } catch (e) {
      if (created) unlinked.set(created)
      error.set(
        created
          ? "treeNotLinked"
          : submitted()
            ? "treeUnconfirmed"
            : projectErrorKey(e, type !== "workspace" && type !== "tree"),
      )
    } finally {
      busy.set(false)
    }
  }
  return (
    <Modal
      guardDismiss
      compact
      width={496}
      title={chooser() ? projectText("chooseHostFolder") : auto ? projectText("newTreeChat") : titles[type]}
      danger={!!preview() || type === "archive" || type === "unbind"}
      cancel={close}
      confirm={() => void perform()}
      disabled={busy() || (!chooser() && !complete())}
      action={
        busy()
          ? projectText("wait")
          : chooser()
            ? text("worktrees_use_folder")
            : type === "tree" && !preview()
              ? projectText("checkTree")
              : auto
                ? projectText("createTreeChat")
                : type === "edit"
                  ? text("save_a3030bf8")
                  : type === "workspace" || type === "chat"
                    ? text("new_session_58e21b87")
                    : titles[type]
      }
    >
      <Scroll class="min-h-0 shrink">
        <View class="gap-3 py-2">
          <If
            when={chooser()}
            else={
              <View class="gap-3">
                <If when={type === "archive" || type === "unarchive" || type === "unbind" || type === "chat"}>
                  <Text class="text-sm font-medium text-foreground">{p?.name}</Text>
                  <Text class="text-sm text-muted-foreground">
                    {type === "unbind"
                      ? projectText("unlinkHint")
                      : type === "archive"
                        ? projectText("archiveHint")
                        : type === "chat"
                          ? projectText("existingHint")
                          : projectText("restoreHint")}
                  </Text>
                  <If when={!!target}>
                    <Text class="text-xs text-muted-foreground">{target}</Text>
                  </If>
                </If>
                <If when={!!preview()}>
                  <Text class="text-sm text-foreground">{projectText("treePreview")}</Text>
                  <If when={auto}>
                    <Text class="text-sm text-foreground">{projectText("treeChatHint")}</Text>
                  </If>
                  <Text class="text-sm text-muted-foreground">{text("worktrees_repository") + " · " + repo()}</Text>
                  <Text class="text-sm text-muted-foreground">{projectText("branch") + " · " + branch().trim()}</Text>
                  <Text class="text-sm text-muted-foreground">{projectText("root") + " · " + preview()}</Text>
                  <Text class="text-sm text-muted-foreground">{projectText("treeName") + " · " + name().trim()}</Text>
                  <Button
                    id="tree-return"
                    label={projectText("backEdit")}
                    disabled={busy() || submitted()}
                    onPress={() => preview.set("")}
                  />
                </If>
                <If when={!preview()}>
                  <If when={type === "tree"}>
                    <Text class="text-xs text-muted-foreground">{text("worktrees_repository")}</Text>
                    <SelectField
                      id="tree-source"
                      label={text("worktrees_repository")}
                      value={repo()}
                      onChange={repo.set}
                      options={repos}
                      disabled={busy()}
                      searchable
                    />
                  </If>
                  <If when={changesName || type === "bind" || type === "tree"}>
                    <Text class="text-xs text-muted-foreground">
                      {type === "bind"
                        ? projectText("workspaceLabel")
                        : type === "tree"
                          ? projectText("treeName")
                          : text("project_name_867698fb")}
                    </Text>
                    <TextField
                      testID="project-name"
                      accessibilityLabel={text("name_d44e9b3d")}
                      placeholder={type === "tree" ? "feature-name" : text("name_d44e9b3d")}
                      value={name()}
                      readonly={busy()}
                      onChange={(e) => name.set(e.value)}
                    />
                  </If>
                  <If when={type === "tree"}>
                    <TextField
                      testID="tree-branch"
                      accessibilityLabel={projectText("branch")}
                      placeholder={text("chat_worktree_branch")}
                      value={branch()}
                      readonly={busy()}
                      onChange={(e) => branch.set(e.value)}
                    />
                  </If>
                  <If when={needsPath}>
                    <Text class="text-xs text-muted-foreground">
                      {type === "tree" ? projectText("treeRoot") : projectText("hostAbsolute")}
                    </Text>
                    <View class="flex-row items-center gap-2">
                      <View class="min-w-0 flex-1">
                        <TextField
                          testID="project-path"
                          accessibilityLabel={projectText("folderPath")}
                          placeholder="/Users/you/project"
                          value={path()}
                          readonly={busy()}
                          onChange={(e) => path.set(e.value)}
                        />
                      </View>
                      <Button
                        id="browse-folder"
                        label={text("worktrees_browse")}
                        onPress={() => void browse(hostPath(path().trim()) ? path().trim() : undefined)}
                        disabled={busy()}
                      />
                    </View>
                  </If>
                </If>
                <If when={type === "edit"}>
                  <If when={typeof p?.new_chat_worktree === "boolean"}>
                    <Text class="text-xs text-muted-foreground">{projectText("defaultWorkspace")}</Text>
                    <SelectField
                      id="project-chat-default"
                      label={projectText("defaultWorkspace")}
                      value={treeMode()}
                      options={[
                        { value: "root", label: text("primary_project_directory_0852e851") },
                        { value: "tree", label: projectText("separateTree") },
                      ]}
                      disabled={busy()}
                      onChange={treeMode.set}
                    />
                  </If>
                  <TextField
                    testID="project-section"
                    accessibilityLabel={text("org_plan_group")}
                    placeholder={projectText("optionalGroup")}
                    value={section()}
                    readonly={busy()}
                    onChange={(e) => section.set(e.value)}
                  />
                  <TextField
                    variant="textarea"
                    testID="project-description"
                    accessibilityLabel={projectText("projectNotes")}
                    placeholder={projectText("optionalNotes")}
                    value={notes()}
                    readonly={busy()}
                    class="h-20"
                    onChange={(e) => notes.set(e.value)}
                  />
                </If>
              </View>
            }
          >
            <Text class="text-sm text-foreground">{folder()?.current_path}</Text>
            <If when={!!folder()?.parent_path}>
              <Button
                id="folder-up"
                label={projectText("parentFolder")}
                disabled={busy()}
                onPress={() => void browse(folder()!.parent_path!)}
              />
            </If>
            <Each of={folder()?.folders ?? []} key={(f) => f.path}>
              {(f) => (
                <View
                  role="button"
                  focusable
                  accessible
                  accessibilityLabel={f().name}
                  disabled={busy()}
                  class="rounded-lg px-3 py-2 hover:bg-accent focus:bg-accent"
                  onPress={() => void browse(f().path)}
                >
                  <Text class="text-sm text-foreground">{f().name}</Text>
                </View>
              )}
            </Each>
          </If>
          <If when={!!error()}>
            <Text testID="project-dialog-error" class="text-xs text-destructive">
              {projectText(error()) + (unlinked() ? " · " + unlinked() : "")}
            </Text>
          </If>
        </View>
      </Scroll>
    </Modal>
  )
}
