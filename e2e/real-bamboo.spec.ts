import {
  expect,
  test,
  type BrowserContext,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { supportsAutomaticSessionLoopStatus } from "../src/services/chat/sessionLoop.ts";
import { unexpectedFailedRequests } from "./support/failedRequestPolicy.ts";
import { observePage, type PageObservation, type FrameObservation } from "./support/pageObservation.ts";
import { restartRealBamboo } from "./support/restartRealBamboo.ts";
import { closeSettings, selectSettingsCategory, settingsSurface } from "./support/settingsNavigation.ts";
import { hasExecutedPermissionCommand } from "./support/permissionEvidence.ts";

type JsonRecord = Record<string, unknown>;

interface RuntimeContract {
  readonly baseUrl: URL;
  readonly sessionId: string;
  readonly providerObservationsPath: string;
  readonly userMarker: string;
  readonly assistantMarker: string;
  readonly bambooRevision: string;
}

interface FrameSummary {
  readonly malformed: boolean;
  readonly binary: boolean;
  readonly type?: string;
  readonly channel?: string;
  readonly sequence?: number;
  readonly controlType?: string;
  readonly eventType?: string;
  readonly nestedEventType?: string;
}

const requiredEnvironment = (name: string): string => {
  const value = process.env[name]?.trim();
  if (!value)
    throw new Error(
      `Missing required real-Bamboo environment variable: ${name}`,
    );
  return value;
};

const readRuntimeContract = (): RuntimeContract => {
  const contract = {
    baseUrl: new URL(requiredEnvironment("LOTUS_REAL_BAMBOO_BASE_URL")),
    sessionId: requiredEnvironment("LOTUS_REAL_BAMBOO_SESSION_ID"),
    providerObservationsPath: requiredEnvironment(
      "LOTUS_REAL_PROVIDER_OBSERVATIONS_PATH",
    ),
    userMarker: requiredEnvironment("LOTUS_REAL_USER_MARKER"),
    assistantMarker: requiredEnvironment("LOTUS_REAL_ASSISTANT_MARKER"),
    bambooRevision: requiredEnvironment("LOTUS_REAL_BAMBOO_REVISION"),
  };

  if (!/^https?:$/.test(contract.baseUrl.protocol)) {
    throw new Error(
      `LOTUS_REAL_BAMBOO_BASE_URL must use HTTP(S): ${contract.baseUrl.href}`,
    );
  }
  if (!path.isAbsolute(contract.providerObservationsPath)) {
    throw new Error("LOTUS_REAL_PROVIDER_OBSERVATIONS_PATH must be absolute");
  }
  if (!/^[0-9a-f]{40}$/i.test(contract.bambooRevision)) {
    throw new Error(
      `LOTUS_REAL_BAMBOO_REVISION must be a full Git commit: ${contract.bambooRevision}`,
    );
  }

  return contract;
};

const asRecord = (value: unknown): JsonRecord | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;

const stringField = (
  record: JsonRecord | null,
  key: string,
): string | undefined => {
  const value = record?.[key];
  return typeof value === "string" ? value : undefined;
};

const numberField = (
  record: JsonRecord | null,
  key: string,
): number | undefined => {
  const value = record?.[key];
  return typeof value === "number" ? value : undefined;
};

const summarizeFrame = (frame: FrameObservation): FrameSummary => {
  const root = asRecord(frame.value);
  const control = asRecord(root?.control);
  const event = asRecord(root?.event);
  // Feed envelopes carry a ChangeEvent in `event`, whose domain event is one
  // level deeper at `event.event`. Agent envelopes use the first level. Keep
  // both so system keepalives cannot be mistaken for completion.
  const nestedEvent = asRecord(event?.event);

  return {
    malformed: frame.malformed,
    binary: frame.binary,
    type: stringField(root, "type"),
    channel: stringField(root, "ch"),
    sequence: numberField(root, "seq"),
    controlType: stringField(control, "type"),
    eventType: stringField(event, "type"),
    nestedEventType: stringField(nestedEvent, "type"),
  };
};

const isExactFrame = (frame: FrameObservation, type: string): boolean => {
  const root = asRecord(frame.value);
  return (
    !frame.malformed &&
    root !== null &&
    Object.keys(root).length === 1 &&
    root.type === type
  );
};

const installSessionEntry = async (
  context: BrowserContext,
  contract: Pick<RuntimeContract, "baseUrl" | "sessionId">,
): Promise<void> => {
  await context.addInitScript(
    ({ backendOrigin, selectedSessionId }) => {
      const browserGlobal = globalThis as unknown as {
        localStorage: {
          removeItem(key: string): void;
          setItem(key: string, value: string): void;
        };
      };
      browserGlobal.localStorage.setItem("bodhi_onboarded_v1", "1");
      // A developer build may contain a VITE_BACKEND_BASE_URL from the shell or
      // an ignored .env.local. Persist the supported runtime override before
      // application code runs, so this isolated lane cannot contact it even
      // transiently. Remove the legacy migration input for the same reason.
      browserGlobal.localStorage.removeItem("copilot_backend_base_url");
      browserGlobal.localStorage.setItem(
        "lotus_next_backend_endpoint_v1",
        backendOrigin,
      );
      // Lotus Next has one origin-root application route. Its supported deep
      // entry is the persisted last-session pointer consumed by useChat after
      // the authoritative session index loads.
      browserGlobal.localStorage.setItem(
        "lotus_next_last_session",
        selectedSessionId,
      );
    },
    {
      backendOrigin: contract.baseUrl.origin,
      selectedSessionId: contract.sessionId,
    },
  );
};

const JIANDU_SURFACES = [
  { label: "desktop", phone: false, viewport: { width: 1_440, height: 900 } },
  { label: "phone", phone: true, viewport: { width: 390, height: 844 } },
] as const;

const openSidebar = async (page: Page, phone: boolean): Promise<Locator> => {
  if (phone) {
    await page.getByRole("button", { name: "菜单", exact: true }).click();
  }
  const sidebar = page.locator("aside").filter({ has: page.getByPlaceholder("搜索会话", { exact: true }) });
  await expect(sidebar).toBeVisible();
  return sidebar;
};

const selectRootSession = async (
  page: Page,
  phone: boolean,
  title: string,
): Promise<void> => {
  const sidebar = await openSidebar(page, phone);
  const session = sidebar.locator("[data-sidebar-session]").getByRole("button", { name: title, exact: true });
  if (!(await session.isVisible())) {
    await sidebar.getByPlaceholder("搜索会话").fill(title);
  }
  await expect(session).toBeVisible();
  // The title match renders before the separate debounced content lookup.
  // When filtering was necessary, let that read settle before the phone sidebar closes.
  const contentMatches = sidebar.getByRole("region", { name: "匹配的消息", exact: true });
  await expect(contentMatches.getByText("正在搜索消息…", { exact: true })).toHaveCount(0);
  await session.click();
  await expect(
    page.locator("header").getByText(title, { exact: true }),
    `the ${title} root must be selected through the visible sidebar`,
  ).toBeVisible();
};

const openJianduSettings = async (
  page: Page,
  phone: boolean,
  sessionTitle: string,
): Promise<Locator> => {
  const sidebar = await openSidebar(page, phone);
  await sidebar.getByRole("button", { name: "系统设置", exact: true }).click();
  const settings = settingsSurface(page);
  await expect(settings).toBeVisible();
  await selectSettingsCategory(settings, "jiandu", "Jiandu 记忆");
  await expect(
    settings.getByRole("heading", { name: "记忆总览", exact: true }),
  ).toBeVisible();
  await settings.getByRole("button", { name: "管理当前项目记忆", exact: true }).click();
  await expect(
    settings.getByRole("heading", { name: "项目记忆", exact: true }),
  ).toBeVisible();
  await expect(settings.getByText(sessionTitle, { exact: true })).toBeVisible();
  return settings;
};

const selectJianduOption = async (
  page: Page,
  control: Locator,
  option: string,
): Promise<void> => {
  await control.click();
  await page.getByRole("option", { name: option, exact: true }).click();
};

const searchJiandu = async (
  page: Page,
  settings: Locator,
  query: string,
  status: "活跃" | "已归档",
): Promise<void> => {
  await settings
    .getByRole("textbox", { name: "搜索项目记忆", exact: true })
    .fill(query);
  await selectJianduOption(
    page,
    settings.getByRole("combobox", { name: "记忆状态", exact: true }),
    status,
  );
  await settings.getByRole("button", { name: "搜索", exact: true }).click();
};

const createJianduMemory = async (
  page: Page,
  settings: Locator,
  input: {
    readonly title: string;
    readonly type: "项目" | "参考";
    readonly body: string;
    readonly token: string;
  },
): Promise<void> => {
  await settings.getByRole("button", { name: "新建记忆", exact: true }).click();
  const create = page.getByRole("dialog", { name: "新建项目记忆" });
  await expect(create).toBeVisible();
  await create.getByLabel("记忆标题", { exact: true }).fill(input.title);
  await selectJianduOption(
    page,
    create.getByRole("combobox", { name: "记忆类型", exact: true }),
    input.type,
  );
  await create.getByLabel("记忆正文", { exact: true }).fill(input.body);
  await create
    .getByLabel("标签（逗号分隔）", { exact: true })
    .fill(`real-ui,${input.token}`);
  await create
    .getByLabel("关键词（逗号分隔）", { exact: true })
    .fill(input.token);
  await create.getByLabel("实体（逗号分隔）", { exact: true }).fill("Jiandu");
  await create
    .getByRole("button", { name: "查找相似记忆", exact: true })
    .click();
  await expect(
    create.getByText(/^(?:可能相关的记忆|未找到相似记忆)$/),
  ).toBeVisible();
  await create.getByRole("button", { name: "明确创建", exact: true }).click();
  await expect(create).toHaveCount(0);
  await expect(
    settings.getByText(`已创建“${input.title}”，并从项目权威数据刷新列表。`, {
      exact: true,
    }),
  ).toBeVisible();
};

const memoryRow = (settings: Locator, title: string): Locator =>
  settings.getByRole("listitem").filter({ hasText: title });

const webSocketHttpOrigin = (url: string): string => {
  const parsed = new URL(url);
  parsed.protocol = parsed.protocol === "wss:" ? "https:" : "http:";
  return parsed.origin;
};

const hasClientFrame = (
  observation: PageObservation,
  predicate: (frame: FrameSummary) => boolean,
): boolean =>
  observation.webSockets.some((socket) =>
    socket.sent.some((frame) => predicate(summarizeFrame(frame))),
  );

const hasTerminalFrame = (
  observation: PageObservation,
  sessionId: string,
): boolean =>
  observation.webSockets.some((socket) =>
    socket.received.some((frame) => {
      const summary = summarizeFrame(frame);
      return (
        summary.channel === `agent.${sessionId}` &&
        summary.controlType === "terminal"
      );
    }),
  );

const successfulResponse = (
  observation: PageObservation,
  method: string,
  pathname: string,
): boolean =>
  observation.responses.some((response) => {
    const url = new URL(response.url);
    return (
      response.method === method &&
      url.pathname === pathname &&
      response.status >= 200 &&
      response.status < 300
    );
  });

const assertBootstrap = async (observation: PageObservation): Promise<void> => {
  await expect
    .poll(() => observation.bootstrapDocuments.length, {
      message: `${observation.label}: the browser must consume Bamboo's real bootstrap`,
    })
    .toBeGreaterThan(0);

  const bootstrap = asRecord(observation.bootstrapDocuments.at(-1));
  const server = asRecord(bootstrap?.server);
  const api = asRecord(bootstrap?.api);
  const realtime = asRecord(bootstrap?.realtime);
  expect(numberField(bootstrap, "schema_version")).toBe(1);
  expect(stringField(server, "product")).toBe("bamboo");
  expect(stringField(api, "canonical_base_path")).toBe("/api/v1");
  expect(stringField(realtime, "path")).toBe("/v2/stream");
  const capabilities = Array.isArray(bootstrap?.capabilities)
    ? bootstrap.capabilities
    : [];
  expect(
    capabilities.filter(
      (capability) => capability === "auth.ws_hello_ack.v1",
    ),
    `${observation.label}: Bamboo must advertise the reliable WebSocket hello acknowledgement`,
  ).toHaveLength(1);
};

const assertWelcomeOrdering = (observation: PageObservation): void => {
  const [socket] = observation.webSockets;
  const helloFrames = socket.timeline.filter(
    ({ direction, frame }) =>
      direction === "client-to-server" &&
      summarizeFrame(frame).type === "hello",
  );
  const welcomeFrames = socket.timeline.filter(
    ({ direction, frame }) =>
      direction === "server-to-client" &&
      summarizeFrame(frame).type === "welcome",
  );
  const subscribeFrames = socket.timeline.filter(
    ({ direction, frame }) =>
      direction === "client-to-server" &&
      summarizeFrame(frame).type === "subscribe",
  );

  expect(
    helloFrames,
    `${observation.label}: one socket epoch must send exactly one hello`,
  ).toHaveLength(1);
  expect(
    isExactFrame(helloFrames[0].frame, "hello"),
    `${observation.label}: hello must use the exact tokenless shape`,
  ).toBe(true);
  expect(
    welcomeFrames,
    `${observation.label}: one socket epoch must receive exactly one welcome`,
  ).toHaveLength(1);
  expect(
    isExactFrame(welcomeFrames[0].frame, "welcome"),
    `${observation.label}: welcome must contain no extra fields or secret material`,
  ).toBe(true);
  expect(
    subscribeFrames.length,
    `${observation.label}: the ready socket must send at least one subscription`,
  ).toBeGreaterThan(0);
  expect(
    helloFrames[0].ordinal,
    `${observation.label}: hello must precede welcome`,
  ).toBeLessThan(welcomeFrames[0].ordinal);
  for (const subscription of subscribeFrames) {
    expect(
      subscription.ordinal,
      `${observation.label}: every subscription must follow exact welcome`,
    ).toBeGreaterThan(welcomeFrames[0].ordinal);
  }
};

const assertLiveSocket = async (
  observation: PageObservation,
  baseOrigin: string,
): Promise<void> => {
  await expect
    .poll(() => observation.webSockets.length, {
      message: `${observation.label}: one real WebSocket should own all live channels`,
    })
    .toBe(1);

  const [socket] = observation.webSockets;
  expect(webSocketHttpOrigin(socket.url)).toBe(baseOrigin);
  expect(new URL(socket.url).pathname).toBe("/v2/stream");
  await expect
    .poll(
      () =>
        socket.timeline.filter(
          ({ direction, frame }) =>
            direction === "server-to-client" && isExactFrame(frame, "welcome"),
        ).length,
      {
        message: `${observation.label}: Bamboo must acknowledge hello with exact welcome`,
      },
    )
    .toBe(1);
  await expect
    .poll(
      () =>
        hasClientFrame(
          observation,
          (frame) => frame.type === "subscribe" && frame.channel === "feed",
        ),
      {
        message: `${observation.label}: the client must subscribe to the account feed`,
      },
    )
    .toBe(true);
  assertWelcomeOrdering(observation);
};

const assertCleanPage = async (
  observation: PageObservation,
  baseOrigin: string,
): Promise<void> => {
  await observation.drain();
  const networkRequests = observation.requests.filter((request) =>
    /^https?:$/.test(new URL(request.url).protocol),
  );
  const externalRequests = networkRequests.filter(
    (request) => new URL(request.url).origin !== baseOrigin,
  );
  const legacyRequests = networkRequests.filter((request) =>
    /^\/v1(?:\/|$)/.test(new URL(request.url).pathname),
  );
  const retiredProviderRequests = networkRequests.filter((request) => {
    const pathname = new URL(request.url).pathname;
    return (
      ((request.method === "GET" || request.method === "POST") &&
        pathname === "/api/v1/bamboo/settings/provider") ||
      (request.method === "POST" &&
        pathname === "/api/v1/bamboo/settings/provider/models")
    );
  });
  const eventSourceRequests = networkRequests.filter(
    (request) =>
      request.resourceType === "eventsource" ||
      request.accept.toLowerCase().includes("text/event-stream"),
  );
  const errorResponses = observation.responses.filter(
    (response) => response.status >= 400,
  );
  const malformedFrames = observation.webSockets.flatMap((socket) =>
    [...socket.sent, ...socket.received].filter((frame) => frame.malformed),
  );
  const socketErrors = observation.webSockets.flatMap(
    (socket) => socket.errors,
  );

  expect(
    observation.webSockets,
    `${observation.label}: duplicate WebSockets`,
  ).toHaveLength(1);
  expect(
    externalRequests,
    `${observation.label}: unexpected external requests`,
  ).toEqual([]);
  expect(legacyRequests, `${observation.label}: legacy /v1 requests`).toEqual(
    [],
  );
  expect(
    retiredProviderRequests,
    `${observation.label}: retired provider configuration requests`,
  ).toEqual([]);
  expect(
    eventSourceRequests,
    `${observation.label}: SSE/EventSource fallback`,
  ).toEqual([]);
  expect(errorResponses, `${observation.label}: HTTP error responses`).toEqual(
    [],
  );
  // Only the deliberate `/api/v1/tickets/scope` cancellation is admitted; the
  // observation keeps recording every failure, and any other failure still
  // fails here. See `support/failedRequestPolicy.ts` for the exact boundary.
  const failedRequests = unexpectedFailedRequests(
    observation.failedRequests,
    new URL(baseOrigin).origin,
  );

  expect(
    failedRequests,
    `${observation.label}: failed requests`,
  ).toEqual([]);
  expect(observation.pageErrors, `${observation.label}: page errors`).toEqual(
    [],
  );
  expect(
    observation.consoleErrors,
    `${observation.label}: console errors`,
  ).toEqual([]);
  expect(
    malformedFrames,
    `${observation.label}: malformed JSON WebSocket frames`,
  ).toEqual([]);
  expect(socketErrors, `${observation.label}: WebSocket errors`).toEqual([]);
  assertWelcomeOrdering(observation);
};

const assertRealAssistantRenderer = async (
  page: Page,
  assistantMarker: string,
): Promise<void> => {
  await expect(
    page
      .locator(".assistant-streamdown")
      .getByText(assistantMarker, { exact: true }),
    "the production Streamdown renderer must own the assistant marker",
  ).toBeVisible();
  await expect(
    page
      .locator('[data-assistant-markdown-fallback="true"]')
      .filter({ hasText: assistantMarker }),
    "the assistant lazy-render fallback must leave the DOM",
  ).toHaveCount(0);
};

const assertSingleVisibleText = async (
  page: Page,
  text: string,
  message: string,
): Promise<void> => {
  const matches = page.getByText(text, { exact: true });
  await expect
    .poll(
      () =>
        matches.evaluateAll(
          (elements) =>
            elements.filter((element) => {
              const style =
                element.ownerDocument.defaultView?.getComputedStyle(element);
              const bounds = element.getBoundingClientRect();
              return (
                style !== undefined &&
                style.display !== "none" &&
                style.visibility !== "hidden" &&
                Number.parseFloat(style.opacity || "1") > 0 &&
                bounds.width > 0 &&
                bounds.height > 0
              );
            }).length,
        ),
      { message },
    )
    .toBe(1);
};

const fetchJson = async (url: URL): Promise<unknown> => {
  const response = await fetch(url, { signal: AbortSignal.timeout(5_000) });
  const body = await response.text();
  if (!response.ok) {
    throw new Error(`GET ${url.href} returned ${response.status}: ${body}`);
  }
  try {
    return JSON.parse(body) as unknown;
  } catch {
    throw new Error(`GET ${url.href} did not return JSON`);
  }
};

const readProviderObservations = async (filePath: string): Promise<unknown> => {
  const body = await readFile(filePath, "utf8");
  try {
    return JSON.parse(body) as unknown;
  } catch {
    throw new Error(
      "The private provider observation file did not contain JSON",
    );
  }
};

const persistedMarkerState = (
  historyDocument: unknown,
  userMarker: string,
  assistantMarker: string,
): { user: boolean; assistant: boolean; messageCount: number } => {
  const history = asRecord(historyDocument);
  const messages = Array.isArray(history?.messages) ? history.messages : [];
  return {
    user: messages.some((message) => {
      const record = asRecord(message);
      return (
        stringField(record, "role") === "user" &&
        stringField(record, "content") === userMarker
      );
    }),
    assistant: messages.some((message) => {
      const record = asRecord(message);
      return (
        stringField(record, "role") === "assistant" &&
        stringField(record, "content") === assistantMarker
      );
    }),
    messageCount: messages.length,
  };
};

const assertRehydratedHistory = async (
  observation: PageObservation,
  userMarker: string,
  assistantMarker: string,
): Promise<void> => {
  await expect
    .poll(() => observation.historyDocuments.length, {
      message: `${observation.label}: the production history response must be observed`,
    })
    .toBeGreaterThan(0);

  const state = persistedMarkerState(
    observation.historyDocuments.at(-1),
    userMarker,
    assistantMarker,
  );
  expect(
    state.user,
    `${observation.label}: history must contain the persisted user marker`,
  ).toBe(true);
  expect(
    state.assistant,
    `${observation.label}: history must contain the persisted assistant marker`,
  ).toBe(true);
};

const providerSawUserMarker = (
  document: unknown,
  baselineRequestCount: number,
): boolean => {
  const observations = asRecord(document);
  const requests = Array.isArray(observations?.requests)
    ? observations.requests
    : [];
  return requests.slice(baselineRequestCount).some(
    (request) => asRecord(request)?.userMarkerPresent === true,
  );
};

const summarizeProviderObservations = (
  document: unknown,
): JsonRecord | null => {
  const observations = asRecord(document);
  if (!observations) return null;
  const requests = Array.isArray(observations.requests)
    ? observations.requests
    : [];
  return {
    schemaVersion: numberField(observations, "schemaVersion"),
    userMarker: stringField(observations, "userMarker"),
    assistantMarker: stringField(observations, "assistantMarker"),
    requestCount: numberField(observations, "requestCount"),
    requests: requests.map((request) => {
      const record = asRecord(request);
      return {
        sequence: numberField(record, "sequence"),
        method: stringField(record, "method"),
        path: stringField(record, "path"),
        model: record?.model === null ? null : stringField(record, "model"),
        stream: record?.stream === true,
        userMarkerPresent: record?.userMarkerPresent === true,
        smokeMarkerPresent: record?.smokeMarkerPresent === true,
      };
    }),
  };
};

const assertExactProviderRoundTrip = (
  document: unknown,
  contract: RuntimeContract,
  baselineRequestCount: number,
): void => {
  const provider = asRecord(document);
  const providerRequests = Array.isArray(provider?.requests)
    ? provider.requests
    : [];
  const smokeRequests = providerRequests.slice(0, 2);
  const turnRequests = providerRequests.slice(baselineRequestCount);
  expect(numberField(provider, "schemaVersion")).toBe(1);
  expect(stringField(provider, "userMarker")).toBe(contract.userMarker);
  expect(stringField(provider, "assistantMarker")).toBe(
    contract.assistantMarker,
  );
  expect(numberField(provider, "requestCount")).toBe(providerRequests.length);
  expect(baselineRequestCount).toBeGreaterThanOrEqual(2);
  expect(providerRequests.length).toBeGreaterThan(baselineRequestCount);
  expect(smokeRequests).toHaveLength(2);
  expect(turnRequests).toHaveLength(1);
  const successfulSmokeRequest = asRecord(smokeRequests[0]);
  const redactedRejectionRequest = asRecord(smokeRequests[1]);
  for (const request of [successfulSmokeRequest, redactedRejectionRequest]) {
    expect(stringField(request, "method")).toBe("POST");
    expect(stringField(request, "path")).toBe("/v1/chat/completions");
    expect(request?.stream).toBe(true);
    expect(request?.userMarkerPresent).toBe(false);
    expect(request?.smokeMarkerPresent).toBe(true);
  }
  expect(stringField(successfulSmokeRequest, "model")).toBe("gpt-4o-mini");
  expect(redactedRejectionRequest?.model).toBeNull();
  for (const request of turnRequests) {
    const record = asRecord(request);
    expect(record?.userMarkerPresent).toBe(true);
    expect(record?.smokeMarkerPresent).toBe(false);
    expect(stringField(record, "method")).toBe("POST");
    expect(stringField(record, "path")).toBe("/v1/chat/completions");
    expect(stringField(record, "model")).toBe("gpt-4o-mini");
    expect(record?.stream).toBe(true);
  }
};

const evidenceFor = (
  contract: RuntimeContract,
  observations: PageObservation[],
  providerDocument: unknown,
  persisted: { user: boolean; assistant: boolean; messageCount: number } | null,
): JsonRecord => ({
  bambooRevision: contract.bambooRevision,
  baseOrigin: contract.baseUrl.origin,
  providerHostExposure: process.env.LOTUS_REAL_CHAT_LOCAL_PAIR ? "loopback" : "none",
  ...(process.env.LOTUS_REAL_CHAT_BINARY_SHA256 ? { developmentBinarySha256: process.env.LOTUS_REAL_CHAT_BINARY_SHA256 } : {}),
  persisted,
  provider: summarizeProviderObservations(providerDocument),
  pages: observations.map((observation) => ({
    label: observation.label,
    requests: observation.requests,
    responses: observation.responses,
    failedRequests: observation.failedRequests,
    consoleErrors: observation.consoleErrors,
    pageErrors: observation.pageErrors,
    bootstrap: observation.bootstrapDocuments.map((document) => {
      const root = asRecord(document);
      return {
        schemaVersion: numberField(root, "schema_version"),
        serverProduct: stringField(asRecord(root?.server), "product"),
        apiBasePath: stringField(asRecord(root?.api), "canonical_base_path"),
        realtimePath: stringField(asRecord(root?.realtime), "path"),
        helloAckCapability: Array.isArray(root?.capabilities)
          ? root.capabilities.filter(
              (capability) => capability === "auth.ws_hello_ack.v1",
            ).length === 1
          : false,
      };
    }),
    providerSnapshots: observation.providerDocuments.map((document) => {
      const root = asRecord(document);
      const defaults = asRecord(root?.defaults);
      const chat = asRecord(defaults?.chat);
      const instances = Array.isArray(root?.instances) ? root.instances : [];
      return {
        defaultInstanceId: stringField(root, "default_provider_instance_id"),
        chatProvider: stringField(chat, "provider"),
        chatModel: stringField(chat, "model"),
        instances: instances.map((instance) => {
          const record = asRecord(instance);
          return {
            id: stringField(record, "id"),
            type: stringField(record, "type"),
            label: stringField(record, "label"),
            enabled: record?.enabled === true,
          };
        }),
      };
    }),
    history: observation.historyDocuments.map((document) =>
      persistedMarkerState(
        document,
        contract.userMarker,
        contract.assistantMarker,
      ),
    ),
    webSockets: observation.webSockets.map((socket) => ({
      url: socket.url,
      sent: socket.sent.map(summarizeFrame),
      received: socket.received.map(summarizeFrame),
      timeline: socket.timeline.map(({ ordinal, direction, frame }) => ({
        ordinal,
        direction,
        ...summarizeFrame(frame),
        exactHello: isExactFrame(frame, "hello"),
        exactWelcome: isExactFrame(frame, "welcome"),
      })),
      errors: socket.errors,
    })),
  })),
});

const attachEvidence = async (
  testInfo: TestInfo,
  evidence: JsonRecord,
): Promise<void> => {
  await testInfo.attach("real-bamboo-browser-observations", {
    body: Buffer.from(`${JSON.stringify(evidence, null, 2)}\n`),
    contentType: "application/json",
  });
};

const assertRealProviderSnapshot = (observation: PageObservation): void => {
  expect(
    observation.providerDocuments.length,
    `${observation.label}: provider-instances response was not observed`,
  ).toBeGreaterThan(0);
  const document = asRecord(observation.providerDocuments.at(-1));
  const instances = document?.instances;
  const defaults = asRecord(document?.defaults);
  const chat = asRecord(defaults?.chat);

  expect(document?.default_provider_instance_id).toBe("e2e-openai");
  expect(chat).toMatchObject({
    provider: "e2e-openai",
    model: "gpt-4o-mini",
  });
  expect(Array.isArray(instances) ? instances : []).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: "e2e-openai",
        type: "openai",
        label: "Lotus real Bamboo E2E",
        enabled: true,
      }),
    ]),
  );
};

test("production notification channels use revisioned authority on real Bamboo", async ({
  context,
  page,
}, testInfo) => {
  const contract = readRuntimeContract();
  const notificationPath = "/api/v1/bamboo/config/notifications";
  const notificationUrl = new URL(notificationPath, contract.baseUrl).href;
  const testUrl = new URL("/api/v1/notifications/test", contract.baseUrl).href;
  const fixtureToken = `lotus-notification-${randomUUID()}`;
  await installSessionEntry(context, contract);
  const observation = observePage(page, "notification-channels");

  const readAuthority = async () => {
    const response = await page.request.get(notificationUrl);
    expect(response.status()).toBe(200);
    return asRecord(await response.json());
  };
  const readCredential = (authority: JsonRecord | null) =>
    asRecord(asRecord(asRecord(authority?.data)?.ntfy)?.credential);
  const assertRedacted = (authority: JsonRecord | null) => {
    expect(JSON.stringify(authority).includes(fixtureToken)).toBe(false);
  };
  const saveChannels = async (button: Locator, expectedStatus: number) => {
    const [response] = await Promise.all([
      page.waitForResponse((candidate) => candidate.url() === notificationUrl && candidate.request().method() === "PUT"),
      button.click(),
    ]);
    expect(response.status()).toBe(expectedStatus);
    const request = asRecord(response.request().postDataJSON());
    const data = asRecord(request?.data);
    const action = (target: "ntfy" | "bark") =>
      stringField(asRecord(asRecord(data?.[target])?.credential_change), "action");
    const authority = asRecord(await response.json());
    assertRedacted(authority);
    return {
      request: { revision: numberField(request, "expected_revision"), ntfy: action("ntfy"), bark: action("bark") },
      authority,
    };
  };

  try {
    const initial = await readAuthority();
    expect(initial).toMatchObject({
      revision: 0,
      data: {
        desktop: { enabled: null },
        ntfy: { enabled: false, base_url: "https://ntfy.sh", topic: "" },
        bark: { enabled: false, base_url: "https://api.day.app" },
      },
    });
    expect(readCredential(initial)).toMatchObject({ state: "missing", configured: false, credential_ref: null });

    await page.goto(new URL("/", contract.baseUrl).href, { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "系统设置", exact: true }).click();
    const settings = settingsSurface(page);
    await expect(settings.getByRole("heading", { name: "系统设置", exact: true })).toBeVisible();
    await observation.drain();
    const requestStart = observation.requests.length;
    await selectSettingsCategory(settings, "notifications", "通知");
    const channels = settings.getByRole("region", { name: "通知渠道", exact: true });
    const topic = channels.getByRole("textbox", { name: "Topic", exact: true });
    const token = channels.getByLabel("Token(可选,自托管实例)", { exact: true });
    const save = channels.getByRole("button", { name: "保存渠道设置", exact: true });
    const testChannels = channels.getByRole("button", { name: "测试已保存的渠道", exact: true });
    const saved = channels.getByRole("status").filter({ hasText: "已保存" });
    const channelRequests = (method: string, pathname = notificationPath) => observation.requests
      .slice(requestStart)
      .filter((request) => request.method === method && new URL(request.url).pathname === pathname);
    await expect(topic).toHaveValue("");
    await expect(token).toHaveValue("");
    expect(channelRequests("GET")).toHaveLength(1);

    // Exercise test delivery with all channels disabled in the isolated server.
    await channels.getByRole("button", { name: /^桌面通知/ }).click();
    await page.getByRole("option", { name: "关闭", exact: true }).click();
    await topic.fill("lotus-configured-topic");
    await token.fill(fixtureToken);
    await expect(testChannels).toBeDisabled();
    await expect(testChannels).toHaveAccessibleDescription("请先保存更改，再测试。");
    expect(channelRequests("POST", "/api/v1/notifications/test")).toEqual([]);
    const first = await saveChannels(save, 200);
    expect(first.request).toEqual({ revision: 0, ntfy: "replace", bark: "keep" });
    expect(first.authority).toMatchObject({ revision: 1, status: "healthy" });
    expect(readCredential(first.authority)).toMatchObject({ state: "configured", source: "user", configured: true });
    await expect(saved).toBeVisible();
    await expect(token).toHaveValue("");
    await expect(token).toHaveAttribute("placeholder", "已配置，留空保持不变");

    const noOp = await saveChannels(save, 200);
    expect(noOp.request).toEqual({ revision: 1, ntfy: "keep", bark: "keep" });
    expect(noOp.authority).toMatchObject({ revision: 1 });
    await expect(saved).toBeVisible();

    await topic.fill("lotus-preserved-draft");
    const remoteChange = {
      expected_revision: 1,
      data: {
        desktop: { enabled: false },
        ntfy: { enabled: false, base_url: "https://ntfy.sh", topic: "lotus-remote-topic", credential_change: { action: "keep" } },
        bark: { enabled: false, base_url: "https://api.day.app", credential_change: { action: "keep" } },
      },
    };
    const external = await page.request.put(notificationUrl, { data: remoteChange });
    expect(external.status()).toBe(200);
    expect(await external.json()).toMatchObject({ revision: 2 });

    // The live event must surface the conflict before the user tries to save.
    await expect(channels.getByRole("button", { name: "加载最新设置", exact: true })).toBeVisible();
    await expect(save).toHaveCount(0);
    await expect(topic).toHaveValue("lotus-preserved-draft");
    await expect(token).toHaveValue("");
    await expect(testChannels).toBeDisabled();
    expect(channelRequests("GET").length).toBeGreaterThanOrEqual(2);
    expect(channelRequests("PUT")).toHaveLength(2);

    // A second client without the event must still get a real HTTP conflict.
    const stale = await page.request.put(notificationUrl, { data: {
      ...remoteChange,
      data: { ...remoteChange.data, ntfy: { ...remoteChange.data.ntfy, topic: "lotus-stale-topic" } },
    } });
    expect(stale.status()).toBe(409);
    const conflict = asRecord(await stale.json());
    assertRedacted(conflict);
    expect(conflict).toMatchObject({ error: { code: "config_revision_conflict" } });
    const afterConflict = await readAuthority();
    assertRedacted(afterConflict);
    expect(afterConflict).toMatchObject({ revision: 2, data: { ntfy: { topic: "lotus-remote-topic" } } });

    const retried = await saveChannels(channels.getByRole("button", { name: "重试保存", exact: true }), 200);
    expect(retried.request).toEqual({ revision: 2, ntfy: "keep", bark: "keep" });
    expect(retried.authority).toMatchObject({ revision: 3, data: { ntfy: { topic: "lotus-preserved-draft" } } });
    await expect(saved).toBeVisible();

    await channels.getByRole("button", { name: /^清除凭据（Token/ }).click();
    const cleared = await saveChannels(save, 200);
    expect(cleared.request).toEqual({ revision: 3, ntfy: "clear", bark: "keep" });
    expect(cleared.authority).toMatchObject({ revision: 4 });
    const persisted = await readAuthority();
    assertRedacted(persisted);
    expect(persisted).toMatchObject({ revision: 4 });
    expect(readCredential(persisted)).toMatchObject({ state: "missing", configured: false, credential_ref: null });

    const [delivery] = await Promise.all([
      page.waitForResponse((response) => response.url() === testUrl && response.request().method() === "POST"),
      testChannels.click(),
    ]);
    expect(delivery.status()).toBe(200);
    expect(delivery.request().postData()).toBeNull();
    expect(await delivery.json()).toEqual({ attempted: [] });
    await expect(channels.getByText("未启用任何渠道", { exact: true })).toBeVisible();

    await observation.drain();
    expect(channelRequests("PUT")).toHaveLength(4);
    expect(channelRequests("GET", "/api/v1/bamboo/config")).toEqual([]);
    expect(channelRequests("POST", "/api/v1/bamboo/config")).toEqual([]);
    expect(observation.pageErrors).toEqual([]);
    const manifest = asRecord(await fetchJson(new URL("/lotus-next-manifest.json", contract.baseUrl)));
    const frontendRevision = stringField(manifest, "sourceRevision");
    expect(frontendRevision).toMatch(/^[a-f0-9]{40}$/);
    await testInfo.attach("notification-cas", {
      body: JSON.stringify({
        bambooRevision: contract.bambooRevision,
        frontendRevision,
        initialAuthority: { status: stringField(initial, "status"), source: stringField(initial, "source") },
        browserMutations: [first.request, noOp.request, retried.request, cleared.request],
        staleClientStatus: stale.status(),
        authorityRevisions: [initial, first.authority, noOp.authority, afterConflict, retried.authority, persisted]
          .map((authority) => numberField(authority, "revision")),
        testDelivery: { path: "/api/v1/notifications/test", attempted: [] },
      }, null, 2),
      contentType: "application/json",
    });
  } finally {
    await observation.stop();
  }
});

test("production UI completes and rehydrates one real Bamboo chat round trip", async ({
  browser,
  context,
  page,
}, testInfo) => {
  const contract = readRuntimeContract();
  const entryUrl = new URL("/", contract.baseUrl);
  const historyUrl = new URL(
    `/api/v1/sessions/${encodeURIComponent(contract.sessionId)}/history`,
    contract.baseUrl,
  );
  const clientHistoryPath = `/api/v1/history/${encodeURIComponent(contract.sessionId)}`;
  const turnPaths = new Set(["/api/v1/chat", `/api/v1/execute/${encodeURIComponent(contract.sessionId)}`,
    `/api/v1/sessions/${encodeURIComponent(contract.sessionId)}/execute`]);
  const pageObservations: PageObservation[] = [];
  let providerDocument: unknown = null;
  let persisted: {
    user: boolean;
    assistant: boolean;
    messageCount: number;
  } | null = null;

  testInfo.annotations.push({
    type: "bamboo-revision",
    description: contract.bambooRevision,
  });

  await installSessionEntry(context, contract);
  const first = observePage(page, "initial-page");
  pageObservations.push(first);

  try {
    await page.goto(entryUrl.href, { waitUntil: "domcontentloaded" });
    const composer = page.getByRole("textbox", { name: "消息", exact: true });
    await expect(composer).toBeVisible();
    await assertBootstrap(first);
    await assertLiveSocket(first, contract.baseUrl.origin);
    await expect
      .poll(() => first.providerDocuments.length, {
        message: "Lotus Next must load the authoritative provider-instances snapshot",
      })
      .toBeGreaterThan(0);
    assertRealProviderSnapshot(first);

    await expect(
      page.getByRole("button", { name: /^模型与推理强度 · .+$/ })
        .getByText("gpt-4o-mini", { exact: true }),
    ).toBeVisible();

    // Settings hide the chat and cancel any active Loop status read.
    const server = asRecord(asRecord(first.bootstrapDocuments.at(-1))?.server);
    if (supportsAutomaticSessionLoopStatus(stringField(server, "version"))) {
      const loopPath = `/api/v1/sessions/${encodeURIComponent(contract.sessionId)}/loop`;
      await expect.poll(() => successfulResponse(first, "GET", loopPath), {
        message: "The initial Loop status must arrive before leaving the chat",
      }).toBe(true);
    }
    await first.drain();
    await page.getByRole("button", { name: "系统设置" }).click();
    const settings = settingsSurface(page);
    await expect(settings).toBeVisible();
    await expect(settings.getByRole("heading", { name: "系统设置" })).toBeVisible();
    await selectSettingsCategory(settings, "providers", "提供方");
    await expect(
      settings.getByRole("combobox", { name: "对话(必填)模型", exact: true }),
    ).toHaveValue("gpt-4o-mini");
    const providerRow = page.locator("li.provider-connection").filter({ hasText: "Lotus real Bamboo E2E" });
    await expect(providerRow.getByText("Lotus real Bamboo E2E", { exact: true })).toBeVisible();
    await expect(providerRow.getByText("OpenAI", { exact: true })).toBeVisible();
    await expect(providerRow.getByRole("button", { name: "设为默认" })).toHaveCount(0);
    await expect(page.getByText("OpenAI · 默认", { exact: true })).toHaveCount(0);
    await providerRow.getByRole("button", { name: "编辑", exact: true }).click();
    const maskedApiKeyInput = page.getByLabel("API Key", { exact: true });
    await expect(page.getByText("已配置，保留原密钥", { exact: true })).toBeVisible();
    await expect(maskedApiKeyInput).toHaveCount(0);
    await page.locator('[data-provider-action="replace"]').click();
    await expect(maskedApiKeyInput).toHaveValue("");
    await expect(maskedApiKeyInput).toHaveAttribute("type", "password");
    await page.locator(".conn-actions").getByRole("button", { name: "取消", exact: true }).click();
    await closeSettings(settings);
    await expect(composer).toBeVisible();

    const providerBeforeChat = asRecord(
      await readProviderObservations(contract.providerObservationsPath),
    );
    const requestsBeforeChat = providerBeforeChat?.requests;
    expect(Array.isArray(requestsBeforeChat)).toBe(true);
    if (!Array.isArray(requestsBeforeChat)) {
      throw new Error("Provider requests must be an array before chat send");
    }
    const baselineRequestCount = requestsBeforeChat.length;
    expect(numberField(providerBeforeChat, "requestCount")).toBe(
      baselineRequestCount,
    );

    await composer.fill(contract.userMarker);
    const send = page.getByRole("button", { name: "发送消息", exact: true });
    await expect(send).toBeEnabled();
    await send.click();

    await assertSingleVisibleText(
      page,
      contract.userMarker,
      "the submitted user marker must settle to one visible message",
    );
    await expect
      .poll(() => successfulResponse(first, "POST", "/api/v1/chat"), {
        message:
          "the visible composer must submit through Bamboo's canonical chat endpoint",
      })
      .toBe(true);
    await expect
      .poll(() => hasTerminalFrame(first, contract.sessionId), {
        message: "the real agent channel must deliver a terminal control frame",
      })
      .toBe(true);

    await expect
      .poll(
        async () => {
          const history = await fetchJson(historyUrl);
          persisted = persistedMarkerState(
            history,
            contract.userMarker,
            contract.assistantMarker,
          );
          return persisted.user && persisted.assistant;
        },
        {
          message:
            "Bamboo history must persist the exact user and assistant markers",
        },
      )
      .toBe(true);

    await expect
      .poll(
        async () => {
          providerDocument = await readProviderObservations(
            contract.providerObservationsPath,
          );
          return providerSawUserMarker(providerDocument, baselineRequestCount);
        },
        {
          message:
            "the deterministic provider must observe the user marker through Bamboo",
        },
      )
      .toBe(true);

    assertExactProviderRoundTrip(
      providerDocument,
      contract,
      baselineRequestCount,
    );

    await page.waitForLoadState("networkidle");
    await assertCleanPage(first, contract.baseUrl.origin);
    await assertRealAssistantRenderer(page, contract.assistantMarker);

    // A new browser context has no React, IndexedDB, or localStorage state from
    // the first page. Supplying only the supported session-entry pointer proves
    // the assistant row is reconstructed from Bamboo history.
    const reopenedContext = await browser.newContext({
      colorScheme: "dark",
      locale: "zh-CN",
      viewport: { width: 1_440, height: 900 },
    });
    let reopenedForCleanup: PageObservation | undefined;
    try {
      await installSessionEntry(reopenedContext, contract);
      const reopenedPage = await reopenedContext.newPage();
      const reopened = observePage(reopenedPage, "reopened-page");
      reopenedForCleanup = reopened;
      pageObservations.push(reopened);
      await reopenedPage.goto(entryUrl.href, { waitUntil: "domcontentloaded" });
      await expect(
        reopenedPage.getByRole("textbox", { name: "消息", exact: true }),
      ).toBeVisible();
      await assertBootstrap(reopened);
      await assertLiveSocket(reopened, contract.baseUrl.origin);
      await expect
        .poll(() => successfulResponse(reopened, "GET", clientHistoryPath), {
          message:
            "the reopened page must hydrate through Lotus Next's production history endpoint",
        })
        .toBe(true);
      await assertRehydratedHistory(
        reopened,
        contract.userMarker,
        contract.assistantMarker,
      );
      await assertSingleVisibleText(
        reopenedPage,
        contract.userMarker,
        "the reopened page must show one persisted user message",
      );
      await reopenedPage.waitForLoadState("networkidle");
      await assertCleanPage(reopened, contract.baseUrl.origin);
      await assertRealAssistantRenderer(reopenedPage, contract.assistantMarker);

      const turnWrites = (observation: PageObservation) => observation.requests
        .filter((request) => request.method === "POST")
        .map((request) => new URL(request.url).pathname)
        .filter((pathname) => turnPaths.has(pathname));
      expect(turnWrites(first)).toEqual(["/api/v1/chat"]);
      const replayRequests = turnWrites(reopened);
      expect(
        replayRequests,
        "rehydration must not submit or execute a second chat turn",
      ).toEqual([]);

      // Read again after the reopened page reaches network-idle. The one real
      // provider request must remain singular; otherwise a duplicate execute
      // could recreate the same marker and make the DOM-only assertion pass.
      providerDocument = await readProviderObservations(
        contract.providerObservationsPath,
      );
      assertExactProviderRoundTrip(
        providerDocument,
        contract,
        baselineRequestCount,
      );
      // Both pages remain live while the second client hydrates. Recheck the
      // accumulated observations at the end so a late reconnect, HTTP error,
      // or console failure cannot arrive after an earlier clean snapshot.
      await assertCleanPage(first, contract.baseUrl.origin);
      await assertCleanPage(reopened, contract.baseUrl.origin);
    } finally {
      await reopenedForCleanup?.stop();
      await reopenedContext.close();
    }
  } finally {
    await first.stop();
    if (persisted === null) {
      try {
        persisted = persistedMarkerState(
          await fetchJson(historyUrl),
          contract.userMarker,
          contract.assistantMarker,
        );
      } catch {
        // Preserve the primary failure; null remains explicit in the attachment.
      }
    }
    if (providerDocument === null) {
      try {
        providerDocument = await readProviderObservations(
          contract.providerObservationsPath,
        );
      } catch {
        // Preserve the primary failure; null remains explicit in the attachment.
      }
    }
    await attachEvidence(
      testInfo,
      evidenceFor(contract, pageObservations, providerDocument, persisted),
    );
  }
});

test("production sidebar opens a real Bamboo content search match", async ({ context, page }, testInfo) => {
  const contract = readRuntimeContract();
  const api = (endpoint: string) => new URL(`/api/v1/${endpoint}`, contract.baseUrl).href;
  const bootstrap = asRecord(await fetchJson(new URL(api("bootstrap"))));
  const supportsSearch = Array.isArray(bootstrap?.capabilities)
    && bootstrap.capabilities.includes("sessions.content_search.v1");
  if (process.env.LOTUS_REAL_REQUIRE_SESSION_CONTENT_SEARCH === "1") {
    expect(supportsSearch, "the tested Bamboo must advertise content search").toBe(true);
  }
  const original = asRecord(await fetchJson(new URL(api(`sessions/${encodeURIComponent(contract.sessionId)}`))));
  const originalTitle = stringField(asRecord(original?.session), "title");
  expect(originalTitle).toBeTruthy();
  const input = page.getByPlaceholder("搜索会话");
  const results = page.getByRole("region", { name: "匹配的消息" });

  if (!supportsSearch) {
    await installSessionEntry(context, contract);
    const requests: string[] = [];
    page.on("request", (request) => {
      if (request.url() === api("sessions/content/search")) requests.push(request.url());
    });
    await page.goto(contract.baseUrl.href);
    await input.fill(originalTitle!);
    await expect(page.locator(`[data-sidebar-session="${contract.sessionId}"]`)).toBeVisible();
    await expect(results).toHaveCount(0);
    expect(requests).toEqual([]);
    return;
  }

  const title = "Lotus real content search";
  const model = { provider: "e2e-openai", model: "gpt-4o-mini" };
  const created = await page.request.post(api("sessions"), {
    data: { title, title_generated: true, model: model.model, model_ref: model },
  });
  expect(created.status()).toBe(201);
  const sourceId = stringField(asRecord(asRecord(await created.json())?.session), "id");
  expect(sourceId).toBeTruthy();
  const message = contract.userMarker;
  const submitted = await page.request.post(api("chat"), {
    data: { session_id: sourceId, message, model: model.model, model_ref: model },
  });
  expect(submitted.ok()).toBe(true);
  const receipt = asRecord(await submitted.json());
  expect(receipt?.session_id).toBe(sourceId);
  if (receipt?.status === "streaming" && !receipt.run_id) {
    // The separate Chat admission on this Host queues the input until Execute.
    const started = await page.request.post(api(`sessions/${encodeURIComponent(sourceId!)}/execute`), {
      data: { model_ref: model },
    });
    expect(started.status()).toBe(202);
  }
  const history = api(`sessions/${encodeURIComponent(sourceId!)}/history`);
  let messageId: string | undefined;
  await expect.poll(async () => {
    const document = asRecord(await fetchJson(new URL(history)));
    const messages = Array.isArray(document?.messages) ? document.messages : [];
    const persisted = messages.map(asRecord).find((item) => item?.role === "user" && item.content === message);
    messageId = stringField(persisted ?? null, "id");
    return messageId;
  }).toBeTruthy();

  const searchUrl = api("sessions/content/search");
  await expect.poll(async () => {
    const response = await page.request.post(searchUrl, { data: { query: message, session_id: sourceId } });
    if (!response.ok()) return [];
    return (await response.json()).matches;
  }, { timeout: 30_000 }).toContainEqual(expect.objectContaining({ session_id: sourceId, message_id: messageId }));

  await installSessionEntry(context, contract);
  await page.goto(contract.baseUrl.href);
  await expect(page.getByRole("heading", { name: originalTitle!, exact: true })).toBeVisible();
  const response = page.waitForResponse((item) => item.url() === searchUrl && item.request().method() === "POST");
  await input.fill(message);
  const result = await response;
  expect(result.ok()).toBe(true);
  await expect(results.getByRole("button", { name: `${title} ${message}`, exact: true })).toBeVisible();
  expect((await result.json()).matches).toContainEqual(expect.objectContaining({
    session_id: sourceId, message_id: messageId, content_preview: message,
  }));
  await results.getByRole("button", { name: `${title} ${message}`, exact: true }).click();
  const row = page.locator(`[data-message-row="${messageId}"]`);
  await expect(row).toBeFocused();
  await expect(row).toBeInViewport();
  await expect(row).toContainText(message);
  await testInfo.attach("real-content-search", {
    body: JSON.stringify({ bambooRevision: contract.bambooRevision, sessionId: sourceId, messageId }),
    contentType: "application/json",
  });
});

test("production UI retries a stored answer and keeps both responses on real Bamboo", async ({ context, page }, testInfo) => {
  const contract = readRuntimeContract();
  const title = "Lotus real answer retry";
  const model = { provider: "e2e-openai", model: "gpt-4o-mini" };
  const created = await page.request.post(new URL("/api/v1/sessions", contract.baseUrl).href, {
    data: { title, title_generated: true, model: model.model, model_ref: model },
  });
  expect(created.status()).toBe(201);
  const sessionId = stringField(asRecord(asRecord(await created.json())?.session), "id");
  if (!sessionId) throw new Error("The retry fixture did not create a Session.");
  const historyUrl = new URL(`/api/v1/sessions/${encodeURIComponent(sessionId)}/history`, contract.baseUrl);
  const messages = async () => {
    const history = asRecord(await fetchJson(historyUrl));
    return (Array.isArray(history?.messages) ? history.messages : []).map(asRecord);
  };
  const note = "请在另一版里保持简洁。";
  const isAnswer = (message: ReturnType<typeof asRecord>) =>
    message?.role === "assistant" && message.content === contract.assistantMarker;

  await installSessionEntry(context, { ...contract, sessionId });
  await page.goto(contract.baseUrl.href);
  await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
  await page.getByRole("textbox", { name: "消息", exact: true }).fill(contract.userMarker);
  await page.getByRole("button", { name: "发送消息", exact: true }).click();
  await expect.poll(async () => (await messages()).some(isAnswer)).toBe(true);
  const sourceId = stringField((await messages()).find(isAnswer) ?? null, "id");
  expect(sourceId).toBeTruthy();
  const actions = page.locator(`[data-message-actions="${sourceId}"]`);
  await actions.getByRole("button", { name: "更多消息操作", exact: true }).click();
  await page.getByRole("menuitem", { name: "反馈并重试", exact: true }).click();
  const review = page.getByRole("dialog", { name: "重试这条回答" });
  await expect(review.getByRole("blockquote")).toContainText(contract.assistantMarker);
  await review.getByRole("button", { name: "需改进", exact: true }).click();
  await review.getByRole("textbox", { name: "补充说明（可选）" }).fill(note);
  await review.getByRole("button", { name: "重试回答", exact: true }).click();
  await expect(review).toBeHidden();

  await expect.poll(async () => (await messages()).filter(isAnswer).length).toBe(2);
  const transcript = await messages();
  const [source, alternative] = transcript.filter(isAnswer);
  const alternativeId = stringField(alternative, "id");
  expect(stringField(source, "id")).toBe(sourceId);
  expect(alternativeId).toBeTruthy();
  expect(alternativeId).not.toBe(sourceId);
  const retryInput = transcript.slice(transcript.indexOf(source) + 1, transcript.indexOf(alternative))
    .find((message) => message?.role === "user" && typeof message.content === "string" && message.content.includes(note));
  expect(retryInput?.content).toEqual(expect.stringContaining(`原回答 ID ${sourceId}`));
  await page.reload();
  for (const id of [sourceId, alternativeId]) {
    await expect(page.locator(`[data-message-row="${id}"]`)).toContainText(contract.assistantMarker);
  }
  await testInfo.attach("real-answer-retry", {
    body: JSON.stringify({ bambooRevision: contract.bambooRevision, sessionId, sourceId, alternativeId }),
    contentType: "application/json",
  });
});

test("production UI forks and independently continues a persisted message through Bamboo", async ({
  context,
  page,
}, testInfo) => {
  const contract = readRuntimeContract();
  const sourceTitle = "Lotus real message fork";
  const create = await page.request.post(new URL("/api/v1/sessions", contract.baseUrl).href, {
    data: { title: sourceTitle, title_generated: true, model: "gpt-4o-mini",
      model_ref: { provider: "e2e-openai", model: "gpt-4o-mini" } },
  });
  expect(create.status()).toBe(201);
  const sourceId = stringField(asRecord(asRecord(await create.json())?.session), "id");
  expect(sourceId).toBeTruthy();
  const sessionPath = `/api/v1/sessions/${encodeURIComponent(sourceId!)}`;
  const sourceHistory = new URL(`${sessionPath}/history`, contract.baseUrl);
  const observation = observePage(page, "message-fork-real-bamboo");
  const scriptErrors: Error[] = [];
  page.on("pageerror", (error) => scriptErrors.push(error));

  await installSessionEntry(context, { ...contract, sessionId: sourceId! });
  try {
    await page.goto(contract.baseUrl.href);
    await assertBootstrap(observation);
    await assertLiveSocket(observation, contract.baseUrl.origin);
    const bootstrap = asRecord(observation.bootstrapDocuments.at(-1));
    const supportsFork = Array.isArray(bootstrap?.capabilities) &&
      bootstrap.capabilities.includes("http.session_message_fork.v1");
    if (process.env.LOTUS_REAL_REQUIRE_SESSION_MESSAGE_FORK === "1") {
      expect(supportsFork, "the tested Bamboo must advertise message fork").toBe(true);
    }

    const composer = page.getByRole("textbox", { name: "消息", exact: true });
    const send = page.getByRole("button", { name: "发送消息", exact: true });
    await expect(page.getByRole("heading", { name: sourceTitle, exact: true })).toBeVisible();
    const clientHistoryPath = `/api/v1/history/${encodeURIComponent(sourceId!)}`;
    await expect.poll(() => successfulResponse(observation, "GET", clientHistoryPath)).toBe(true);
    await composer.fill(contract.userMarker);
    await expect(send).toBeEnabled();
    await send.click();
    await assertRealAssistantRenderer(page, contract.assistantMarker);
    await expect.poll(() => hasTerminalFrame(observation, sourceId!)).toBe(true);
    await expect.poll(async () => persistedMarkerState(
      await fetchJson(sourceHistory), contract.userMarker, contract.assistantMarker,
    )).toMatchObject({ user: true, assistant: true });

    const source = asRecord(await fetchJson(sourceHistory));
    const sourceMessages = (source!.messages as unknown[]).map(asRecord);
    const anchorIndex = sourceMessages.findIndex((message) =>
      message?.role === "user" && message.content === contract.userMarker,
    );
    const anchorId = stringField(sourceMessages[anchorIndex], "id");
    expect(anchorId).toBeTruthy();
    expect(sourceMessages.slice(anchorIndex + 1)).toContainEqual(expect.objectContaining({
      role: "assistant", content: contract.assistantMarker,
    }));

    const forkPath = `${sessionPath}/fork`;
    const forkResponse = page.waitForResponse((response) =>
      response.request().method() === "POST" && new URL(response.url()).pathname === forkPath,
    );
    const action = page.locator(`[data-message-actions="${anchorId}"]`)
      .getByRole("button", { name: "从这里分叉", exact: true });
    await expect(action).toBeEnabled();
    await action.click();
    const response = await forkResponse;
    expect(response.request().postDataJSON()).toEqual({ up_to_message_id: anchorId });

    if (supportsFork) {
      expect(response.status()).toBe(201);
      const destination = asRecord(asRecord(await response.json())?.session);
      const destinationId = stringField(destination, "id");
      expect(destinationId).toBeTruthy();
      expect(destinationId).not.toBe(sourceId);
      expect(destination).toMatchObject({ kind: "root", root_session_id: destinationId });
      const destinationHistory = new URL(`/api/v1/sessions/${encodeURIComponent(destinationId!)}/history`, contract.baseUrl);
      const history = asRecord(await fetchJson(destinationHistory));
      const asTranscript = (messages: unknown[]) => messages.map((value) => {
        const message = asRecord(value);
        return { role: message?.role, content: message?.content };
      });
      expect(asTranscript(history!.messages as unknown[]))
        .toEqual(asTranscript(sourceMessages.slice(0, anchorIndex + 1)));
      await expect(page.getByRole("status").filter({ hasText: "已从这里分叉到新会话" })).toBeVisible();
      await expect(page.getByText(contract.assistantMarker, { exact: true })).toHaveCount(0);
      await assertSingleVisibleText(page, contract.userMarker, "the fork must show the selected message");
      const screenshot = testInfo.outputPath("forked-transcript.png");
      await page.screenshot({ path: screenshot });
      await testInfo.attach("forked transcript", { path: screenshot, contentType: "image/png" });

      const followUp = `${contract.userMarker}:fork-follow-up`;
      await composer.fill(followUp);
      await expect(send).toBeEnabled();
      await send.click();
      await assertRealAssistantRenderer(page, contract.assistantMarker);
      await expect.poll(() => hasTerminalFrame(observation, destinationId!)).toBe(true);
      await expect.poll(async () => persistedMarkerState(
        await fetchJson(destinationHistory), followUp, contract.assistantMarker,
      )).toMatchObject({ user: true, assistant: true });
    } else {
      expect(response.status()).toBe(404);
      expect(await response.text()).toBe("");
      await expect(page.getByRole("alert").filter({ hasText: "当前后端暂不支持会话分叉" })).toBeVisible();
      await assertRealAssistantRenderer(page, contract.assistantMarker);
    }

    expect(asRecord(await fetchJson(sourceHistory))?.messages).toEqual(source?.messages);
    expect(observation.requests.filter((request) =>
      request.method === "POST" && new URL(request.url).pathname === forkPath,
    )).toHaveLength(1);
    expect(scriptErrors).toEqual([]);
  } finally {
    await observation.stop();
  }
});

test("production Provider add discovers models, accepts custom IDs, and repairs defaults", async ({
  context,
  page,
}) => {
  const contract = readRuntimeContract();
  const apiKey = requiredEnvironment("LOTUS_REAL_PROVIDER_API_KEY");
  const providerLabel = "Lotus Provider picker E2E";
  const providerBaseUrl = "http://127.0.0.1:18080/v1";
  const instancesPath = "/api/v1/bamboo/settings/provider-instances";
  const configPath = "/api/v1/bamboo/config";
  const fetchModelsPath = "/api/v1/bamboo/provider-catalog/fetch-models";
  const selectedModel = "gpt-4o-mini";
  const customModel = "lotus-custom-model-e2e";
  const observation = observePage(page, "provider-add-real-bamboo");
  let createdId: string | undefined;

  const initialConfig = asRecord(
    await fetchJson(new URL(configPath, contract.baseUrl)),
  );
  const initialDefaults = asRecord(initialConfig?.defaults);
  const initialProviderDocument = asRecord(
    await fetchJson(new URL(instancesPath, contract.baseUrl)),
  );
  const initialDefaultId = stringField(
    initialProviderDocument,
    "default_provider_instance_id",
  );
  if (!initialDefaults || !initialDefaultId) {
    throw new Error("Real Bamboo provider defaults were not initialized");
  }

  const mutateJson = async (
    method: "POST" | "DELETE",
    path: string,
    body?: unknown,
  ): Promise<Response> => {
    const response = await fetch(new URL(path, contract.baseUrl), {
      method,
      ...(body === undefined
        ? {}
        : {
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) {
      throw new Error(
        `${method} ${path} returned ${response.status}: ${await response.text()}`,
      );
    }
    return response;
  };
  const readProviderDocument = async (): Promise<JsonRecord | null> =>
    asRecord(await fetchJson(new URL(instancesPath, contract.baseUrl)));
  const readCreatedConfig = async (): Promise<JsonRecord | null> => {
    const document = await readProviderDocument();
    const instances = Array.isArray(document?.instances)
      ? document.instances
      : [];
    const created = instances
      .map(asRecord)
      .find((instance) => stringField(instance, "id") === createdId);
    return asRecord(created?.config);
  };
  const runtimeModels = page.getByTestId("runtime-models-editor");
  const saveModel = async (expectedModel: string) => {
    const responsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "PUT" &&
        new URL(response.url()).pathname ===
          `${instancesPath}/${encodeURIComponent(createdId!)}`,
    );
    await runtimeModels.locator('[data-provider-action="models"]').click();
    expect((await responsePromise).ok()).toBe(true);
    await expect
      .poll(async () => stringField(await readCreatedConfig(), "model"))
      .toBe(expectedModel);
  };

  await installSessionEntry(context, contract);
  try {
    await page.goto(contract.baseUrl.href, { waitUntil: "domcontentloaded" });
    await expect(
      page.getByRole("textbox", { name: "消息", exact: true }),
    ).toBeVisible();
    await assertBootstrap(observation);
    await assertLiveSocket(observation, contract.baseUrl.origin);
    await page.getByRole("button", { name: "系统设置" }).click();
    const settings = settingsSurface(page);
    await expect(settings).toBeVisible();
    await selectSettingsCategory(settings, "providers", "提供方");
    await page.getByRole("button", { name: "新增", exact: true }).click();
    await page.locator('[data-provider-preset="custom"]').click();

    const providerType = page.getByRole("combobox", {
      name: "提供方类型",
    });
    await providerType.click();
    const selectContent = page.locator('[data-slot="select-content"]');
    await expect(selectContent).toBeVisible();
    const openAiOption = page.getByRole("option", {
      name: "OpenAI",
      exact: true,
    });
    await expect(openAiOption).toBeVisible();
    // Settings is a page, so verify the portaled option receives real pointer
    // input rather than comparing its z-index with the retired modal shell.
    await openAiOption.click();
    await expect(providerType).toHaveText("OpenAI");
    await expect(selectContent).toHaveCount(0);

    await settings.getByLabel("名称", { exact: true }).fill(providerLabel);
    await page.getByLabel("Base URL", { exact: true }).fill(providerBaseUrl);
    await page.getByLabel("API Key", { exact: true }).fill(apiKey);

    const createResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === instancesPath,
    );
    const discoveryRequestPromise = page.waitForRequest(
      (request) =>
        request.method() === "POST" &&
        new URL(request.url()).pathname === fetchModelsPath,
    );
    const discoveryResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === fetchModelsPath,
    );
    await settings
      .getByRole("button", { name: "保存并获取模型", exact: true })
      .click();

    const createResponse = await createResponsePromise;
    expect(createResponse.status()).toBe(201);
    const created = asRecord((await createResponse.json()) as unknown);
    createdId = stringField(created, "id");
    expect(createdId).toBeTruthy();
    expect(created).toMatchObject({
      type: "openai",
      label: providerLabel,
      enabled: true,
    });
    expect((await discoveryResponsePromise).ok()).toBe(true);
    expect((await discoveryRequestPromise).postDataJSON()).toEqual({
      provider: createdId,
    });
    await expect(
      page.getByText("实例已保存，并发现 1 个候选模型。勾选并保存后可用。", {
        exact: true,
      }),
    ).toBeVisible();

    expect(asRecord(created?.config)?.runtime_models).toEqual([]);
    await runtimeModels.getByRole("checkbox", { name: selectedModel, exact: true }).check();
    await runtimeModels.locator("summary").filter({ hasText: "此连接的默认模型" }).click();
    const modelInput = runtimeModels.getByRole("combobox", {
      name: "默认模型(可选)",
    });
    await modelInput.click();
    await expect(
      runtimeModels.getByRole("listbox", { name: "默认模型(可选)", exact: true })
        .getByRole("option", { name: selectedModel, exact: true }),
    ).toBeVisible();
    await modelInput.press("ArrowDown");
    await modelInput.press("Enter");
    await expect(modelInput).toHaveValue(selectedModel);
    await saveModel(selectedModel);
    expect((await readCreatedConfig())?.runtime_models).toEqual([selectedModel]);

    const createdRow = page.locator("li.provider-connection").filter({ hasText: providerLabel });
    await createdRow.locator("[data-provider-models]").click();
    await runtimeModels.getByRole("button", { name: "自定义 ID", exact: true }).click();
    await runtimeModels.getByRole("textbox", { name: "自定义模型 ID", exact: true }).fill(customModel);
    await runtimeModels.getByRole("button", { name: "添加模型", exact: true }).click();
    await modelInput.fill(customModel);
    await expect(modelInput).toHaveValue(customModel);
    await saveModel(customModel);
    expect((await readCreatedConfig())?.runtime_models).toEqual([selectedModel, customModel]);
    const storedConfig = await readCreatedConfig();
    expect(storedConfig?.api_key_configured).toBe(true);
    expect(storedConfig).not.toHaveProperty("api_key");
    expect(storedConfig).not.toHaveProperty("credential_change");
    expect(await page.locator("body").innerText()).not.toContain(apiKey);

    await expect(createdRow).toBeVisible();
    await expect(createdRow.getByRole("button", { name: "设为默认" })).toHaveCount(0);
    await expect(createdRow.getByText(/· 默认/)).toHaveCount(0);

    const chatProvider = page.getByRole("combobox", {
      name: "对话(必填)提供方",
    });
    await chatProvider.click();
    await page
      .getByRole("option", {
        name: providerLabel,
        exact: true,
      })
      .click();
    const chatModel = page.getByRole("combobox", {
      name: "对话(必填)模型",
    });
    await chatModel.fill(customModel);
    const initialDefaultsSaveRequestPromise = page.waitForRequest(
      (request) =>
        request.method() === "POST" &&
        new URL(request.url()).pathname === configPath,
    );
    const initialDefaultsSavePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === configPath,
    );
    await page
      .getByRole("button", { name: "保存偏好", exact: true })
      .click();
    expect((await initialDefaultsSavePromise).ok()).toBe(true);
    expect((await initialDefaultsSaveRequestPromise).postDataJSON()).toMatchObject({
      default_provider_instance: createdId,
      defaults: {
        chat: { provider: createdId, model: customModel },
      },
    });
    await expect(page.getByText("已保存", { exact: true })).toBeVisible();
    await expect
      .poll(async () =>
        stringField(
          await readProviderDocument(),
          "default_provider_instance_id",
        ),
      )
      .toBe(createdId);

    const createdPath = `${instancesPath}/${encodeURIComponent(createdId!)}`;
    const paired = Boolean(process.env.BAMBOO_E2E_CANDIDATE_DIR);
    if (paired) {
      const deletion = await fetch(new URL(createdPath, contract.baseUrl), {
        method: "DELETE",
        signal: AbortSignal.timeout(5_000),
      });
      expect(deletion.status).toBe(409);
      expect(await deletion.json()).toMatchObject({
        error: { code: "provider_instance_in_use" },
        reference_paths: ["/defaults/chat"],
      });
    } else {
      await mutateJson("DELETE", createdPath);
    }
    await selectSettingsCategory(settings, "general", "通用");
    await selectSettingsCategory(settings, "providers", "提供方");
    if (!paired) await expect(page.getByText(/提供方或模型偏好中有失效引用/)).toBeVisible();

    const repairProvider = page.getByRole("combobox", {
      name: "对话(必填)提供方",
    });
    await repairProvider.click();
    await page
      .getByRole("option", { name: /Lotus real Bamboo E2E/ })
      .click();
    const repairModel = page.getByRole("combobox", {
      name: "对话(必填)模型",
    });
    await repairModel.fill(selectedModel);
    const repairRequestPromise = page.waitForRequest(
      (request) =>
        request.method() === "POST" &&
        new URL(request.url()).pathname === configPath,
    );
    const repairResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === configPath,
    );
    await page
      .getByRole("button", { name: "保存偏好", exact: true })
      .click();
    expect((await repairResponsePromise).ok()).toBe(true);
    expect((await repairRequestPromise).postDataJSON()).toMatchObject({
      default_provider_instance: initialDefaultId,
      defaults: {
        chat: { provider: initialDefaultId, model: selectedModel },
      },
    });
    await expect(page.getByText("已保存", { exact: true })).toBeVisible();
    await expect(page.getByText(/提供方或模型偏好中有失效引用/)).toHaveCount(0);

    const repaired = await readProviderDocument();
    expect(stringField(repaired, "default_provider_instance_id")).toBe(
      initialDefaultId,
    );
    expect(asRecord(asRecord(repaired?.defaults)?.chat)).toMatchObject({
      provider: initialDefaultId,
      model: selectedModel,
    });
    if (paired) await mutateJson("DELETE", createdPath);

    await closeSettings(settings);
    await page.waitForLoadState("networkidle");
    await assertCleanPage(observation, contract.baseUrl.origin);
  } finally {
    await observation.stop();
    await mutateJson("POST", configPath, {
      defaults: initialDefaults,
      default_provider_instance: initialDefaultId,
      ...(initialConfig?.model_limits !== undefined
        ? { model_limits: initialConfig.model_limits }
        : {}),
    });
    const document = await readProviderDocument();
    const instances = Array.isArray(document?.instances)
      ? document.instances
      : [];
    const cleanupId = instances
      .map(asRecord)
      .find(
        (instance) =>
          stringField(instance, "id") === createdId ||
          stringField(instance, "label") === providerLabel,
      )?.id;
    if (typeof cleanupId === "string") {
      await mutateJson(
        "DELETE",
        `${instancesPath}/${encodeURIComponent(cleanupId)}`,
      );
    }
  }
});

test("production Jiandu settings manage and isolate real Project memory on desktop and phone", async ({
  browser,
}, testInfo) => {
  const contract = readRuntimeContract();
  const uiSessionId = requiredEnvironment("LOTUS_REAL_BAMBOO_UI_SESSION_ID");
  const otherSessionId = requiredEnvironment(
    "LOTUS_REAL_BAMBOO_OTHER_PROJECT_SESSION_ID",
  );
  const uiSessionTitle = "Lotus UI memory Project E2E";
  const otherSessionTitle = "Lotus other Project E2E";
  expect(new Set([contract.sessionId, uiSessionId, otherSessionId]).size).toBe(
    3,
  );

  for (const surface of JIANDU_SURFACES) {
    const idSuffix = `${surface.label}${uiSessionId.replaceAll("-", "")}`;
    const primaryToken = `uiprimary${idSuffix}`;
    const secondaryToken = `uisecondary${idSuffix}`;
    const primaryTitle = `UI ${surface.label} ${primaryToken}`;
    const secondaryTitle = `UI ${surface.label} ${secondaryToken}`;
    const primaryBody = `Only the UI Project can read ${primaryToken}.`;
    const secondaryBody = `Only the other Project can read ${secondaryToken}.`;
    const context = await browser.newContext({
      colorScheme: "dark",
      locale: "zh-CN",
      viewport: surface.viewport,
      isMobile: surface.phone,
      hasTouch: surface.phone,
    });
    await installSessionEntry(context, contract);
    const page = await context.newPage();
    const observation = observePage(page, `jiandu-${surface.label}`);

    try {
      await page.goto(new URL("/", contract.baseUrl).href, {
        waitUntil: "domcontentloaded",
      });
      await expect(
        page.getByRole("textbox", { name: "消息", exact: true }),
      ).toBeVisible();
      await assertBootstrap(observation);
      await assertLiveSocket(observation, contract.baseUrl.origin);

      await selectRootSession(page, surface.phone, uiSessionTitle);
      let settings = await openJianduSettings(
        page,
        surface.phone,
        uiSessionTitle,
      );
      if (surface.label === "desktop") {
        await expect(
          settings.getByText("没有匹配的项目记忆", { exact: true }),
          "the dedicated UI Project must begin without seeded memory",
        ).toBeVisible();
      }

      await createJianduMemory(page, settings, {
        title: primaryTitle,
        type: "参考",
        body: primaryBody,
        token: primaryToken,
      });
      await searchJiandu(page, settings, primaryToken, "活跃");
      let row = memoryRow(settings, primaryTitle);
      await expect(row).toHaveCount(1);
      await expect(row.getByText("活跃", { exact: true })).toBeVisible();
      await row
        .getByRole("button", { name: primaryTitle, exact: true })
        .click();
      let detail = page.getByRole("dialog", { name: primaryTitle });
      await expect(detail).toBeVisible();
      await expect(
        detail.getByText(primaryBody, { exact: true }),
      ).toBeVisible();
      await expect(detail.getByText("参考", { exact: true })).toBeVisible();
      await detail
        .getByRole("button", { name: "归档记忆", exact: true })
        .click();
      const archive = page.getByRole("dialog", {
        name: `归档“${primaryTitle}”？`,
      });
      await expect(archive).toBeVisible();
      await archive
        .getByRole("button", { name: "确认归档", exact: true })
        .click();
      await expect(archive).toHaveCount(0);
      await expect(detail).toHaveCount(0);
      await expect(
        settings.getByRole("button", { name: primaryTitle, exact: true }),
      ).toHaveCount(0);
      await expect(
        settings.getByText("没有匹配的项目记忆", { exact: true }),
      ).toBeVisible();

      await selectJianduOption(
        page,
        settings.getByRole("combobox", { name: "记忆状态", exact: true }),
        "已归档",
      );
      await expect(
        settings.getByRole("button", { name: primaryTitle, exact: true }),
        "changing the status draft must not query until Search is pressed",
      ).toHaveCount(0);
      await settings.getByRole("button", { name: "搜索", exact: true }).click();
      row = memoryRow(settings, primaryTitle);
      await expect(row).toHaveCount(1);
      await expect(row.getByText("已归档", { exact: true })).toBeVisible();
      await row
        .getByRole("button", { name: primaryTitle, exact: true })
        .click();
      detail = page.getByRole("dialog", { name: primaryTitle });
      await expect(
        detail.getByText(primaryBody, { exact: true }),
      ).toBeVisible();
      await expect(
        detail.getByRole("button", { name: "归档记忆", exact: true }),
      ).toHaveCount(0);
      await detail
        .getByRole("button", { name: "关闭详情", exact: true })
        .click();

      const screenshotPath = testInfo.outputPath(
        `jiandu-${surface.label}-archived.png`,
      );
      await page.screenshot({ path: screenshotPath, animations: "disabled" });
      await testInfo.attach(`Jiandu ${surface.label} archived Project memory`, {
        path: screenshotPath,
        contentType: "image/png",
      });

      await closeSettings(settings);
      await selectRootSession(page, surface.phone, otherSessionTitle);
      settings = await openJianduSettings(
        page,
        surface.phone,
        otherSessionTitle,
      );
      await createJianduMemory(page, settings, {
        title: secondaryTitle,
        type: "项目",
        body: secondaryBody,
        token: secondaryToken,
      });
      await searchJiandu(page, settings, secondaryToken, "活跃");
      row = memoryRow(settings, secondaryTitle);
      await expect(row).toHaveCount(1);
      await expect(row.getByText("活跃", { exact: true })).toBeVisible();
      await searchJiandu(page, settings, primaryToken, "已归档");
      await expect(
        settings.getByRole("button", { name: primaryTitle, exact: true }),
        "the other Project must not discover the UI Project token",
      ).toHaveCount(0);
      await expect(
        settings.getByText("没有匹配的项目记忆", { exact: true }),
      ).toBeVisible();

      await closeSettings(settings);
      await selectRootSession(page, surface.phone, uiSessionTitle);
      settings = await openJianduSettings(page, surface.phone, uiSessionTitle);
      await searchJiandu(page, settings, secondaryToken, "活跃");
      await expect(
        settings.getByRole("button", { name: secondaryTitle, exact: true }),
        "the UI Project must not discover the other Project token",
      ).toHaveCount(0);
      await expect(
        settings.getByText("没有匹配的项目记忆", { exact: true }),
      ).toBeVisible();
      await closeSettings(settings);

      await page.waitForLoadState("networkidle");
      expect(
        observation.responses.filter((response) => {
          const url = new URL(response.url);
          return (
            response.method === "POST" &&
            url.pathname === "/api/v1/tools/execute" &&
            response.status >= 200 &&
            response.status < 300
          );
        }).length,
        `${surface.label}: settings must complete native memory calls through Bamboo`,
      ).toBeGreaterThan(0);
      await assertCleanPage(observation, contract.baseUrl.origin);
    } finally {
      await observation.stop();
      await context.close();
    }
  }
});

// Keep this after the original chat test: its provider request count is an
// exact protocol assertion, while this scenario deliberately adds tool rounds.
test("production session modes keep Bypass confirmation distinct from Auto execution", async ({
  browser,
}, testInfo) => {
  const contract = readRuntimeContract();
  const toolMarker = "LOTUS_PERMISSION_TOOL_EXECUTED";
  const command = `printf '${toolMarker}'`;
  const toolCallId = "call_lotus_permission_e2e";
  const userMarker = `${contract.userMarker}:permission`;
  const assistantMarker = `${contract.assistantMarker}:permission`;
  const ruleId = `lotus-permission-${contract.sessionId}`;
  const sessions: { id: string; title: string; mode: "bypass" | "auto" }[] = [];
  let ruleCreated = false;

  const apiUrl = (pathname: string): URL => new URL(pathname, contract.baseUrl);
  const sessionUrl = (id: string, suffix = ""): URL =>
    apiUrl(`/api/v1/sessions/${encodeURIComponent(id)}${suffix}`);
  const mutate = async (
    url: URL,
    method: "POST" | "DELETE",
    body?: unknown,
  ): Promise<unknown> => {
    const response = await fetch(url, {
      method,
      ...(body === undefined
        ? {}
        : {
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
      signal: AbortSignal.timeout(10_000),
    });
    expect(response.ok, `${method} ${url.pathname}: ${response.status}`).toBe(true);
    const text = await response.text();
    return text ? (JSON.parse(text) as unknown) : null;
  };
  const currentMode = async (id: string): Promise<unknown> => {
    const document = asRecord(await fetchJson(sessionUrl(id)));
    return asRecord(document?.session)?.permission_mode;
  };
  const historyMessages = async (id: string): Promise<JsonRecord[]> => {
    const document = asRecord(await fetchJson(sessionUrl(id, "/history")));
    return (Array.isArray(document?.messages) ? document.messages : [])
      .map(asRecord)
      .filter((message): message is JsonRecord => message !== null);
  };
  const toolPayload = (message: JsonRecord): JsonRecord | null => {
    if (message.role !== "tool" || message.tool_call_id !== toolCallId ||
      message.tool_success !== true || typeof message.content !== "string") return null;
    try {
      return asRecord(JSON.parse(message.content) as unknown);
    } catch {
      // A recorded denial is plain text, not an executed Bash result.
      return null;
    }
  };
  const executedSafeCommand = (messages: JsonRecord[]): boolean =>
    hasExecutedPermissionCommand(messages, { toolCallId, command, marker: toolMarker });
  const permissionPromptSeen = (observation: PageObservation, id: string): boolean =>
    observation.webSockets.some((socket) =>
      socket.received.some((frame) => {
        const summary = summarizeFrame(frame);
        return (
          summary.channel === `agent.${id}` &&
          (summary.eventType === "need_clarification" ||
            summary.nestedEventType === "need_clarification")
        );
      }),
    );

  try {
    const memorySessionId = requiredEnvironment("LOTUS_REAL_BAMBOO_MEMORY_SESSION_ID");
    const projectSession = asRecord(await fetchJson(sessionUrl(memorySessionId)));
    const projectId = asRecord(projectSession?.session)?.project_id;
    expect(typeof projectId).toBe("string");
    for (const mode of ["bypass", "auto"] as const) {
      const title = `Lotus ${mode} permission E2E`;
      const document = asRecord(await mutate(apiUrl("/api/v1/sessions"), "POST", {
        title,
        title_generated: true,
        project_id: projectId,
        model: "gpt-4o-mini",
        model_ref: { provider: "e2e-openai", model: "gpt-4o-mini" },
      }));
      const session = asRecord(document?.session);
      const id = stringField(session, "id");
      expect(id).toBeTruthy();
      if (!id) throw new Error("The permission fixture needs a real session ID");
      sessions.push({ id, title, mode });
      expect(session).toMatchObject({ permission_mode: "default", project_id: projectId });
    }

    const policy = asRecord(await fetchJson(apiUrl("/api/v1/bamboo/permission/policy")));
    expect(Number.isSafeInteger(policy?.revision)).toBe(true);
    await mutate(apiUrl("/api/v1/bamboo/permission/rules"), "POST", {
      expected_revision: policy?.revision,
      rule: {
        id: ruleId,
        permission_type: "execute_command",
        effect: "always_ask",
        scope: "global",
        matcher: { id: ruleId, kind: "exact_resource", value: command },
        source: "user",
      },
    });
    ruleCreated = true;

    for (const surface of JIANDU_SURFACES) {
      const context = await browser.newContext({
        colorScheme: "dark",
        locale: "zh-CN",
        viewport: surface.viewport,
        isMobile: surface.phone,
        hasTouch: surface.phone,
      });
      await installSessionEntry(context, { ...contract, sessionId: sessions[0]!.id });
      const page = await context.newPage();
      let observation = observePage(page, `permission-${surface.label}`);
      let permissionFailure: unknown;
      const finishPermissionObservation = async () => {
        try {
          await observation.stop();
        } catch (cleanupError) {
          if (permissionFailure !== undefined && permissionFailure !== cleanupError) {
            throw new AggregateError([permissionFailure, cleanupError], "Permission acceptance and observer cleanup both failed");
          }
          throw cleanupError;
        } finally {
          await context.close();
        }
      };
      const modeControl = page.getByRole("combobox", { name: /^权限模式 · .+$/ });
      const reloadPermissionPage = async (label: string): Promise<void> => {
        await page.waitForLoadState("networkidle");
        // The existing transport gate requires one socket per document, not
        // one across deliberate reloads. Verify each document before moving on.
        await observation.stop();
        await assertCleanPage(observation, contract.baseUrl.origin);
        observation = observePage(page, `permission-${surface.label}-${label}`, { nextDocument: true });
        await page.reload({ waitUntil: "domcontentloaded" });
        await assertBootstrap(observation);
        await assertLiveSocket(observation, contract.baseUrl.origin);
      };
      try {
        await page.goto(apiUrl("/").href, { waitUntil: "domcontentloaded" });
        await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible();
        await assertBootstrap(observation);
        await assertLiveSocket(observation, contract.baseUrl.origin);

        for (const session of sessions) {
          await selectRootSession(page, surface.phone, session.title);
          // Entry also synchronizes model metadata. Its completed write must
          // be reflected in the permission revision before a settled UI edit.
          await page.waitForLoadState("networkidle");
          await expect(modeControl).toBeEnabled();
          const modeLabel = session.mode === "auto" ? "不再询问" : "仅强制确认";
          if (surface.label === "desktop") {
            await expect(modeControl).toHaveText("按需确认");
            const detailResponse = await fetch(sessionUrl(session.id), {
              signal: AbortSignal.timeout(5_000),
            });
            expect(detailResponse.ok).toBe(true);
            const expectedEtag = detailResponse.headers.get("etag");
            expect(expectedEtag).toMatch(/^"\d+"$/);
            const patched = page.waitForResponse((response) =>
              response.request().method() === "PATCH" &&
              new URL(response.url()).pathname === sessionUrl(session.id).pathname &&
              asRecord(response.request().postDataJSON())?.permission_mode === session.mode,
            );
            await modeControl.click();
            await page.getByRole("option", { name: modeLabel, exact: true }).click();
            if (session.mode === "auto") {
              const confirmation = page.getByRole("dialog", { name: "允许这个会话跳过所有确认？", exact: true });
              await expect(confirmation).toBeVisible();
              expect(await currentMode(session.id)).toBe("default");
              await expect(confirmation.getByRole("button", { name: "取消", exact: true })).toBeFocused();
              await confirmation.getByRole("button", { name: "跳过所有确认", exact: true }).click();
            }
            const patchResponse = await patched;
            expect(patchResponse.ok(), `permission PATCH returned ${patchResponse.status()}`).toBe(true);
            expect(patchResponse.request().postDataJSON()).toEqual({ permission_mode: session.mode });
            expect(patchResponse.request().headers()["if-match"]).toBe(expectedEtag);
          }
          await expect(modeControl).toHaveText(modeLabel);
          expect(await currentMode(session.id)).toBe(session.mode);

          if (surface.phone && session.mode === "auto") {
            await modeControl.click();
            await page.getByRole("option", { name: "按需确认", exact: true }).click();
            await expect.poll(() => currentMode(session.id)).toBe("default");
            await expect(modeControl).toBeEnabled();
            await modeControl.click();
            await page.getByRole("option", { name: "不再询问", exact: true }).click();
            let confirmation = page.getByRole("dialog", { name: "允许这个会话跳过所有确认？", exact: true });
            await expect(confirmation).toBeVisible();
            await confirmation.getByRole("button", { name: "取消", exact: true }).press("Enter");
            await expect(confirmation).toHaveCount(0);
            await expect(modeControl).toHaveText("按需确认");
            expect(await currentMode(session.id)).toBe("default");
            await modeControl.click();
            await page.getByRole("option", { name: "不再询问", exact: true }).click();
            confirmation = page.getByRole("dialog", { name: "允许这个会话跳过所有确认？", exact: true });
            await confirmation.getByRole("button", { name: "跳过所有确认", exact: true }).click();
            await expect(modeControl).toHaveText("不再询问");
            await expect.poll(() => currentMode(session.id)).toBe("auto");
          }

          if (surface.label === "desktop") {
            await page.getByRole("textbox", { name: "消息", exact: true }).fill(userMarker);
            await page.getByRole("button", { name: "发送消息", exact: true }).click();
            if (session.mode === "bypass") {
              const pendingUrl = sessionUrl(session.id, "/respond/pending");
              await expect.poll(async () =>
                asRecord(await fetchJson(pendingUrl))?.has_pending_question,
              ).toBe(true);
              const pending = asRecord(await fetchJson(pendingUrl));
              expect(pending).toMatchObject({
                has_pending_question: true,
                interaction_kind: "permission",
                tool_name: "exec_command",
                permission_request: {
                  reason_code: "configured_always_ask",
                  bypass_requested: true,
                  auto_approve_requested: false,
                  resource: command,
                  matched_rule: { id: ruleId, effect: "always_ask" },
                },
              });
              await expect.poll(() => permissionPromptSeen(observation, session.id)).toBe(true);
              const messages = await historyMessages(session.id);
              expect(executedSafeCommand(messages)).toBe(false);
              const placeholder = messages.map(toolPayload).find((payload) => payload !== null);
              expect(placeholder).toMatchObject({
                status: "awaiting_permission_approval",
                resource: command,
                permission_request: { reason_code: "configured_always_ask" },
              });
              expect(placeholder?.stdout).toBeUndefined();
              expect(placeholder?.output).toBeUndefined();
              expect(placeholder?.exit_code).toBeUndefined();
              expect(messages.some((message) => message.content === assistantMarker)).toBe(false);
            } else {
              await expect.poll(async () => {
                const messages = await historyMessages(session.id);
                return executedSafeCommand(messages) && messages.some((message) =>
                  message.role === "assistant" && message.content === assistantMarker,
                );
              }).toBe(true);
              await expect.poll(() => hasTerminalFrame(observation, session.id)).toBe(true);
              expect(asRecord(await fetchJson(sessionUrl(session.id, "/respond/pending"))))
                .toMatchObject({ has_pending_question: false });
              expect(permissionPromptSeen(observation, session.id)).toBe(false);
              await expect(page.getByText(assistantMarker, { exact: true })).toBeVisible();
            }
          }

          const screenshotPath = testInfo.outputPath(`permission-${surface.label}-${session.mode}.png`);
          await page.screenshot({ path: screenshotPath, animations: "disabled" });
          await testInfo.attach(`${surface.label} ${modeLabel} authoritative mode`, {
            path: screenshotPath,
            contentType: "image/png",
          });
          if (surface.label === "desktop" && session.mode === "bypass") {
            // The existing forced-confirmation dialog intentionally blocks
            // navigation. After proving and capturing the wait, deny only this
            // fixture's exact request through the canonical endpoint. Approval
            // card response routing is a separate migration slice.
            const pending = asRecord(await fetchJson(sessionUrl(session.id, "/respond/pending")));
            const request = asRecord(pending?.permission_request);
            expect(request?.request_id).toBe(toolCallId);
            expect(typeof request?.request_generation).toBe("string");
            await mutate(sessionUrl(session.id, "/permission-decisions"), "POST", {
              request_id: request?.request_id,
              request_generation: request?.request_generation,
              decision: "deny_once",
            });
            await expect.poll(async () =>
              asRecord(await fetchJson(sessionUrl(session.id, "/respond/pending")))?.has_pending_question,
            ).toBe(false);
            expect(executedSafeCommand(await historyMessages(session.id))).toBe(false);
            await reloadPermissionPage("after-fixture-denial");
            await expect(modeControl).toHaveText("仅强制确认");
            await expect(page.getByRole("dialog", { name: "需要你确认", exact: true })).toHaveCount(0);
            await expect(page.locator("[data-clarification]")).toHaveCount(0);
          }
        }

        await reloadPermissionPage("persisted-modes");
        // Select each persisted session through the visible UI after reload;
        // session restoration itself is a separate contract. Each mode must
        // still match authoritative detail, never browser-persisted mode data.
        await selectRootSession(page, surface.phone, sessions[1]!.title);
        await expect(modeControl).toHaveText("不再询问");
        await selectRootSession(page, surface.phone, sessions[0]!.title);
        await expect(modeControl).toHaveText("仅强制确认");
        expect(await currentMode(sessions[0]!.id)).toBe("bypass");
        expect(await currentMode(sessions[1]!.id)).toBe("auto");
        await page.waitForLoadState("networkidle");
        await assertCleanPage(observation, contract.baseUrl.origin);
      } catch (error) {
        permissionFailure = error;
        const screenshotPath = testInfo.outputPath(`permission-${surface.label}-failure.png`);
        await page.screenshot({ path: screenshotPath, animations: "disabled" });
        await testInfo.attach(`${surface.label} permission failure`, {
          path: screenshotPath,
          contentType: "image/png",
        });
        throw error;
      } finally {
        await finishPermissionObservation();
      }
    }
  } finally {
    // These IDs were created by this test inside the harness's private data
    // root. Stop the waiting fixture without exercising unrelated card routing.
    for (const session of sessions) {
      const stop = await fetch(sessionUrl(session.id, "/stop"), {
        method: "POST",
        signal: AbortSignal.timeout(10_000),
      });
      // Completed or suspended runners may no longer have a cancel token.
      expect([200, 404]).toContain(stop.status);
      await mutate(sessionUrl(session.id), "DELETE");
    }
    if (ruleCreated) {
      const policy = asRecord(await fetchJson(apiUrl("/api/v1/bamboo/permission/policy")));
      const deleteUrl = apiUrl(`/api/v1/bamboo/permission/rules/${encodeURIComponent(ruleId)}`);
      deleteUrl.searchParams.set("expected_revision", String(policy?.revision));
      await mutate(deleteUrl, "DELETE");
    }
  }
});

test("production Project Dream uses the real Project assigned to the session", async ({ page }, testInfo) => {
  const baseUrl = new URL(requiredEnvironment("LOTUS_REAL_BAMBOO_BASE_URL"));
  const projectPath = requiredEnvironment("LOTUS_REAL_BAMBOO_DREAM_PROJECT_PATH");
  const unassignedId = requiredEnvironment("LOTUS_REAL_BAMBOO_SESSION_ID");
  const title = "Lotus Project Dream E2E";
  const url = (route: string) => new URL(`/api/v1/${route}`, baseUrl).href;
  const createProject = await page.request.post(url("projects"), { data: { name: title, project_path: projectPath } });
  expect(createProject.status()).toBe(201);
  const projectId = stringField(asRecord(await createProject.json()), "id");
  const createSession = await page.request.post(url("sessions"), { data: {
    title, title_generated: true, project_id: projectId,
    model: "gpt-4o-mini", model_ref: { provider: "e2e-openai", model: "gpt-4o-mini" },
  } });
  expect(createSession.status()).toBe(201);
  const assigned = asRecord(asRecord(await createSession.json())?.session);
  const sessionId = stringField(assigned, "id");
  const unassignedResponse = await page.request.get(url(`sessions/${encodeURIComponent(unassignedId)}`));
  expect(unassignedResponse.ok()).toBe(true);
  const unassigned = asRecord(asRecord(await unassignedResponse.json())?.session);
  const unassignedTitle = stringField(unassigned, "title");
  if (!projectId || !sessionId || !unassignedTitle) throw new Error("The Dream acceptance needs both real Session fixtures");
  expect(assigned?.project_id).toBe(projectId);
  expect(unassigned?.project_id ?? null).toBeNull();

  await installSessionEntry(page.context(), { baseUrl, sessionId });
  await page.addInitScript(() => localStorage.setItem("lotus_ui_locale_v1", "en-US"));
  await page.goto(baseUrl.href);
  const banner = page.getByRole("banner");
  const more = banner.getByRole("button", { name: "More", exact: true });
  const action = page.getByRole("menuitem", { name: "Run Project Dream", exact: true });
  await expect(banner.getByRole("heading", { name: title, exact: true })).toBeVisible();
  const run = async () => {
    const requestPath = `/api/v1/sessions/${encodeURIComponent(sessionId)}/project-dream/run`;
    const responsePromise = page.waitForResponse((response) => response.request().method() === "POST"
      && new URL(response.url()).pathname === requestPath);
    await action.click();
    const response = await responsePromise;
    const result = asRecord(await response.json());
    expect(response.ok(), JSON.stringify(result)).toBe(true);
    return result;
  };
  await more.click();
  await expect(action).toBeEnabled();
  await testInfo.attach("real-project-dream-action", { body: await page.screenshot({ animations: "disabled" }), contentType: "image/png" });
  const generated = await run();
  expect(generated).toMatchObject({ success: true, session_id: sessionId, project_id: projectId, dream_generated: true });
  expect(numberField(generated, "notebook_chars")).toBeGreaterThan(0);
  await expect(page.getByText("Project Dream updated", { exact: true })).toBeVisible();

  await more.click();
  const unchanged = await run();
  expect(unchanged).toMatchObject({ success: true, session_id: sessionId, project_id: projectId, dream_generated: false });
  await expect(page.getByText("No Project Dream update was needed", { exact: true })).toBeVisible();
  await testInfo.attach("real-project-dream-receipts", {
    body: JSON.stringify({ generated, unchanged }), contentType: "application/json",
  });

  await page.locator('[data-slot="sidebar"]').getByRole("button", { name: unassignedTitle, exact: true }).click();
  await expect(banner.getByRole("heading", { name: unassignedTitle, exact: true })).toBeVisible();
  await more.click();
  await expect(page.getByRole("menu")).toBeVisible();
  await expect(action).toHaveCount(0);
});

// Keep this last in this suite because it changes persisted MCP settings and
// restarts the lane's Bamboo process.
test("MCP JSON import merges, replaces, rolls back and survives a real restart", async ({ browser }, testInfo) => {
  const contract = readRuntimeContract();
  const importPath = "/api/v1/mcp/servers/import";
  const secret = "synthetic-lotus-mcp-credential-never-persist-in-browser";
  const stdio = (key: string): JsonRecord => ({
    command: "python3",
    args: ["/usr/local/libexec/lotus-real-bamboo-provider.py", "--mcp-stdio"],
    env: { [key]: secret },
  });
  const initial = { mcpServers: {
    "lotus-import-keep": stdio("KEEP_TOKEN"),
    "lotus-import-update": { ...stdio("OLD_TOKEN"), enabled: false },
  } };
  const merged = { mcpServers: {
    "lotus-import-update": { ...stdio("NEW_TOKEN"), enabled: false },
    "lotus-import-map-http": {
      url: "http://127.0.0.1:1/mcp", transport_kind: "streamable_http", disabled: true,
      headers: { Authorization: `Bearer ${secret}` },
    },
    "lotus-import-http": {
      url: "http://127.0.0.1:1/mcp", transport_kind: "streamable_http", enabled: false,
      headers: [{ name: "Authorization", value: `Bearer ${secret}` }],
    },
  } };
  const final = { mcpServers: { "lotus-import-final": stdio("PERSISTED_TOKEN") } };
  const fetchDocument = async (origin: string, pathname: string): Promise<JsonRecord> => {
    const response = await fetch(new URL(pathname, origin), { signal: AbortSignal.timeout(10_000) });
    expect(response.ok, `MCP read returned ${response.status}`).toBe(true);
    const document = asRecord(await response.json());
    expect(document).not.toBeNull();
    return document!;
  };
  const readServers = async (origin: string): Promise<JsonRecord[]> => {
    const document = await fetchDocument(origin, "/api/v1/mcp/servers");
    expect(Array.isArray(document.servers)).toBe(true);
    return (document.servers as unknown[]).map((entry) => {
      const record = asRecord(entry);
      expect(record).not.toBeNull();
      return record!;
    }).sort((a, b) => String(a.id).localeCompare(String(b.id)));
  };
  const openMcp = async (page: Page, phone: boolean): Promise<Locator> => {
    const sidebar = await openSidebar(page, phone);
    await sidebar.getByRole("button", { name: "系统设置", exact: true }).click();
    const settings = settingsSurface(page);
    await expect(settings).toBeVisible();
    await selectSettingsCategory(settings, "mcp", "MCP");
    await expect(settings.getByRole("button", { name: "添加应用", exact: true })).toBeEnabled();
    return settings;
  };
  const importDialog = (page: Page): Locator => page.getByRole("dialog", { name: "导入 MCP JSON", exact: true });
  const openImport = async (page: Page, settings: Locator): Promise<Locator> => {
    await settings.getByRole("button", { name: "添加应用", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "导入 JSON", exact: true }).click();
    const dialog = importDialog(page);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("radio", { name: "Merge（按 ID 合并）", exact: true })).toBeChecked();
    return dialog;
  };
  const row = (page: Page, settings: Locator, id: string): Locator => settings.locator("li").filter({
    has: page.getByText(id, { exact: true }),
  });
  const capture = async (page: Page, name: string): Promise<void> => {
    const screenshotPath = testInfo.outputPath(`mcp-${name}.png`);
    await page.screenshot({ path: screenshotPath, animations: "disabled" });
    await testInfo.attach(`MCP ${name}`, { path: screenshotPath, contentType: "image/png" });
  };
  const assertNoBrowserSecrets = async (page: Page): Promise<void> => {
    const storage = await page.evaluate(() => {
      const state = globalThis as unknown as {
        localStorage: Record<string, string>;
        sessionStorage: Record<string, string>;
      };
      return JSON.stringify([Object.entries(state.localStorage), Object.entries(state.sessionStorage)]);
    });
    expect(storage).not.toContain(secret);
    expect(storage).not.toContain("mcpServers");
  };
  const submit = async (page: Page, document: { mcpServers: JsonRecord }, mode: "merge" | "replace", status = 200): Promise<JsonRecord> => {
    const responsePromise = page.waitForResponse((response) =>
      new URL(response.url()).pathname === importPath && response.request().method() === "POST",
    );
    await importDialog(page).getByRole("button", { name: "导入", exact: true }).click();
    const response = await responsePromise;
    expect(response.status()).toBe(status);
    expect(response.request().postDataJSON()).toEqual({ ...document, mode });
    const result = asRecord(await response.json());
    expect(result).not.toBeNull();
    if (status === 200) {
      const dialog = importDialog(page);
      await expect(dialog.getByText("导入已完成", { exact: true })).toBeVisible();
      await expect(dialog.getByText(`新增 ${result!.added} · 更新 ${result!.updated} · 删除 ${result!.removed}`, { exact: true })).toBeVisible();
      await dialog.getByRole("button", { name: "完成", exact: true }).click();
      await expect(dialog).toHaveCount(0);
    }
    return result!;
  };
  const readyWithTool = async (page: Page, settings: Locator, origin: string, id: string): Promise<void> => {
    await expect.poll(async () => (await readServers(origin)).find((server) => server.id === id)?.status).toBe("ready");
    const serverRow = row(page, settings, id);
    await expect(serverRow.getByText("已连接", { exact: true })).toBeVisible();
    await serverRow.getByRole("button", { name: "1 个工具", exact: true }).click();
    await expect(serverRow.getByText("import_probe", { exact: true })).toBeVisible();
    const tools = await fetchDocument(origin, `/api/v1/mcp/servers/${id}/tools`);
    expect(tools.tools).toEqual([expect.objectContaining({ server_id: id, original_name: "import_probe" })]);
    await assertNoBrowserSecrets(page);
  };

  expect(await readServers(contract.baseUrl.origin)).toEqual([]);
  const context = await browser.newContext({ viewport: { width: 1_440, height: 900 }, locale: "zh-CN", colorScheme: "dark" });
  await installSessionEntry(context, contract);
  const page = await context.newPage();
  const observation = observePage(page, "mcp-desktop-before-restart");
  const postCount = (): number => observation.requests.filter((request) =>
    request.method === "POST" && new URL(request.url).pathname === importPath,
  ).length;
  try {
    await page.goto(contract.baseUrl.href);
    await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible();
    await assertBootstrap(observation);
    await assertLiveSocket(observation, contract.baseUrl.origin);
    const settings = await openMcp(page, false);
    let dialog = await openImport(page, settings);
    await expect(dialog.getByRole("alert")).toHaveCount(0);
    for (const [name, buffer] of [["empty.json", Buffer.alloc(0)], ["whitespace.json", Buffer.from(" \n\t")]] as const) {
      await dialog.getByLabel("选择 JSON 文件", { exact: true }).setInputFiles({ name, mimeType: "application/json", buffer });
      await expect(dialog.getByRole("alert")).toContainText("完整 JSON 配置");
      await expect(dialog.getByRole("button", { name: "导入", exact: true })).toBeDisabled();
      expect(postCount()).toBe(0);
    }
    for (const id of ["scope/server", "x?y", "x#y", "..", "../../sessions/session-fixture", "encoded%2Fid"]) {
      await dialog.getByRole("textbox", { name: "MCP JSON 配置", exact: true }).fill(JSON.stringify({
        mcpServers: { [id]: { ...stdio("INVALID_ID_TOKEN"), enabled: false } },
      }));
      await expect(dialog.getByRole("alert")).toContainText("服务器 ID");
      await expect(dialog.getByRole("alert")).not.toContainText(secret);
      await expect(dialog.getByRole("button", { name: "导入", exact: true })).toBeDisabled();
      expect(postCount()).toBe(0);
    }
    for (const entry of [
      { url: "http://127.0.0.1:1/sse", transport_kind: "sse", headers: { Authorization: secret } },
      { transport: { type: "sse", url: "http://127.0.0.1:1/sse", headers: [{ name: "Authorization", value: secret }] } },
    ]) {
      await dialog.getByRole("textbox", { name: "MCP JSON 配置", exact: true }).fill(JSON.stringify({ mcpServers: { retired: entry } }));
      await expect(dialog.getByRole("alert")).toBeVisible();
      await expect(dialog.getByRole("alert")).not.toContainText(secret);
      await expect(dialog.getByRole("button", { name: "导入", exact: true })).toBeDisabled();
      expect(postCount()).toBe(0);
    }
    expect(await readServers(contract.baseUrl.origin)).toEqual([]);
    await dialog.getByRole("textbox", { name: "MCP JSON 配置", exact: true }).fill(JSON.stringify(initial, null, 2));
    await expect(dialog.getByText("lotus-import-keep", { exact: true })).toBeVisible();
    expect(await submit(page, initial, "merge")).toMatchObject({ mode: "merge", added: 2, updated: 0, removed: 0 });
    await readyWithTool(page, settings, contract.baseUrl.origin, "lotus-import-keep");

    dialog = await openImport(page, settings);
    await dialog.getByLabel("选择 JSON 文件", { exact: true }).setInputFiles({
      name: "mcp-import.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(merged)),
    });
    await expect(dialog.getByText("lotus-import-http", { exact: true })).toBeVisible();
    await capture(page, "desktop-file-merge-preview");
    expect(await submit(page, merged, "merge")).toMatchObject({ mode: "merge", added: 2, updated: 1, removed: 0 });
    const afterMerge = await readServers(contract.baseUrl.origin);
    expect(afterMerge.map((server) => server.id)).toEqual(["lotus-import-http", "lotus-import-keep", "lotus-import-map-http", "lotus-import-update"]);
    const updated = asRecord(afterMerge.find((server) => server.id === "lotus-import-update")?.config);
    expect(asRecord(updated?.transport)?.env).toEqual({ NEW_TOKEN: true });
    for (const id of ["lotus-import-map-http", "lotus-import-http"]) {
      const server = afterMerge.find((entry) => entry.id === id)!;
      expect(server.enabled).toBe(false);
      const transport = asRecord(asRecord(server.config)?.transport);
      expect(["streamable_http", "streamablehttp"]).toContain(transport?.type);
      expect(transport?.headers).toEqual([{ name: "Authorization", configured: true }]);
    }
    await expect(row(page, settings, "lotus-import-http").getByText("远程 HTTP", { exact: true })).toBeVisible();
    await capture(page, "desktop-merged-runtime");
    expect(postCount()).toBe(2);

    dialog = await openImport(page, settings);
    const input = dialog.getByRole("textbox", { name: "MCP JSON 配置", exact: true });
    await input.fill(`{"mcpServers": invalid-${secret}}`);
    await expect(dialog.getByRole("alert")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "导入", exact: true })).toBeDisabled();
    expect(postCount()).toBe(2);
    const rejected = { mcpServers: { "lotus-import-broken": {
      ...stdio("REJECTED_TOKEN"), command: "/lotus-mcp-intentionally-missing",
    } } };
    await input.fill(JSON.stringify(rejected));
    await dialog.getByRole("radio", { name: "Replace（替换全部）", exact: true }).check();
    const confirmation = dialog.getByRole("checkbox", { name: "我确认使用当前配置替换，并删除以上服务器", exact: true });
    for (const server of afterMerge) await expect(dialog.getByText(String(server.id), { exact: true })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "导入", exact: true })).toBeDisabled();
    await confirmation.check();
    await input.fill(`${JSON.stringify(rejected)} `);
    await expect(confirmation).not.toBeChecked();
    await expect(dialog.getByRole("button", { name: "导入", exact: true })).toBeDisabled();
    await confirmation.check();
    // This pinned Bamboo maps failed pre-commit runtime staging to HTTP 500.
    // The UI reconciles the authoritative list, proves the replacement did not
    // take effect, and permits a new import intent without replaying the write.
    const rejection = await submit(page, rejected, "replace", 500);
    expect(asRecord(rejection.error)?.message).toContain("MCP runtime initialization failed before commit; retaining last-known-good generation");
    await expect(dialog.getByRole("alert")).toBeVisible();
    await expect(dialog.getByRole("alert")).toContainText("本次配置没有生效");
    await expect(dialog.getByRole("alert")).not.toContainText(secret);
    await expect(dialog.getByRole("button", { name: "导入", exact: true })).toBeDisabled();
    expect((await readServers(contract.baseUrl.origin)).map((server) => server.config)).toEqual(afterMerge.map((server) => server.config));
    expect((await readServers(contract.baseUrl.origin)).find((server) => server.id === "lotus-import-keep")?.status).toBe("ready");
    expect(postCount()).toBe(3);
    await capture(page, "desktop-rejected-import-preserves-config");

    await input.fill(JSON.stringify(final));
    await expect(confirmation).not.toBeChecked();
    await confirmation.check();
    expect(await submit(page, final, "replace")).toMatchObject({ mode: "replace", added: 1, updated: 0, removed: 4 });
    await readyWithTool(page, settings, contract.baseUrl.origin, "lotus-import-final");
    expect((await readServers(contract.baseUrl.origin)).map((server) => server.id)).toEqual(["lotus-import-final"]);
    expect(postCount()).toBe(4);
    await capture(page, "desktop-replaced-runtime");
    await page.waitForLoadState("networkidle");
    const expectedError = { method: "POST", url: new URL(importPath, contract.baseUrl).href, status: 500 };
    expect(observation.responses.filter((response) => response.status >= 400)).toEqual([expectedError]);
    expect(observation.consoleErrors).toEqual(["Failed to load resource: the server responded with a status of 500 (Internal Server Error)"]);
    // Assert the one intentional rejection first; all existing network, origin,
    // page-error and one-WebSocket guards remain strict for everything else.
    await assertCleanPage({ ...observation, responses: observation.responses.filter((response) => response.status < 400), consoleErrors: [] }, contract.baseUrl.origin);
  } catch (error) {
    await capture(page, "desktop-failure");
    throw error;
  } finally {
    await observation.stop();
    await context.close();
  }

  const restart = await restartRealBamboo(contract.baseUrl.origin);
  await expect.poll(async () => {
    try { return (await fetch(new URL("/readyz", restart.baseUrl), { signal: AbortSignal.timeout(2_000) })).ok; }
    catch { return false; }
  }).toBe(true);
  await testInfo.attach("MCP real restart evidence", {
    body: JSON.stringify({
      startedBefore: restart.startedBefore, startedAfter: restart.startedAfter,
      origin: restart.baseUrl.origin, loopbackOnly: true, namespacePreserved: true,
    }),
    contentType: "application/json",
  });
  const restartedServers = await readServers(restart.baseUrl.origin);
  expect(restartedServers.map((server) => server.id)).toEqual(["lotus-import-final"]);
  expect(asRecord(asRecord(restartedServers[0]!.config)?.transport)).toMatchObject({
    type: "stdio", env: { PERSISTED_TOKEN: true },
  });
  const phoneContext = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "zh-CN", colorScheme: "dark" });
  const restartedContract = { ...contract, baseUrl: restart.baseUrl };
  await installSessionEntry(phoneContext, restartedContract);
  const phone = await phoneContext.newPage();
  const phoneObservation = observePage(phone, "mcp-phone-after-restart");
  try {
    await phone.goto(restart.baseUrl.href);
    await expect(phone.getByRole("textbox", { name: "消息", exact: true })).toBeVisible();
    await assertBootstrap(phoneObservation);
    await assertLiveSocket(phoneObservation, restart.baseUrl.origin);
    const settings = await openMcp(phone, true);
    await readyWithTool(phone, settings, restart.baseUrl.origin, "lotus-import-final");
    await capture(phone, "phone-persisted-runtime-after-restart");
    const dialog = await openImport(phone, settings);
    await dialog.getByRole("textbox", { name: "MCP JSON 配置", exact: true }).fill(JSON.stringify(initial, null, 2));
    await dialog.getByRole("radio", { name: "Replace（替换全部）", exact: true }).check();
    await expect(dialog.getByText("lotus-import-final", { exact: true })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "导入", exact: true })).toBeDisabled();
    await capture(phone, "phone-replace-confirmation");
    await dialog.getByRole("button", { name: "取消", exact: true }).press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(settings.getByRole("button", { name: "添加应用", exact: true })).toBeFocused();
    expect(phoneObservation.requests.filter((request) => request.method === "POST" && new URL(request.url).pathname === importPath)).toEqual([]);
    await assertNoBrowserSecrets(phone);
    await phone.waitForLoadState("networkidle");
    await assertCleanPage(phoneObservation, restart.baseUrl.origin);
    expect(phoneObservation.requests.filter((request) => request.resourceType === "document")).toHaveLength(1);
  } catch (error) {
    await capture(phone, "phone-failure");
    throw error;
  } finally {
    await phoneObservation.stop().finally(() => phoneContext.close());
  }
});
