import { afterEach, describe, expect, it, vi } from "vitest";

const origin = "https://bamboo.example:9443";
const baseUrl = origin + "/api/v1";
const stream = "wss://bamboo.example:9443/v2/stream";
const token = "bd1_" + "a".repeat(32);
const device_id = "bamboo_112233445566";
const result = { device_id, device_token: token, expires_hint: "rotate-on-demand" };

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function page(secure = true) {
  const top = { location: new URL(origin), isSecureContext: secure };
  vi.stubGlobal("window", Object.assign(top, { top }));
  const device = await import("./pairedDevice");
  const { ApiClient } = await import("./client");
  const { createBrowserHttpTransport } = await import("./transport");
  const client = new ApiClient({ baseUrl, requestCredentials: "include", transport: createBrowserHttpTransport() });
  return { device, client };
}

describe("page-local device pairing", () => {
  it("binds REST, raw requests and each WSS hello to the same secure origin", async () => {
    const { device, client } = await page();
    const requests: RequestInit[] = [];
    const fetcher = vi.fn(async (url: string, init: RequestInit) => {
      requests.push(init);
      return Response.json(url === origin + "/v2/pair" ? result : {});
    });
    vi.stubGlobal("fetch", fetcher);
    const signal = new AbortController().signal;
    expect(device.deviceHello(stream)).toEqual({ type: "hello" });
    expect(await client.pairDevice("123456", signal)).toBe(true);
    expect(requests[0]).toMatchObject({ method: "POST", redirect: "error", credentials: "omit", cache: "no-store" });
    expect(await client.pairDevice("123456", signal)).toBe(false);
    await client.get("sessions");
    await client.fetchRaw("bootstrap");
    for (const init of requests.slice(1)) {
      expect(init).toMatchObject({ credentials: "omit", redirect: "error", cache: "no-store" });
      expect(new Headers(init.headers).get("Authorization")).toBe("Bearer " + token);
      expect(new Headers(init.headers).get("X-Device-Id")).toBe(device_id);
      expect(device.deviceHello(stream)).toEqual({ type: "hello", device_id, token });
    }
    expect(requests).toHaveLength(3);
    for (const url of ["https://other.example/api/v1", baseUrl + "/../../outside"]) {
      expect(() => device.deviceRequest(url, { credentials: "include" })).toThrow();
    }
    for (const url of [stream.replace("wss", "ws"), stream + "?next", stream.replace("9443", "443")]) {
      expect(device.deviceHello(url)).toBeNull();
    }
    await client.guestDiscussionOnce("one", "/view", signal, "guest");
    expect(new Headers(requests[3].headers).get("Authorization")).toBe("Bearer guest");
    expect(new Headers(requests[3].headers).has("X-Device-Id")).toBe(false);
    const lost = vi.fn();
    device.onPairingEnded(lost);
    device.endPairing();
    device.endPairing();
    expect(lost).toHaveBeenCalledOnce();
    expect(device.deviceHello(stream)).toBeNull();
    expect(() => device.deviceRequest(baseUrl + "/sessions", { credentials: "include" })).toThrow();
    expect(device.receiveDevice(origin, result)).toBe(false);
  });

  it("refuses insecure pages, mismatched origins and malformed responses", async () => {
    const { client, device } = await page(false);
    expect(client.canPair()).toBe(false);
    expect(device.receiveDevice(origin, result)).toBe(false);
    expect(device.pairingOrigin("https://other.example/api/v1")).toBeUndefined();
  });

  it("limits issuance to a single owner request and validates its lifetime", async () => {
    const { client } = await page();
    const signal = new AbortController().signal;
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ code: "012345", ttl: 120 }))
      .mockResolvedValueOnce(Response.json({ code: "012345", ttl: 121 }))
      .mockResolvedValueOnce(Response.json({ code: "abc", ttl: 30 }));
    vi.stubGlobal("fetch", fetcher);
    expect(await client.pairingCode(signal)).toEqual({ code: "012345", ttl: 120 });
    expect(fetcher).toHaveBeenCalledWith(origin + "/v2/pair/code", expect.objectContaining({
      method: "POST", credentials: "include", cache: "no-store", redirect: "error",
    }));
    expect(await client.pairingCode(signal)).toBeNull();
    expect(await client.pairingCode(signal)).toBeNull();
  });

  it("checks 401 responses only for the device, and stops checking after teardown", async () => {
    vi.useFakeTimers();
    const { device } = await page();
    const events = new EventTarget();
    Object.assign(window, {
      addEventListener: events.addEventListener.bind(events),
      removeEventListener: events.removeEventListener.bind(events),
    });
    expect(device.receiveDevice(origin, result)).toBe(true);
    const check = vi.fn();
    const stop = device.watchDevice(check);
    device.deviceResponse(new Response(null, { status: 401 }), false);
    device.deviceResponse(new Response(null, { status: 403 }), true);
    expect(check).not.toHaveBeenCalled();
    device.deviceResponse(new Response(null, { status: 401 }), true);
    events.dispatchEvent(new Event("focus"));
    vi.advanceTimersByTime(30_000);
    expect(check).toHaveBeenCalledTimes(3);
    events.dispatchEvent(new Event("pagehide"));
    expect(device.paired()).toBe(false);
    stop();
    events.dispatchEvent(new Event("focus"));
    vi.advanceTimersByTime(30_000);
    expect(check).toHaveBeenCalledTimes(3);
  });

  it("never retries a consumed code or accepts a late response", async () => {
    const { client, device } = await page();
    const controller = new AbortController();
    const fetcher = vi.fn().mockResolvedValueOnce(new Response("expired", { status: 503 }))
      .mockResolvedValueOnce(Response.json({ ...result, device_token: "invalid" }))
      .mockImplementation(async () => {
        controller.abort();
        return Response.json(result);
      });
    vi.stubGlobal("fetch", fetcher);
    expect(await client.pairDevice("123456", controller.signal)).toBe(false);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(await client.pairDevice("123456", controller.signal)).toBe(false);
    await client.pairDevice("123456", controller.signal).catch(() => false);
    expect(device.paired()).toBe(false);
  });
});
