using Negosio.Application.Common;
using Negosio.Application.Pos;
using Negosio.Domain.Entities;
using Negosio.Domain.Enums;

namespace Negosio.Application.Resto;

/// <summary>
/// Decides whether a settlement retry (same <c>SettlementRequestId</c>) is the SAME request as the one that was recorded.
/// The retried payments are resolved by <see cref="PaymentResolver"/> against the settled Sale's frozen grand total and
/// compared with the recorded payments as a multiset of (method, applied amount, trimmed reference, tendered, change).
/// <see cref="PaymentResolver"/> allocates SEQUENTIALLY (each payment is clamped to what is still outstanding), so input
/// order can matter: a reordered retry is a replay only when it resolves to the same recorded payments (for example when
/// the amounts exactly cover the bill); a reorder that changes the allocation is a different request.
/// </summary>
internal static class RestoSettlementPayloadComparer
{
    public static bool Matches(IReadOnlyList<CheckoutPaymentInput> retried, Sale sale)
    {
        List<ResolvedPayment> resolved;
        try
        {
            resolved = PaymentResolver.Resolve(retried, sale.GrandTotal);
        }
        catch (BusinessRuleException)
        {
            return false; // a payload that cannot even pay the sale cannot equal the recorded one
        }

        var wanted = resolved
            .Select(p => Key(p.Method, p.Amount, p.ReferenceNumber, p.ReceivedAmount, p.ChangeAmount))
            .OrderBy(k => k, StringComparer.Ordinal)
            .ToList();
        var recorded = sale.Payments
            .Select(p => Key(p.Method, p.Amount, p.ReferenceNumber, p.ReceivedAmount, p.ChangeAmount))
            .OrderBy(k => k, StringComparer.Ordinal)
            .ToList();
        return wanted.SequenceEqual(recorded);
    }

    private static string Key(PaymentMethod method, decimal amount, string? reference, decimal? received, decimal? change) =>
        string.Join(
            '|',
            (int)method,
            Money.Round(amount).ToString("F2", System.Globalization.CultureInfo.InvariantCulture),
            string.IsNullOrWhiteSpace(reference) ? string.Empty : reference.Trim(),
            received is null ? "-" : Money.Round(received.Value).ToString("F2", System.Globalization.CultureInfo.InvariantCulture),
            change is null ? "-" : Money.Round(change.Value).ToString("F2", System.Globalization.CultureInfo.InvariantCulture));
}
