import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { restartRealBamboo } from "../e2e/support/restartRealBamboo.ts";

const docker = vi.hoisted(() => vi.fn<(args: string[]) => string>());

vi.mock("node:child_process", () => {
  const execFile = (
    command: string, args: string[], _options: unknown,
    done: (error: null, result: { stdout: string }) => void,
  ) => {
    expect(command).toBe("docker");
    done(null, { stdout: docker(args) });
  };
  return { execFile, default: { execFile } };
});

const bambooId = "b".repeat(64);
const providerId = "a".repeat(64);
const runId = "c".repeat(32);
const startedBefore = "2026-12-06T12:00:00Z";
const startedAfter = "2026-12-06T12:00:10Z";
const origin = "http://127.0.0.1:32769";

function fixture(providerAfter: { sandboxId?: string; ports?: object } = {}) {
  const common = { labels: { "lotus.real-bamboo.run": runId }, running: true };
  const provider = {
    ...common, id: providerId, startedAt: startedBefore,
    networkMode: `lotus-real-bamboo-net-${runId}`, sandboxId: "private-network",
    ports: { "9562/tcp": [{ HostIp: "127.0.0.1", HostPort: "32769" }] },
  };
  let restarted = false;
  docker.mockImplementation((args) => {
    if (args[0] === "restart") {
      expect(args).toEqual(["restart", "--time", "5", bambooId]);
      restarted = true;
      return bambooId;
    }
    expect(args[0]).toBe("inspect");
    if (args.at(-1) === providerId) {
      return JSON.stringify(restarted ? { ...provider, ...providerAfter } : provider);
    }
    expect(args.at(-1)).toBe(bambooId);
    return JSON.stringify({
      ...common, id: bambooId, startedAt: restarted ? startedAfter : startedBefore,
      networkMode: `container:${providerId}`, sandboxId: "", ports: {},
    });
  });
}

beforeEach(() => {
  vi.stubEnv("LOTUS_REAL_BAMBOO_CONTAINER_ID", bambooId);
  vi.stubEnv("LOTUS_REAL_PROVIDER_CONTAINER_ID", providerId);
  vi.stubEnv("LOTUS_REAL_BAMBOO_RUN_ID", runId);
});

afterEach(() => {
  vi.unstubAllEnvs();
  docker.mockReset();
});

it("restarts only Bamboo and preserves the browser origin", async () => {
  fixture();
  await expect(restartRealBamboo(origin)).resolves.toEqual({
    baseUrl: new URL(origin), startedBefore, startedAfter,
  });
});

it("rejects a replaced network namespace even when the host port is reused", async () => {
  fixture({ sandboxId: "replacement-network" });
  await expect(restartRealBamboo(origin)).rejects.toThrow("The Docker network namespace must stay live");
});

it("rejects a published provider service in the shared network", async () => {
  fixture({
    ports: {
      "9562/tcp": [{ HostIp: "127.0.0.1", HostPort: "32769" }],
      "18080/tcp": [{ HostIp: "127.0.0.1", HostPort: "32770" }],
    },
  });
  await expect(restartRealBamboo(origin)).rejects.toThrow("Only the Bamboo service may have a host port");
});
