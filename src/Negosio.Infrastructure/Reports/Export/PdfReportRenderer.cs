using System.Globalization;
using System.Reflection;
using System.Text;
using MigraDoc.DocumentObjectModel;
using MigraDoc.DocumentObjectModel.Tables;
using MigraDoc.Rendering;
using Negosio.Application.Reports;
using Negosio.Application.Reports.Export;
using Negosio.Domain.Enums;
using PdfSharp.Fonts;

namespace Negosio.Infrastructure.Reports.Export;

/// <summary>
/// Text-based PDF (PDFsharp/MigraDoc, MIT): A4 landscape, embedded Noto Sans (OFL) so the peso sign and
/// Filipino names render on any host, table headers repeat on every page, "Page X of Y" footer. Like the
/// Excel renderer it prints the summary figures it is given; it never totals the detail rows itself.
/// </summary>
public sealed class PdfReportRenderer : IReportPdfRenderer
{
    private const string FontFamily = "Noto Sans";
    private static readonly Color Brand = Color.FromRgb(0x1D, 0x4E, 0xD8);
    private static readonly Color BrandLight = Color.FromRgb(0xEF, 0xF6, 0xFF);
    private static readonly Color Muted = Color.FromRgb(0x47, 0x55, 0x69);
    private static readonly Color GridLine = Color.FromRgb(0xCB, 0xD5, 0xE1);
    private static readonly Color ZebraFill = Color.FromRgb(0xF8, 0xFA, 0xFC);
    private static readonly CultureInfo Numbers = CultureInfo.InvariantCulture;

    /// <summary>Usable width of an A4 landscape page with 12 mm margins.</summary>
    private const double ContentWidthMm = 297 - 24;

    static PdfReportRenderer() => EmbeddedFontResolver.EnsureRegistered();

    public byte[] RenderSales(SalesExportData data)
    {
        var (document, section) = NewDocument(data.Header);
        var k = data.Kpis;

        AddSummaryCards(section,
        [
            ("Net sales", Money(k.NetSales)),
            ("Transactions", k.CompletedTransactions.ToString("N0", Numbers)),
            ("Average sale", Money(k.AverageTransactionValue)),
            ("Discounts", Money(k.Discounts)),
            ("Returns", Money(k.Returns)),
        ]);
        AddMutedLine(section,
            $"Gross sales {Money(k.GrossSales)} · Tax {Money(k.Tax)} · Net collected {Money(k.NetCollected)} · " +
            $"Items sold {Quantity(k.TotalItemsSold)} · Returns {k.ReturnsCount:N0} · " +
            $"Voided {k.VoidedSalesCount:N0} ({Money(k.VoidedSalesValue)}, excluded from the figures above) · Net sales include delivery charges.");

        AddHeading(section, $"Sales ({data.Sales.Count:N0})");
        AddTable(section,
        [
            new("Sale #", 22), new("Date & time", 28), new("Branch", 26), new("Cashier", 30), new("Origin", 18),
            new("Items", 14, Right: true), new("Gross", 24, Right: true), new("Discount", 22, Right: true),
            new("Tax", 20, Right: true), new("Net", 25, Right: true), new("Payment methods", 44),
        ],
        data.Sales.Select(r => new[]
        {
            r.SaleNumber, DateTimeText(r.CreatedAtLocal), r.BranchName, r.CashierName, ExcelReportRenderer.OriginLabel(r.Origin),
            Quantity(r.Items), Money(r.Gross), Money(r.Discount), Money(r.Tax), Money(r.Net), r.PaymentMethods,
        }).ToList(),
        totals: data.Sales.Count == 0 ? null : new[]
        {
            "Total", string.Empty, string.Empty, string.Empty, string.Empty,
            Quantity(k.TotalItemsSold), Money(k.GrossSales), Money(k.Discounts), Money(k.Tax), Money(k.NetSales), string.Empty,
        });

        AddHeading(section, "Payment breakdown");
        AddTable(section,
        [
            new("Payment method", 70), new("Amount", 50, Right: true), new("Payment records", 40, Right: true), new("Share", 30, Right: true),
        ],
        data.PaymentMethods.Select(p => new[]
        {
            ReportsService.PaymentMethodLabel(p.Method), Money(p.Amount), p.PaymentCount.ToString("N0", Numbers),
            p.Percentage.ToString("0.0", Numbers) + "%",
        }).ToList());
        AddMutedLine(section, "Counts payment records: a split-tender sale counts once per method used, but only once as a transaction.");

        AddHeading(section, $"Voided sales ({data.VoidedSales.Count:N0}) — by void date");
        AddTable(section,
        [
            new("Sale #", 24), new("Sale date", 30), new("Voided at", 30), new("Branch", 30), new("Voided by", 34),
            new("Approved by", 34), new("Reason", 63), new("Value", 28, Right: true),
        ],
        data.VoidedSales.Select(v => new[]
        {
            v.SaleNumber, DateTimeText(v.CreatedAtLocal), DateTimeText(v.VoidedAtLocal), v.BranchName, v.VoidedByName,
            v.ApprovedByName ?? "—", v.Reason ?? "—", Money(v.Value),
        }).ToList());

        AddHeading(section, $"Returns ({data.Returns.Count:N0}) — by return date");
        AddTable(section,
        [
            new("Return #", 24), new("Original sale #", 26), new("Return date", 30), new("Branch", 30), new("Processed by", 34),
            new("Approved by", 34), new("Reason", 67), new("Refund", 28, Right: true),
        ],
        data.Returns.Select(r => new[]
        {
            r.ReturnNumber, r.SaleNumber, DateTimeText(r.CreatedAtLocal), r.BranchName, r.ProcessedByName,
            r.ApprovedByName ?? "—", r.Reason ?? "—", Money(r.Refund),
        }).ToList());

        AddHeading(section, "Categories");
        AddTable(section,
        [
            new("Category", 110), new("Quantity sold", 50, Right: true), new("Sales amount", 60, Right: true), new("Share of sales", 53, Right: true),
        ],
        data.Categories.Select(c => new[]
        {
            c.CategoryName, Quantity(c.QuantitySold), Money(c.SalesAmount), c.PercentageOfSales.ToString("0.0", Numbers) + "%",
        }).ToList());

        return Render(document);
    }

    public byte[] RenderFulfillment(FulfillmentExportData data)
    {
        var isDelivery = data.Method == FulfillmentMethod.Delivery;
        var noun = isDelivery ? "Delivery" : "Pickup";
        var (document, section) = NewDocument(data.Header);

        var cards = new List<(string, string)>
        {
            ("Schedules", data.TotalSchedules.ToString("N0", Numbers)),
            ("Distinct sales", data.DistinctSalesCount.ToString("N0", Numbers)),
            ("Pending", $"{data.PendingCount:N0} ({data.OverdueCount:N0} overdue)"),
            (isDelivery ? "Delivered" : "Claimed", data.CompletedCount.ToString("N0", Numbers)),
            ("Cancelled", data.CancelledCount.ToString("N0", Numbers)),
        };
        AddSummaryCards(section, cards);
        if (isDelivery)
        {
            AddMutedLine(section,
                $"Total delivery charges {Money(data.TotalDeliveryCharges ?? 0m)} (each sale counted once) · " +
                $"Average per sale {Money(data.AverageDeliveryChargePerSale ?? 0m)} · " +
                $"Free-delivery sales {data.FreeDeliverySalesCount ?? 0:N0} · Charged sales {data.ChargedDeliverySalesCount ?? 0:N0}");
        }

        AddMutedLine(section,
            $"Each row is one {noun.ToLowerInvariant()} schedule, not a sale; a rescheduled sale appears once per schedule. " +
            (isDelivery ? "\"Sale total\" and \"Charge\" are per-sale reference values that repeat on each schedule; they are not added up."
                        : "\"Sale total\" is a per-sale reference value that repeats on each schedule; it is not added up.") +
            " Overdue = still pending and scheduled before the generation date.");

        AddHeading(section, $"{noun} schedules ({data.Rows.Count:N0})");
        if (isDelivery)
        {
            AddTable(section,
            [
                new("Delivery", 17), new("Sale #", 20), new("Branch", 14), new("Scheduled", 19), new("Status", 22), new("Recipient", 26),
                new("Contact", 22), new("Address", 36), new("Notes", 33), new("Prepared by", 22),
                new("Sale total (ref.)", 21, Right: true), new("Charge (ref.)", 21, Right: true),
            ],
            data.Rows.Select(r => new[]
            {
                $"Delivery {r.SequenceNumber}", r.SaleNumber, r.BranchName, DateText(r.ScheduledDate), StatusText(r, data.Method),
                r.RecipientName, r.ContactNumber ?? "—", r.Address ?? "—", r.Notes ?? "—", r.PreparedByName,
                Money(r.SaleTotal), Money(r.DeliveryCharge ?? 0m),
            }).ToList());
        }
        else
        {
            AddTable(section,
            [
                new("Pickup", 17), new("Sale #", 22), new("Branch", 18), new("Scheduled", 20), new("Status", 22), new("Recipient", 36),
                new("Contact", 26), new("Notes", 62), new("Prepared by", 26), new("Sale total (ref.)", 24, Right: true),
            ],
            data.Rows.Select(r => new[]
            {
                $"Pickup {r.SequenceNumber}", r.SaleNumber, r.BranchName, DateText(r.ScheduledDate), StatusText(r, data.Method),
                r.RecipientName, r.ContactNumber ?? "—", r.Notes ?? "—", r.PreparedByName, Money(r.SaleTotal),
            }).ToList());
        }

        return Render(document);
    }

    // ---- layout building blocks ----

    private sealed record PdfColumn(string Header, double WidthMm, bool Right = false);

    private static (Document Document, Section Section) NewDocument(ReportExportHeader header)
    {
        var document = new Document();
        document.Info.Title = $"{header.BusinessName} - {header.ReportTitle}";
        document.Info.Author = "Negosio";

        var normal = document.Styles[StyleNames.Normal]!;
        normal.Font.Name = FontFamily;
        normal.Font.Size = 9;
        normal.Font.Color = Color.FromRgb(0x0F, 0x17, 0x2A);

        var section = document.AddSection();
        section.PageSetup = document.DefaultPageSetup.Clone();
        // A4 landscape as a real 297 x 210 mm page (not a portrait page with a /Rotate flag), so every
        // viewer and printer shows it the same way.
        section.PageSetup.PageWidth = Unit.FromMillimeter(297);
        section.PageSetup.PageHeight = Unit.FromMillimeter(210);
        section.PageSetup.Orientation = Orientation.Portrait;
        section.PageSetup.TopMargin = Unit.FromMillimeter(16);
        section.PageSetup.BottomMargin = Unit.FromMillimeter(14);
        section.PageSetup.LeftMargin = Unit.FromMillimeter(12);
        section.PageSetup.RightMargin = Unit.FromMillimeter(12);
        section.PageSetup.HeaderDistance = Unit.FromMillimeter(7);
        section.PageSetup.FooterDistance = Unit.FromMillimeter(6);

        var period = $"{header.FromDate.ToString("d MMM yyyy", Numbers)} – {header.ToDate.ToString("d MMM yyyy", Numbers)}";

        // Running header (every page): business · report · period.
        var running = section.Headers.Primary.AddParagraph();
        running.Format.Font.Size = 7.5;
        running.Format.Font.Color = Muted;
        running.AddText(Breakable($"{header.BusinessName} · {header.ReportTitle} · {period}"));

        // Footer: "Negosio · report · period" and "Page X of Y" right-aligned.
        var footer = section.Footers.Primary.AddParagraph();
        footer.Format.Font.Size = 7.5;
        footer.Format.Font.Color = Muted;
        footer.Format.TabStops.AddTabStop(Unit.FromMillimeter(ContentWidthMm), TabAlignment.Right);
        footer.AddText($"Generated {header.GeneratedAtLocal.ToString("d MMM yyyy HH:mm", Numbers)} ({header.TimeZoneLabel}) by {header.GeneratedBy}");
        footer.AddTab();
        footer.AddText("Page ");
        footer.AddPageField();
        footer.AddText(" of ");
        footer.AddNumPagesField();

        // Title block (first page).
        var business = section.AddParagraph(Breakable(header.BusinessName.ToUpperInvariant()));
        business.Format.Font.Size = 15;
        business.Format.Font.Bold = true;
        business.Format.Font.Color = Brand;

        var title = section.AddParagraph();
        title.Format.TabStops.AddTabStop(Unit.FromMillimeter(ContentWidthMm), TabAlignment.Right);
        title.Format.Font.Size = 12;
        title.Format.Font.Bold = true;
        title.AddText(header.ReportTitle);
        title.AddTab();
        title.AddText(period);
        title.Format.SpaceAfter = Unit.FromMillimeter(1.5);

        var scope = section.AddParagraph(Breakable(string.Join(" · ", header.Filters.Select(f => $"{f.Label}: {f.Value}"))));
        scope.Format.Font.Size = 8.5;
        var basis = section.AddParagraph(Breakable($"Date basis: {header.DateBasis} Time zone: {header.TimeZoneLabel}."));
        basis.Format.Font.Size = 8.5;
        basis.Format.Font.Color = Muted;
        basis.Format.SpaceAfter = Unit.FromMillimeter(3);

        return (document, section);
    }

    private static void AddSummaryCards(Section section, IReadOnlyList<(string Label, string Value)> cards)
    {
        var table = section.AddTable();
        table.Borders.Width = 0;
        table.TopPadding = Unit.FromMillimeter(2);
        table.BottomPadding = Unit.FromMillimeter(2);
        table.LeftPadding = Unit.FromMillimeter(3);
        // MigraDoc draws a table's left edge one cell padding left of the margin; indent it back.
        table.Rows.LeftIndent = Unit.FromMillimeter(1.5);
        var width = ContentWidthMm / cards.Count;
        foreach (var _ in cards)
        {
            table.AddColumn(Unit.FromMillimeter(width));
        }

        var row = table.AddRow();
        for (var i = 0; i < cards.Count; i++)
        {
            var cell = row.Cells[i];
            cell.Shading.Color = BrandLight;
            cell.Borders.Left.Width = i == 0 ? 0 : 2;
            cell.Borders.Left.Color = Colors.White;
            cell.Borders.Right.Width = 2;
            cell.Borders.Right.Color = Colors.White;
            var label = cell.AddParagraph(cards[i].Label);
            label.Format.Font.Size = 8;
            label.Format.Font.Color = Muted;
            var value = cell.AddParagraph(cards[i].Value);
            value.Format.Font.Size = 12.5;
            value.Format.Font.Bold = true;
        }

        section.AddParagraph().Format.SpaceAfter = Unit.FromMillimeter(1);
    }

    private static void AddMutedLine(Section section, string text)
    {
        var paragraph = section.AddParagraph(Breakable(text));
        paragraph.Format.Font.Size = 8;
        paragraph.Format.Font.Color = Muted;
        paragraph.Format.SpaceAfter = Unit.FromMillimeter(1.5);
    }

    private static void AddHeading(Section section, string text)
    {
        var paragraph = section.AddParagraph(text);
        paragraph.Format.Font.Size = 10.5;
        paragraph.Format.Font.Bold = true;
        paragraph.Format.Font.Color = Brand;
        paragraph.Format.SpaceBefore = Unit.FromMillimeter(4);
        paragraph.Format.SpaceAfter = Unit.FromMillimeter(1.5);
        paragraph.Format.KeepWithNext = true;
    }

    private static void AddTable(
        Section section, IReadOnlyList<PdfColumn> columns, IReadOnlyList<string[]> rows, string[]? totals = null)
    {
        var table = section.AddTable();
        table.Borders.Width = 0.4;
        table.Borders.Color = GridLine;
        table.Format.Font.Size = 8.5;
        table.TopPadding = Unit.FromMillimeter(0.9);
        table.BottomPadding = Unit.FromMillimeter(0.9);
        table.LeftPadding = Unit.FromMillimeter(1.2);
        table.RightPadding = Unit.FromMillimeter(1.2);
        table.Rows.LeftIndent = Unit.FromMillimeter(0.6); // align the drawn edge with the page margin (measured)

        var scale = ContentWidthMm / columns.Sum(c => c.WidthMm);
        foreach (var column in columns)
        {
            var added = table.AddColumn(Unit.FromMillimeter(column.WidthMm * scale));
            added.Format.Alignment = column.Right ? ParagraphAlignment.Right : ParagraphAlignment.Left;
        }

        // Heading row repeats on every page the table spans.
        var header = table.AddRow();
        header.HeadingFormat = true;
        header.Shading.Color = Brand;
        header.Format.Font.Bold = true;
        header.Format.Font.Color = Colors.White;
        header.VerticalAlignment = VerticalAlignment.Center;
        for (var i = 0; i < columns.Count; i++)
        {
            header.Cells[i].AddParagraph(columns[i].Header);
        }

        if (rows.Count == 0)
        {
            var empty = table.AddRow();
            empty.Cells[0].MergeRight = columns.Count - 1;
            var paragraph = empty.Cells[0].AddParagraph("No records for the selected filters.");
            paragraph.Format.Font.Italic = true;
            paragraph.Format.Font.Color = Muted;
            paragraph.Format.Alignment = ParagraphAlignment.Left;
            return;
        }

        for (var r = 0; r < rows.Count; r++)
        {
            var row = table.AddRow();
            if (r % 2 == 1)
            {
                row.Shading.Color = ZebraFill;
            }

            for (var c = 0; c < columns.Count; c++)
            {
                row.Cells[c].AddParagraph(Breakable(rows[r][c]));
            }
        }

        if (totals is not null)
        {
            var row = table.AddRow();
            row.Format.Font.Bold = true;
            row.Shading.Color = BrandLight;
            for (var c = 0; c < columns.Count; c++)
            {
                row.Cells[c].AddParagraph(totals[c]);
            }
        }
    }

    private static byte[] Render(Document document)
    {
        var renderer = new PdfDocumentRenderer { Document = document };
        renderer.RenderDocument();
        using var stream = new MemoryStream();
        renderer.PdfDocument.Save(stream, false);
        return stream.ToArray();
    }

    // ---- text helpers ----

    /// <summary>Very long unbroken words (an address or note typed without spaces) get soft-hyphen break
    /// opportunities so they wrap inside their column instead of overflowing it. Text is otherwise unchanged.</summary>
    internal static string Breakable(string? text)
    {
        if (string.IsNullOrEmpty(text))
        {
            return string.Empty;
        }

        const int maxRun = 12;
        var builder = new StringBuilder(text.Length + 8);
        var run = 0;
        for (var i = 0; i < text.Length; i++)
        {
            var ch = text[i];
            builder.Append(ch);
            run = char.IsWhiteSpace(ch) || ch is '-' or '/' or ',' ? 0 : run + 1;

            // Only between two letters/digits of the same word — a break point at the end of a word would
            // render as a stray visible hyphen.
            if (run >= maxRun && i + 1 < text.Length && char.IsLetterOrDigit(text[i + 1]) && char.IsLetterOrDigit(ch))
            {
                builder.Append('­');
                run = 0;
            }
        }

        return builder.ToString();
    }

    internal static string Money(decimal amount) =>
        (amount < 0 ? "-₱" : "₱") + Math.Abs(amount).ToString("N2", Numbers);

    private static string Quantity(decimal quantity) => quantity.ToString("#,##0.###", Numbers);

    private static string DateTimeText(DateTime local) => local.ToString("yyyy-MM-dd HH:mm", Numbers);

    private static string DateText(DateOnly date) => date.ToString("yyyy-MM-dd", Numbers);

    private static string StatusText(FulfillmentExportRow row, FulfillmentMethod method) =>
        ExcelReportRenderer.StatusLabel(row.Status, method) + (row.IsOverdue ? " (overdue)" : string.Empty);
}

/// <summary>Serves the embedded Noto Sans faces to PDFsharp for every family it asks for, so rendering never
/// depends on fonts installed on the host. Registered once per process (PDFsharp's resolver is global).</summary>
internal sealed class EmbeddedFontResolver : IFontResolver
{
    private const string Regular = "NotoSans-Regular";
    private const string Bold = "NotoSans-Bold";
    private static readonly object Gate = new();
    private static readonly Dictionary<string, byte[]> Faces = new();

    public static void EnsureRegistered()
    {
        lock (Gate)
        {
            if (GlobalFontSettings.FontResolver is not EmbeddedFontResolver)
            {
                GlobalFontSettings.FontResolver = new EmbeddedFontResolver();
            }
        }
    }

    public FontResolverInfo? ResolveTypeface(string familyName, bool isBold, bool isItalic) =>
        new(isBold ? Bold : Regular, false, isItalic);

    public byte[]? GetFont(string faceName)
    {
        lock (Gate)
        {
            if (!Faces.TryGetValue(faceName, out var bytes))
            {
                var resource = $"Negosio.Fonts.{faceName}.ttf";
                using var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(resource)
                    ?? throw new InvalidOperationException($"Embedded font {resource} is missing.");
                using var buffer = new MemoryStream();
                stream.CopyTo(buffer);
                bytes = buffer.ToArray();
                Faces[faceName] = bytes;
            }

            return bytes;
        }
    }
}
