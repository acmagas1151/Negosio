import { apiRequest } from './client'
import { qs } from './query-string'
import type { PagedResult } from './types'
import type {
  AddRestoItemRequest,
  CancelRestoOrderRequest,
  OpenRestoOrderRequest,
  PendingPayoReleaseRowDto,
  RestoSettlementResultDto,
  RestoStockCheckDto,
  SettleRestoOrderRequest,
  UnacknowledgedTicketRowDto,
  RestoKeysetPageDto,
  RestoMenuItemDto,
  RestoOrderDto,
  RestoOrderListRowDto,
  RestoOrderStatus,
  RestoStructuralRequest,
  VoidRestoItemRequest,
} from './restoTypes'

const post = <T>(path: string, body: unknown) => apiRequest<T>(path, { method: 'POST', body })

/** RestoPOS ordering. Money is whatever the server returns; every structural write echoes the last-seen rowVersion. */
export const restoOrdersApi = {
  menu: (params: { branchId: string; search?: string; categoryId?: string; page?: number; pageSize?: number }) =>
    apiRequest<PagedResult<RestoMenuItemDto>>(`/api/resto/menu${qs({ ...params })}`),

  open: (body: OpenRestoOrderRequest) => post<RestoOrderDto>('/api/resto/orders', body),
  get: (id: string) => apiRequest<RestoOrderDto>(`/api/resto/orders/${id}`),
  list: (params: { branchId?: string; status?: RestoOrderStatus; mine?: boolean; afterId?: string; limit?: number }) =>
    apiRequest<RestoKeysetPageDto<RestoOrderListRowDto>>(`/api/resto/orders${qs({ ...params })}`),

  addRound: (id: string, body: RestoStructuralRequest) => post<RestoOrderDto>(`/api/resto/orders/${id}/rounds`, body),
  addItem: (id: string, body: AddRestoItemRequest) => post<RestoOrderDto>(`/api/resto/orders/${id}/items`, body),
  voidItem: (id: string, itemId: string, body: VoidRestoItemRequest) =>
    post<RestoOrderDto>(`/api/resto/orders/${id}/items/${itemId}/void`, body),
  stockCheck: (id: string) => apiRequest<RestoStockCheckDto>(`/api/resto/orders/${id}/stock-check?purpose=Settlement`),
  settle: (id: string, body: SettleRestoOrderRequest) => post<RestoSettlementResultDto>(`/api/resto/orders/${id}/settle`, body),
  releaseRound: (id: string, roundId: string, body: RestoStructuralRequest) =>
    post<RestoOrderDto>(`/api/resto/orders/${id}/rounds/${roundId}/release`, body),
  pendingReleases: (params: { branchId: string; afterOrderId?: string; limit?: number }) =>
    apiRequest<RestoKeysetPageDto<PendingPayoReleaseRowDto>>(`/api/resto/orders/pending-releases${qs({ ...params })}`),
  unacknowledgedTickets: (params: { branchId: string; afterItemId?: string; limit?: number }) =>
    apiRequest<RestoKeysetPageDto<UnacknowledgedTicketRowDto>>(`/api/resto/orders/unacknowledged-tickets${qs({ ...params })}`),

  cancel: (id: string, body: CancelRestoOrderRequest) => post<RestoOrderDto>(`/api/resto/orders/${id}/cancel`, body),
}
