import { describe, expect, it } from "vitest";
import {
  findProviderSnapshotRelationIssues,
  getRuntimeModelIds,
  parseProviderInstancesConfig,
  ProviderSnapshotValidationError,
  resolveNewChatModelRef,
} from "./providerConfig";

const validPayload = () => ({
  default_provider_instance_id: "work",
  instances: [
    {
      id: "work",
      type: "openai",
      label: "Work",
      enabled: true,
      config: { api_key_configured: true, reasoning_effort: "high", custom: true },
    },
  ],
  defaults: {
    chat: { provider: "work", model: "gpt-5.6-sol", reasoning_effort: "high" },
    fast: { provider: "work", model: "gpt-5.6-luna", reasoning_effort: "low" },
  },
  features: { provider_model_ref: true },
});

it("keeps only credential presence in provider snapshots", () => {
  const payload = validPayload();
  Object.assign(payload.instances[0].config, { api_key: "unexpected-secret", api_key_encrypted: "unexpected-ciphertext" });
  const snapshot = parseProviderInstancesConfig(payload);
  expect(snapshot.instances[0].config).toEqual({ api_key_configured: true, reasoning_effort: "high", custom: true });
  Object.assign(payload.instances[0].config, { api_key: "" });
  expect(parseProviderInstancesConfig(payload).instances[0].config).not.toHaveProperty("api_key");
});

describe("runtime model admission", () => {
  it("admits a Work review model only for its exact saved account", () => {
    const payload = validPayload();
    const review = { provider: "work", model: "work-review-only", reasoning_effort: "none" };
    const snapshot = parseProviderInstancesConfig({
      ...payload,
      defaults: { ...payload.defaults, work_review: review },
    });
    expect(getRuntimeModelIds(snapshot.instances[0], snapshot.defaults)).toContain("work-review-only");
    const alias = parseProviderInstancesConfig({
      ...payload,
      defaults: { ...payload.defaults, work_review: { ...review, provider: "openai" } },
    });
    expect(getRuntimeModelIds(alias.instances[0], alias.defaults)).not.toContain("work-review-only");
    snapshot.instances[0].config.runtime_models = [];
    expect(getRuntimeModelIds(snapshot.instances[0], snapshot.defaults)).toEqual([]);
  });

  it("seeds legacy admission only from configured models and matching defaults", () => {
    const snapshot = parseProviderInstancesConfig({
      ...validPayload(),
      defaults: {
        ...validPayload().defaults,
        vision: { provider: "other", model: "other-only" },
        subagent_models: { reviewer: { provider: "work", model: "custom-review" } },
      },
    });
    snapshot.instances[0].config.model = " configured ";
    snapshot.instances[0].config.fast_model = "configured-fast";
    snapshot.instances[0].config.vision_model = "configured";

    expect(getRuntimeModelIds(snapshot.instances[0], snapshot.defaults)).toEqual([
      "configured", "configured-fast", "gpt-5.6-sol", "gpt-5.6-luna", "custom-review",
    ]);
  });

  it("keeps explicit empty admission empty even with configured defaults", () => {
    const snapshot = parseProviderInstancesConfig(validPayload());
    snapshot.instances[0].config.runtime_models = [];
    snapshot.instances[0].config.model = "configured";
    expect(getRuntimeModelIds(snapshot.instances[0], snapshot.defaults)).toEqual([]);
  });

  it("resolves the selected provider's saved model even when the model ID is shared", () => {
    const snapshot = parseProviderInstancesConfig(validPayload());
    snapshot.instances[0].config.runtime_models = ["gpt-5.6-sol", "vendor:custom-name"];
    const other = { ...snapshot.instances[0], id: "other", config: { runtime_models: ["vendor:custom-name"] } };
    snapshot.instances.push(other);
    const selected = { provider: "other", model: " vendor:custom-name " };
    expect(resolveNewChatModelRef(snapshot, selected)).toEqual({ provider: "other", model: "vendor:custom-name" });
    other.enabled = false;
    expect(resolveNewChatModelRef(snapshot, selected)).toEqual({ provider: "work", model: "gpt-5.6-sol" });
    snapshot.instances[0].config.runtime_models = [];
    expect(resolveNewChatModelRef(snapshot, selected)).toBeUndefined();
    snapshot.instances[0].config.runtime_models = ["gpt-5.6-sol"];
    snapshot.instances[0].enabled = false;
    expect(resolveNewChatModelRef(snapshot)).toBeUndefined();
    expect(resolveNewChatModelRef(null, selected)).toBeUndefined();
  });

  it("uses exact compatibility instance admission only while Chat defaults are absent", () => {
    const snapshot = parseProviderInstancesConfig(validPayload());
    snapshot.defaults = undefined;
    snapshot.instances[0].config.model = "instance-default";
    snapshot.instances[0].config.runtime_models = ["instance-default", "instance-custom"];
    expect(resolveNewChatModelRef(snapshot)).toEqual({ provider: "work", model: "instance-default" });
    expect(resolveNewChatModelRef(snapshot, { provider: "work", model: "instance-custom" })).toEqual({ provider: "work", model: "instance-custom" });
    expect(resolveNewChatModelRef(snapshot, { provider: "foreign", model: "instance-custom" })).toEqual({ provider: "work", model: "instance-default" });
    snapshot.defaults = { chat: { provider: "deleted", model: "instance-default" } };
    expect(resolveNewChatModelRef(snapshot)).toBeUndefined();
    snapshot.defaults = undefined;
    snapshot.instances[0].config.runtime_models = [];
    expect(resolveNewChatModelRef(snapshot, { provider: "work", model: "instance-default" })).toBeUndefined();
    snapshot.default_provider_instance_id = null;
    snapshot.instances[0].config.runtime_models = ["instance-default"];
    expect(resolveNewChatModelRef(snapshot)).toBeUndefined();
  });

  it.each([null, "all", [""], [42]])("rejects invalid admission lists %#", (runtime_models) => {
    const payload = validPayload();
    const instance = { ...payload.instances[0], config: { ...payload.instances[0].config, runtime_models } };
    expect(() => parseProviderInstancesConfig({ ...payload, instances: [instance] })).toThrow(ProviderSnapshotValidationError);
  });
});

describe("parseProviderInstancesConfig", () => {
  it("validates a saved Work review reference instead of treating it as unknown data", () => {
    const payload = validPayload();
    expect(() => parseProviderInstancesConfig({
      ...payload,
      defaults: { ...payload.defaults, work_review: { provider: "work", model: "" } },
    })).toThrow(ProviderSnapshotValidationError);
  });

  it("keeps an unavailable Work review account visible for repair", () => {
    const payload = validPayload();
    const parsed = parseProviderInstancesConfig({
      ...payload,
      defaults: { ...payload.defaults, work_review: { provider: "deleted-review", model: "review" } },
    });
    expect(findProviderSnapshotRelationIssues(parsed)).toContainEqual({
      kind: "default_model_ref", path: "defaults.work_review", provider: "deleted-review", role: "work_review",
    });
  });

  it("omits retired Copilot instances while keeping their default references repairable", () => {
    const payload = validPayload();
    const retired = { id: "old-copilot", type: "copilot", label: "Copilot", enabled: true, config: {} };
    const gateway = { ...payload.instances[0], id: "gateway", type: "bodhi" };
    const parsed = parseProviderInstancesConfig({
      ...payload,
      instances: [...payload.instances, retired, gateway],
      default_provider_instance_id: retired.id,
      defaults: { ...payload.defaults, chat: { provider: retired.id, model: "gpt-4o" } },
    });

    expect(parsed.instances.map(({ id }) => id)).toEqual(["work", "gateway"]);
    expect(resolveNewChatModelRef(parsed)).toBeUndefined();
    expect(findProviderSnapshotRelationIssues(parsed).map(({ path }) => path)).toEqual([
      "default_provider_instance_id", "defaults.chat",
    ]);
    expect(() => parseProviderInstancesConfig({
      ...payload, instances: [...payload.instances, { ...retired, id: "work" }],
    })).toThrow(ProviderSnapshotValidationError);
  });

  it("accepts and normalizes an instance-native snapshot", () => {
    expect(parseProviderInstancesConfig(validPayload())).toEqual(validPayload());
  });

  it("accepts none as an explicit reasoning override", () => {
    const payload = validPayload();
    payload.instances[0].config.reasoning_effort = "none";
    payload.defaults.chat.reasoning_effort = "none";

    expect(parseProviderInstancesConfig(payload)).toEqual(payload);
  });

  it("normalizes an omitted default id to null", () => {
    const payload = validPayload();
    const { default_provider_instance_id: _defaultId, ...withoutDefault } = payload;

    expect(parseProviderInstancesConfig(withoutDefault).default_provider_instance_id).toBeNull();
  });

  it.each([null, undefined])("normalizes absent role defaults %s without losing saved instance admission", (defaults) => {
    const payload = validPayload();
    const parsed = parseProviderInstancesConfig({
      ...payload,
      defaults,
      instances: [{ ...payload.instances[0], config: { model: "instance-default", runtime_models: ["instance-default", "vendor:custom-name"] } }],
    });
    expect(parsed.defaults).toBeUndefined();
    expect(findProviderSnapshotRelationIssues(parsed)).toEqual([]);
    expect(resolveNewChatModelRef(parsed, { provider: "work", model: "vendor:custom-name" })).toEqual({ provider: "work", model: "vendor:custom-name" });
    expect(resolveNewChatModelRef(parsed, { provider: "other", model: "vendor:custom-name" })).toEqual({ provider: "work", model: "instance-default" });
  });

  it.each([
    null,
    {},
    { instances: "invalid" },
    { instances: [{ id: "work", type: "openai", label: "Work", enabled: true }] },
    { ...validPayload(), default_provider_instance_id: "" },
    { ...validPayload(), defaults: {} },
    { ...validPayload(), defaults: [] },
    { ...validPayload(), defaults: "unconfigured" },
    { ...validPayload(), defaults: { ...validPayload().defaults, fast: null } },
    {
      ...validPayload(),
      defaults: {
        ...validPayload().defaults,
        fast: { provider: "work", model: "gpt-5.6-luna", reasoning_effort: "ultra" },
      },
    },
    { ...validPayload(), features: null },
    { ...validPayload(), features: { provider_model_ref: "yes" } },
    { ...validPayload(), features: { chat_team_by_default: "false" } },
    { ...validPayload(), features: { chat_ultra_effort: "ultra" } },
    {
      ...validPayload(),
      defaults: {
        ...validPayload().defaults,
        subagent_models: { reviewer: { provider: "work", model: "" } },
      },
    },
  ])("rejects an incompatible payload %#", (payload) => {
    expect(() => parseProviderInstancesConfig(payload)).toThrow(ProviderSnapshotValidationError);
  });

  it("rejects duplicate instance ids", () => {
    const payload = validPayload();
    payload.instances.push({ ...payload.instances[0] });

    expect(() => parseProviderInstancesConfig(payload)).toThrow("must be unique");
  });

  it("keeps structurally valid instances repairable when defaults reference unknown ids", () => {
    const payload = {
      ...validPayload(),
      default_provider_instance_id: "deleted-default",
      defaults: {
        ...validPayload().defaults,
        fast: { provider: "deleted-fast", model: "fast-model" },
        subagent_models: {
          reviewer: { provider: "deleted-reviewer", model: "review-model" },
        },
      },
    };

    const parsed = parseProviderInstancesConfig(payload);

    expect(parsed.instances).toEqual(validPayload().instances);
    expect(findProviderSnapshotRelationIssues(parsed)).toEqual([
      {
        kind: "default_provider_instance",
        path: "default_provider_instance_id",
        provider: "deleted-default",
      },
      {
        kind: "default_model_ref",
        path: "defaults.fast",
        provider: "deleted-fast",
        role: "fast",
      },
      {
        kind: "subagent_model_ref",
        path: "defaults.subagent_models.reviewer",
        provider: "deleted-reviewer",
        subagent: "reviewer",
      },
    ]);
  });
});

it("discards legacy provider keys and write-only changes even when the server echoes them", () => {
  const payload = validPayload();
  const item = payload.instances[0];
  const parsed = parseProviderInstancesConfig({ ...payload, provider_credential_actions_v1: true, instances: [
    { ...item, config: { api_key: "legacy", credential_ref: "private", credential_change: { action: "replace", value: "unexpected" } } },
  ] });
  expect(parsed.provider_credential_actions_v1).toBe(true);
  expect(parsed.instances[0].config).toEqual({ api_key_configured: true });
});
