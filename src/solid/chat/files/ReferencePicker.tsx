import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { ArrowLeft, Check, ChevronRight, Eye, FileText, Folder, FolderOpen, ImagePlus, Search, X } from "@lucide/solid"
import { getBackendHost } from "@services/api"
import { workspaceService } from "@services/workspace/WorkspaceService"
import type { HostFolder } from "@services/workspace/types"
import type { PreviewRequest } from "@services/workspace/preview"
import { pickLocalFiles } from "@shared/services/FileOperationsService"
import { isTauriEnvironment } from "@/utils/environment"
import { createWorkspaceFolderSelection } from "../../workspace/workspaceFolderSelection"
import { createUiText } from "../../shell/uiText"
import { Popover, PopoverAnchor, PopoverContent } from "../../ui/popover"
import { ReferencePreview } from "./ReferencePreview"
import { uniqueFiles, type Reference } from "./references"
import "./picker.css"

type Location = { kind: "quick" } | { kind: "folder"; path?: string } | { kind: "selected" }
type Listing = { files: Reference[]; folders: HostFolder[]; current?: string; parent?: string | null }
const basename = (path: string) => path.split(/[\\/]/).at(-1) || path
const fileType = (path: string) => {
  const ext = basename(path).split(".").at(-1)?.toLowerCase() ?? ""
  if (/^(docx?|odt)$/.test(ext)) return "word"
  if (ext === "pdf") return "pdf"
  if (/^(xlsx?|ods)$/.test(ext)) return "excel"
  if (/^(pptx?|odp)$/.test(ext)) return "slides"
  if (/^(png|jpg|jpeg|webp|gif|ico|avif|bmp|svg)$/.test(ext)) return "image"
  if (/^(mp4|m4v|mov|webm|ogv)$/.test(ext)) return "video"
  if (/^(wav|mp3|flac|ogg|m4a)$/.test(ext)) return "audio"
  if (ext === "zip") return "archive"
  if (/^(txt|mdx?|markdown|rst|log|csv|tsv|jsonl?|toml|ya?ml|xml|sql|rs|py|[jt]sx?|[mc]js|s?css|go|swift|sh|bash|zsh|fish|c|h|cpp|hpp|cs|java|kt|rb|php|lua|vue|svelte|dart|diff|patch|html?)$/.test(ext)) return "text"
  return "file"
}

function FileIcon(props: { path: string }) {
  const type = () => fileType(props.path)
  return <span class="picker-icon" data-format={type()} aria-hidden="true">
    <FileText /><Show when={type() !== "file"}><b>{{ word: "W", pdf: "PDF", excel: "X", slides: "P", image: "IMG", video: "▶", audio: "♫", archive: "ZIP", text: "TXT", file: "" }[type()]}</b></Show>
  </span>
}

export function ReferencePicker(props: {
  workspace?: string | null
  session: Omit<PreviewRequest, "path">
  recents: Reference[]
  onInsert: (items: Reference[]) => void
  onImages: () => void
  onAnalyze?: () => void
  close: () => void
}) {
  const text = createUiText()
  const desktop = isTauriEnvironment() && /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(getBackendHost())
  const folderSelection = createWorkspaceFolderSelection()
  const [location, setLocation] = createSignal<Location>({ kind: "quick" })
  const [listing, setListing] = createSignal<Listing>()
  const [query, setQuery] = createSignal("")
  const [filter, setFilter] = createSignal("all")
  const [limit, setLimit] = createSignal(80)
  const [active, setActive] = createSignal(0)
  const [selected, setSelected] = createSignal<Reference[]>([])
  const [preview, setPreview] = createSignal<Reference>()
  const [failed, setFailed] = createSignal(false)
  const [choosing, setChoosing] = createSignal(false)
  let disposed = false
  let search: HTMLInputElement | undefined
  let backControl: HTMLButtonElement | undefined
  let browseControl: HTMLButtonElement | undefined
  let results: HTMLDivElement | undefined
  onCleanup(() => { disposed = true })
  const quick = () => location().kind === "quick"
  const needle = () => query().trim().toLowerCase()
  const recent = () => quick() && !needle() && props.recents.length > 0
  const items = createMemo(() => {
    const list = listing()?.files ?? []
    const files = quick() ? uniqueFiles([...props.recents, ...list]) : location().kind === "selected" ? selected() : list
    return files.filter(f => f.path.toLowerCase().includes(needle()) && (filter() === "all" || filter() === fileType(f.path)))
  })
  const folders = createMemo(() => listing()?.folders.filter(f => f.name.toLowerCase().includes(needle())) ?? [])
  const visibleFiles = createMemo(() => items().slice(0, Math.max(0, limit() - folders().length)))
  function resetResults() {
    setActive(0)
    setLimit(80)
    if (results) results.scrollTop = 0
  }
  // Internal view changes can remove the focused button. Keep focus within the
  // picker so Escape follows its Back behavior rather than dismissing the popover.
  // Pointer navigation focuses a non-input control to avoid opening a soft keyboard.
  function focusLocation(to: Location, keyboard: boolean) {
    queueMicrotask(() => {
      if (disposed || location() !== to || preview()) return
      const target = keyboard ? search : to.kind === "quick" ? browseControl : backControl
      if (target?.isConnected) target.focus({ preventScroll: true })
    })
  }
  function navigate(to: Location, keyboard = false) {
    resetResults(); setQuery(""); setFilter("all"); setPreview(undefined); setListing(undefined); setFailed(false)
    setLocation(to)
    focusLocation(to, keyboard)
  }
  function openPreview(file: Reference) {
    setPreview(file)
    queueMicrotask(() => {
      if (!disposed && preview() === file && backControl?.isConnected) backControl.focus({ preventScroll: true })
    })
  }
  createEffect(location, to => {
    const controller = new AbortController()
    const signal = controller.signal
    const load = async (): Promise<Listing> => {
      if (to.kind === "selected") return { files: [], folders: [] }
      if (to.kind === "quick") {
        const files = props.workspace ? await workspaceService.listWorkspaceFiles(props.workspace, { signal }) : []
        return { files: files.filter(f => !f.is_directory), folders: [] }
      }
      // Resolve the directory against the Host's workspace boundary before listing files.
      const folder = await workspaceService.browseFolder(to.path, signal, folderSelection.scope())
      const files = await workspaceService.listWorkspaceFiles(folder.current_path, { max_depth: 0, max_entries: 10000, signal })
      return { current: folder.current_path, parent: folder.parent_path, folders: folder.folders,
        files: uniqueFiles(files.filter(f => !f.is_directory)).sort((a,b) => a.path.localeCompare(b.path)) }
    }
    void load().then(value => { if (!signal.aborted) setListing(value) })
      .catch(() => { if (!signal.aborted) setFailed(true) })
    return () => controller.abort()
  })
  const chooseLocal = async () => {
    if (choosing()) return
    setChoosing(true)
    try {
      const paths = await pickLocalFiles()
      if (disposed || !paths.length) return
      const picked = uniqueFiles(paths.map(path => ({path, local: true})))
      if (!picked.length) { setFailed(true); return }
      setSelected(uniqueFiles([...picked,...selected()]))
      navigate({ kind: "selected" })
    } catch {
      if (!disposed) setFailed(true)
    } finally { if (!disposed) setChoosing(false) }
  }
  const immediate = () => quick() && !selected().length
  const paths = createMemo(() => new Set(selected().map(item => item.path)))
  const checked = (file: Reference) => paths().has(file.path)
  const choose = (file: Reference) => {
    if (immediate()) return props.onInsert([file])
    setSelected(checked(file) ? selected().filter(item => item.path !== file.path) : [...selected(), file])
  }
  function back(keyboard: boolean) {
    if (preview()) {
      setPreview(undefined)
      focusLocation(location(), keyboard)
    } else if (!quick()) navigate({ kind: "quick" }, keyboard)
    else props.close()
  }
  const onSearchKey = (event: KeyboardEvent) => {
    if (event.isComposing || !quick() || !items().length) return
    if (event.key === "Enter") {
      event.preventDefault()
      const file = items()[active()]
      if (file) choose(file)
    } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault()
      const n = visibleFiles().length
      const index = (active() + n + (event.key === "ArrowDown" ? 1 : -1)) % n
      setActive(index)
      results?.querySelectorAll("[data-picker-row]")[index]?.scrollIntoView({ block: "nearest" })
    }
  }
  const folder = (path: string | undefined, keyboard: boolean) => navigate({ kind: "folder", path }, keyboard)
  const confirm = () => { if (selected().length) props.onInsert(selected()) }
  return <Popover placement="top" gutter={8} open={true} onOpenChange={open => { if (!open && !choosing()) props.close() }}>
    <PopoverAnchor style={{display:"block", width:"100%", height:"1px"}} />
    <PopoverContent data-file-picker="" aria-label={text("picker_add_files")} class="picker-shell"
      onCloseAutoFocus={event => event.preventDefault()}
      onEscapeKeyDown={event => { event.preventDefault(); back(true) }}>
      <div class="picker-bar">
        <Show when={!quick() || preview()}><button ref={el => { backControl = el }} type="button" aria-label={text("back_2d1d8c1e")} onClick={event => back(event.detail === 0)}><ArrowLeft /></button></Show>
        <Show when={preview()} fallback={
          <label class="picker-search"><Search />
            <input ref={el => { search = el }} autofocus type="search" autocomplete="off"
              placeholder={text("picker_search")} aria-label={text("picker_search")} value={query()}
              onInput={e => { setQuery(e.currentTarget.value); resetResults() }}
              onKeyDown={onSearchKey} />
          </label>
        }>{file => <div class="picker-name"><strong>{basename(file().path)}</strong><small dir="ltr">{file().path}</small></div>}</Show>
        <button type="button" aria-label={text("close_3fd47edc")} onClick={props.close}><X /></button>
      </div>
      <Show when={preview()} keyed fallback={<>
        <Show when={!quick()} fallback={<div class="picker-label">{text(needle() ? "picker_results" : recent() ? "picker_recent" : "workspace_files_c0c1e416")}</div>}>
          <div class="picker-nav">
            <button type="button" onClick={event => folder(props.workspace ?? undefined, event.detail === 0)}><FolderOpen />{text("picker_workspace")}</button>
            <button type="button" onClick={event => folder(undefined, event.detail === 0)}>{text("picker_home")}</button>
            <button type="button" disabled={!selected().length} onClick={event => navigate({kind:"selected"}, event.detail === 0)}>{text("picker_chosen", { count: selected().length })}</button>
            <select aria-label={text("picker_type")} value={filter()} onChange={e => { setFilter(e.currentTarget.value); resetResults() }}>
              <option value="all">{text("picker_all")}</option><option value="word">Word</option><option value="pdf">PDF</option>
              <option value="slides">PowerPoint</option><option value="excel">Excel</option><option value="image">{text("picker_pictures")}</option>
              <option value="video">{text("picker_videos")}</option><option value="audio">{text("picker_audio")}</option>
              <option value="text">{text("picker_text")}</option><option value="archive">{text("picker_archive")}</option>
            </select>
          </div>
          <Show when={listing()?.current}>{path => <div class="picker-route">
            <button type="button" disabled={!listing()?.parent} aria-label={text("picker_parent")} onClick={event => folder(listing()?.parent ?? undefined, event.detail === 0)}><ArrowLeft /></button>
            <span dir="ltr" title={path()}>{path()}</span>
          </div>}</Show>
        </Show>
        <div class="picker-results" ref={el => { results = el }}>
          <Show when={failed()}><p role="alert">{text("picker_failure")} <button type="button" onClick={event => navigate({...location()}, event.detail === 0)}>{text("retry_b8784c8d")}</button></p></Show>
          <Show when={!listing() && !failed()}><p role="status">{text("loading_4927a53b")}</p></Show>
          <For each={folders().slice(0, limit())}>{item => <button type="button" class="picker-folder" onClick={event => folder(item.path, event.detail === 0)}>
            <Folder /><span>{item.name}</span><ChevronRight />
          </button>}</For>
          <For each={visibleFiles()}>{(file,i) => <>
            <Show when={recent() && i() === props.recents.length}><div class="picker-label">{text("workspace_files_c0c1e416")}</div></Show>
            <div data-picker-row="" class={(quick() && active() === i()) || checked(file) ? "picker-active" : ""}
              onMouseMove={() => setActive(i())}>
              <button type="button" class="picker-file" aria-pressed={immediate() ? undefined : checked(file) ? "true" : "false"}
                onClick={event => {
                  choose(file)
                  // The row disappears as soon as a selected item is removed.
                  if (location().kind === "selected") focusLocation(location(), event.detail === 0)
                }}>
                <Show when={!immediate()}><span class="picker-box"><Show when={checked(file)}><Check /></Show></span></Show>
                <FileIcon path={file.path} />
                <span class="picker-name" title={file.path}>
                  <strong>{basename(file.path)}</strong>
                  <Show when={quick() || location().kind === "selected"}><small dir="ltr">{file.path}</small></Show>
                </span>
                <Show when={immediate() && active() === i()}><span aria-hidden="true" class="picker-hint">{text("picker_insert")} ↵</span></Show>
              </button>
              <button type="button" aria-label={text("picker_preview", {name:basename(file.path)})}
                title={text("preview_13d61fea")} onClick={() => openPreview(file)}><Eye /></button>
            </div>
          </>}</For>
          <Show when={items().length + folders().length > limit()}>
            <button type="button" onClick={() => setLimit(n => n + 80)}>{text("picker_show_more")}</button>
          </Show>
          <Show when={listing() && !items().length && !folders().length}><p role="status">{text("picker_empty")}</p></Show>
        </div>
      </>}>{file => <ReferencePreview file={file} session={props.session} />}</Show>
      <div class="picker-foot">
        <Show when={!preview()}>
          <Show when={quick()}>
            <button ref={el => { browseControl = el }} type="button" onClick={event => folder(props.workspace ?? undefined, event.detail === 0)}><FolderOpen />{text("picker_browse")}</button>
            <Show when={props.onAnalyze}><button type="button" onClick={props.onAnalyze}>{text("analysis_open")}</button></Show>
            <button type="button" onClick={props.onImages}><ImagePlus />{text("add_images_9f0d4e46")}</button>
          </Show>
          <Show when={desktop}><button type="button" disabled={choosing()} onClick={() => void chooseLocal()}>{text("picker_local")}</button></Show>
        </Show>
        <Show when={desktop && immediate() && !preview()}><small class="picker-drag">{text("picker_drag")}</small></Show>
        <Show when={preview()}>{file => <>
          <small>{text("preview_read_only")}</small>
          <Show when={!immediate()}>
            <button type="button" onClick={event => { choose(file()); back(event.detail === 0) }}>{text(checked(file()) ? "remove_6135d415" : "picker_select")}</button>
          </Show>
        </>}</Show>
        <Show when={immediate() ? preview() : selected().length > 0 && (!preview() || checked(preview()!))}>
          <button class="picker-primary" type="button" onClick={() => immediate() && preview() ? choose(preview()!) : confirm()}>
            {immediate() ? text("picker_reference") : text("picker_confirm", { count: selected().length })}
          </button>
        </Show>
      </div>
    </PopoverContent>
  </Popover>
}
