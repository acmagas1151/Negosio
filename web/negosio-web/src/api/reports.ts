import { apiDownload, apiRequest } from './client'
import { qs } from './query-string'
import type { ExportFormat } from '../lib/reportExport'
import type {
  BranchPerformanceResultDto,
  CashierPerformanceResultDto,
  CategoryPerformanceDto,
  DeliveryFulfillmentReportParams,
  DeliveryFulfillmentReportResultDto,
  DeliveryReportParams,
  DeliveryReportResultDto,
  FulfillmentStatus,
  PagedResult,
  PickupReportParams,
  PickupReportResultDto,
  RegisterPerformanceResultDto,
  RegisterSessionReconciliationRowDto,
  ReportFilterParams,
  ReportsOverviewDto,
  TopProductDto,
} from './types'

export const reportsApi = {
  overview: (params: ReportFilterParams) =>
    apiRequest<ReportsOverviewDto>(`/api/reports/overview${qs({ ...params })}`),

  topProducts: (params: ReportFilterParams, top: number) =>
    apiRequest<TopProductDto[]>(`/api/reports/top-products${qs({ ...params, top })}`),

  categories: (params: ReportFilterParams) =>
    apiRequest<CategoryPerformanceDto[]>(`/api/reports/categories${qs({ ...params })}`),

  deliveries: (params: DeliveryReportParams) =>
    apiRequest<DeliveryReportResultDto>(`/api/reports/deliveries${qs({ ...params })}`),

  deliveryFulfillment: (params: DeliveryFulfillmentReportParams) =>
    apiRequest<DeliveryFulfillmentReportResultDto>(
      `/api/reports/delivery-fulfillment${qs({ ...params })}`,
    ),

  pickups: (params: PickupReportParams) =>
    apiRequest<PickupReportResultDto>(`/api/reports/pickup${qs({ ...params })}`),

  branchPerformance: (params: ReportFilterParams) =>
    apiRequest<BranchPerformanceResultDto>(`/api/reports/branch-performance${qs({ ...params })}`),

  registerPerformance: (params: ReportFilterParams) =>
    apiRequest<RegisterPerformanceResultDto>(`/api/reports/register-performance${qs({ ...params })}`),

  registerSessions: (params: ReportFilterParams & { page: number; pageSize: number }) =>
    apiRequest<PagedResult<RegisterSessionReconciliationRowDto>>(
      `/api/reports/register-sessions${qs({ ...params })}`,
    ),

  cashierPerformance: (params: ReportFilterParams) =>
    apiRequest<CashierPerformanceResultDto>(`/api/reports/cashier-performance${qs({ ...params })}`),

  // ---- Exports (server-generated .xlsx / .pdf; same scoping and filters as the on-screen reports) ----

  exportSales: (params: SalesExportParams, signal?: AbortSignal) =>
    apiDownload(`/api/reports/exports/sales${qs({ ...params })}`, signal),

  exportDeliveries: (params: FulfillmentExportParams, signal?: AbortSignal) =>
    apiDownload(`/api/reports/exports/deliveries${qs({ ...params })}`, signal),

  exportPickups: (params: FulfillmentExportParams, signal?: AbortSignal) =>
    apiDownload(`/api/reports/exports/pickups${qs({ ...params })}`, signal),
}

export interface SalesExportParams {
  format: ExportFormat
  period: 'Custom'
  fromDate: string
  toDate: string
  branchId?: string
  registerId?: string
  cashierId?: string
}

export interface FulfillmentExportParams {
  format: ExportFormat
  fromDate: string
  toDate: string
  branchId?: string
  status?: FulfillmentStatus
  search?: string
}
