/**
 * Unified HTTP API Client
 *
 * Owns canonical URL composition, request defaults, and response parsing while
 * delegating cancellation, deadlines, typed transport failures, and retries to
 * one injected HTTP transport.
 */

import { paired, pairingEnded, pairingOrigin, receiveDevice } from "./pairedDevice";
import { ApiError } from "./errors";
import type { HttpTransport } from "./transport";

export { ApiError, isApiError } from "./errors";

// === DEV-ONLY API REQUEST INSTRUMENTATION ===
// Enable with: localStorage.setItem('lotus_debug_api_requests', '1')

const AGENT_ENDPOINT_PATTERNS = [
  /\/api\/v1\/respond\/[^/]+\/pending/,
  /\/api\/v1\/sessions\/?$/,
  /\/api\/v1\/events\/[^/]+/,
];

let debugInstrumentationEnabled = false;

function shouldLogApiRequest(): boolean {
  return (
    debugInstrumentationEnabled &&
    typeof localStorage !== "undefined" &&
    localStorage.getItem("lotus_debug_api_requests") === "1"
  );
}

function isAgentEndpoint(url: string): boolean {
  try {
    const pathname = new URL(
      url,
      typeof window !== "undefined" ? window.location.origin : "http://localhost",
    ).pathname;
    return AGENT_ENDPOINT_PATTERNS.some((pattern) => pattern.test(pathname));
  } catch {
    return false;
  }
}

let requestCounters: Record<string, number> = {};

function logApiRequest(method: string, url: string): void {
  if (!shouldLogApiRequest() || !isAgentEndpoint(url)) return;

  const pathname = new URL(
    url,
    typeof window !== "undefined" ? window.location.origin : "http://localhost",
  ).pathname;
  const key = `${method} ${pathname}`;
  requestCounters[key] = (requestCounters[key] || 0) + 1;

  console.debug(`[ApiClient] ${method} ${key} (total: ${requestCounters[key]})`);
}

/** Called only by the API composition module after runtime installation. */
export const configureApiDebugInstrumentation = (enabled: boolean): void => {
  debugInstrumentationEnabled = enabled;
  if (!enabled || typeof window === "undefined") return;

  (window as unknown as Record<string, unknown>).__lotusApiCounters = () => {
    console.table(requestCounters);
    return { ...requestCounters };
  };
  (window as unknown as Record<string, unknown>).__lotusResetApiCounters = () => {
    requestCounters = {};
  };
};

export interface ApiClientConfig {
  baseUrl: string;
  defaultHeaders?: Record<string, string>;
  requestCredentials: RequestCredentials;
  transport: HttpTransport;
}

interface JsonBody {
  readonly value: unknown;
}

export class ApiClient {
  private readonly baseUrl: string;
  private readonly defaultHeaders: Record<string, string>;
  private readonly requestCredentials: RequestCredentials;
  private readonly transport: HttpTransport;

  constructor(config: ApiClientConfig) {
    this.baseUrl = config.baseUrl.trim().replace(/\/+$/, "");
    this.defaultHeaders = config.defaultHeaders ?? {
      "Content-Type": "application/json",
    };
    this.requestCredentials = config.requestCredentials;
    this.transport = config.transport;
  }

  /** Resolve a relative route through this client's canonical API base. */
  resolveUrl(path: string): string {
    const cleanPath = path.replace(/^\/+/, "");
    return `${this.baseUrl}/${cleanPath}`;
  }

  private mergeHeaders(headers?: HeadersInit): Headers {
    const merged = new Headers(this.defaultHeaders);
    if (headers) {
      new Headers(headers).forEach((value, name) => merged.set(name, value));
    }
    return merged;
  }

  private createRequestInit(
    method: string,
    options: RequestInit | undefined,
    jsonBody?: JsonBody,
  ): RequestInit {
    return {
      ...options,
      method,
      headers: this.mergeHeaders(options?.headers),
      credentials: this.requestCredentials,
      ...(jsonBody
        ? { body: jsonBody.value ? JSON.stringify(jsonBody.value) : undefined }
        : {}),
    };
  }

  private async handleResponse<T>(response: Response): Promise<T> {
    if (!response.ok) {
      // The transport owns response-body cancellation and classification after
      // headers arrive. Let its typed cancellation, timeout, and network errors
      // cross this adapter boundary instead of relabelling them as HTTP errors.
      const body = await response.text();
      let errorMessage = response.statusText;

      if (body) {
        try {
          const errorData = JSON.parse(body) as {
            error?: string | { message?: unknown };
            message?: unknown;
            detail?: unknown;
          };
          const nestedMessage =
            typeof errorData.error === "object" ? errorData.error?.message : undefined;
          const directError = typeof errorData.error === "string" ? errorData.error : undefined;
          const directMessage =
            typeof errorData.message === "string" ? errorData.message : undefined;
          const detail = typeof errorData.detail === "string" ? errorData.detail : undefined;

          errorMessage =
            directError ||
            (typeof nestedMessage === "string" ? nestedMessage : undefined) ||
            directMessage ||
            detail ||
            response.statusText;
        } catch {
          errorMessage = body;
        }
      }

      throw new ApiError(errorMessage, response.status, response.statusText, body);
    }

    if (response.status === 204) {
      return undefined as T;
    }

    const contentType = response.headers?.get?.("content-type") || "";
    if (contentType.includes("application/json")) {
      return response.json();
    }
    if (typeof response.text === "function") {
      return (await response.text()) as T;
    }
    return response.json();
  }

  private async send<T>(
    method: string,
    path: string,
    options?: RequestInit,
    jsonBody?: JsonBody,
  ): Promise<T> {
    const url = this.resolveUrl(path);
    logApiRequest(method.toUpperCase(), url);
    const response = await this.transport.request(
      url,
      this.createRequestInit(method, options, jsonBody),
    );
    return this.handleResponse<T>(response);
  }

  canPair(): boolean {
    return !paired() && !pairingEnded() && !!pairingOrigin(this.baseUrl);
  }

  // Both operations consume a one-time value. Never follow a redirect, retry
  // the POST or include response text in an exception or diagnostic.
  async pairingCode(signal: AbortSignal): Promise<{ code: string; ttl: number } | null> {
    const origin = pairingOrigin(this.baseUrl);
    if (!origin || !this.canPair()) return null;
    const response = await this.transport.requestOnce(origin + "/v2/pair/code", {
      method: "POST", credentials: "include", cache: "no-store", redirect: "error", signal,
    });
    if (!response.ok) { await response.body?.cancel(); return null; }
    const value = await response.json();
    if (signal.aborted || typeof value?.code !== "string" || !/^\d{6}$/.test(value.code) ||
        !Number.isSafeInteger(value.ttl) || value.ttl <= 0 || value.ttl > 120) return null;
    return { code: value.code, ttl: value.ttl };
  }

  async pairDevice(code: string, signal: AbortSignal): Promise<boolean> {
    const origin = pairingOrigin(this.baseUrl);
    if (!origin || !this.canPair() || !/^\d{6}$/.test(code)) return false;
    const response = await this.transport.requestOnce(origin + "/v2/pair", {
      method: "POST", credentials: "omit", cache: "no-store", redirect: "error", signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, label: "Lotus Next" }),
    });
    if (!response.ok) { await response.body?.cancel(); return false; }
    const value: unknown = await response.json();
    return !signal.aborted && receiveDevice(origin, value);
  }

  /** Guest calls are room-scoped and use the page origin without Host credentials. */
  async guestDiscussionOnce<T>(
    room: string, suffix: string, signal: AbortSignal, token?: string, body?: object,
  ): Promise<T> {
    const path = "/api/guest/v1/discussions/" + encodeURIComponent(room) + suffix;
    const response = await this.transport.requestOnce(path, {
      method: body ? "POST" : "GET",
      body: body && JSON.stringify(body),
      headers: {
        Accept: "application/json",
        ...(token && { Authorization: "Bearer " + token }),
        ...(body && { "Content-Type": "application/json" }),
      },
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      signal,
    });
    return this.handleResponse<T>(response);
  }

  async get<T>(path: string, options?: RequestInit): Promise<T> {
    return this.send<T>("GET", path, options);
  }

  /** Read once when a service's known refusal must not be retried by transport. */
  async getOnce<T>(path: string, options?: RequestInit): Promise<T> {
    const url = this.resolveUrl(path);
    logApiRequest("GET", url);
    const response = await this.transport.requestOnce(url, this.createRequestInit("GET", options));
    return this.handleResponse<T>(response);
  }

  async post<T>(path: string, data?: unknown, options?: RequestInit): Promise<T> {
    return this.send<T>("POST", path, options, { value: data });
  }

  /** Send a user decision once, with an optional deadline for long-running operations. */
  async postOnce<T>(
    path: string,
    data?: unknown,
    { logicalTimeoutMs, ...options }: RequestInit & { logicalTimeoutMs?: number } = {},
  ): Promise<T> {
    const url = this.resolveUrl(path);
    logApiRequest("POST", url);
    const response = await this.transport.requestOnce(
      url, this.createRequestInit("POST", options, { value: data }), logicalTimeoutMs,
    );
    return this.handleResponse<T>(response);
  }

  async put<T>(path: string, data?: unknown, options?: RequestInit): Promise<T> {
    return this.send<T>("PUT", path, options, { value: data });
  }

  /** Submit a CAS mutation once; an ambiguous failure must not replay the write. */
  async putOnce<T>(path: string, data?: unknown, options?: RequestInit): Promise<T> {
    const url = this.resolveUrl(path);
    logApiRequest("PUT", url);
    const response = await this.transport.requestOnce(
      url,
      this.createRequestInit("PUT", options, { value: data }),
    );
    return this.handleResponse<T>(response);
  }

  async patch<T>(path: string, data?: unknown, options?: RequestInit): Promise<T> {
    return this.send<T>("PATCH", path, options, { value: data });
  }

  async delete<T>(path: string, options?: RequestInit): Promise<T> {
    return this.send<T>("DELETE", path, options);
  }

  /** Close one user-selected scope once; never replay an ambiguous deletion. */
  async deleteOnce<T>(path: string, options?: RequestInit): Promise<T> {
    const url = this.resolveUrl(path);
    logApiRequest("DELETE", url);
    const response = await this.transport.requestOnce(url, this.createRequestInit("DELETE", options));
    return this.handleResponse<T>(response);
  }

  async request<T>(method: string, path: string, options?: RequestInit): Promise<T> {
    return this.send<T>(method, path, options);
  }

  /** Return a raw response through the shared cancellation/deadline kernel. */
  async fetchRaw(path: string, options?: RequestInit): Promise<Response> {
    const url = this.resolveUrl(path);
    logApiRequest(options?.method?.toUpperCase() ?? "GET", url);
    const headers = this.mergeHeaders(options?.headers);
    // A bodyless raw read does not need the JSON write header. Omitting it keeps
    // frame polling a simple CORS request instead of preflighting every frame.
    const method = (options?.method ?? "GET").toUpperCase();
    if (
      (method === "GET" || method === "HEAD") &&
      !options?.body &&
      !new Headers(options?.headers).has("Content-Type")
    ) {
      headers.delete("Content-Type");
    }
    const response = await this.transport.requestOnce(url, {
      ...options,
      headers,
      credentials: this.requestCredentials,
    });

    if (!response.ok) {
      // The transport transfers caller/deadline cleanup to the returned body.
      // A rejected raw response has no consumer, so close that lifecycle before
      // preserving the existing ApiError contract. Cancellation failures must
      // not replace or delay the HTTP response failure.
      const cancellation = response.body?.cancel();
      if (cancellation) void cancellation.catch(() => undefined);
      throw new ApiError(
        `API request failed: ${response.statusText}`,
        response.status,
        response.statusText,
      );
    }

    return response;
  }
}
