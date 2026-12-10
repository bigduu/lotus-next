/**
 * Unified API Client
 *
 * Centralized HTTP client for all backend API communication.
 */
import { getRuntimeConfig } from "../../runtime/runtimeConfig";
import { ApiClient, configureApiDebugInstrumentation } from "./client";
import { createBrowserHttpTransport } from "./transport";

const runtime = getRuntimeConfig();
configureApiDebugInstrumentation(runtime.publicMetadata.development);
const httpTransport = createBrowserHttpTransport();

export const apiClient = new ApiClient({
  baseUrl: runtime.endpoints.nativeApi,
  requestCredentials: runtime.auth.requestCredentials,
  transport: httpTransport,
});

/** Backend-scoped persistence identity; UI code need not consume runtime endpoints. */
export const getBackendStorageScope = (): string => apiClient.resolveUrl("").replace(/\/+$/, "");

export const getBackendHost = (): string => new URL(apiClient.resolveUrl("")).host;

export {
  ApiError,
  NetworkRequestError,
  RequestCancelledError,
  RequestTimeoutError,
  getErrorMessage,
  isApiError,
  isRequestError,
  withFallback,
} from "./errors";
export type { RequestError, RequestErrorKind } from "./errors";

export * from "./types";
