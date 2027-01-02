import { dubhiveUrl } from "../../runtime/browserRuntime"
import { ArrowUpRight, Kanban } from "@lucide/solid"
import { openExternalLink } from "@shared/utils/openExternalLink"
import { isTauriEnvironment } from "@/utils/environment"
import { createUiText } from "./uiText"

export function DubhiveLink(props: { onClose: () => void }) {
  const text = createUiText()
  const href = dubhiveUrl()
  return <a href={href} target="_blank" rel="noopener noreferrer" data-testid="dubhive-board"
    class="flex min-h-9 w-full items-center gap-2 rounded-lg px-2 text-sm font-medium hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-ring"
    onClick={event => {
      if (isTauriEnvironment()) {
        event.preventDefault()
        void openExternalLink(href)
      }
      props.onClose()
    }}>
    <Kanban aria-hidden="true" class="size-4" />{text("owner_ticket_title")}
    <ArrowUpRight aria-hidden="true" class="ml-auto size-3.5 text-muted-foreground" />
  </a>
}
