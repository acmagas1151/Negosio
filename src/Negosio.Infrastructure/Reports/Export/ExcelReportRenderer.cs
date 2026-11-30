using ClosedXML.Excel;
using Negosio.Application.Reports;
using Negosio.Application.Reports.Export;
using Negosio.Domain.Enums;

namespace Negosio.Infrastructure.Reports.Export;

/// <summary>
/// Genuine .xlsx output (ClosedXML, MIT). Prints the figures it is given — every total comes from the
/// export data's summary, never from a spreadsheet formula or a re-addition here. User-entered text is always
/// written as a string cell (never a formula) and gets Excel's quote prefix when it starts with a formula
/// trigger character, so it stays inert even if a user later edits the cell.
/// </summary>
public sealed class ExcelReportRenderer : IReportExcelRenderer
{
    internal const string MoneyFormat = "\"₱\"#,##0.00;-\"₱\"#,##0.00;\"₱\"0.00";
    private const string QuantityFormat = "#,##0.###";
    private const string IntegerFormat = "#,##0";
    private const string DateFormat = "yyyy-mm-dd";
    private const string DateTimeFormat = "yyyy-mm-dd hh:mm";
    private const string PercentNumberFormat = "0.0";

    private static readonly PaymentMethod[] PaymentColumns =
        [PaymentMethod.Cash, PaymentMethod.Card, PaymentMethod.GCash, PaymentMethod.Maya, PaymentMethod.BankTransfer, PaymentMethod.Other];

    public byte[] RenderSales(SalesExportData data)
    {
        using var workbook = NewWorkbook(data.Header);
        var k = data.Kpis;

        var summary = workbook.Worksheets.Add("Summary");
        var row = WriteHeaderBlock(summary, data.Header, data.Sales.Count + data.VoidedSales.Count + data.Returns.Count);
        row = WriteSectionTitle(summary, row, "Totals (same figures as the on-screen report)");
        row = WriteSummaryValue(summary, row, "Gross sales", k.GrossSales, CellKind.Money);
        row = WriteSummaryValue(summary, row, "Discounts", k.Discounts, CellKind.Money);
        row = WriteSummaryValue(summary, row, "Tax", k.Tax, CellKind.Money);
        row = WriteSummaryValue(summary, row, "Net sales (includes delivery charges)", k.NetSales, CellKind.Money);
        row = WriteSummaryValue(summary, row, "Transactions", k.CompletedTransactions, CellKind.Integer);
        row = WriteSummaryValue(summary, row, "Average sale", k.AverageTransactionValue, CellKind.Money);
        row = WriteSummaryValue(summary, row, "Items sold", k.TotalItemsSold, CellKind.Quantity);
        row = WriteSummaryValue(summary, row, "Returns (count)", k.ReturnsCount, CellKind.Integer);
        row = WriteSummaryValue(summary, row, "Returns (refunded)", k.Returns, CellKind.Money);
        row = WriteSummaryValue(summary, row, "Net collected (net sales − returns)", k.NetCollected, CellKind.Money);
        row = WriteSummaryValue(summary, row, "Voided sales (count, excluded above)", k.VoidedSalesCount, CellKind.Integer);
        row = WriteSummaryValue(summary, row, "Voided sales (value, excluded above)", k.VoidedSalesValue, CellKind.Money);
        row++;
        row = WriteNote(summary, row, "Sales sheet: one row per completed, partially refunded or refunded sale (voided sales are listed separately). Its columns add up to the totals above.");
        row = WriteNote(summary, row, "Payment columns are amounts applied to the sale (change excluded); a split-tender sale has more than one payment column filled but is still one transaction.");
        WriteEmptyNoteIfNeeded(summary, row, data.Sales.Count + data.VoidedSales.Count + data.Returns.Count);
        FinishSummary(summary);

        var salesColumns = new List<Column<SalesExportRow>>
        {
            Col<SalesExportRow>("Sale #", 14, CellKind.Text, r => r.SaleNumber),
            Col<SalesExportRow>("Date & time", 17, CellKind.DateTime, r => r.CreatedAtLocal),
            Col<SalesExportRow>("Branch", 18, CellKind.Text, r => r.BranchName, wrap: true),
            Col<SalesExportRow>("Register", 16, CellKind.Text, r => r.RegisterName, wrap: true),
            Col<SalesExportRow>("Cashier", 20, CellKind.Text, r => r.CashierName, wrap: true),
            Col<SalesExportRow>("Origin", 11, CellKind.Text, r => OriginLabel(r.Origin)),
            Col<SalesExportRow>("Status", 17, CellKind.Text, r => SaleStatusLabel(r.Status)),
            Col<SalesExportRow>("Items", 9, CellKind.Quantity, r => r.Items),
            Col<SalesExportRow>("Gross", 13, CellKind.Money, r => r.Gross),
            Col<SalesExportRow>("Discount", 12, CellKind.Money, r => r.Discount),
            Col<SalesExportRow>("Tax", 12, CellKind.Money, r => r.Tax),
            Col<SalesExportRow>("Delivery charge", 13, CellKind.Money, r => r.DeliveryCharge),
            Col<SalesExportRow>("Net (sale total)", 14, CellKind.Money, r => r.Net),
        };
        salesColumns.AddRange(PaymentColumns.Select(m =>
            Col<SalesExportRow>(ReportsService.PaymentMethodLabel(m), 13, CellKind.Money,
                r => r.Payments.TryGetValue(m, out var amount) ? amount : 0m)));
        salesColumns.Add(Col<SalesExportRow>("Payment methods", 22, CellKind.Text, r => r.PaymentMethods, wrap: true));
        WriteTableSheet(workbook, "Sales", salesColumns, data.Sales, freezeFirstColumn: true);

        WriteTableSheet(workbook, "Payment Breakdown", new List<Column<PaymentMethodBreakdownDto>>
        {
            Col<PaymentMethodBreakdownDto>("Payment method", 20, CellKind.Text, r => ReportsService.PaymentMethodLabel(r.Method)),
            Col<PaymentMethodBreakdownDto>("Amount", 16, CellKind.Money, r => r.Amount),
            Col<PaymentMethodBreakdownDto>("Payment records", 16, CellKind.Integer, r => r.PaymentCount),
            Col<PaymentMethodBreakdownDto>("Share (%)", 11, CellKind.Percent, r => r.Percentage),
        }, data.PaymentMethods, note: "Counts payment records: a split-tender sale counts once per method used.");

        WriteTableSheet(workbook, "Voided Sales", new List<Column<VoidedSaleExportRow>>
        {
            Col<VoidedSaleExportRow>("Sale #", 14, CellKind.Text, r => r.SaleNumber),
            Col<VoidedSaleExportRow>("Sale date", 17, CellKind.DateTime, r => r.CreatedAtLocal),
            Col<VoidedSaleExportRow>("Voided at", 17, CellKind.DateTime, r => r.VoidedAtLocal),
            Col<VoidedSaleExportRow>("Branch", 18, CellKind.Text, r => r.BranchName, wrap: true),
            Col<VoidedSaleExportRow>("Voided by", 20, CellKind.Text, r => r.VoidedByName, wrap: true),
            Col<VoidedSaleExportRow>("Approved by", 20, CellKind.Text, r => r.ApprovedByName, wrap: true),
            Col<VoidedSaleExportRow>("Reason", 40, CellKind.Text, r => r.Reason, wrap: true),
            Col<VoidedSaleExportRow>("Value", 14, CellKind.Money, r => r.Value),
        }, data.VoidedSales);

        WriteTableSheet(workbook, "Returns", new List<Column<ReturnExportRow>>
        {
            Col<ReturnExportRow>("Return #", 14, CellKind.Text, r => r.ReturnNumber),
            Col<ReturnExportRow>("Original sale #", 15, CellKind.Text, r => r.SaleNumber),
            Col<ReturnExportRow>("Return date", 17, CellKind.DateTime, r => r.CreatedAtLocal),
            Col<ReturnExportRow>("Branch", 18, CellKind.Text, r => r.BranchName, wrap: true),
            Col<ReturnExportRow>("Processed by", 20, CellKind.Text, r => r.ProcessedByName, wrap: true),
            Col<ReturnExportRow>("Approved by", 20, CellKind.Text, r => r.ApprovedByName, wrap: true),
            Col<ReturnExportRow>("Reason", 40, CellKind.Text, r => r.Reason, wrap: true),
            Col<ReturnExportRow>("Refund", 14, CellKind.Money, r => r.Refund),
        }, data.Returns);

        WriteTableSheet(workbook, "Categories", new List<Column<CategoryPerformanceDto>>
        {
            Col<CategoryPerformanceDto>("Category", 28, CellKind.Text, r => r.CategoryName, wrap: true),
            Col<CategoryPerformanceDto>("Quantity sold", 15, CellKind.Quantity, r => r.QuantitySold),
            Col<CategoryPerformanceDto>("Sales amount", 16, CellKind.Money, r => r.SalesAmount),
            Col<CategoryPerformanceDto>("Share of sales (%)", 17, CellKind.Percent, r => r.PercentageOfSales),
        }, data.Categories, note: "Sales amount is the sum of line net amounts by the product's current category.");

        return Save(workbook);
    }

    public byte[] RenderFulfillment(FulfillmentExportData data)
    {
        var isDelivery = data.Method == FulfillmentMethod.Delivery;
        var noun = isDelivery ? "Delivery" : "Pickup";
        using var workbook = NewWorkbook(data.Header);

        var summary = workbook.Worksheets.Add("Summary");
        var row = WriteHeaderBlock(summary, data.Header, data.Rows.Count);
        row = WriteSectionTitle(summary, row, "Totals (same figures as the on-screen report)");
        row = WriteSummaryValue(summary, row, "Schedules", data.TotalSchedules, CellKind.Integer);
        row = WriteSummaryValue(summary, row, "Distinct sales", data.DistinctSalesCount, CellKind.Integer);
        if (isDelivery)
        {
            row = WriteSummaryValue(summary, row, "Free-delivery sales", data.FreeDeliverySalesCount ?? 0, CellKind.Integer);
            row = WriteSummaryValue(summary, row, "Charged-delivery sales", data.ChargedDeliverySalesCount ?? 0, CellKind.Integer);
            row = WriteSummaryValue(summary, row, "Total delivery charges (each sale once)", data.TotalDeliveryCharges ?? 0m, CellKind.Money);
            row = WriteSummaryValue(summary, row, "Average charge per sale", data.AverageDeliveryChargePerSale ?? 0m, CellKind.Money);
        }

        row++;
        row = WriteSectionTitle(summary, row, "Schedules by status");
        row = WriteSummaryValue(summary, row, "Pending", data.PendingCount, CellKind.Integer);
        row = WriteSummaryValue(summary, row, "  of which overdue", data.OverdueCount, CellKind.Integer);
        row = WriteSummaryValue(summary, row, isDelivery ? "Delivered" : "Claimed", data.CompletedCount, CellKind.Integer);
        row = WriteSummaryValue(summary, row, "Cancelled", data.CancelledCount, CellKind.Integer);
        row++;
        row = WriteNote(summary, row, $"Each row on the Schedules sheet is one {noun.ToLowerInvariant()} schedule, not a sale. A rescheduled sale appears once per schedule.");
        row = WriteNote(summary, row, isDelivery
            ? "\"Sale total\" and \"Delivery charge\" are per-sale reference values that repeat on every schedule of the same sale. Do not add them up; use the totals above."
            : "\"Sale total\" is a per-sale reference value that repeats on every schedule of the same sale. Do not add it up.");
        row = WriteNote(summary, row, "Overdue = still pending and scheduled before the day this file was generated.");
        WriteEmptyNoteIfNeeded(summary, row, data.Rows.Count);
        FinishSummary(summary);

        var columns = new List<Column<FulfillmentExportRow>>
        {
            Col<FulfillmentExportRow>(noun, 11, CellKind.Text, r => $"{noun} {r.SequenceNumber}"),
            Col<FulfillmentExportRow>("Sale #", 14, CellKind.Text, r => r.SaleNumber),
            Col<FulfillmentExportRow>("Branch", 16, CellKind.Text, r => r.BranchName, wrap: true),
            Col<FulfillmentExportRow>("Scheduled", 12, CellKind.Date, r => r.ScheduledDate.ToDateTime(TimeOnly.MinValue)),
            Col<FulfillmentExportRow>("Status", 12, CellKind.Text, r => StatusLabel(r.Status, data.Method)),
            Col<FulfillmentExportRow>("Overdue", 9, CellKind.Text, r => r.IsOverdue ? "Yes" : "No"),
            Col<FulfillmentExportRow>("Recipient", 22, CellKind.Text, r => r.RecipientName, wrap: true),
        };
        if (isDelivery)
        {
            columns.Add(Col<FulfillmentExportRow>("Address", 40, CellKind.Text, r => r.Address, wrap: true));
        }

        columns.Add(Col<FulfillmentExportRow>("Contact number", 16, CellKind.Text, r => r.ContactNumber));
        columns.Add(Col<FulfillmentExportRow>("Notes", 40, CellKind.Text, r => r.Notes, wrap: true));
        if (isDelivery)
        {
            columns.Add(Col<FulfillmentExportRow>("Delivery charge (per sale, reference)", 16, CellKind.Money, r => r.DeliveryCharge ?? 0m));
        }

        columns.Add(Col<FulfillmentExportRow>("Sale total (per sale, reference)", 16, CellKind.Money, r => r.SaleTotal));
        columns.Add(Col<FulfillmentExportRow>("Payment methods", 20, CellKind.Text, r => r.PaymentMethods, wrap: true));
        columns.Add(Col<FulfillmentExportRow>("Prepared by", 20, CellKind.Text, r => r.PreparedByName, wrap: true));
        columns.Add(Col<FulfillmentExportRow>(isDelivery ? "Delivered at" : "Claimed at", 17, CellKind.DateTime, r => r.CompletedAtLocal));
        columns.Add(Col<FulfillmentExportRow>("Cancelled at", 17, CellKind.DateTime, r => r.CancelledAtLocal));
        columns.Add(Col<FulfillmentExportRow>("Cancellation reason", 30, CellKind.Text, r => r.CancellationReason, wrap: true));
        columns.Add(Col<FulfillmentExportRow>("Cancellation disposition", 22, CellKind.Text, r => DispositionLabel(r.CancellationDisposition)));
        columns.Add(Col<FulfillmentExportRow>("Created at", 17, CellKind.DateTime, r => r.CreatedAtLocal));
        WriteTableSheet(workbook, "Schedules", columns, data.Rows, freezeFirstColumn: true);

        return Save(workbook);
    }

    // ---- building blocks ----

    internal enum CellKind { Text, Money, Quantity, Integer, Date, DateTime, Percent }

    internal sealed record Column<T>(string Header, double Width, CellKind Kind, Func<T, object?> Value, bool Wrap);

    private static Column<T> Col<T>(string header, double width, CellKind kind, Func<T, object?> value, bool wrap = false) =>
        new(header, width, kind, value, wrap);

    private static XLWorkbook NewWorkbook(ReportExportHeader header)
    {
        var workbook = new XLWorkbook();
        workbook.Properties.Title = $"{header.BusinessName} - {header.ReportTitle}";
        workbook.Properties.Author = "Negosio";
        workbook.Properties.Company = header.BusinessName;
        workbook.Style.Font.FontName = "Calibri";
        workbook.Style.Font.FontSize = 11;
        return workbook;
    }

    private static byte[] Save(XLWorkbook workbook)
    {
        using var stream = new MemoryStream();
        workbook.SaveAs(stream);
        return stream.ToArray();
    }

    private static int WriteHeaderBlock(IXLWorksheet sheet, ReportExportHeader header, int rowCount)
    {
        SetText(sheet.Cell(1, 1), header.BusinessName);
        sheet.Cell(1, 1).Style.Font.Bold = true;
        sheet.Cell(1, 1).Style.Font.FontSize = 16;
        SetText(sheet.Cell(2, 1), header.ReportTitle);
        sheet.Cell(2, 1).Style.Font.FontSize = 13;

        var row = 4;
        row = WriteSummaryValue(sheet, row, "Period", $"{header.FromDate:yyyy-MM-dd} to {header.ToDate:yyyy-MM-dd} (inclusive)", CellKind.Text);
        row = WriteSummaryValue(sheet, row, "Date basis", header.DateBasis, CellKind.Text);
        row = WriteSummaryValue(sheet, row, "Time zone", header.TimeZoneLabel, CellKind.Text);
        foreach (var filter in header.Filters)
        {
            row = WriteSummaryValue(sheet, row, filter.Label, filter.Value, CellKind.Text);
        }

        row = WriteSummaryValue(sheet, row, "Generated at", header.GeneratedAtLocal, CellKind.DateTime);
        row = WriteSummaryValue(sheet, row, "Generated by", header.GeneratedBy, CellKind.Text);
        row = WriteSummaryValue(sheet, row, "Records exported", rowCount, CellKind.Integer);
        return row + 1;
    }

    private static int WriteSectionTitle(IXLWorksheet sheet, int row, string title)
    {
        SetText(sheet.Cell(row, 1), title);
        sheet.Cell(row, 1).Style.Font.Bold = true;
        sheet.Cell(row, 1).Style.Font.FontColor = XLColor.FromHtml("#1D4ED8");
        return row + 1;
    }

    private static int WriteSummaryValue(IXLWorksheet sheet, int row, string label, object? value, CellKind kind)
    {
        SetText(sheet.Cell(row, 1), label);
        sheet.Cell(row, 1).Style.Font.Bold = true;
        WriteCell(sheet.Cell(row, 2), value, kind);
        sheet.Cell(row, 2).Style.Alignment.Horizontal = kind == CellKind.Text ? XLAlignmentHorizontalValues.Left : XLAlignmentHorizontalValues.Right;
        sheet.Cell(row, 2).Style.Alignment.WrapText = kind == CellKind.Text;
        return row + 1;
    }

    private static int WriteNote(IXLWorksheet sheet, int row, string note)
    {
        SetText(sheet.Cell(row, 1), note);
        sheet.Cell(row, 1).Style.Font.Italic = true;
        sheet.Cell(row, 1).Style.Font.FontColor = XLColor.FromHtml("#475569");
        return row + 1;
    }

    private static void WriteEmptyNoteIfNeeded(IXLWorksheet sheet, int row, int records)
    {
        if (records == 0)
        {
            WriteNote(sheet, row, "No records for the selected filters.");
        }
    }

    private static void FinishSummary(IXLWorksheet sheet)
    {
        sheet.Column(1).Width = 42;
        sheet.Column(2).Width = 70;
        sheet.Column(1).Style.Alignment.Vertical = XLAlignmentVerticalValues.Top;
        sheet.Column(2).Style.Alignment.Vertical = XLAlignmentVerticalValues.Top;
        sheet.SheetView.FreezeRows(2);
    }

    private static void WriteTableSheet<T>(
        XLWorkbook workbook, string name, IReadOnlyList<Column<T>> columns, IReadOnlyList<T> rows,
        bool freezeFirstColumn = false, string? note = null)
    {
        var sheet = workbook.Worksheets.Add(name);
        var headerRow = 1;
        for (var c = 0; c < columns.Count; c++)
        {
            var cell = sheet.Cell(headerRow, c + 1);
            SetText(cell, columns[c].Header);
            cell.Style.Font.Bold = true;
            cell.Style.Font.FontColor = XLColor.White;
            cell.Style.Fill.BackgroundColor = XLColor.FromHtml("#1D4ED8");
            cell.Style.Alignment.WrapText = true;
            cell.Style.Alignment.Vertical = XLAlignmentVerticalValues.Center;
            sheet.Column(c + 1).Width = columns[c].Width;
        }

        for (var r = 0; r < rows.Count; r++)
        {
            for (var c = 0; c < columns.Count; c++)
            {
                var cell = sheet.Cell(headerRow + 1 + r, c + 1);
                WriteCell(cell, columns[c].Value(rows[r]), columns[c].Kind);
                if (columns[c].Wrap)
                {
                    cell.Style.Alignment.WrapText = true;
                }

                cell.Style.Alignment.Vertical = XLAlignmentVerticalValues.Top;
            }
        }

        var lastRow = headerRow + Math.Max(rows.Count, 0);
        sheet.Range(headerRow, 1, lastRow, columns.Count).SetAutoFilter();
        if (freezeFirstColumn)
        {
            sheet.SheetView.Freeze(headerRow, 1);
        }
        else
        {
            sheet.SheetView.FreezeRows(headerRow);
        }

        if (note is not null)
        {
            var noteCell = sheet.Cell(lastRow + 2, 1);
            SetText(noteCell, note);
            noteCell.Style.Font.Italic = true;
            noteCell.Style.Font.FontColor = XLColor.FromHtml("#475569");
        }
    }

    private static void WriteCell(IXLCell cell, object? value, CellKind kind)
    {
        switch (value)
        {
            case null:
                return;
            case string text:
                SetText(cell, text);
                return;
            case DateTime dateTime:
                cell.Value = dateTime;
                cell.Style.NumberFormat.Format = kind == CellKind.Date ? DateFormat : DateTimeFormat;
                return;
            case decimal number:
                cell.Value = number;
                break;
            case int integer:
                cell.Value = integer;
                break;
            default:
                SetText(cell, value.ToString());
                return;
        }

        cell.Style.NumberFormat.Format = kind switch
        {
            CellKind.Money => MoneyFormat,
            CellKind.Quantity => QuantityFormat,
            CellKind.Percent => PercentNumberFormat,
            _ => IntegerFormat,
        };
    }

    /// <summary>Always a string cell. Values that Excel would treat as a formula when typed (leading =, +, -, @,
    /// tab or carriage return) also get the quote prefix, so they remain literal text after an edit.</summary>
    internal static void SetText(IXLCell cell, string? text)
    {
        if (text is null)
        {
            return;
        }

        // Implicit string -> XLCellValue is always a Text value; ClosedXML never parses it as a formula.
        cell.Value = text;
        if (text.Length > 0 && text[0] is '=' or '+' or '-' or '@' or '\t' or '\r')
        {
            cell.Style.IncludeQuotePrefix = true;
        }
    }

    internal static string OriginLabel(SaleOrigin origin) => origin == SaleOrigin.Resto ? "Restaurant" : "Retail";

    internal static string SaleStatusLabel(SaleStatus status) => status switch
    {
        SaleStatus.Completed => "Completed",
        SaleStatus.PartiallyRefunded => "Partially refunded",
        SaleStatus.Refunded => "Refunded",
        SaleStatus.Voided => "Voided",
        _ => status.ToString(),
    };

    internal static string StatusLabel(FulfillmentStatus status, FulfillmentMethod method) => status switch
    {
        FulfillmentStatus.Unscheduled => "Unscheduled",
        FulfillmentStatus.Pending => "Pending",
        FulfillmentStatus.Completed => method == FulfillmentMethod.Delivery ? "Delivered" : "Claimed",
        FulfillmentStatus.Cancelled => "Cancelled",
        _ => status.ToString(),
    };

    internal static string? DispositionLabel(CancellationDisposition? disposition) => disposition switch
    {
        null => null,
        CancellationDisposition.DeliverLater => "Deliver later",
        CancellationDisposition.ConvertToPickup => "Converted to pickup",
        CancellationDisposition.CustomerPickedUpInstead => "Customer picked up instead",
        CancellationDisposition.PickupLater => "Pickup later",
        CancellationDisposition.ConvertToDelivery => "Converted to delivery",
        CancellationDisposition.SaleVoided => "Sale voided",
        _ => disposition.ToString(),
    };
}
