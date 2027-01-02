import { posix } from "node:path"
import { settingsCss } from "./vite.settings-css.ts"
import tailwindcss from "@tailwindcss/vite"
import solid from "@solidjs/vite-plugin"
import { defineConfig, loadEnv, type ConfigEnv, type Plugin, type UserConfig } from "vite"
import {
  assertSafePublicBuildEnvironment, bundleOwnershipPlugin, developmentProxy, packageNameFromModuleId, portableArtifactBase, sourceAliases,
} from "./vite.shared.ts"

// Keep retries relative to the importing chunk, including when the frontend is
// mounted under a subpath. Rolldown resolves its hash placeholders after this hook.
function retryUrl(directory: string, loader: string, feature: string): Plugin {
  const source = "./" + feature + ".tsx"
  const folder = "/src/solid/" + directory + "/"
  return {
    name: "lotus-next-retry-" + feature,
    apply: "build",
    renderChunk(code, chunk, _options, { chunks }) {
      if (!chunk.moduleIds.some(id => id.endsWith(folder + loader + ".tsx"))) return
      const target = chunk.dynamicImports.find(file =>
        chunks[file]?.facadeModuleId?.endsWith(folder + feature + ".tsx"))
      if (!target || !code.includes(source)) this.error("Missing dynamic retry entry for " + feature)
      const relative = posix.relative(posix.dirname(chunk.fileName), target)
      return code.replaceAll(source, "./" + relative)
    },
  }
}

// Browsers cache failed imports by URL, including dependencies. Keep the
// chat entry independently retryable by bundling its optional dependencies
// together. Leave the API, receipts and initialization gate shared.
function chatWorkImports(): Plugin {
  const local = "?chat-work"
  const entry = "/src/solid/workbench/work/ChatTicketWork.tsx"
  const dependencies = [
    "./createTicketWork", "./conversationTicket", "./TicketWorkAvailability",
    "/services/tickets/client", "/services/tickets/availability", "/services/tickets/state",
    "./availability", "./workTimeline", "/services/scopedActions", "@lucide/solid/icons/refresh-cw",
  ]
  return {
    name: "lotus-chat-work-imports",
    enforce: "pre",
    apply: "build",
    async resolveId(source, importer) {
      if (!importer || !(importer.endsWith(entry) || importer.endsWith(local))) return
      if (!dependencies.some(path => source.endsWith(path))) return
      const resolved = await this.resolve(source, importer.split("?")[0], { skipSelf: true })
      if (resolved) return resolved.id + local
    },
  }
}

function assertSolidRuntime(): Plugin {
  const reactRuntime = /^(?:(?:@[^/]+\/)?(?:react(?:-.*)?|.+-react)|streamdown|@streamdown\/[^/]+)$/
  return {
    name: "lotus-next-solid-runtime",
    generateBundle(_options, bundle) {
      for (const entry of Object.values(bundle)) {
        if (entry.type !== "chunk") continue
        const incompatible = Object.keys(entry.modules).find((id) => {
          const pkg = packageNameFromModuleId(id)
          return pkg && reactRuntime.test(pkg)
        })
        if (incompatible) this.error(`Solid application imports a React runtime: ${incompatible}`)
      }
    },
  }
}

export function configureSolidApplication(
  { mode }: ConfigEnv,
  output: "application" | "preview" | "candidate",
): UserConfig {
  assertSafePublicBuildEnvironment(loadEnv(mode, process.cwd(), "VITE_"))
  const application = output === "application"
  const entries = output === "preview" ? ["index.html", "solid-preview.html"] : ["index.html"]

  return {
    appType: application ? "spa" : "mpa",
    base: portableArtifactBase,
    cacheDir: application ? undefined : "node_modules/.vite-solid-preview",
    worker: { format: "es" },
    optimizeDeps: { entries },
    plugins: [
      solid(),
      chatWorkImports(),
      retryUrl("project-work", "ProjectWorkPane", "ProjectWorkBoard"),
      retryUrl("workbench/work", "LazyChatTicketWork", "ChatTicketWork"),
      retryUrl("workspace", "LazyNewChatWorktreeControl", "NewChatWorktreeControl"),
      retryUrl("chat", "LazyQuickTask", "QuickTaskEntry"),
      retryUrl("shell", "LazySessionContentSearch", "SessionContentSearch"),
      retryUrl("schedules", "LazyScheduleRuns", "ScheduleRuns"),
      retryUrl("workbench/browser", "LazyBrowserPaneView", "BrowserPane"),
      settingsCss(), tailwindcss(), assertSolidRuntime(), bundleOwnershipPlugin(),
    ],
    resolve: { alias: sourceAliases },
    server: {
      host: application ? true : "127.0.0.1",
      port: application ? 9563 : 9573,
      strictPort: true,
      proxy: developmentProxy,
    },
    build: {
      outDir: application ? "dist" : output === "candidate" ? "dist-solid-artifact" : "dist-solid-preview",
      manifest: "asset-manifest.json",
      rollupOptions: { input: entries },
    },
  }
}

export default defineConfig((environment) => configureSolidApplication(
  environment,
  environment.mode === "solid-artifact" ? "candidate" : "preview",
))
