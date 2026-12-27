import contract from "../bootstrap/bootstrapRequirements.json";

// A single page owns one pairing. Neither the public runtime config nor a
// persistence store may contain this credential. After rejection a reload
// starts a fresh page, so outstanding retries cannot inherit a new identity.
interface Device {
  origin: string;
  id: string;
  token: string;
}

let device: Device | undefined;
let disconnected = false;
const listeners = new Set<() => void>();

export function pairingOrigin(base: string): string | undefined {
  if (typeof window === "undefined" || window.top !== window || window.opener ||
      !window.isSecureContext || window.location.protocol !== "https:") return;
  const origin = window.location.origin;
  if (base === origin + contract.api.canonical_base_path) return origin;
}

export function receiveDevice(origin: string, value: unknown): boolean {
  if (device || disconnected || !origin || pairingOrigin(origin + contract.api.canonical_base_path) !== origin ||
      !value || typeof value !== "object") return false;
  const { device_id: id, device_token: token } = value as Record<string, unknown>;
  if (typeof id !== "string" || !/^bamboo_[a-f0-9]{12}$/.test(id) ||
      typeof token !== "string" || !/^bd1_[a-f0-9]{32}$/.test(token)) return false;
  device = { origin, id, token };
  return true;
}

export const paired = () => device !== undefined;
export const pairingEnded = () => disconnected;

export function onPairingEnded(listener: () => void) {
  listeners.add(listener);
  if (disconnected) listener();
  return () => { listeners.delete(listener); };
}

// A 401 may also come from a provider. Confirm it with the Host before
// disconnecting, without replaying the failed request.
let recheck: (() => void) | undefined;
export function watchDevice(check: () => void) {
  recheck = check;
  const timer = setInterval(check, 30_000);
  window.addEventListener("focus", check);
  window.addEventListener("pagehide", endPairing);
  return () => {
    if (recheck === check) recheck = undefined;
    clearInterval(timer);
    window.removeEventListener("focus", check);
    window.removeEventListener("pagehide", endPairing);
  };
}

export function recheckDevice() {
  recheck?.();
}

export function deviceResponse(response: Response, authenticated: boolean) {
  if (authenticated && response.status === 401) recheck?.();
  return response;
}

export function endPairing() {
  if (!device) return;
  device = undefined;
  disconnected = true;
  for (const listener of listeners) listener();
}

// Only called for the Host client. Guest traffic and code redemption use
// credentials: omit and must never acquire a device identity.
export function deviceRequest(input: RequestInfo | URL, init?: RequestInit): RequestInit | undefined {
  if (init?.credentials !== "include") return init;
  if (disconnected) throw new Error("Device disconnected");
  if (!device) return init;
  const url = typeof input === "string" && new URL(input);
  if (!url || url.origin !== device.origin || url.username || url.password ||
      !url.pathname.startsWith(contract.api.canonical_base_path + "/")) throw new Error("Unexpected device destination");
  const headers = new Headers(init.headers);
  headers.set("Authorization", "Bearer " + device.token);
  headers.set("X-Device-Id", device.id);
  return { ...init, headers, credentials: "omit", redirect: "error", cache: "no-store" };
}

export function deviceHello(url: string) {
  if (disconnected) return null;
  if (!device) return { type: "hello" };
  const stream = new URL(url);
  if (stream.protocol !== "wss:" || stream.host !== new URL(device.origin).host ||
      stream.pathname !== contract.realtime.path || stream.username || stream.password ||
      stream.search || stream.hash) return null;
  return { type: "hello", device_id: device.id, token: device.token };
}
