import { writeFile } from "fs/promises"
import { homedir } from "os"
import { FileDialog, type SaveFileOptions } from "nsh/desktop"

type Download = {
  name: string
  title: string
  data: string | Uint8Array
  format?: { name: string; extension: string }
  valid?: () => boolean | Promise<boolean>
}

type SavePanel = {
  directory: string
  choose(options: SaveFileOptions): Promise<string | null>
  write(path: string, data: string | Uint8Array): Promise<void>
}

function downloads(): SavePanel {
  return {
    directory: homedir() + "/Downloads",
    choose: (options) => FileDialog.saveFile(options),
    write: (path, data) => writeFile(path, data),
  }
}

// NSH grants access to the exact selection even outside the manifest's write
// scope. Keep the app's Downloads policy and recheck the source after the panel.
export async function saveDownload(file: Download, panel: SavePanel = downloads()) {
  const { directory } = panel
  const format = file.format
  const path = await panel.choose({
    fileName: file.name,
    directory,
    title: file.title,
    ...(format ? { filters: [{ name: format.name, extensions: [format.extension] }] } : {}),
  })
  if (path === null) return false
  const parts = path.slice(directory.length + 1).split("/")
  if (
    !path.startsWith(directory + "/") ||
    parts.some((part) => !part || part === "." || part === ".." || part.includes("\0")) ||
    (format && !path.toLowerCase().endsWith("." + format.extension))
  )
    throw Error(format ? "请选择下载文件夹中的 ." + format.extension + " 文件" : "请选择下载文件夹中的文件")
  if (file.valid && !(await file.valid())) throw Error("页面或会话已变化，请重新保存")
  await panel.write(path, file.data)
  return true
}
