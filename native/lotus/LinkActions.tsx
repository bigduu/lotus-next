import { browserEnabled } from "./Transport"
import { Clipboard, computed, openUrl, signal } from "nsh"
import { answerScope, richAnswers } from "./RichAnswers"
import { LinkDialog, Markdown, type MarkdownSelection } from "../lotus-kit"
import { text as tr } from "./preferences"
import type { Conversation } from "./conversation"

export function linkAddress(value: string) {
  if (
    !/^(?:https?:\/\/|mailto:)/i.test(value) ||
    Array.from(value).some((ch) => ch === "\\" || ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)
  )
    return null
  try {
    const url = new URL(value)
    if (url.username || url.password) return null
    if (url.protocol === "mailto:") {
      if (!url.pathname || url.host || /%0[da]/i.test(value)) return null
      return { address: url.href, web: false }
    }
    if (!url.hostname || !["http:", "https:"].includes(url.protocol)) return null
    return { address: url.href, web: true }
  } catch {
    return null
  }
}

export type LinkHost = Partial<Pick<Conversation, "inspect" | "browserRequest" | "notice">> & {
  base?: () => string
  selected?: () => string
  connecting?: () => boolean
  localText?: () => boolean
}
export function LinkedMarkdown(props: {
  id: string
  content: string
  streaming?: boolean
  allowImages?: boolean
  chat?: LinkHost
  answers?: Conversation
  onSelectionChange?: (event: MarkdownSelection) => void
}) {
  const c = props.chat
  // A terminal snapshot replaces the row object, even for an unchanged reply.
  // Subscribe to its values so an identical refresh keeps the local controls.
  const answer = computed(() => {
    const chat = props.answers
    return chat && !props.streaming && props.content.includes("lotus-") && chat.sessionAccess?.() !== false
      ? chat : undefined
  })
  const id = computed(() => props.id)
  const scope = computed(() => {
    const chat = answer()
    return chat && answerScope(chat)
  })
  const document = computed(() => {
    const chat = answer(), key = scope()
    return chat && key ? richAnswers(chat, id(), props.content, !!props.allowImages, key) : undefined
  })
  // The interrupted session can identify local edits, never display them.
  // Still observe body and authority changes while displaying only source.
  const enhanced = computed(() => {
    const value = document()
    return value && answer()?.info() ? value : undefined
  })
  const link = signal<ReturnType<typeof linkAddress>>(null),
    error = signal(""),
    busy = signal(false)
  const internal = () =>
    link()?.web &&
    c?.base?.() &&
    browserEnabled(c.base()) &&
    c.selected?.() &&
    c.localText?.() === false &&
    c.connecting?.() === false &&
    !!c.browserRequest &&
    !!c.inspect
  const close = () => link.set(null)
  function inside() {
    const value = link()
    if (!c?.browserRequest || !c.base || !c.selected || !c.inspect || !value || !internal()) return
    close()
    c.browserRequest.set({ base: c.base(), session: c.selected(), url: value.address, id: crypto.randomUUID() })
    c.inspect("browser")
  }
  async function perform(copy: boolean) {
    const value = link()
    if (!value || busy()) return
    busy.set(true)
    try {
      const ok = copy ? (await Clipboard.writeText(value.address)) !== "failed" : (await openUrl(value.address)).opened
      if (!ok) throw Error()
      if (link() === value) close()
    } catch {
      if (link() === value)
        error.set(
          copy
            ? tr("could_not_copy_link_please_try_again_c54af852")
            : tr("could_not_open_the_link_in_your_default_browser_please__14278433"),
        )
    } finally {
      busy.set(false)
    }
  }
  return (
    <>
      <Markdown
        id={props.id}
        allowImages={props.allowImages === true}
        content={props.content}
        enhanced={enhanced()}
        streaming={props.streaming}
        onSelectionChange={props.onSelectionChange}
        onLink={(url) => {
          const parsed = linkAddress(url)
          error.set("")
          if (parsed) link.set(parsed)
          else c?.notice?.set("无法打开此链接，请检查网址和凭据")
        }}
      />
      <If when={!!link()}>
        <LinkDialog
          title={tr("open_external_link_fd407c70")}
          description={tr("you_are_about_to_visit_an_external_website_d5fdb530")}
          openLabel={tr("open_link_a2639495")}
          address={link()?.address ?? ""}
          error={error()}
          busy={busy()}
          copyLabel={tr("copy_link_8e86f9b1")}
          externalLabel={tr("open_in_default_browser_a489338a")}
          internalLabel={tr("open_in_app_af4b79db")}
          onDismiss={close}
          onCopy={() => void perform(true)}
          onExternal={() => void perform(false)}
          onInternal={internal() ? inside : undefined}
        />
      </If>
    </>
  )
}
