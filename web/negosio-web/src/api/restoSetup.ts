import { apiRequest } from './client'
import { qs } from './query-string'
import type { BranchDto, PagedResult } from './types'
import type {
  BulkAssignStationResultDto,
  CreateModifierGroupRequest,
  CreateModifierOptionRequest,
  CreateNamedRequest,
  ModifierGroupDto,
  ProductModifierGroupDto,
  ProductModifierGroupInput,
  RestoProductStationRowDto,
  RestoStationAssignmentSummaryDto,
  RestoStationDto,
  RestoStationImpactDto,
  RestoStationState,
  RestoTableDto,
  RestoTableImpactDto,
} from './restoTypes'

const post = <T>(path: string, body?: unknown) => apiRequest<T>(path, { method: 'POST', body })
const put = <T>(path: string, body: unknown) => apiRequest<T>(path, { method: 'PUT', body })

/** Branch-owned and tenant-wide RestoPOS setup. Authorization is enforced by the server; the UI only mirrors it. */
export const restoSetupApi = {
  // Service types (existing endpoint). Full replace: both flags are always sent.
  updateServiceTypes: (branchId: string, body: { supportsPayAsYouOrder: boolean; supportsBillOut: boolean }) =>
    put<BranchDto>(`/api/branches/${branchId}/resto-service-types`, body),

  // Tables
  listTables: (branchId: string) => apiRequest<RestoTableDto[]>(`/api/resto/tables${qs({ branchId })}`),
  createTable: (body: CreateNamedRequest) => post<RestoTableDto>('/api/resto/tables', body),
  renameTable: (id: string, name: string) => put<RestoTableDto>(`/api/resto/tables/${id}`, { name }),
  setTableActive: (id: string, active: boolean) =>
    post<RestoTableDto>(`/api/resto/tables/${id}/${active ? 'reactivate' : 'deactivate'}`),
  tableImpact: (id: string) => apiRequest<RestoTableImpactDto>(`/api/resto/tables/${id}/impact`),

  // Stations
  listStations: (branchId: string) => apiRequest<RestoStationDto[]>(`/api/resto/stations${qs({ branchId })}`),
  createStation: (body: CreateNamedRequest) => post<RestoStationDto>('/api/resto/stations', body),
  renameStation: (id: string, name: string) => put<RestoStationDto>(`/api/resto/stations/${id}`, { name }),
  setStationActive: (id: string, active: boolean) =>
    post<RestoStationDto>(`/api/resto/stations/${id}/${active ? 'reactivate' : 'deactivate'}`),
  stationImpact: (id: string) => apiRequest<RestoStationImpactDto>(`/api/resto/stations/${id}/impact`),

  // Modifier groups (tenant-wide; writes are Owner/Admin only)
  listModifierGroups: () => apiRequest<ModifierGroupDto[]>('/api/resto/modifier-groups'),
  createModifierGroup: (body: CreateModifierGroupRequest) => post<ModifierGroupDto>('/api/resto/modifier-groups', body),
  renameModifierGroup: (id: string, name: string) => put<ModifierGroupDto>(`/api/resto/modifier-groups/${id}`, { name }),
  setModifierGroupActive: (id: string, active: boolean) =>
    post<ModifierGroupDto>(`/api/resto/modifier-groups/${id}/${active ? 'reactivate' : 'deactivate'}`),
  addModifierOption: (groupId: string, body: CreateModifierOptionRequest) =>
    post<ModifierGroupDto>(`/api/resto/modifier-groups/${groupId}/options`, body),
  updateModifierOption: (groupId: string, optionId: string, body: CreateModifierOptionRequest) =>
    put<ModifierGroupDto>(`/api/resto/modifier-groups/${groupId}/options/${optionId}`, body),
  setModifierOptionActive: (groupId: string, optionId: string, active: boolean) =>
    post<ModifierGroupDto>(`/api/resto/modifier-groups/${groupId}/options/${optionId}/${active ? 'reactivate' : 'deactivate'}`),

  // Product attachments (read: Owner/Admin/Manager; full-replace write: Owner/Admin)
  getProductGroups: (productId: string) =>
    apiRequest<ProductModifierGroupDto[]>(`/api/resto/products/${productId}/modifier-groups`),
  setProductGroups: (productId: string, groups: ProductModifierGroupInput[]) =>
    put<ProductModifierGroupDto[]>(`/api/resto/products/${productId}/modifier-groups`, { groups }),

  // Station assignment
  assignmentSummary: (branchId: string) =>
    apiRequest<RestoStationAssignmentSummaryDto>(`/api/resto/branches/${branchId}/station-assignments/summary`),
  listAssignments: (branchId: string, params: { search?: string; state?: RestoStationState; page?: number; pageSize?: number }) =>
    apiRequest<PagedResult<RestoProductStationRowDto>>(
      `/api/resto/branches/${branchId}/station-assignments${qs({ ...params })}`,
    ),
  setProductStation: (branchId: string, productId: string, stationId: string | null) =>
    put<RestoProductStationRowDto>(`/api/resto/branches/${branchId}/products/${productId}/station`, { stationId }),
  bulkAssign: (branchId: string, stationId: string) =>
    post<BulkAssignStationResultDto>(`/api/resto/branches/${branchId}/station-assignments/bulk`, { stationId }),
}
