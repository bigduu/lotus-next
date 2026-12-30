/**
 * Unified file save operations for browser and Tauri runtimes.
 */
import { detectOS } from "../utils/osInfoUtils";
import { isTauriEnvironment } from "../../utils/environment";

export interface FileFilter {
  name: string;
  extensions: ReadonlyArray<string>;
}

export interface SaveFileOptions {
  content: Uint8Array | string;
  filters: ReadonlyArray<FileFilter>;
  defaultPath: string;
}

export interface SaveFileResult {
  filename: string;
  success: boolean;
  error?: string;
}

interface PlatformFileOperations {
  saveFile(options: SaveFileOptions): Promise<SaveFileResult>;
  pickDirectory(): Promise<string | null>;
}

const loadCore = () => import("@tauri-apps/api/core");
const loadTauriDialog = () => import("@tauri-apps/plugin-dialog");
const loadTauriFs = () => import("@tauri-apps/plugin-fs");

export async function pickLocalFiles(): Promise<string[]> {
  if (!isTauriEnvironment()) return [];
  const { open } = await loadTauriDialog();
  const paths = await open({ multiple: true, directory: false });
  return paths ?? [];
}

export async function pickAnalysisFile(): Promise<string | null> {
  if (!isTauriEnvironment()) return null;
  const { open } = await loadTauriDialog();
  return open({ multiple: false, directory: false });
}

export type ZipTextEntry = { name: string; size: number; text?: string };

export async function readPickedZipText(path: string, entries: string[]) {
  if (!isTauriEnvironment()) throw new Error("Desktop ZIP reading unavailable");
  const { invoke } = await loadCore();
  const result = await invoke<{ entries: ZipTextEntry[] }>("read_picked_zip_text", { path, entries });
  return result.entries;
}

export async function readPickedFilePreview(path: string) {
  if (!isTauriEnvironment()) throw new Error("Desktop file preview unavailable");
  const { invoke } = await loadCore();
  return invoke<{ mime: string; base64: string }>("read_picked_file_preview", { path });
}

type FileDrag = { left: number; top: number; paths: string[]; dropped: boolean };

/** Bodhi intercepts OS drops before the DOM receives a DataTransfer. */
export function watchFileDrops(handle: (event: FileDrag | null) => void) {
  if (!isTauriEnvironment()) return;
  let disposed = false;
  let unlisten: (() => void) | undefined;
  const windows = detectOS() === "windows";
  void import("@tauri-apps/api/window").then(async ({ getCurrentWindow }) => {
    if (disposed) return;
    const app = getCurrentWindow();
    // Wry 0.58 emits AppKit points / GTK widget coordinates. Measure the
    // webview's zoom once per drag. Windows already reports physical pixels.
    const measureScale = () => windows ? Promise.resolve(window.devicePixelRatio)
      : Promise.all([app.innerSize(), app.scaleFactor()])
        .then(([size, factor]) => size.width / factor / window.innerWidth || 1)
        .catch(() => 1);
    let drag: { paths: string[]; scale: Promise<number> } | undefined;
    unlisten = await app.onDragDropEvent(async ({ payload }) => {
      if (disposed) return;
      if (payload.type === "leave") {
        drag = undefined;
        return handle(null);
      }
      if (payload.type !== "over") {
        // GTK also supplies ordinary URL drags. Only local paths can become references.
        const paths = payload.paths.filter(path =>
          /^(?:\/|[a-z]:[\\/]|\\\\)/i.test(path) && !/[\r\n]/.test(path) && !path.includes("\0"));
        const scale = payload.type === "drop" ? drag?.scale : undefined;
        drag = paths.length ? { paths, scale: scale ?? measureScale() } : undefined;
      }
      if (!drag) return handle(null);
      const current = drag;
      const scale = await current.scale;
      if (disposed || current !== drag) return;
      const dropped = payload.type === "drop";
      handle({ left: payload.position.x / scale, top: payload.position.y / scale, paths: current.paths, dropped });
      if (dropped) drag = undefined;
    });
    if (disposed) unlisten();
  }).catch(() => console.warn("[file-drop] Native drag events unavailable"));
  return () => {
    disposed = true;
    unlisten?.();
  };
}

/** Only for native drops. The filesystem plugin grants the dropped path on Drop. */
export async function readDroppedImage(path: string) {
  const drive = /^[a-z]:[\\/]/i.test(path);
  if (!isTauriEnvironment() || (!drive && !/^\/[^/\\]/.test(path))
      || /[\r\n]/.test(path) || path.includes("\0") || path.split(/[\\/]/).includes("..")
      || (drive && (path.slice(2).includes(":") || /[\\/](?:con|prn|aux|nul|com\d|lpt\d)(?:[.\\/]|$)/i.test(path)))) {
    throw new Error("Expected a local image path");
  }
  const { readFile } = await loadTauriFs();
  return readFile(path);
}

/** Bodhi validates the calling webview and returns only bounded raster image data. */
export async function readLocalImage(path: string): Promise<string> {
  if (!isTauriEnvironment()) throw new Error("Local image preview requires Bodhi");
  const { invoke } = await loadCore();
  return invoke<string>("read_local_image", { path });
}

class TauriFileOperations implements PlatformFileOperations {
  async saveFile(options: SaveFileOptions): Promise<SaveFileResult> {
    const { content, filters, defaultPath } = options;

    const { save } = await loadTauriDialog();
    const { writeFile, writeTextFile } = await loadTauriFs();

    const filePath = await save({
      filters: filters.map((f) => ({ name: f.name, extensions: [...f.extensions] })),
      defaultPath,
    });

    if (!filePath) {
      throw new Error("User cancelled save operation");
    }

    if (typeof content === "string") {
      await writeTextFile(filePath, content);
    } else {
      await writeFile(filePath, content);
    }

    return {
      filename: extractFilename(filePath, defaultPath),
      success: true,
    };
  }

  async pickDirectory(): Promise<string | null> {
    const { open } = await loadTauriDialog();
    const selected = await open({ directory: true, multiple: false });
    return typeof selected === "string" ? selected : null;
  }
}

class BrowserFileOperations implements PlatformFileOperations {
  async saveFile(options: SaveFileOptions): Promise<SaveFileResult> {
    const { content, filters, defaultPath } = options;
    const filename = extractFilename(defaultPath, defaultPath);

    if (typeof window === "undefined" || typeof document === "undefined") {
      throw new Error("File save is unavailable in this environment");
    }

    const mimeType = inferMimeType(filters, content);
    const blob =
      typeof content === "string"
        ? new Blob([content], { type: `${mimeType};charset=utf-8` })
        : new Blob([content as BlobPart], { type: mimeType });

    const objectUrl = URL.createObjectURL(blob);
    try {
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = filename;
      anchor.style.display = "none";
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
    } finally {
      URL.revokeObjectURL(objectUrl);
    }

    return { filename, success: true };
  }

  async pickDirectory(): Promise<string | null> {
    return null;
  }
}

const tauriFileOperations = new TauriFileOperations();
const browserFileOperations = new BrowserFileOperations();

const extractFilename = (value: string, fallback: string): string =>
  value.split(/[/\\]/).pop() || fallback;

const inferMimeType = (
  filters: ReadonlyArray<FileFilter>,
  content: SaveFileOptions["content"],
): string => {
  const firstExtension = filters[0]?.extensions?.[0]?.toLowerCase() || "";

  switch (firstExtension) {
    case "md":
      return "text/markdown";
    case "txt":
      return "text/plain";
    case "json":
      return "application/json";
    case "pdf":
      return "application/pdf";
    case "svg":
      return "image/svg+xml";
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    default:
      return typeof content === "string" ? "text/plain" : "application/octet-stream";
  }
};

const getPlatformFileOperations = (): PlatformFileOperations =>
  isTauriEnvironment() ? tauriFileOperations : browserFileOperations;

export class FileOperationsService {
  static async pickDirectory(): Promise<string | null> {
    return getPlatformFileOperations().pickDirectory();
  }

  static async saveFile(options: SaveFileOptions): Promise<SaveFileResult> {
    try {
      return await getPlatformFileOperations().saveFile(options);
    } catch (error) {
      return {
        filename: "",
        success: false,
        error: error instanceof Error ? error.message : "Unknown error occurred",
      };
    }
  }

  static async saveTextFile(
    content: string,
    filters: ReadonlyArray<FileFilter>,
    defaultPath: string,
  ): Promise<SaveFileResult> {
    return this.saveFile({ content, filters, defaultPath });
  }

  static async saveBinaryFile(
    content: Uint8Array,
    filters: ReadonlyArray<FileFilter>,
    defaultPath: string,
  ): Promise<SaveFileResult> {
    return this.saveFile({ content, filters, defaultPath });
  }

  static readonly FILTERS = {
    MARKDOWN: [{ name: "Markdown", extensions: ["md"] }],
    PDF: [{ name: "PDF", extensions: ["pdf"] }],
    SVG: [{ name: "SVG", extensions: ["svg"] }],
    PNG: [{ name: "PNG", extensions: ["png"] }],
    TEXT: [{ name: "Text", extensions: ["txt"] }],
    JSON: [{ name: "JSON", extensions: ["json"] }],
    ALL: [{ name: "All Files", extensions: ["*"] }],
  } as const;

  static generateTimestampedFilename(prefix: string, extension: string): string {
    const timestamp = new Date().toISOString().slice(0, 19).replace(/:/g, "-");
    return `${prefix}-${timestamp}.${extension}`;
  }
}
