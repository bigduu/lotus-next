// Exercise the built browser against a disposable, password-protected Host.
// No traces, screenshots, request dumps, inherited credentials or live model.
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium, request } from "@playwright/test";

const host = "127.0.0.1";
const binary = resolve(process.argv[2] ?? "bamboo");
const directory = await mkdtemp(join(tmpdir(), "lotus-"));
const password = randomBytes(24).toString("hex");
let child, owner, browser;
let stage;
function step(label) {
  stage = label;
  console.log(label);
}
function check(ok) {
  if (!ok) throw new Error(stage);
}
async function until(predicate, timeout = 60_000) {
  const limit = Date.now() + timeout;
  while (!await predicate()) {
    check(Date.now() < limit && child.exitCode === null && !child.signalCode);
    await sleep(250);
  }
}

async function startHost() {
  const portProbe = createServer().listen(0, host);
  await once(portProbe, "listening");
  const { port } = portProbe.address();
  portProbe.close();
  await once(portProbe, "close");
  const data = join(directory, "data");
  await mkdir(data);
  const cert = join(directory, "server.crt");
  const key = join(directory, "server.key");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
    "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1",
    "-keyout", key, "-out", cert], { stdio: "ignore" });
  const file = join(directory, "password");
  await writeFile(file, password, { mode: 0o600 });
  const model = "fixture";
  await writeFile(join(data, "config.json"), JSON.stringify({
    setup: { completed: true, completed_at: "1970-01-01T00:00:00Z", version: 1 },
    server: { tls: { cert_file: cert, key_file: key } },
    provider_instances: { fixture: { provider_type: "openai", label: "Fixture",
      api_key: "fixture", base_url: "http://127.0.0.1:1/v1", model, fast_model: model, enabled: true } },
    default_provider_instance: "fixture",
    defaults: { chat: { provider: "fixture", model }, fast: { provider: "fixture", model } },
  }));
  child = spawn(binary, ["serve", "--bind", host, "--port", String(port), "--workers", "2",
    "--static-dir", resolve("dist"), "--data-dir", data, "--password-file", file], {
    cwd: directory, stdio: "ignore", env: {
      HOME: directory, TMPDIR: directory, PATH: process.env.PATH,
      BAMBOO_PLUGIN_OFFLINE: "1", BAMBOO_ACP_OFFLINE: "1",
      BAMBOO_CONFIG_ENCRYPTION_KEY: randomBytes(32).toString("hex"),
    },
  });
  await once(child, "spawn");
  const origin = "https://" + host + ":" + port;
  owner = await request.newContext({ baseURL: origin, ignoreHTTPSErrors: true });
  await until(async () => {
    const response = await owner.get("/api/v1/bootstrap", { timeout: 3000 }).catch(() => null);
    return response?.ok();
  }, 120_000);
  return origin;
}

async function issueCode() {
  const response = await owner.post("/v2/pair/code");
  check(response.ok());
  const { code, ttl } = await response.json();
  check(/^\d{6}$/.test(code) && ttl === 120);
  return code;
}

async function exercise(origin) {
  step("Verify owner cookie admission");
  check((await (await owner.get("/api/v1/bootstrap")).json()).auth.request_state === "unauthenticated");
  check((await owner.post("/api/v1/bamboo/access/verify", { data: { password } })).ok());
  check((await (await owner.get("/api/v1/bootstrap")).json()).auth.request_state === "authenticated");
  const expired = await issueCode();
  const deadline = Date.now() + 121_000;
  step("Seed an image on the disposable Host");
  const image = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVy0AAAAASUVORK5CYII=";
  const seeded = await owner.post("/api/v1/chat", { data: {
    message: "Lotus image fixture", model: "fixture",
    images: [{ base64: image, type: "image/png", name: "fixture.png", size: Buffer.from(image, "base64").length }],
  } });
  check(seeded.ok());
  const { session_id } = await seeded.json();
  check(session_id);
  browser = await chromium.launch();
  const page = await browser.newPage({ ignoreHTTPSErrors: true, locale: "en-US" });
  page.setDefaultTimeout(45_000);
  const diagnostics = [];
  const hellos = [];
  let welcomes = 0, pongs = 0, closes = 0, feeds = 0;
  let rest, attachment, badRequest = false;
  page.on("console", (message) => diagnostics.push(message.text()));
  page.on("pageerror", (error) => diagnostics.push(error.message));
  page.on("request", (req) => diagnostics.push(req.url()));
  page.on("response", async (response) => {
    if (!response.ok()) return;
    const url = new URL(response.url());
    const headers = await response.request().allHeaders().catch(() => ({}));
    if (url.pathname.includes("/attachments/")) attachment = headers;
    if (!headers["x-device-id"]) return;
    if (headers.cookie || url.origin !== origin || !url.pathname.startsWith("/api/v1/")) badRequest = true;
    if (url.pathname !== "/api/v1/bootstrap") rest = headers;
  });
  await page.addInitScript((id) => {
    localStorage.setItem("lotus_next_backend_endpoint_v1", location.origin);
    localStorage.setItem("lotus_next_last_session", id);
    localStorage.setItem("lotus_ui_locale_v1", "en-US");
    localStorage.setItem("bodhi_onboarded_v1", "1");
    window.WebSocket = class extends WebSocket {
      constructor(...args) {
        super(...args);
        window.disconnectForTest = () => this.close();
      }
    };
  }, session_id);
  page.on("websocket", (socket) => {
    diagnostics.push(socket.url());
    socket.on("close", () => { closes++; });
    socket.on("framesent", ({ payload }) => {
      const frame = JSON.parse(payload);
      if (frame.type === "hello") hellos.push(frame);
      if (frame.type === "subscribe" && frame.ch === "feed") feeds++;
    });
    socket.on("framereceived", ({ payload }) => {
      const frame = JSON.parse(payload);
      if (frame.type === "welcome") welcomes++;
      if (frame.type === "pong") pongs++;
    });
  });
  step("Open the built password gate and choose pairing");
  await page.goto(origin);
  await page.locator("#access-password").waitFor();
  await page.locator("form button[type=button]").click();
  const redeem = async (code) => {
    await page.locator("#pair-code").fill(code);
    await page.locator("form button[type=submit]").click();
  };
  step("Wait for real Host expiry and verify visible rejection");
  await sleep(Math.max(0, deadline - Date.now()));
  await redeem(expired);
  await page.locator("form [role=alert]").waitFor();
  check(!rest && !hellos.length);
  step("Create a new code in owner settings");
  const signedIn = await browser.newPage({
    ignoreHTTPSErrors: true, locale: "en-US", storageState: await owner.storageState(),
  });
  await signedIn.addInitScript(() => {
    localStorage.setItem("lotus_next_backend_endpoint_v1", location.origin);
    localStorage.setItem("lotus_ui_locale_v1", "en-US");
    localStorage.setItem("bodhi_onboarded_v1", "1");
  });
  await signedIn.goto(origin);
  await signedIn.getByRole("button", { name: "System Settings", exact: true }).click();
  const settings = signedIn.getByRole("main", { name: "System Settings" });
  await settings.locator(".settings-nav").getByRole("button", { name: "System", exact: true }).click();
  const generate = settings.getByRole("button", { name: "Create pairing code" });
  await generate.click();
  const code = await settings.locator("output").filter({ hasText: /^\d{6}$/ }).innerText();
  check(/^\d{6}$/.test(code));
  await signedIn.close();
  step("Redeem the owner's code and check REST, feed and heartbeat");
  await redeem(code);
  await until(() => rest && welcomes && feeds && pongs);
  const { device_id, token } = hellos[0];
  check(device_id && token && rest.authorization === "Bearer " + token && rest["x-device-id"] === device_id);
  step("Verify a protected attachment without a session cookie");
  await until(() => attachment);
  check(attachment.authorization === rest.authorization && attachment["x-device-id"] === device_id && !attachment.cookie);
  await page.waitForFunction(() => [...document.images].some(img => img.src.startsWith("blob:") && img.naturalWidth === 1));
  check(!(await owner.post("/v2/pair", { data: { code, label: "Replay" } })).ok());
  step("Reconnect with the same identity");
  await page.evaluate(() => window.disconnectForTest());
  await until(() => closes && welcomes >= 2 && feeds >= 2);
  check(hellos.every((h) => h.device_id === device_id && h.token === token));
  diagnostics.push(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])));
  check(!badRequest && diagnostics.every((line) => !line.includes(token) && !line.includes(password) && !line.includes(code)));
  step("Revoke access and verify visible disconnect");
  const before = closes;
  check((await owner.delete("/v2/devices/" + device_id)).ok());
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.getByRole("alert").filter({ hasText: "Device access ended" }).waitFor();
  await until(() => closes > before);
  step("Reload and sign in with a cookie");
  const previous = welcomes;
  await page.reload();
  await page.locator("#access-password").fill(password);
  await page.locator("form button[type=submit]").click();
  await until(() => welcomes > previous);
  check(!hellos.at(-1).token && !hellos.at(-1).device_id);
}

try {
  step("Start disposable HTTPS Bamboo");
  await exercise(await startHost());
  console.log("Paired browser acceptance passed");
} catch {
  console.error("Failed at " + stage);
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  await owner?.dispose().catch(() => {});
  if (child?.pid && child.exitCode === null && !child.signalCode) {
    const exited = once(child, "exit");
    const force = setTimeout(() => child.kill("SIGKILL"), 10_000);
    child.kill();
    await exited;
    clearTimeout(force);
  }
  await rm(directory, { recursive: true, force: true });
}
