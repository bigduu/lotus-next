import { createContext } from "solid-js"
import type { FileChangeResultPayload } from "@shared/utils/resultFormatters"

/** Only the primary transcript can address files in the current chat's Review. */
export const FileReviewContext = createContext<((payload: FileChangeResultPayload) => void) | null>(null)

export const FilePreviewContext = createContext<((path: string) => void) | null>(null)
