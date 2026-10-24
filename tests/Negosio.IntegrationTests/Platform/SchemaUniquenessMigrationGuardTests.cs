using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.Extensions.DependencyInjection;
using Negosio.Application.Abstractions;
using Negosio.Domain.Entities;
using Negosio.IntegrationTests.Infrastructure;

namespace Negosio.IntegrationTests.Platform;

/// <summary>
/// D-23: the name-uniqueness indexes are added by a migration that must refuse cleanly when duplicate names already
/// exist. Runs only against throw-away test databases.
/// </summary>
public class SchemaUniquenessMigrationGuardTests : IntegrationTest
{
    private const string PreviousMigration = "20261006045817_AddRestoM2Lifecycle";
    private const string ThisMigrationSuffix = "_AddRestoProductStationsAndNameUniqueness";

    public SchemaUniquenessMigrationGuardTests(NegosioApiFactory factory) : base(factory)
    {
    }

    [Fact]
    public async Task Existing_duplicate_table_names_fail_the_migration_cleanly_and_it_applies_once_they_are_renamed()
    {
        var login = await RegisterLoginAndAuthorizeAsync();
        var tenantId = login.User.TenantId;
        var branchId = await GetMainBranchIdAsync(login);

        using var scope = Factory.Services.CreateScope();
        var factory = scope.ServiceProvider.GetRequiredService<ITenantDbContextFactory>();

        // Roll the tenant schema back to just before this migration (runs its Down), then seed duplicate names.
        await using (var db = await factory.CreateAsync(tenantId))
        {
            await db.Database.GetService<IMigrator>().MigrateAsync(PreviousMigration);
            db.RestoTables.Add(RestoTable.Create(tenantId, branchId, "Window"));
            db.RestoTables.Add(RestoTable.Create(tenantId, branchId, "window")); // case-insensitive duplicate
            await db.SaveChangesAsync();
        }

        await using (var db = await factory.CreateAsync(tenantId))
        {
            var act = async () => await db.Database.MigrateAsync();
            (await act.Should().ThrowAsync<Exception>()).Which.ToString().Should().Contain("duplicate table names");

            // Nothing was applied: the migration is still pending and neither the new table nor the index exist.
            (await db.Database.GetPendingMigrationsAsync()).Should().ContainSingle(m => m.EndsWith(ThisMigrationSuffix));
            (await db.Database.SqlQueryRaw<int>(
                "SELECT COUNT(*) AS [Value] FROM sys.objects WHERE name IN ('RestoProductStations', 'UX_RestoTables_TenantId_BranchId_Name')")
                .SingleAsync()).Should().Be(0);

            // Rename one of the two (by id: both names compare equal under the case-insensitive collation).
            var secondId = (await db.RestoTables.AsNoTracking().Where(t => t.TenantId == tenantId).OrderBy(t => t.CreatedAtUtc).ThenBy(t => t.Id).ToListAsync())
                .Where(t => t.Name.Equals("window", StringComparison.OrdinalIgnoreCase)).Select(t => t.Id).Skip(1).First();
            await db.Database.ExecuteSqlRawAsync("UPDATE RestoTables SET Name = 'Window 2' WHERE Id = {0}", secondId);

            await db.Database.MigrateAsync();
            (await db.Database.GetPendingMigrationsAsync()).Should().BeEmpty();
        }
    }

    [Fact]
    public async Task Existing_duplicate_station_group_and_option_names_are_each_refused()
    {
        var login = await RegisterLoginAndAuthorizeAsync();
        var tenantId = login.User.TenantId;
        var branchId = await GetMainBranchIdAsync(login);

        using var scope = Factory.Services.CreateScope();
        var factory = scope.ServiceProvider.GetRequiredService<ITenantDbContextFactory>();

        await using var db = await factory.CreateAsync(tenantId);
        await db.Database.GetService<IMigrator>().MigrateAsync(PreviousMigration);

        db.RestoStations.Add(RestoStation.Create(tenantId, branchId, "Kitchen"));
        db.RestoStations.Add(RestoStation.Create(tenantId, branchId, "KITCHEN"));
        await db.SaveChangesAsync();
        await AssertRefusedAsync(db, "duplicate station names");
        await db.Database.ExecuteSqlRawAsync("DELETE FROM RestoStations WHERE Id IN (SELECT TOP 1 Id FROM RestoStations)");

        var group = ModifierGroup.Create(tenantId, "Size", Negosio.Domain.Enums.ModifierSelectionType.Single);
        var twin = ModifierGroup.Create(tenantId, "size", Negosio.Domain.Enums.ModifierSelectionType.Single);
        db.ModifierGroups.AddRange(group, twin);
        await db.SaveChangesAsync();
        await AssertRefusedAsync(db, "duplicate modifier group names");
        await db.Database.ExecuteSqlRawAsync("DELETE FROM ModifierGroups WHERE Id = {0}", twin.Id);

        var o1 = group.AddOption("Large", 10m);
        var o2 = group.AddOption("LARGE", 20m);
        db.ModifierOptions.AddRange(o1, o2);
        await db.SaveChangesAsync();
        await AssertRefusedAsync(db, "duplicate option names");
        await db.Database.ExecuteSqlRawAsync("DELETE FROM ModifierOptions WHERE Id = {0}", o2.Id);

        await db.Database.MigrateAsync();
        (await db.Database.GetPendingMigrationsAsync()).Should().BeEmpty();
    }

    private static async Task AssertRefusedAsync(ITenantDbContext db, string message)
    {
        var act = async () => await db.Database.MigrateAsync();
        (await act.Should().ThrowAsync<Exception>()).Which.ToString().Should().Contain(message);
        (await db.Database.GetPendingMigrationsAsync()).Should().ContainSingle(m => m.EndsWith(ThisMigrationSuffix));
    }
}
