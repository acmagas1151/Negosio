using System.Net;
using System.Net.Http.Json;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Negosio.Application.Common;
using Negosio.Application.Resto;
using Negosio.Domain.Enums;
using Negosio.IntegrationTests.Infrastructure;

namespace Negosio.IntegrationTests.Resto.RestoSetup;

public class RestoTableSetupTests : RestoSetupTestBase
{
    public RestoTableSetupTests(NegosioApiFactory factory) : base(factory)
    {
    }

    [Fact]
    public async Task Owner_creates_lists_renames_disables_and_reenables_a_table()
    {
        var s = await SetupBillOutAsync(10m); // main branch + "Table 1"
        var created = await ReadAsync<RestoTableDto>(await SendAsync(HttpMethod.Post, "/api/resto/tables", s.OwnerToken,
            new CreateRestoTableRequest(s.BranchId, "Terrace 1")));
        created.Name.Should().Be("Terrace 1");
        created.IsActive.Should().BeTrue();
        created.BranchName.Should().NotBeNullOrEmpty();

        var list = await ReadAsync<List<RestoTableDto>>(await SendAsync(HttpMethod.Get, $"/api/resto/tables?branchId={s.BranchId}", s.OwnerToken));
        list.Select(t => t.Name).Should().BeEquivalentTo(new[] { "Table 1", "Terrace 1" });

        var renamed = await ReadAsync<RestoTableDto>(await SendAsync(HttpMethod.Put, $"/api/resto/tables/{created.Id}", s.OwnerToken, new RenameRestoTableRequest("Terrace A")));
        renamed.Name.Should().Be("Terrace A");

        (await ReadAsync<RestoTableDto>(await SendAsync(HttpMethod.Post, $"/api/resto/tables/{created.Id}/deactivate", s.OwnerToken))).IsActive.Should().BeFalse();
        (await ReadAsync<RestoTableDto>(await SendAsync(HttpMethod.Post, $"/api/resto/tables/{created.Id}/deactivate", s.OwnerToken))).IsActive.Should().BeFalse(); // idempotent
        var active = await ReadAsync<List<RestoTableDto>>(await SendAsync(HttpMethod.Get, $"/api/resto/tables?branchId={s.BranchId}&isActive=true", s.OwnerToken));
        active.Should().NotContain(t => t.Id == created.Id);

        (await ReadAsync<RestoTableDto>(await SendAsync(HttpMethod.Post, $"/api/resto/tables/{created.Id}/reactivate", s.OwnerToken))).IsActive.Should().BeTrue();
    }

    [Fact]
    public async Task Duplicate_table_name_in_a_branch_is_rejected_case_insensitively_but_allowed_in_another_branch()
    {
        var s = await SetupBillOutAsync(10m);
        await ShouldFailAsync(await SendAsync(HttpMethod.Post, "/api/resto/tables", s.OwnerToken, new CreateRestoTableRequest(s.BranchId, "table 1")),
            HttpStatusCode.Conflict, ErrorCodes.RestoTableNameTaken);
        var other = await CreateBranchAsync("BGC", "BGC");
        (await SendAsync(HttpMethod.Post, "/api/resto/tables", s.OwnerToken, new CreateRestoTableRequest(other.Id, "Table 1")))
            .StatusCode.Should().Be(HttpStatusCode.Created);
    }

    [Fact]
    public async Task Rename_to_an_existing_name_is_rejected()
    {
        var s = await SetupBillOutAsync(10m);
        var second = await ReadAsync<RestoTableDto>(await SendAsync(HttpMethod.Post, "/api/resto/tables", s.OwnerToken, new CreateRestoTableRequest(s.BranchId, "Terrace 1")));
        await ShouldFailAsync(await SendAsync(HttpMethod.Put, $"/api/resto/tables/{second.Id}", s.OwnerToken, new RenameRestoTableRequest("TABLE 1")),
            HttpStatusCode.Conflict, ErrorCodes.RestoTableNameTaken);
    }

    [Fact]
    public async Task The_database_itself_rejects_a_duplicate_so_two_simultaneous_creates_yield_one_table()
    {
        var s = await SetupBillOutAsync(10m);
        for (var round = 0; round < 5; round++)
        {
            var name = "Race " + round;
            var results = await Task.WhenAll(
                SendAsync(HttpMethod.Post, "/api/resto/tables", s.OwnerToken, new CreateRestoTableRequest(s.BranchId, name)),
                SendAsync(HttpMethod.Post, "/api/resto/tables", s.OwnerToken, new CreateRestoTableRequest(s.BranchId, name)));
            results.Select(r => r.StatusCode).OrderBy(c => c).Should().Equal(HttpStatusCode.Created, HttpStatusCode.Conflict);
            (await results.Single(r => r.StatusCode == HttpStatusCode.Conflict).Content.ReadAsStringAsync()).Should().Contain(ErrorCodes.RestoTableNameTaken);
            (await InScopeAsync(db => db.RestoTables.CountAsync(t => t.Name == name))).Should().Be(1);
        }
    }

    [Fact]
    public async Task Disabling_an_occupied_table_never_strands_its_open_order()
    {
        var s = await SetupBillOutAsync(10m);
        var order = await OpenOrderAsync(s); // Bill-Out on Table 1
        var impact = await ReadAsync<RestoTableImpactDto>(await SendAsync(HttpMethod.Get, $"/api/resto/tables/{s.TableId}/impact", s.OwnerToken));
        impact.HasOpenOrder.Should().BeTrue();
        impact.OpenOrderId.Should().Be(order.Id);

        await ReadAsync<RestoTableDto>(await SendAsync(HttpMethod.Post, $"/api/resto/tables/{s.TableId}/deactivate", s.OwnerToken));

        // the existing order still works end to end…
        var round = await AddRoundAsync(order);
        round = await AddItemAsync(round, round.Rounds.Single().Id, s, 1m);
        round = await ReleaseRoundAsync(round, round.Rounds.Single().Id);
        (await SettleAsync(round, s, Guid.NewGuid())).SaleId.Should().NotBeEmpty();

        // …but no new visit can start on the disabled table
        Authorize(s.OwnerToken);
        var again = await Client.PostAsJsonAsync("/api/resto/orders",
            new OpenRestoOrderRequest(RestoServiceType.BillOut, s.SessionId, s.BranchId, s.TableId, "Table 1"));
        await ShouldFailAsync(again, HttpStatusCode.BadRequest, ErrorCodes.RestoTableNotFound);
    }

    [Theory]
    [InlineData(UserRole.Manager, true)]
    [InlineData(UserRole.Cashier, false)]
    [InlineData(UserRole.KitchenStaff, false)]
    [InlineData(UserRole.InventoryStaff, false)]
    [InlineData(UserRole.Viewer, false)]
    public async Task Only_management_roles_may_write_tables(UserRole role, bool allowed)
    {
        var s = await SetupBillOutAsync(10m);
        var token = await TokenAsync($"{role}@example.com".ToLowerInvariant(), role, s.BranchId);
        var response = await SendAsync(HttpMethod.Post, "/api/resto/tables", token, new CreateRestoTableRequest(s.BranchId, "Booth " + role));
        response.StatusCode.Should().Be(allowed ? HttpStatusCode.Created : HttpStatusCode.Forbidden);
    }

    [Fact]
    public async Task Cashier_reads_tables_of_own_branch_only_and_a_manager_cannot_write_another_branch()
    {
        var s = await SetupBillOutAsync(10m);
        var bgc = await CreateBranchAsync("BGC", "BGC");
        var bgcTable = await ReadAsync<RestoTableDto>(await SendAsync(HttpMethod.Post, "/api/resto/tables", s.OwnerToken, new CreateRestoTableRequest(bgc.Id, "BGC 1")));

        var cashier = await TokenAsync("cash@example.com", UserRole.Cashier, s.BranchId);
        var visible = await ReadAsync<List<RestoTableDto>>(await SendAsync(HttpMethod.Get, $"/api/resto/tables?branchId={bgc.Id}", cashier)); // asked for BGC, forced to main
        visible.Should().OnlyContain(t => t.BranchId == s.BranchId);

        var manager = await TokenAsync("mgr@example.com", UserRole.Manager, s.BranchId);
        await ShouldFailAsync(await SendAsync(HttpMethod.Post, "/api/resto/tables", manager, new CreateRestoTableRequest(bgc.Id, "Hijack")), HttpStatusCode.Forbidden, ErrorCodes.BranchForbidden);
        await ShouldFailAsync(await SendAsync(HttpMethod.Put, $"/api/resto/tables/{bgcTable.Id}", manager, new RenameRestoTableRequest("Hijack")), HttpStatusCode.NotFound, ErrorCodes.RestoTableNotFound);
    }

    [Fact]
    public async Task Another_tenant_cannot_see_or_change_these_tables()
    {
        var s = await SetupBillOutAsync(10m);
        var other = await RegisterLoginAndAuthorizeAsync(NewRegisterRequest("Other Cafe", "FoodAndBeverage", "OTH", "other@example.com"));
        (await ReadAsync<List<RestoTableDto>>(await SendAsync(HttpMethod.Get, "/api/resto/tables", other.AccessToken))).Should().BeEmpty();
        await ShouldFailAsync(await SendAsync(HttpMethod.Put, $"/api/resto/tables/{s.TableId}", other.AccessToken, new RenameRestoTableRequest("x")),
            HttpStatusCode.NotFound, ErrorCodes.RestoTableNotFound);
    }

    [Fact]
    public async Task Blank_and_overlong_names_are_validation_errors()
    {
        var s = await SetupBillOutAsync(10m);
        (await SendAsync(HttpMethod.Post, "/api/resto/tables", s.OwnerToken, new CreateRestoTableRequest(s.BranchId, "  "))).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await SendAsync(HttpMethod.Post, "/api/resto/tables", s.OwnerToken, new CreateRestoTableRequest(s.BranchId, new string('x', 101)))).StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }
}
