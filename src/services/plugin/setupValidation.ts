import { compareStableTarget, isStableVersion } from "../../lib/settings/officialPlugins";
import type { DesktopArtifact, JianduDesktopReport, JianduSetupReport, NovaAppSetupReport } from "./types";

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const nullableString = (value: unknown) => value === null || typeof value === "string";
export const nonemptyString = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const absoluteHostPath = (value: unknown, os: string): value is string =>
  nonemptyString(value) && !value.includes("\0") && !value.includes("\r") && !value.includes("\n") &&
  (os === "windows" ? /^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)/.test(value) : value.startsWith("/"));

const validNpmVersion = (version: unknown) => version == null || (typeof version === "string" && /^\d+\.\d+\.\d+$/.test(version));

const validDesktopArtifact = (artifact: unknown): artifact is DesktopArtifact =>
  isRecord(artifact) && nonemptyString(artifact.artifact_id) && nonemptyString(artifact.version) &&
  nonemptyString(artifact.url) && typeof artifact.sha256 === "string" && /^[a-f\d]{64}$/i.test(artifact.sha256) &&
  artifact.signing === "ad_hoc" && artifact.install_mode === "local_ad_hoc" && artifact.development === true;

const validAvailability = (action: unknown): action is JianduDesktopReport["install"] =>
  isRecord(action) && typeof action.available === "boolean" && nullableString(action.reason) &&
  (!action.available || action.reason === null);

function validLaunch(report: Record<string, unknown>, host: Record<string, unknown>): boolean {
  const { launch_verification: enabled, launch_result: result } = report;
  if (enabled !== undefined && typeof enabled !== "boolean") return false;
  if (enabled && host.os !== "macos") return false;
  return result === undefined || (enabled === true && (result === "opened" || result === "repaired"));
}

function validJianduDesktop(value: unknown, host: Record<string, unknown>): boolean {
  if (!isRecord(value) || !validLaunch(value, host)) return false;
  const { app, artifact, install, update } = value;
  if ((value.local_signing !== undefined && typeof value.local_signing !== "boolean") ||
    !validAvailability(install) || !validAvailability(update) ||
    (artifact !== null && (!validDesktopArtifact(artifact) || !isStableVersion(artifact.version)))) return false;
  if (app !== null && (!isRecord(app) || (app.state !== "installed" && app.state !== "missing") ||
    !absoluteHostPath(app.path, "macos") || (app.version !== undefined && !nonemptyString(app.version)) ||
    (app.signing !== undefined && app.signing !== "ad_hoc") ||
    (app.development !== undefined && typeof app.development !== "boolean"))) return false;

  // Desktop delivery has its own accepted version and policy. Never infer it from the npm receipt.
  if (!install.available && !update.available) return true;
  if (host.os !== "macos" || !host.supported || (host.arch !== "aarch64" && host.arch !== "x86_64") ||
    !app || !artifact || install.available === update.available) return false;
  if (install.available) return app.state === "missing" && app.version === undefined &&
    app.signing === undefined && app.development === undefined;
  return app.state === "installed" && app.signing === "ad_hoc" && app.development === true &&
    isStableVersion(app.version) && compareStableTarget(app.version, artifact.version) === 1;
}

export const parseJianduSetup = (value: unknown): JianduSetupReport => {
  const invalid = () => { throw new Error("Jiandu setup could not be verified."); };
  if (!isRecord(value) || value.plugin_id !== "jiandu") return invalid();
  if (!validNpmVersion(value.npm_version)) return invalid();
  const { host, release, trust, install, installed, external_client: client } = value;
  if (!isRecord(host) || !nonemptyString(host.os) || !nonemptyString(host.arch) ||
    !nullableString(host.libc) || typeof host.supported !== "boolean" || !nullableString(host.reason) ||
    !isRecord(trust) || typeof trust.trusted !== "boolean" || !nullableString(trust.reason) ||
    !isRecord(install) || typeof install.available !== "boolean" || !nullableString(install.reason) ||
    !isRecord(installed) || typeof installed.state !== "string" || !["missing", "installing", "ready", "unverified"].includes(installed.state) ||
    !nullableString(installed.version) || !nullableString(installed.reason)) return invalid();
  if (release !== null && (!isRecord(release) || !nonemptyString(release.version) ||
    !nonemptyString(release.manifest_url) || typeof release.sha256 !== "string" || !/^[a-f\d]{64}$/i.test(release.sha256))) return invalid();
  if (client !== null && (!isRecord(client) || !absoluteHostPath(client.command, host.os) ||
    !Array.isArray(client.args) || client.args.length !== 2 || client.args[0] !== "--data-dir" ||
    !absoluteHostPath(client.args[1], host.os))) return invalid();
  if (value.desktop !== undefined && !validJianduDesktop(value.desktop, host)) return invalid();
  const action = value.trust_action;
  if (action !== undefined && action !== null) {
    if (!isRecord(action) || typeof action.available !== "boolean" || !nullableString(action.reason) ||
      !Number.isSafeInteger(action.expected_revision) || (action.expected_revision as number) < 0 ||
      !isRecord(action.publisher) || !nonemptyString(action.publisher.label) || action.publisher.algorithm !== "ed25519" ||
      typeof action.publisher.public_key !== "string" || !/^[a-f\d]{64}$/i.test(action.publisher.public_key)) return invalid();
    if (action.available && (action.reason !== null || !host.supported || release === null ||
      trust.trusted || trust.reason !== "publisher_not_trusted" || installed.state === "installing")) return invalid();
  }
  const eligible = host.supported && trust.trusted && release !== null;
  if (install.available && (!eligible || installed.state !== "missing")) return invalid();
  if ((installed.state === "ready") !== (client !== null) ||
    (installed.state === "ready" && (!eligible || installed.version !== (release as Record<string, unknown>).version))) return invalid();
  // Export only the reviewed command/args fields; never pass through optional
  // transport settings or arbitrary extra wire keys into another MCP client.
  return { ...value, external_client: client === null ? null : {
    command: (client as Record<string, unknown>).command,
    args: (client as Record<string, unknown>).args,
  } } as unknown as JianduSetupReport;
};

export const parseNovaAppSetup = (value: unknown): NovaAppSetupReport => {
  const invalid = () => { throw new Error("Nova app setup could not be verified."); };
  if (!isRecord(value) || value.plugin_id !== "nova") return invalid();
  if (!validNpmVersion(value.npm_version)) return invalid();
  const { host, connector, capability, app, install, artifact, desktop_server_id: desktopId } = value;
  if (!isRecord(host) || !nonemptyString(host.os) || !nonemptyString(host.arch) ||
    typeof host.supported !== "boolean" || !nullableString(host.reason) ||
    !isRecord(connector) || typeof connector.state !== "string" || !["missing", "installing", "unverified", "verified"].includes(connector.state) ||
    !nullableString(connector.version) || !nullableString(connector.reason) ||
    (connector.migration_block !== undefined && !nonemptyString(connector.migration_block)) ||
    !isRecord(capability) || typeof capability.supported !== "boolean" || !nullableString(capability.reason) ||
    !isRecord(install) || typeof install.available !== "boolean" || !nullableString(install.reason) ||
    !nonemptyString(value.manual_guidance) || value.desktop_readiness !== "not_tested" ||
    (desktopId !== null && (typeof desktopId !== "string" || !/^[a-zA-Z0-9_-]+$/.test(desktopId) || connector.state !== "verified"))) return invalid();
  if (!validLaunch(value, host)) return invalid();
  if (artifact !== null && !validDesktopArtifact(artifact)) return invalid();
  if (app !== null) {
    if (!isRecord(app) || typeof app.success !== "boolean" ||
      typeof app.state !== "string" || !["missing", "installed", "already_installed", "unsupported", "error"].includes(app.state) ||
      !nonemptyString(app.message) || !nonemptyString(app.next_action) ||
      (app.path !== undefined && !absoluteHostPath(app.path, host.os)) ||
      (app.version !== undefined && !nonemptyString(app.version)) ||
      (app.signing !== undefined && (typeof app.signing !== "string" || !["ad_hoc", "developer_id", "other"].includes(app.signing))) ||
      (app.development !== undefined && typeof app.development !== "boolean") ||
      (app.connector_compatible !== undefined && typeof app.connector_compatible !== "boolean") ||
      app.success !== (app.state === "missing" || app.state === "installed") ||
      (app.state === "installed" && (app.path === undefined || app.version === undefined || app.signing === undefined ||
        app.development === undefined || app.connector_compatible === undefined)) ||
      !host.supported || connector.state !== "verified") return invalid();
  }
  if (capability.supported !== (app !== null)) return invalid();
  const { update } = value;
  if (update !== undefined && (!isRecord(update) || typeof update.available !== "boolean" ||
    !nullableString(update.reason))) return invalid();
  if (install.available || update?.available) {
    if (host.os !== "macos" || !["aarch64", "x86_64"].includes(host.arch) || !host.supported ||
      connector.state !== "verified" || !capability.supported || !isRecord(app) || !app.success ||
      !isRecord(artifact) || connector.version !== artifact.version) return invalid();
    if (install.available && (app.state !== "missing" || install.reason !== null)) return invalid();
    if (update?.available && (update.reason !== null || app.state !== "installed" ||
      app.signing !== "ad_hoc" || app.development !== true ||
      !isStableVersion(app.version) || !isStableVersion(artifact.version) ||
      compareStableTarget(app.version, artifact.version) !== 1)) return invalid();
  }
  if (value.start !== undefined || value.observation !== undefined) {
    const { start, observation } = value;
    if (!isRecord(start) || typeof start.available !== "boolean" || !nullableString(start.reason) ||
      !isRecord(observation) || observation.schema_version !== 1 || !nonemptyString(observation.observed_at) ||
      !Number.isFinite(Date.parse(observation.observed_at)) || observation.app_runtime !== "not_verified" ||
      observation.permissions !== "not_verified" || !isRecord(observation.mcp)) return invalid();
    const mcp = observation.mcp;
    if (!nullableString(mcp.server_id) || (mcp.server_id !== null && mcp.server_id !== desktopId) ||
      typeof mcp.state !== "string" || !["not_observed", "connecting", "ready", "degraded", "stopped", "error"].includes(mcp.state) ||
      typeof mcp.tool_count !== "number" || !Number.isSafeInteger(mcp.tool_count) || mcp.tool_count < 0 ||
      mcp.configuration_applied !== "not_verified" || (mcp.server_id === null && mcp.state !== "not_observed")) return invalid();
    if (start.available && (!host.supported || !capability.supported || connector.state !== "verified" ||
      !isRecord(app) || app.state !== "installed" || !app.success || app.connector_compatible !== true ||
      app.version !== connector.version || start.reason !== null)) return invalid();
  }
  return value as unknown as NovaAppSetupReport;
};
