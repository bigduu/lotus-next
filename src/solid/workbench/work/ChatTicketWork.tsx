import { Show, omit } from "solid-js"
import type { ComponentProps } from "@solidjs/web"
import { createTicketWork } from "./createTicketWork"
import { conversationTicket } from "./conversationTicket"
import { LazyTicketWorkPanel } from "./LazyTicketWorkPanel"
import { TicketWorkAvailability } from "./TicketWorkAvailability"

type PanelProps = Omit<ComponentProps<typeof LazyTicketWorkPanel>, "controller" | "loadPanel">
  & Pick<ComponentProps<typeof TicketWorkAvailability>, "onConfigureModel" | "onManageProjects">

// The input route needs the controller before the user opens the Work panel.
// Its full timeline and submission UI still load only when the panel is shown.
export function createChatTicketWork(options: Parameters<typeof createTicketWork>[0]) {
  const controller = createTicketWork(options)
  function Panel(props: PanelProps) {
    return <Show when={controller.state} fallback={
      <TicketWorkAvailability availability={controller.availability} refreshing={controller.refreshing}
        canRefresh={controller.canRefresh} onRefresh={() => { void controller.refresh() }}
        canInitialize={controller.canInitialize} initializing={controller.initializing}
        initializationError={controller.initializationError} onInitialize={() => { void controller.initialize() }}
        onConfigureModel={props.onConfigureModel} onManageProjects={props.onManageProjects} />
    }>
      <LazyTicketWorkPanel {...omit(props, "onConfigureModel", "onManageProjects")} controller={controller} />
    </Show>
  }
  return { controller, Panel, featured: () => conversationTicket(controller) }
}
