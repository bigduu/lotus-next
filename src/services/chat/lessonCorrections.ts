import { apiClient } from "@services/api"
import { lessonEndpoint, lessonReceipt, lessonSources, type Decision, type LessonSource, type Receipt } from "./lessonCorrectionProtocol"
export type { Decision, LessonSource, Receipt } from "./lessonCorrectionProtocol"

export async function listLessons(session: string, message: string): Promise<LessonSource[]> {
  const response = await apiClient.get<unknown>(lessonEndpoint(session, message), { cache: "no-store", redirect: "error" })
  return lessonSources(response)
}

export async function applyCorrection(session: string, message: string, target: string, action: Decision): Promise<Receipt> {
  const result = await apiClient.postOnce<unknown>(lessonEndpoint(session, message), { target, action }, { redirect: "error" })
  return lessonReceipt(result, action)
}
