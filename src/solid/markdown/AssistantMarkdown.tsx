import { createEffect, createMemo, createSignal, createUniqueId, For, lazy, Loading, Match, Show, Switch, untrack, useContext } from "solid-js"
import { FilePreviewContext } from "../chat/history/fileReviewContext"
import { ArrowUpRight, FileText, Globe } from "@lucide/solid"
import { Dynamic, type JSX } from "@solidjs/web"
import type { Element, Root, RootContent } from "hast"
import { markdownTheme } from "@/lib/markdown/theme"
import { createRevealPlugin } from "@/lib/markdown/proseReveal"
import { cn } from "../../lib/utils"
import { ComparisonBlock } from "./ComparisonBlock"
import { parseAnswerLayout, type AnswerLayout } from "./answerLayout"
import { ComparisonHandoff, type ComposedValues } from "./comparisonState"
import { collect, type Group } from "./library/v5/group"
import { streamingLayout } from "./library/v4/stream"
import { TaskAnswer } from "./TaskAnswer"
import { CodeBlock } from "./CodeBlock"
import { InlineImage } from "./InlineImage"
import { MermaidBlock } from "./MermaidBlock"
import type { MermaidTheme } from "../../lib/mermaid/strictConfig"
import { attribute, contentText, parsePreparedMarkdown, prepareMarkdown } from "./markdownTree"
import { englishMarkdownText, type MarkdownText } from "./text"
import { ProviderMarkdown } from "./ProviderMarkdown"
import { createStreamingProse } from "./streamingProse"
import "@/lib/markdown/layout.css"
import "./markdown.css"
import "../ui/result-tile.css"

const JsxRegion = lazy(() => import("./library/v5/Region"), { export: "Region" })
const LibraryAnswer = lazy(() => import("./library"), { export: "LibraryAnswer" })
const ComposedAnswer = lazy(() => import("./library/v4/Answer"), { export: "ComposedAnswer" })

export interface AssistantMarkdownProps {
  children: string
  allowJsx?: boolean
  messageId?: string
  class?: string
  isStreaming?: boolean
  linkCards?: boolean
  /** The application owns external-link confirmation and navigation. */
  onOpenLink?: (url: string) => void
  onPreviewImage?: (src: string) => void
  /** Supply the bounded Bodhi image reader only when the host supports it. */
  readImage?: (path: string) => Promise<string>
  text?: MarkdownText
  theme?: MermaidTheme
  /** Decorate the sanitized Markdown tree before rendering it. */
  decorateProse?: (tree: Root) => void
}

type MarkdownActions = {
  group?: Group
  messageId?: string
  streaming?: boolean
  openLink?: (url: string) => void
  previewImage?: (src: string) => void
  readImage?: (path: string) => Promise<string>
  text: MarkdownText
  theme: MermaidTheme
  idPrefix: string
  linkHosts: WeakMap<Element, string>
  files?: WeakMap<Element, string>
  previewFile: ((path: string) => void) | null
}

const DATA_PARTS: Readonly<Record<string, string>> = {
  a: "link",
  code: "inline-code",
  mark: "highlight",
  strong: "strong",
  table: "table",
  tbody: "table-body",
  td: "table-cell",
  th: "table-header-cell",
  thead: "table-header",
  tr: "table-row",
}
const CONTENT_CLASSES: Readonly<Record<string, string>> = {
  blockquote: "border-muted-foreground/30",
  code: "rounded bg-muted px-1.5 py-0.5 font-mono text-sm",
  h1: "text-3xl font-semibold",
  h2: "text-2xl font-semibold",
  h3: "text-xl font-semibold",
  h4: "text-lg font-semibold",
  h5: "text-base font-semibold",
  h6: "text-sm font-semibold",
  li: "py-1 [&>p]:inline",
  mark: "rounded bg-teal-500/12 px-1 py-px font-medium text-teal-800 dark:text-teal-200",
  ol: "list-inside list-decimal [li_&]:ps-6",
  table: "divide-y divide-border",
  tbody: "divide-y divide-border",
  td: "px-4 py-2 text-sm",
  th: "px-4 py-2 text-start text-sm font-semibold",
  thead: "bg-muted/80",
  ul: "list-inside list-disc [li_&]:ps-6",
}
const CONTENT_TAGS = new Set([
  "blockquote", "br", "code", "del", "em", "h1", "h2", "h3", "h4", "h5", "h6", "hr",
  "li", "mark", "ol", "p", "section", "strong", "sup", "table", "tbody", "td", "th", "thead", "tr", "ul",
])
const MAX_ENTERING_PROSE_BLOCKS = 12
const PROSE_BLOCK = "p,h1,h2,h3,h4,h5,h6,ul,ol,blockquote"

function revealEnteringProse(host: HTMLElement, seen: WeakSet<globalThis.Element>) {
  const children = Array.from(host.children)
  const document = host.ownerDocument
  const animate = children.length > 1 && !document.hidden && document.body.dataset.vdiSafe !== "true"
    && !host.closest("[inert]") && !document.defaultView?.matchMedia("(prefers-reduced-motion: reduce)").matches
  for (const [index, block] of children.entries()) {
    if (seen.has(block)) continue
    seen.add(block)
    // Newly placed blocks reveal as a unit. Only appends to an existing block use inline motion.
    for (const chunk of block.querySelectorAll<HTMLElement>('[data-assistant-reveal="true"]')) {
      chunk.style.animationName = "none"
    }
    if (!animate || index < children.length - MAX_ENTERING_PROSE_BLOCKS) continue
    if (!block.matches(PROSE_BLOCK)) continue
    const firstChunk = block.querySelector("[data-assistant-reveal-chunk]")
    if (!firstChunk) continue
    const target = block.querySelector("a,button,code,img,pre,table") ? firstChunk : block
    target.animate([{ opacity: 0.55 }, { opacity: 1 }], { duration: 140, easing: "ease-out" })
  }
}

function MarkdownChildren(props: {
  nodes: readonly RootContent[]
  actions: MarkdownActions
}) {
  return (
    <For each={props.nodes} keyed={false}>{(node) => (
      <Show
        when={(node().type === "element" ? node() : null) as Element | null}
        fallback={node().type === "text" ? (node() as Extract<RootContent, { type: "text" }>).value : null}
      >
        {(element) => <MarkdownElement node={element} actions={props.actions} />}
      </Show>
    )}</For>
  )
}

/** Only standalone, named references qualify. Never fetch page metadata or icons. */
function collectLinkHosts(tree: Root, hosts: WeakMap<Element, string>) {
  const seen = new Set<string>()
  for (const block of tree.children) {
    if (block.type !== "element" || block.tagName !== "p" || block.children.length !== 1) continue
    const link = block.children[0]
    if (link.type !== "element" || link.tagName !== "a" || link.children.some(node => node.type !== "text")) continue
    const href = attribute(link, "href")
    const label = contentText(link).trim()
    if (!href || !/^https?:\/\//i.test(href) || !label || /^(?:https?:\/\/|www\.)/i.test(label)) continue
    try {
      const url = new URL(href)
      if (url.username || url.password || seen.has(url.href)) continue
      seen.add(url.href)
      hosts.set(link, url.host)
      if (seen.size === 2) break
    } catch { /* Leave malformed references inline. */ }
  }
}

function MarkdownLink(props: { node: () => Element; actions: MarkdownActions }) {
  const path = () => props.actions.files?.get(props.node())
  const href = () => attribute(props.node(), "href")
  const host = () => props.actions.linkHosts.get(props.node())
  const fragment = () => {
    const value = href()
    if (!value?.startsWith("#")) return undefined
    const properties = props.node().properties
    return "dataFootnoteRef" in properties || "dataFootnoteBackref" in properties
      ? `#${props.actions.idPrefix}user-content-${value.slice(1)}`
      : value
  }
  const openLink = () => {
    const file = path()
    if (file) return props.actions.previewFile?.(file)
    const value = href()
    if (value && !fragment()) props.actions.openLink?.(value)
  }
  return (
    <Show when={path() || href()} fallback={<MarkdownChildren nodes={props.node().children} actions={props.actions} />}>
      <a
        href={fragment()}
        role="link"
        tabindex={path() || (!fragment() && props.actions.openLink) ? 0 : undefined}
        title={path() ?? host() ?? attribute(props.node(), "title")}
        aria-description={path() ?? host()}
        id={scopedAttribute(props, "id")}
        aria-describedby={scopedAttribute(props, "ariaDescribedBy")}
        aria-label={attribute(props.node(), "ariaLabel")}
        data-streamdown="link"
        data-result={host() ? "link" : undefined}
        class={host() ? "result-tile" : "cursor-pointer underline underline-offset-2"}
        onClick={(event) => { if (!fragment()) { event.preventDefault(); openLink() } }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !fragment()) { event.preventDefault(); openLink() }
        }}
      >
        <Show when={path()}><FileText aria-hidden="true" class="mr-1 inline size-3.5 align-text-bottom" /></Show>
        <Show when={host()} fallback={<MarkdownChildren nodes={props.node().children} actions={props.actions} />}>
          {(domain) => <>
            <span class="result-icon"><Globe aria-hidden="true" /></span>
            <span class="result-copy">
              <span class="truncate">{contentText(props.node())}</span>
              <span class="result-detail" dir="ltr" aria-hidden="true"><span class="truncate"><bdi dir="ltr">{domain()}</bdi></span></span>
            </span>
            <ArrowUpRight aria-hidden="true" />
          </>}
        </Show>
      </a>
    </Show>
  )
}

function scopedAttribute(props: { node: () => Element; actions: MarkdownActions }, key: string) {
  const value = attribute(props.node(), key)
  return value?.split(" ").map((part) => `${props.actions.idPrefix}${part}`).join(" ")
}

function RevealChunk(props: { node: () => Element }) {
  let host!: HTMLSpanElement
  let text: Text | undefined
  const value = () => contentText(props.node())
  const revealOnMount = untrack(() => props.node().properties["data-assistant-reveal"] === "true")
  const finishReveal = (event: AnimationEvent) => {
    if (event.animationName === "assistant-prose-reveal") host.style.animationName = "none"
  }
  createEffect(value, (next) => {
    if (!text) {
      text = host.ownerDocument.createTextNode(next)
      host.prepend(text)
    } else if (next.startsWith(text.data)) {
      if (next.length > text.data.length) text.appendData(next.slice(text.data.length))
    } else text.data = next
  })

  return (
    <span
      ref={(element) => { host = element }}
      data-assistant-reveal-chunk="true"
      data-assistant-reveal={revealOnMount ? "true" : undefined}
      onAnimationEnd={finishReveal}
      onAnimationCancel={finishReveal}
    >
      <Show when={props.node().properties["data-assistant-reveal-tail"] === "true"}>
        <span aria-hidden="true" data-assistant-streaming-caret="" />
      </Show>
    </span>
  )
}

function MarkdownElement(props: { node: () => Element; actions: MarkdownActions }) {
  const tag = () => props.node().tagName
  const renderer = createMemo(() => {
    switch (tag()) {
      case "a": return MarkdownLink
      case "img": return ImageElement
      case "input": return CheckboxElement
      case "pre": return CodeElement
      case "span": return RevealElement
      case "table": return TableElement
      default: return ContentElement
    }
  })
  return <Dynamic component={renderer()} node={props.node} actions={props.actions} />
}

type ElementProps = { node: () => Element; actions: MarkdownActions }
function ImageElement(props: ElementProps) {
  return (
    <Show when={attribute(props.node(), "src")}>{(src) => (
      <InlineImage
        src={src()}
        alt={attribute(props.node(), "alt") ?? ""}
        readImage={props.actions.readImage}
        onPreviewImage={props.actions.previewImage}
        text={props.actions.text}
      />
    )}</Show>
  )
}
const CheckboxElement = (props: ElementProps) =>
  <input type="checkbox" checked={props.node().properties.checked === true} disabled />
const RevealElement = (props: ElementProps) => (
  <Show when={props.node().properties["data-assistant-reveal-chunk"] === "true"}
    fallback={<MarkdownChildren nodes={props.node().children} actions={props.actions} />}>
    <RevealChunk node={props.node} />
  </Show>
)

type Composition = {
  answer: Extract<AnswerLayout, { version: 4 }>
  source: string
  complete: boolean
  sessionId?: string | null
  messageId?: string
  line?: number
  identity: object
}

function ComposedFence(props: { layout: Composition; actions: MarkdownActions }) {
  const handoff = useContext(ComparisonHandoff)
  const { line, messageId } = untrack(() => props.layout)
  const [values, save] = createSignal<ComposedValues>()
  // The saved history entry can replace the live row. Transfer numeric choices
  // only once the entire fence is known, even when selected during streaming.
  const transfer = createMemo(() => {
    if (handoff && line && messageId && props.layout.complete) {
      return untrack(() => handoff.composed(messageId, !!props.actions.streaming, line, props.layout.source))
    }
  })
  createEffect(() => ({ target: transfer(), view: values() }), ({ target, view }) => {
    if (view) target?.save?.(view)
  })
  return <Loading fallback={<div role="status">{props.actions.text("library_loading")}</div>}>
    <ComposedAnswer blocks={props.layout.answer.blocks} source={props.layout.source}
      complete={props.layout.complete} text={props.actions.text} onPreviewImage={props.actions.previewImage}
      transfer={{ initial: transfer()?.initial, save }} />
  </Loading>
}

function CodeElement(props: ElementProps) {
  const handoff = useContext(ComparisonHandoff)
  const source = () => props.node().children.find(
    (child): child is Element => child.type === "element" && child.tagName === "code",
  )
  const language = () => source()?.properties.className
  const tag = () => {
    const classes = language()
    const classNames = Array.isArray(classes) ? classes : String(classes ?? "").split(/\s+/)
    const matched = classNames.find((name) => String(name).startsWith("language-"))
    return String(matched ?? "").slice("language-".length)
  }
  const sourceText = () => contentText(source() ?? props.node())
  const code = () => sourceText().replace(/\n$/, "")
  const incomplete = () => props.node().properties["data-incomplete"] === true
  const closed = createMemo(() => props.node().properties["data-closed-fence"] === true)
  const region = createMemo(() => {
    if (tag() !== "lotus-jsx") return -1
    return props.actions.group?.lines.indexOf(props.node().position?.start.line ?? -1) ?? -1
  })
  const candidate = createMemo(() => {
    if (tag() !== "lotus-ui") return null
    if (closed()) return code()
    return incomplete() ? streamingLayout(code()) : null
  })
  const layout = createMemo(() => candidate() ? parseAnswerLayout(candidate()!) : null)
  const legacy = createMemo(() => {
    const answer = layout()
    return answer?.version !== 4 && closed() ? answer : null
  })
  const composed = createMemo<Composition | null>((previous) => {
    const answer = layout()
    if (answer?.version !== 4) return null
    const source = candidate()!
    const sessionId = handoff?.sessionId()
    const line = props.node().position?.start.line
    const messageId = props.actions.messageId
    const complete = closed()
    const same = previous && previous.sessionId === sessionId && previous.messageId === messageId && previous.line === line
    if (same && previous.complete === complete && previous.source === source) return previous
    // Only the synthetic ]} may change. Rewrites start a new state scope.
    const append = same && !previous.complete && source.startsWith(previous.source.slice(0, -2)) &&
      (!complete || !!streamingLayout(source))
    return { answer, source, line, sessionId, messageId, complete, identity: append ? previous.identity : {} }
  })
  return (
    <Show when={tag().toLowerCase() === "mermaid"}
      fallback={
        <Switch fallback={<CodeBlock code={code()} language={tag()} incomplete={incomplete()} />}>
          <Match when={region() >= 0 && props.actions.group?.identity} keyed>
            {_identity => <Loading fallback={<div role="status">{props.actions.text("library_loading")}</div>}>
              <JsxRegion group={props.actions.group!} index={region()} text={props.actions.text} />
            </Loading>}
          </Match>
          <Match when={candidate() === "" && incomplete()}>
            <div role="status">{props.actions.text("library_loading")}</div>
          </Match>
          <Match when={composed()?.identity} keyed>
            {_identity => <ComposedFence layout={composed()!} actions={props.actions} />}
          </Match>
          <Match when={legacy()} keyed>
            {answer => answer.version === 3
              ? <Loading fallback={<div role="status">{props.actions.text("library_loading")}</div>}>
                  <LibraryAnswer blocks={answer.blocks} source={code()} text={props.actions.text} onPreviewImage={props.actions.previewImage} />
                </Loading>
              : answer.version === 2
              ? <TaskAnswer blocks={answer.blocks} source={code()} text={props.actions.text} />
              : <ComparisonBlock data={answer.data} source={code()} text={props.actions.text}
                  line={props.node().position?.start.line} messageId={props.actions.messageId} streaming={props.actions.streaming} />}
          </Match>
        </Switch>
      }>
      <Show when={!incomplete()} fallback={
        <div aria-label={props.actions.text("mermaid_diagram_is_still_streaming_317ebd6c")}
          class="my-4 min-w-0 rounded-xl bg-sidebar p-2" data-mermaid-state="incomplete" role="status">
          <div class="px-1 pb-2 font-mono text-xs text-muted-foreground">{tag()}</div>
          <pre class="overflow-x-auto whitespace-pre-wrap p-3 font-mono text-xs [overflow-wrap:anywhere]">
            {code()}
          </pre>
        </div>
      }>
        <For each={[sourceText()]}>{(source) => (
          <MermaidBlock original={source} text={props.actions.text} theme={props.actions.theme} />
        )}</For>
      </Show>
    </Show>
  )
}
const TableElement = (props: ElementProps) => (
  <div class="min-w-0" data-streamdown="table-wrapper">
    <ContentElement {...props} />
  </div>
)

function ContentElement(props: ElementProps) {
  const tag = () => props.node().tagName as keyof JSX.IntrinsicElements
  const originalStart = () => Number(props.node().properties.start ?? 1)
  const align = () => {
    const value = attribute(props.node(), "align")
    return value === "left" || value === "center" || value === "right" ? value : undefined
  }
  return (
    <Show when={CONTENT_TAGS.has(tag())}
      fallback={<MarkdownChildren nodes={props.node().children} actions={props.actions} />}>
      <Dynamic
        component={tag()}
        class={cn(CONTENT_CLASSES[tag()], attribute(props.node(), "className"))}
        id={scopedAttribute(props, "id")}
        start={tag() === "ol" && Number.isSafeInteger(originalStart()) ? originalStart() : undefined}
        style={align() ? { "text-align": align() } : undefined}
        data-streamdown={DATA_PARTS[tag()]}
      >
        <MarkdownChildren nodes={props.node().children} actions={props.actions} />
      </Dynamic>
    </Show>
  )
}

export function MarkdownProse(props: AssistantMarkdownProps) {
  const handoff = useContext(ComparisonHandoff)
  // A saved row that omits all interactive fences also ends this handoff.
  createEffect(() => !props.isStreaming && props.messageId, id => {
    if (id) handoff?.claim(id)
  })
  const idPrefix = `markdown-${createUniqueId()}-`
  const reveal = createRevealPlugin(idPrefix)
  const seen = new WeakSet<globalThis.Element>()
  let revealHost!: HTMLDivElement
  const previewFile = useContext(FilePreviewContext)
  const files = previewFile ? new WeakMap<Element, string>() : undefined
  const linkHosts = new WeakMap<Element, string>()
  const stream = createStreamingProse()
  const nodes = createMemo(() => {
    const streaming = !!props.isStreaming
    return stream(prepareMarkdown(props.children, streaming), streaming && !props.decorateProse, source => {
      const tree = parsePreparedMarkdown(source, streaming, files)
      props.decorateProse?.(tree)
      if (streaming) reveal.plugin()(tree)
      else if (props.linkCards && props.onOpenLink) collectLinkHosts(tree, linkHosts)
      return tree.children
    })
  })
  createEffect(nodes, () => {
    reveal.commit()
    if (untrack(() => props.isStreaming)) revealEnteringProse(revealHost, seen)
  })

  const group = createMemo<Group | undefined>(previous => {
    if (props.allowJsx && props.messageId && props.children.includes("lotus-jsx")) {
      return collect(nodes(), props.children, props.messageId, handoff?.sessionId(), !!props.isStreaming, previous)
    }
  })
  const actions: MarkdownActions = {
    get group() { return group() },
    get messageId() { return props.messageId },
    get streaming() { return props.isStreaming },
    get openLink() { return props.onOpenLink },
    get previewImage() { return props.onPreviewImage },
    get readImage() { return props.readImage },
    get theme() { return props.theme ?? "light" },
    text: (key, values) => (props.text ?? englishMarkdownText)(key, values),
    idPrefix,
    linkHosts, files, previewFile,
  }

  return (
    <div dir="auto" class={cn(
      "assistant-streamdown prose max-w-none min-w-0 space-y-0 font-normal text-foreground",
      "[overflow-wrap:anywhere] prose-p:my-2 prose-headings:mt-4 prose-headings:mb-2",
      "prose-a:text-primary prose-li:my-0.5",
      props.isStreaming && "assistant-streamdown-streaming",
      props.class,
    )} style={markdownTheme}>
      <div ref={(element) => { revealHost = element }} data-assistant-reveal-block="true" style={{ display: "contents" }}>
        <MarkdownChildren nodes={nodes()} actions={actions} />
      </div>
    </div>
  )
}

export function AssistantMarkdown(props: AssistantMarkdownProps) {
  return <ProviderMarkdown {...props} prose={MarkdownProse} text={props.text ?? englishMarkdownText} />
}
