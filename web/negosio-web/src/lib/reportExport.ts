import type {
  DeliveryReportPreset,
  FulfillmentStatus,
  PickupReportPreset,
  ReportPeriod,
} from '../api/types'

/** Which report an export is for. Each maps to one server endpoint under /api/reports/exports. */
export type ExportReportKind = 'sales' | 'deliveries' | 'pickups'

export type ExportFormat = 'xlsx' | 'pdf'

/** Same limit the server enforces (ReportExportOptions.MaxRangeDays); the server stays authoritative. */
export const MAX_EXPORT_RANGE_DAYS = 366

/** Asia/Manila is a fixed UTC+8 with no DST — the same rule as the server's ReportPeriodResolver. */
const MANILA_OFFSET_MS = 8 * 60 * 60 * 1000

/** Today's business date in Asia/Manila as yyyy-MM-dd, independent of the browser's time zone. */
export function manilaToday(now: Date = new Date()): string {
  return new Date(now.getTime() + MANILA_OFFSET_MS).toISOString().slice(0, 10)
}

export function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

export function firstOfMonth(isoDate: string): string {
  return `${isoDate.slice(0, 8)}01`
}

/** Inclusive day count between two yyyy-MM-dd dates (1 for a single day). */
export function inclusiveDays(from: string, to: string): number {
  const ms = new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()
  return Math.round(ms / 86_400_000) + 1
}

/** The concrete dates a sales-report period covers — mirrors ReportPeriodResolver so the export dialog shows,
 * as editable From/To dates, exactly the range the on-screen report is showing. */
export function resolvePeriodDates(
  period: ReportPeriod,
  fromDate: string,
  toDate: string,
  today: string,
): { from: string; to: string } {
  switch (period) {
    case 'Today':
      return { from: today, to: today }
    case 'Yesterday': {
      const y = addDays(today, -1)
      return { from: y, to: y }
    }
    case 'Last7Days':
      return { from: addDays(today, -6), to: today }
    case 'Last30Days':
      return { from: addDays(today, -29), to: today }
    case 'ThisMonth':
      return { from: firstOfMonth(today), to: today }
    case 'Custom':
      return { from: fromDate || today, to: toDate || today }
  }
}

export interface FulfillmentExportDefaults {
  from: string
  to: string
  status: FulfillmentStatus | undefined
}

/** Turns the fulfillment page's preset into explicit scheduled-date and status filters (the export always uses
 * explicit filters). "Overdue" becomes Pending scheduled up to yesterday — identical to the server's overdue rule
 * (Pending and scheduled before today). Open-ended presets get an editable default range. */
export function fulfillmentExportDefaults(
  preset: DeliveryReportPreset | PickupReportPreset | undefined,
  today: string,
): FulfillmentExportDefaults {
  const month = { from: firstOfMonth(today), to: today }
  switch (preset) {
    case 'Today':
      return { from: today, to: today, status: 'Pending' }
    case 'Upcoming':
      return { from: addDays(today, 1), to: addDays(today, 30), status: 'Pending' }
    case 'Overdue': {
      const yesterday = addDays(today, -1)
      const from = firstOfMonth(today) <= yesterday ? firstOfMonth(today) : firstOfMonth(yesterday)
      return { from, to: yesterday, status: 'Pending' }
    }
    case 'Pending':
      return { ...month, status: 'Pending' }
    case 'Delivered':
    case 'Claimed':
      return { ...month, status: 'Completed' }
    case 'Cancelled':
      return { ...month, status: 'Cancelled' }
    case 'All':
    case undefined:
      return { ...month, status: undefined }
  }
}

/** Client-side check before sending (the server validates again). Returns a message, or null when valid. */
export function validateExportRange(from: string, to: string, maxDays = MAX_EXPORT_RANGE_DAYS): string | null {
  if (!from || !to) return 'Choose both a From and a To date.'
  if (to < from) return 'The To date cannot be before the From date.'
  const days = inclusiveDays(from, to)
  if (days > maxDays) return `An export can cover at most ${maxDays} days; this range has ${days}. Choose a shorter range.`
  return null
}

const FILE_REPORT_NAMES: Record<ExportReportKind, string> = {
  sales: 'Sales',
  deliveries: 'Deliveries',
  pickups: 'Pickups',
}

/** Negosio_Sales_2026-11-01_to_2026-11-30.xlsx — same rule as the server; used if the server's
 * Content-Disposition header can't be read. */
export function buildExportFileName(kind: ExportReportKind, from: string, to: string, format: ExportFormat): string {
  return `Negosio_${FILE_REPORT_NAMES[kind]}_${from}_to_${to}.${format}`
}

/** Reads the file name from a Content-Disposition header (RFC 5987 filename* first, then filename). */
export function fileNameFromContentDisposition(header: string | null): string | null {
  if (!header) return null
  const star = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(header)
  if (star) {
    try {
      return decodeURIComponent(star[1].trim().replace(/^"|"$/g, ''))
    } catch {
      // fall through to the plain filename
    }
  }
  const plain = /filename\s*=\s*"?([^";]+)"?/.exec(header)
  return plain ? plain[1].trim() : null
}
