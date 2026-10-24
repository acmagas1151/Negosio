using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Negosio.Application.Pos;
using Negosio.Application.Resto;
using Negosio.Domain.Enums;
using Negosio.IntegrationTests.Infrastructure;

namespace Negosio.IntegrationTests.Resto.RestoSetup;

/// <summary>Builds on <see cref="RestoReportTestBase"/> so the PAYO/settlement/sale helpers are available.</summary>
public abstract class RestoSetupTestBase : RestoReportTestBase
{
    protected RestoSetupTestBase(NegosioApiFactory factory) : base(factory)
    {
    }

    protected Task<Guid> ProductIdAsync(Setup s) =>
        InScopeAsync(db => db.ProductVariants.Where(v => v.Id == s.VariantId).Select(v => v.ProductId).SingleAsync());

    /// <summary>Token for a user of <paramref name="role"/> in the CURRENT tenant, assigned to <paramref name="branchId"/>.</summary>
    protected Task<string> TokenAsync(string email, UserRole role, Guid? branchId) => AddTenantUserTokenAsync(email, role, branchId);

    protected async Task<HttpResponseMessage> SendAsync(HttpMethod method, string url, string token, object? body = null)
    {
        var request = new HttpRequestMessage(method, url);
        request.Headers.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", token);
        if (body is not null)
        {
            request.Content = JsonContent.Create(body);
        }

        return await Client.SendAsync(request);
    }

    protected static async Task<T> ReadAsync<T>(HttpResponseMessage response)
    {
        var text = await response.Content.ReadAsStringAsync();
        response.IsSuccessStatusCode.Should().BeTrue(text);
        return JsonSerializer.Deserialize<T>(text, TestJson.Options)!;
    }

    protected static async Task ShouldFailAsync(HttpResponseMessage response, HttpStatusCode status, string? code = null)
    {
        var text = await response.Content.ReadAsStringAsync();
        response.StatusCode.Should().Be(status, text);
        if (code is not null)
        {
            text.Should().Contain(code);
        }
    }

    protected static CheckoutPaymentInput Cash(decimal received) => new(PaymentMethod.Cash, ReceivedAmount: received);

    protected static CheckoutPaymentInput Card(decimal amount, string reference = "CARD-1") =>
        new(PaymentMethod.Card, Amount: amount, ReferenceNumber: reference);
}
