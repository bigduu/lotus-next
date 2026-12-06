import { expect, it, vi } from "vitest";
import { appStore } from "./state";

it("publishes availability transitions once during account feed delivery", () => {
  const initial = appStore.getState().agentAvailability;
  appStore.getState().setAgentAvailability(null);
  const observe = vi.fn();
  const unsubscribe = appStore.subscribe((state) => observe(state.agentAvailability));
  try {
    appStore.getState().setAgentAvailability(true);
    appStore.getState().setAgentAvailability(true);
    appStore.getState().setAgentAvailability(false);
    appStore.getState().setAgentAvailability(false);
    appStore.getState().setAgentAvailability(true);
    expect(observe.mock.calls).toEqual([[true], [false], [true]]);
  } finally {
    unsubscribe();
    appStore.getState().setAgentAvailability(initial);
  }
});
