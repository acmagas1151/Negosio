using System.Net;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Negosio.Application.Common;
using Negosio.Application.Resto;
using Negosio.Domain.Enums;
using Negosio.IntegrationTests.Infrastructure;

namespace Negosio.IntegrationTests.Resto.RestoSetup;

public class RestoStationAssignmentTests : RestoSetupTestBase
{
    public RestoStationAssignmentTests(NegosioApiFactory factory) : base(factory)
    {
    }

    private async Task<List<Guid>> AddProductsAsync(int count, string prefix = "Item")
    {
        var category = await CreateCategoryAsync("Extras " + prefix);
        var ids = new List<Guid>();
        for (var i = 0; i < count; i++)
        {
            var p = await CreateSimpleProductAsync(category.Id, $"{prefix} {i:00}", sku: $"{prefix}-{i:00}");
            ids.Add(p.Product.Id);
        }

        return ids;
    }

    private async Task<RestoStationDto> AddStationAsync(Setup s, string name, Guid? branchId = null) =>
        await ReadAsync<RestoStationDto>(await SendAsync(HttpMethod.Post, "/api/resto/stations", s.OwnerToken,
            new CreateRestoStationRequest(branchId ?? s.BranchId, name)));

    private async Task<PagedResult<RestoProductStationRowDto>> RowsAsync(Setup s, string query = "", string? token = null) =>
        await ReadAsync<PagedResult<RestoProductStationRowDto>>(await SendAsync(
            HttpMethod.Get, $"/api/resto/branches/{s.BranchId}/station-assignments?pageSize=100{query}", token ?? s.OwnerToken));

    private async Task<RestoStationAssignmentSummaryDto> SummaryAsync(Setup s) =>
        await ReadAsync<RestoStationAssignmentSummaryDto>(await SendAsync(
            HttpMethod.Get, $"/api/resto/branches/{s.BranchId}/station-assignments/summary", s.OwnerToken));

    private Task<HttpResponseMessage> SetStationAsync(Setup s, Guid productId, Guid? stationId, string? token = null, Guid? branchId = null) =>
        SendAsync(HttpMethod.Put, $"/api/resto/branches/{branchId ?? s.BranchId}/products/{productId}/station", token ?? s.OwnerToken,
            new SetProductStationRequest(stationId));

    private Task<HttpResponseMessage> BulkAsync(Setup s, Guid stationId, string? token = null) =>
        SendAsync(HttpMethod.Post, $"/api/resto/branches/{s.BranchId}/station-assignments/bulk", token ?? s.OwnerToken,
            new BulkAssignStationRequest(stationId));

    [Fact]
    public async Task The_single_station_default_appears_and_disappears_with_the_number_of_active_stations()
    {
        var s = await SetupBillOutAsync(10m);
        await AddProductsAsync(2);

        var rows = await RowsAsync(s);
        rows.Items.Should().OnlyContain(r => r.State == RestoStationState.Assigned && r.Source == RestoStationSource.SingleStationDefault && r.StationId == s.StationId);
        var summary = await SummaryAsync(s);
        summary.RelyingOnSingleStationDefaultCount.Should().Be(summary.ActiveProductCount);
        summary.UnassignedCount.Should().Be(0);
        (await InScopeAsync(db => db.RestoProductStations.CountAsync())).Should().Be(0); // never persisted

        await AddStationAsync(s, "Bar");
        rows = await RowsAsync(s);
        rows.Items.Should().OnlyContain(r => r.State == RestoStationState.Unassigned && r.Source == RestoStationSource.None && r.StationId == null);
        summary = await SummaryAsync(s);
        summary.UnassignedCount.Should().Be(summary.ActiveProductCount);
        summary.RelyingOnSingleStationDefaultCount.Should().Be(0);
    }

    [Fact]
    public async Task An_explicit_row_wins_and_a_disabled_station_is_assigned_disabled_not_unassigned()
    {
        var s = await SetupBillOutAsync(10m);
        var bar = await AddStationAsync(s, "Bar");
        var productId = await ProductIdAsync(s);

        var set = await ReadAsync<RestoProductStationRowDto>(await SetStationAsync(s, productId, bar.Id));
        (set.State, set.Source, set.StationId, set.StationName).Should().Be((RestoStationState.Assigned, RestoStationSource.Explicit, bar.Id, "Bar"));

        await SendAsync(HttpMethod.Post, $"/api/resto/stations/{bar.Id}/deactivate", s.OwnerToken);
        var row = (await RowsAsync(s)).Items.Single(r => r.ProductId == productId);
        (row.State, row.Source, row.StationName).Should().Be((RestoStationState.AssignedDisabled, RestoStationSource.Explicit, "Bar"));
        (await SummaryAsync(s)).AssignedDisabledCount.Should().Be(1);

        await SendAsync(HttpMethod.Post, $"/api/resto/stations/{bar.Id}/reactivate", s.OwnerToken);
        (await RowsAsync(s)).Items.Single(r => r.ProductId == productId).State.Should().Be(RestoStationState.Assigned);
    }

    [Fact]
    public async Task Clearing_removes_the_explicit_row_and_clearing_again_is_a_no_op()
    {
        var s = await SetupBillOutAsync(10m);
        var productId = await ProductIdAsync(s);
        await ReadAsync<RestoProductStationRowDto>(await SetStationAsync(s, productId, s.StationId));
        (await InScopeAsync(db => db.RestoProductStations.CountAsync())).Should().Be(1);

        var cleared = await ReadAsync<RestoProductStationRowDto>(await SetStationAsync(s, productId, null));
        cleared.Source.Should().Be(RestoStationSource.SingleStationDefault); // only one station exists, so the default applies again
        (await InScopeAsync(db => db.RestoProductStations.CountAsync())).Should().Be(0);
        (await SetStationAsync(s, productId, null)).IsSuccessStatusCode.Should().BeTrue();
    }

    [Fact]
    public async Task Relationship_validation_rejects_cross_branch_cross_tenant_inactive_and_unknown()
    {
        var s = await SetupBillOutAsync(10m);
        var productId = await ProductIdAsync(s);
        var bgc = await CreateBranchAsync("BGC", "BGC");
        var bgcStation = await AddStationAsync(s, "BGC Grill", bgc.Id);
        var bar = await AddStationAsync(s, "Bar");

        await ShouldFailAsync(await SetStationAsync(s, productId, bgcStation.Id), HttpStatusCode.BadRequest, ErrorCodes.RestoStationBranchMismatch);

        await SendAsync(HttpMethod.Post, $"/api/resto/stations/{bar.Id}/deactivate", s.OwnerToken);
        await ShouldFailAsync(await SetStationAsync(s, productId, bar.Id), HttpStatusCode.BadRequest, ErrorCodes.RestoStationInactive);
        await ShouldFailAsync(await SetStationAsync(s, Guid.NewGuid(), s.StationId), HttpStatusCode.NotFound, ErrorCodes.ProductNotFound);
        await ShouldFailAsync(await SetStationAsync(s, productId, Guid.NewGuid()), HttpStatusCode.NotFound, ErrorCodes.RestoStationNotFound);

        var other = await RegisterLoginAndAuthorizeAsync(NewRegisterRequest("Other Cafe", "FoodAndBeverage", "OTH", "other@example.com"));
        await ShouldFailAsync(await SetStationAsync(s, productId, s.StationId, other.AccessToken), HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task A_manager_assigns_in_their_own_branch_only_and_other_roles_are_forbidden()
    {
        var s = await SetupBillOutAsync(10m);
        var productId = await ProductIdAsync(s);
        var bgc = await CreateBranchAsync("BGC", "BGC");

        var manager = await TokenAsync("mgr@example.com", UserRole.Manager, s.BranchId);
        (await SetStationAsync(s, productId, s.StationId, manager)).StatusCode.Should().Be(HttpStatusCode.OK);
        await ShouldFailAsync(await SetStationAsync(s, productId, s.StationId, manager, bgc.Id), HttpStatusCode.Forbidden, ErrorCodes.BranchForbidden);

        foreach (var role in new[] { UserRole.Cashier, UserRole.KitchenStaff })
        {
            var token = await TokenAsync($"{role}@example.com".ToLowerInvariant(), role, s.BranchId);
            (await SetStationAsync(s, productId, s.StationId, token)).StatusCode.Should().Be(HttpStatusCode.Forbidden);
            (await SendAsync(HttpMethod.Get, $"/api/resto/branches/{s.BranchId}/station-assignments", token)).StatusCode.Should().Be(HttpStatusCode.Forbidden);
        }
    }

    [Fact]
    public async Task Bulk_assigns_only_products_without_a_row_and_a_second_call_assigns_nothing()
    {
        var s = await SetupBillOutAsync(10m);
        var ids = await AddProductsAsync(5);
        var bar = await AddStationAsync(s, "Bar");
        await ReadAsync<RestoProductStationRowDto>(await SetStationAsync(s, ids[0], bar.Id));

        var first = await ReadAsync<BulkAssignStationResultDto>(await BulkAsync(s, s.StationId));
        first.AssignedCount.Should().Be(5); // the 4 remaining new products + the original product; ids[0] keeps Bar

        var rows = (await RowsAsync(s)).Items;
        rows.Single(r => r.ProductId == ids[0]).StationId.Should().Be(bar.Id);
        rows.Where(r => r.ProductId != ids[0]).Should().OnlyContain(r => r.StationId == s.StationId && r.Source == RestoStationSource.Explicit);
        (await ReadAsync<BulkAssignStationResultDto>(await BulkAsync(s, s.StationId))).AssignedCount.Should().Be(0);
        (await SummaryAsync(s)).UnassignedCount.Should().Be(0);
    }

    [Fact]
    public async Task Bulk_is_atomic_two_simultaneous_bulks_leave_exactly_one_row_per_product_and_a_loser_changes_nothing()
    {
        var s = await SetupBillOutAsync(10m);
        await AddProductsAsync(30);
        var bar = await AddStationAsync(s, "Bar");
        var productCount = await InScopeAsync(db => db.Products.CountAsync(p => p.IsActive));

        for (var round = 0; round < 3; round++)
        {
            await InScopeAsync(async db => await db.RestoProductStations.ExecuteDeleteAsync());
            var results = await Task.WhenAll(BulkAsync(s, s.StationId), BulkAsync(s, bar.Id));

            var statuses = results.Select(r => r.StatusCode).ToList();
            statuses.Should().Contain(HttpStatusCode.OK);
            statuses.Should().OnlyContain(c => c == HttpStatusCode.OK || c == HttpStatusCode.Conflict);

            var rows = await InScopeAsync(db => db.RestoProductStations.AsNoTracking().ToListAsync());
            rows.Should().HaveCount(productCount); // never partial, never duplicated
            rows.Select(r => r.ProductId).Distinct().Should().HaveCount(productCount);
            rows.Select(r => r.StationId).Distinct().Should().ContainSingle(); // one winner's station, never a mix

            foreach (var conflict in results.Where(r => r.StatusCode == HttpStatusCode.Conflict))
            {
                var body = await conflict.Content.ReadAsStringAsync();
                body.Should().Contain(ErrorCodes.RestoStationAssignmentConflict).And.Contain("nothing was changed");
            }

            // a call that ran after the other had committed legitimately assigns 0; the counts of the 200s add up to exactly one full pass
            var counts = new List<int>();
            foreach (var ok in results.Where(r => r.StatusCode == HttpStatusCode.OK))
            {
                counts.Add((await ReadAsync<BulkAssignStationResultDto>(ok)).AssignedCount);
            }

            counts.Sum().Should().Be(productCount);
        }
    }

    [Fact]
    public async Task A_bulk_waits_for_an_uncommitted_competing_assignment_then_skips_it_without_a_conflict_or_duplicate()
    {
        var s = await SetupBillOutAsync(10m);
        var ids = await AddProductsAsync(6);
        var bar = await AddStationAsync(s, "Bar");
        var productId = ids[3];
        var activeProducts = await InScopeAsync(db => db.Products.CountAsync(p => p.IsActive));

        // READ COMMITTED: the bulk's own look-up blocks on the competing writer's uncommitted key, so it can never insert a
        // duplicate of it; once the writer commits it sees that row and assigns only the rest.
        HttpResponseMessage bulk = null!;
        await InScopeAsync(async db =>
        {
            await using var competing = await db.Database.BeginTransactionAsync();
            db.RestoProductStations.Add(Negosio.Domain.Entities.RestoProductStation.Create(s.TenantId, s.BranchId, productId, bar.Id));
            await db.SaveChangesAsync();

            var running = BulkAsync(s, s.StationId);
            await Task.Delay(TimeSpan.FromSeconds(3));
            running.IsCompleted.Should().BeFalse("the bulk must be waiting on the competing writer");

            await competing.CommitAsync();
            bulk = await running;
            return true;
        });

        (await ReadAsync<BulkAssignStationResultDto>(bulk)).AssignedCount.Should().Be(activeProducts - 1);
        var rows = await InScopeAsync(db => db.RestoProductStations.AsNoTracking().ToListAsync());
        rows.Should().HaveCount(activeProducts);
        rows.Select(r => r.ProductId).Should().OnlyHaveUniqueItems();
        rows.Single(r => r.ProductId == productId).StationId.Should().Be(bar.Id); // the competing writer kept its station
    }

    [Fact]
    public async Task An_explicit_set_racing_a_bulk_never_leaves_two_rows_for_a_product()
    {
        var s = await SetupBillOutAsync(10m);
        var ids = await AddProductsAsync(20);
        var bar = await AddStationAsync(s, "Bar");

        var results = await Task.WhenAll(BulkAsync(s, s.StationId), SetStationAsync(s, ids[10], bar.Id));

        results.Select(r => r.StatusCode).Should().OnlyContain(c => c == HttpStatusCode.OK || c == HttpStatusCode.Conflict);
        var rows = await InScopeAsync(db => db.RestoProductStations.AsNoTracking().ToListAsync());
        rows.GroupBy(r => r.ProductId).Should().OnlyContain(g => g.Count() == 1);
    }

    [Fact]
    public async Task Filtering_searching_and_paging_are_deterministic_and_complete()
    {
        var s = await SetupBillOutAsync(10m);
        var ids = await AddProductsAsync(7);
        var bar = await AddStationAsync(s, "Bar");
        await ReadAsync<RestoProductStationRowDto>(await SetStationAsync(s, ids[0], bar.Id));
        await SendAsync(HttpMethod.Post, $"/api/resto/stations/{bar.Id}/deactivate", s.OwnerToken);
        await SendAsync(HttpMethod.Post, $"/api/resto/stations/{s.StationId}/deactivate", s.OwnerToken);

        // both stations disabled: ids[0] is AssignedDisabled, everything else is Unassigned
        (await RowsAsync(s, "&state=AssignedDisabled")).Items.Should().ContainSingle(r => r.ProductId == ids[0]);
        (await RowsAsync(s, "&state=Unassigned")).TotalCount.Should().Be(7);
        (await RowsAsync(s, "&search=Item 03")).Items.Should().ContainSingle(r => r.ProductName == "Item 03");

        var seen = new List<Guid>();
        for (var page = 1; ; page++)
        {
            var result = await ReadAsync<PagedResult<RestoProductStationRowDto>>(await SendAsync(
                HttpMethod.Get, $"/api/resto/branches/{s.BranchId}/station-assignments?page={page}&pageSize=3", s.OwnerToken));
            seen.AddRange(result.Items.Select(r => r.ProductId));
            if (page >= result.TotalPages)
            {
                break;
            }
        }

        seen.Should().HaveCount(8).And.OnlyHaveUniqueItems(); // 7 new + the original product
        var names = (await RowsAsync(s)).Items.Select(r => r.ProductName).ToList();
        names.Should().BeInAscendingOrder(StringComparer.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task Station_impact_reports_the_number_of_assigned_products()
    {
        var s = await SetupBillOutAsync(10m);
        var ids = await AddProductsAsync(3);
        var bar = await AddStationAsync(s, "Bar");
        foreach (var id in ids.Take(2))
        {
            (await SetStationAsync(s, id, bar.Id)).EnsureSuccessStatusCode();
        }

        var impact = await ReadAsync<RestoStationImpactDto>(await SendAsync(HttpMethod.Get, $"/api/resto/stations/{bar.Id}/impact", s.OwnerToken));
        impact.AssignedProductCount.Should().Be(2);
    }
}
