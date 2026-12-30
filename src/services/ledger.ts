import { apiClient } from "./api"
import { createRecord, editRecord, listPath, type Edit, type Item, type Snapshot, type Version } from "../lib/ledger/protocol"

export { LEDGER_FEATURE, type Priority, type Status, type Todo, type Item, type Alert, type Snapshot, type Edit } from "../lib/ledger/protocol"

export const ledgerApi = {
  list: (summary = false) => apiClient.get<Snapshot>(listPath(summary)),
  create: (project: string, fields: Edit) => apiClient.post<Item>("ledger/records", createRecord(project, fields)),
  patch: (record: Version, fields: Edit) => {
    const { path, body } = editRecord(record, fields)
    return apiClient.patch<Item>(path, body)
  },
}
