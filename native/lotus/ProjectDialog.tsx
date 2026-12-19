import { bindDraftWorktree, checkRoot } from "./ProjectRoots"
import { Scroll, Text, View, signal } from "nsh"
import { Input } from "nsh/base"
import { SelectField } from "./SelectField"
import { Button, Modal } from "./ui"
import { settingsField } from "./settingsStyle"
import {
  hostPath,
  projectError,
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
  create: "新建项目",
  edit: "编辑项目",
  archive: "归档项目",
  unarchive: "恢复项目",
  bind: "绑定工作区",
  unbind: "解除工作区绑定",
  workspace: "选择工作区",
  tree: "创建 Git 工作树",
  chat: "使用现有工作区",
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
    error = signal(""),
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
    error.set("")
    busy.set(true)
    try {
      folder.set(await props.client.folder(where))
    } catch (e) {
      error.set(projectError(e))
    } finally {
      busy.set(false)
    }
  }
  const close = () => {
    if (busy()) return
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
      error.set(
        created
          ? "工作树已创建，但未确认项目绑定。请关闭窗口并检查工作树列表 · " + created
          : submitted()
            ? "未确认工作树创建结果，请关闭窗口并刷新工作树列表，检查目录和分支。"
            : projectError(e, type !== "workspace" && type !== "tree"),
      )
    } finally {
      busy.set(false)
    }
  }
  return (
    <Modal
      compact
      width={496}
      title={chooser() ? "选择主机目录" : auto ? "新建工作树会话" : titles[type]}
      danger={!!preview() || type === "archive" || type === "unbind"}
      cancel={close}
      confirm={() => void perform()}
      disabled={busy() || (!chooser() && !complete())}
      action={
        busy()
          ? "请稍候…"
          : chooser()
            ? "使用此目录"
            : type === "tree" && !preview()
              ? "检查工作树"
              : auto
                ? "创建工作树并新建会话"
                : type === "edit"
                  ? "保存"
                  : type === "workspace" || type === "chat"
                    ? "新建会话"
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
                      ? "解除绑定后不再从项目列出此路径，磁盘文件会保留。"
                      : type === "archive"
                        ? "归档后无法在项目中新建会话，可随时恢复。"
                        : type === "chat"
                          ? "项目默认使用独立工作树。继续将直接使用以下现有目录。"
                          : "恢复后可在项目中新建会话。"}
                  </Text>
                  <If when={!!target}>
                    <Text class="text-xs text-muted-foreground">{target}</Text>
                  </If>
                </If>
                <If when={!!preview()}>
                  <Text class="text-sm text-foreground">将在以下仓库创建新分支和独立 Git 工作树。</Text>
                  <If when={auto}>
                    <Text class="text-sm text-foreground">
                      创建后会验证工作树，必要时绑定至当前项目，并打开空白会话。即使没有发送消息，工作树和分支也会保留。
                    </Text>
                  </If>
                  <Text class="text-sm text-muted-foreground">{"源仓库 · " + repo()}</Text>
                  <Text class="text-sm text-muted-foreground">{"分支 · " + branch().trim()}</Text>
                  <Text class="text-sm text-muted-foreground">{"根目录 · " + preview()}</Text>
                  <Text class="text-sm text-muted-foreground">{"工作树名称 · " + name().trim()}</Text>
                  <Button
                    id="tree-return"
                    label="返回修改"
                    disabled={busy() || submitted()}
                    onPress={() => preview.set("")}
                  />
                </If>
                <If when={!preview()}>
                  <If when={type === "tree"}>
                    <Text class="text-xs text-muted-foreground">源仓库</Text>
                    <SelectField
                      id="tree-source"
                      label="源仓库"
                      value={repo()}
                      onChange={repo.set}
                      options={repos}
                      disabled={busy()}
                      searchable
                    />
                  </If>
                  <If when={changesName || type === "bind" || type === "tree"}>
                    <Text class="text-xs text-muted-foreground">
                      {type === "bind" ? "工作区标签（可选）" : type === "tree" ? "工作树名称" : "项目名称"}
                    </Text>
                    <Input
                      testID="project-name"
                      accessibilityLabel="名称"
                      placeholder={type === "tree" ? "feature-name" : "名称"}
                      value={name()}
                      readonly={busy()}
                      class={settingsField}
                      onChange={(e) => name.set(e.value)}
                    />
                  </If>
                  <If when={type === "tree"}>
                    <Input
                      testID="tree-branch"
                      accessibilityLabel="分支"
                      placeholder="新分支"
                      value={branch()}
                      readonly={busy()}
                      class={settingsField}
                      onChange={(e) => branch.set(e.value)}
                    />
                  </If>
                  <If when={needsPath}>
                    <Text class="text-xs text-muted-foreground">
                      {type === "tree" ? "工作树根目录" : "Bamboo 主机上的绝对路径"}
                    </Text>
                    <View class="flex-row items-center gap-2">
                      <View class="min-w-0 flex-1">
                        <Input
                          testID="project-path"
                          accessibilityLabel="目录路径"
                          placeholder="/Users/you/project"
                          value={path()}
                          readonly={busy()}
                          class={settingsField}
                          onChange={(e) => path.set(e.value)}
                        />
                      </View>
                      <Button
                        id="browse-folder"
                        label="浏览"
                        onPress={() => void browse(hostPath(path().trim()) ? path().trim() : undefined)}
                        disabled={busy()}
                      />
                    </View>
                  </If>
                </If>
                <If when={type === "edit"}>
                  <If when={typeof p?.new_chat_worktree === "boolean"}>
                    <Text class="text-xs text-muted-foreground">新会话默认工作区</Text>
                    <SelectField
                      id="project-chat-default"
                      label="新会话默认工作区"
                      value={treeMode()}
                      options={[
                        { value: "root", label: "项目主目录" },
                        { value: "tree", label: "独立 Git 工作树" },
                      ]}
                      disabled={busy()}
                      onChange={treeMode.set}
                    />
                  </If>
                  <Input
                    testID="project-section"
                    accessibilityLabel="分组"
                    placeholder="分组（可选）"
                    value={section()}
                    readonly={busy()}
                    class={settingsField}
                    onChange={(e) => section.set(e.value)}
                  />
                  <Input
                    multiline
                    testID="project-description"
                    accessibilityLabel="项目说明"
                    placeholder="项目说明（可选）"
                    value={notes()}
                    readonly={busy()}
                    class="h-20 rounded-xl border border-input p-3 text-sm text-foreground"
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
                label="上一级目录"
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
              {error()}
            </Text>
          </If>
        </View>
      </Scroll>
    </Modal>
  )
}
