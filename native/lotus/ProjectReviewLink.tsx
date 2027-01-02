import { cleanup, Clipboard, openUrl, signal, Text, View } from "nsh"
import { focusRing, LinkDialog } from "../lotus-kit"
import { accessDenied } from "./ProjectPatrol"
import { text as tr } from "./preferences"

type Props = {
  id: string
  url: string
  label?: string
  allowed(): boolean
  revoke(): void
  captureBoard(): () => boolean
  verify(current: () => boolean, sameBoard: () => boolean): Promise<void>
}

// Both kinds of links require explicit confirmation. Only the Host proof
// selector supplies status; a URL found in a report remains Worker text.
export function ProjectReviewLink(p: Props) {
  const link = signal<string | undefined>(undefined), error = signal(""), busy = signal(false)
  let alive = true, revision = 0
  cleanup(() => { alive = false })
  const close = () => { revision++; link.set(undefined) }
  const show = () => {
    if (!busy() && p.allowed()) {
      error.set("")
      link.set(p.url)
    }
  }
  async function perform(copy: boolean) {
    // Escape cancels the action. A response already on the way still belongs
    // to its original board until that board is refreshed or replaced.
    const url = link(), visit = revision, sameBoard = p.captureBoard()
    const current = () => alive && visit === revision && sameBoard() && p.allowed() && link() === url && p.url === url
    if (!url || busy() || !current()) return
    busy.set(true)
    try {
      await p.verify(current, sameBoard)
      if (!current()) return
      const ok = copy ? (await Clipboard.writeText(url)) !== "failed" : (await openUrl(url)).opened
      if (!current()) return
      if (ok) close()
      else error.set(tr(copy ? "could_not_copy_link_please_try_again_c54af852" :
        "could_not_open_the_link_in_your_default_browser_please__14278433"))
    } catch (reason) {
      if (accessDenied(reason) && sameBoard()) p.revoke()
      else if (current()) error.set(tr("delivery_unavailable"))
    } finally {
      if (alive) busy.set(false)
    }
  }
  return (
    <>
      <View role="button" accessible focusable testID={p.id} accessibilityLabel={p.label ?? p.url}
        focusStyle={focusRing()} class="min-h-8 justify-center rounded-md hover:bg-accent" onPress={show}>
        <Text class="text-sm font-medium text-primary underline">{p.label ?? p.url}</Text>
      </View>
      <If when={!!link() && link() === p.url && p.allowed()}>
        <LinkDialog title={tr("open_external_link_fd407c70")} address={link() ?? ""} busy={busy()} error={error()}
          description={tr("you_are_about_to_visit_an_external_website_d5fdb530")}
          openLabel={tr("open_link_a2639495")} copyLabel={tr("copy_link_8e86f9b1")}
          externalLabel={tr("open_in_default_browser_a489338a")}
          onDismiss={close} onCopy={() => void perform(true)} onExternal={() => void perform(false)} />
      </If>
    </>
  )
}
