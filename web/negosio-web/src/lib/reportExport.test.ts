import { describe, expect, it } from 'vitest'
import {
  buildExportFileName,
  fileNameFromContentDisposition,
  fulfillmentExportDefaults,
  inclusiveDays,
  manilaToday,
  resolvePeriodDates,
  validateExportRange,
} from './reportExport'

describe('manilaToday', () => {
  it('uses the Manila calendar day, not UTC or the browser zone', () => {
    // 2026-11-30 16:30 UTC is 2026-12-01 00:30 in Manila.
    expect(manilaToday(new Date('2026-11-30T16:30:00Z'))).toBe('2026-12-01')
    expect(manilaToday(new Date('2026-11-30T15:59:59Z'))).toBe('2026-11-30')
  })
})

describe('resolvePeriodDates', () => {
  const today = '2026-11-30'
  it.each([
    ['Today', '2026-11-30', '2026-11-30'],
    ['Yesterday', '2026-11-29', '2026-11-29'],
    ['Last7Days', '2026-11-24', '2026-11-30'],
    ['Last30Days', '2026-11-01', '2026-11-30'],
    ['ThisMonth', '2026-11-01', '2026-11-30'],
  ] as const)('%s mirrors the server resolver', (period, from, to) => {
    expect(resolvePeriodDates(period, '', '', today)).toEqual({ from, to })
  })

  it('keeps a custom range as chosen', () => {
    expect(resolvePeriodDates('Custom', '2026-10-01', '2026-10-15', today)).toEqual({ from: '2026-10-01', to: '2026-10-15' })
  })

  it('crosses a month boundary for Last 7 days', () => {
    expect(resolvePeriodDates('Last7Days', '', '', '2026-12-03')).toEqual({ from: '2026-11-27', to: '2026-12-03' })
  })
})

describe('fulfillmentExportDefaults', () => {
  const today = '2026-11-30'
  it('maps every preset to explicit scheduled dates and status', () => {
    expect(fulfillmentExportDefaults('All', today)).toEqual({ from: '2026-11-01', to: today, status: undefined })
    expect(fulfillmentExportDefaults(undefined, today)).toEqual({ from: '2026-11-01', to: today, status: undefined })
    expect(fulfillmentExportDefaults('Today', today)).toEqual({ from: today, to: today, status: 'Pending' })
    expect(fulfillmentExportDefaults('Upcoming', today)).toEqual({ from: '2026-12-01', to: '2026-12-30', status: 'Pending' })
    expect(fulfillmentExportDefaults('Delivered', today)).toEqual({ from: '2026-11-01', to: today, status: 'Completed' })
    expect(fulfillmentExportDefaults('Claimed', today)).toEqual({ from: '2026-11-01', to: today, status: 'Completed' })
    expect(fulfillmentExportDefaults('Pending', today)).toEqual({ from: '2026-11-01', to: today, status: 'Pending' })
    expect(fulfillmentExportDefaults('Cancelled', today)).toEqual({ from: '2026-11-01', to: today, status: 'Cancelled' })
  })

  it('treats Overdue as pending schedules up to yesterday', () => {
    expect(fulfillmentExportDefaults('Overdue', today)).toEqual({ from: '2026-11-01', to: '2026-11-29', status: 'Pending' })
  })

  it('keeps Overdue valid on the first of a month', () => {
    expect(fulfillmentExportDefaults('Overdue', '2026-12-01')).toEqual({ from: '2026-11-01', to: '2026-11-30', status: 'Pending' })
  })
})

describe('validateExportRange', () => {
  it('requires both dates and the right order', () => {
    expect(validateExportRange('', '2026-11-30')).toMatch(/both/)
    expect(validateExportRange('2026-11-30', '2026-11-01')).toMatch(/cannot be before/)
  })

  it('allows exactly the maximum and rejects one day more', () => {
    expect(inclusiveDays('2026-01-01', '2026-12-31')).toBe(365)
    expect(validateExportRange('2026-01-01', '2027-01-01')).toBeNull()
    expect(validateExportRange('2026-01-01', '2027-01-02')).toMatch(/at most 366 days/)
  })
})

describe('file names', () => {
  it('follows the documented naming rule', () => {
    expect(buildExportFileName('sales', '2026-11-01', '2026-11-30', 'xlsx')).toBe('Negosio_Sales_2026-11-01_to_2026-11-30.xlsx')
    expect(buildExportFileName('deliveries', '2026-11-01', '2026-11-30', 'pdf')).toBe('Negosio_Deliveries_2026-11-01_to_2026-11-30.pdf')
  })

  it('reads the server file name from Content-Disposition', () => {
    expect(
      fileNameFromContentDisposition(
        "attachment; filename=Negosio_Sales_2026-11-01_to_2026-11-30.xlsx; filename*=UTF-8''Negosio_Sales_2026-11-01_to_2026-11-30.xlsx",
      ),
    ).toBe('Negosio_Sales_2026-11-01_to_2026-11-30.xlsx')
    expect(fileNameFromContentDisposition('attachment; filename="report.pdf"')).toBe('report.pdf')
    expect(fileNameFromContentDisposition(null)).toBeNull()
  })
})
