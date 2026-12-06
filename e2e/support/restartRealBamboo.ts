import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

export const BAMBOO_CONTAINER_PORT = 9562;

const exec = promisify(execFile);
const inspectFormat = '{"id":{{json .Id}},"labels":{{json .Config.Labels}},"running":{{json .State.Running}},"startedAt":{{json .State.StartedAt}},"networkMode":{{json .HostConfig.NetworkMode}},"sandboxId":{{json .NetworkSettings.SandboxID}},"ports":{{json .NetworkSettings.Ports}}}';

interface ContainerInspection {
  id: string;
  labels: Record<string, string>;
  running: boolean;
  startedAt: string;
  networkMode: string;
  sandboxId: string;
  ports: Record<string, { HostIp: string; HostPort: string }[] | null> | null;
}

async function docker(args: string[]): Promise<string> {
  try {
    const { stdout } = await exec("docker", args, {
      encoding: "utf8",
      timeout: 30_000,
      maxBuffer: 64 * 1024,
    });
    return stdout.trim();
  } catch {
    // Never include Docker output, environment or imported credential values.
    throw new Error(`Owned real-Bamboo container ${args[0]} failed`);
  }
}

async function inspect(id: string, runId: string): Promise<ContainerInspection> {
  const value = JSON.parse(await docker(["inspect", "--format", inspectFormat, id])) as ContainerInspection;
  assert.equal(value.id, id, "The exact harness-owned container must match");
  assert.equal(value.labels?.["lotus.real-bamboo.run"], runId, "The current run must own the container");
  assert.equal(value.running, true, "The owned container must be running");
  assert.ok(Number.isFinite(Date.parse(value.startedAt)), "The start timestamp must be valid");
  return value;
}

const publishedPorts = (container: ContainerInspection): string[] =>
  Object.keys(container.ports ?? {}).filter((port) => container.ports?.[port]?.length);

export async function inspectRealBambooContainers(bambooId: string, providerId: string, runId: string) {
  assert.match(bambooId, /^[a-f0-9]{64}$/);
  assert.match(providerId, /^[a-f0-9]{64}$/);
  assert.notEqual(bambooId, providerId);
  assert.match(runId, /^[a-f0-9]{32}$/);
  const [bamboo, provider] = await Promise.all([inspect(bambooId, runId), inspect(providerId, runId)]);
  assert.equal(bamboo.networkMode, `container:${providerId}`, "Bamboo must share this run's provider network namespace");
  assert.ok(provider.sandboxId, "The provider must own an active Docker network namespace");
  assert.deepEqual(publishedPorts(bamboo), [], "The Bamboo container must have no separate port bindings");
  const bambooPort = `${BAMBOO_CONTAINER_PORT}/tcp`;
  assert.deepEqual(publishedPorts(provider), [bambooPort], "Only the Bamboo service may have a host port");
  const bindings = provider.ports?.[bambooPort];
  assert.ok(Array.isArray(bindings) && bindings.length === 1, "One explicit Bamboo port is required");
  const binding = bindings[0]!;
  assert.equal(binding.HostIp, "127.0.0.1", "Bamboo must remain loopback-only");
  assert.match(binding.HostPort, /^\d+$/);
  const port = Number(binding.HostPort);
  assert.ok(port > 0 && port <= 65_535);
  return { bamboo, provider, baseUrl: new URL(`http://127.0.0.1:${port}`) };
}

/** Restart the lane's Bamboo process within its existing provider network. */
export async function restartRealBamboo(expectedOrigin: string): Promise<{
  baseUrl: URL;
  startedBefore: string;
  startedAfter: string;
}> {
  const bambooId = process.env.LOTUS_REAL_BAMBOO_CONTAINER_ID ?? "";
  const providerId = process.env.LOTUS_REAL_PROVIDER_CONTAINER_ID ?? "";
  const runId = process.env.LOTUS_REAL_BAMBOO_RUN_ID ?? "";
  const before = await inspectRealBambooContainers(bambooId, providerId, runId);
  assert.equal(before.baseUrl.origin, expectedOrigin, "Only the current test origin may restart");

  await docker(["restart", "--time", "5", bambooId]);

  const after = await inspectRealBambooContainers(bambooId, providerId, runId);
  assert.notEqual(after.bamboo.startedAt, before.bamboo.startedAt, "A real Bamboo process restart must occur");
  assert.equal(after.provider.startedAt, before.provider.startedAt, "The provider process must stay running");
  assert.equal(after.provider.sandboxId, before.provider.sandboxId, "The Docker network namespace must stay live");
  assert.equal(after.baseUrl.origin, before.baseUrl.origin, "The browser's loopback origin must remain stable");
  return { baseUrl: after.baseUrl, startedBefore: before.bamboo.startedAt, startedAfter: after.bamboo.startedAt };
}
