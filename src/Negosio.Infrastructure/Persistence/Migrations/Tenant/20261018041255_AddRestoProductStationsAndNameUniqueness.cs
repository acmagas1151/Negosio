using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Negosio.Infrastructure.Persistence.Migrations.Tenant
{
    /// <inheritdoc />
    public partial class AddRestoProductStationsAndNameUniqueness : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            // D-23 duplicate guards. These run BEFORE any index is created so existing duplicate names fail the
            // migration with an actionable message instead of a cryptic index error. EF runs the whole migration in
            // one transaction, so a THROW here leaves the database exactly as it was.
            migrationBuilder.Sql(@"
IF EXISTS (SELECT 1 FROM [RestoTables] GROUP BY [TenantId], [BranchId], [Name] HAVING COUNT(*) > 1)
    THROW 51001, 'Cannot add UX_RestoTables_TenantId_BranchId_Name: duplicate table names exist in a branch. Run the preflight script and rename the duplicates first.', 1;");

            migrationBuilder.Sql(@"
IF EXISTS (SELECT 1 FROM [RestoStations] GROUP BY [TenantId], [BranchId], [Name] HAVING COUNT(*) > 1)
    THROW 51002, 'Cannot add UX_RestoStations_TenantId_BranchId_Name: duplicate station names exist in a branch. Run the preflight script and rename the duplicates first.', 1;");

            migrationBuilder.Sql(@"
IF EXISTS (SELECT 1 FROM [ModifierGroups] GROUP BY [TenantId], [Name] HAVING COUNT(*) > 1)
    THROW 51003, 'Cannot add UX_ModifierGroups_TenantId_Name: duplicate modifier group names exist. Run the preflight script and rename the duplicates first.', 1;");

            migrationBuilder.Sql(@"
IF EXISTS (SELECT 1 FROM [ModifierOptions] GROUP BY [TenantId], [ModifierGroupId], [Name] HAVING COUNT(*) > 1)
    THROW 51004, 'Cannot add UX_ModifierOptions_TenantId_ModifierGroupId_Name: duplicate option names exist in a group. Run the preflight script and rename the duplicates first.', 1;");

            migrationBuilder.CreateTable(
                name: "RestoProductStations",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    TenantId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    BranchId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    ProductId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    StationId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    CreatedAtUtc = table.Column<DateTime>(type: "datetime2", nullable: false),
                    UpdatedAtUtc = table.Column<DateTime>(type: "datetime2", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_RestoProductStations", x => x.Id);
                    table.ForeignKey(
                        name: "FK_RestoProductStations_Branches_BranchId",
                        column: x => x.BranchId,
                        principalTable: "Branches",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_RestoProductStations_Products_ProductId",
                        column: x => x.ProductId,
                        principalTable: "Products",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_RestoProductStations_RestoStations_StationId",
                        column: x => x.StationId,
                        principalTable: "RestoStations",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "UX_RestoTables_TenantId_BranchId_Name",
                table: "RestoTables",
                columns: new[] { "TenantId", "BranchId", "Name" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "UX_RestoStations_TenantId_BranchId_Name",
                table: "RestoStations",
                columns: new[] { "TenantId", "BranchId", "Name" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "UX_ModifierOptions_TenantId_ModifierGroupId_Name",
                table: "ModifierOptions",
                columns: new[] { "TenantId", "ModifierGroupId", "Name" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "UX_ModifierGroups_TenantId_Name",
                table: "ModifierGroups",
                columns: new[] { "TenantId", "Name" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_RestoProductStations_BranchId",
                table: "RestoProductStations",
                column: "BranchId");

            migrationBuilder.CreateIndex(
                name: "IX_RestoProductStations_ProductId",
                table: "RestoProductStations",
                column: "ProductId");

            migrationBuilder.CreateIndex(
                name: "IX_RestoProductStations_StationId",
                table: "RestoProductStations",
                column: "StationId");

            migrationBuilder.CreateIndex(
                name: "IX_RestoProductStations_TenantId_BranchId_ProductId",
                table: "RestoProductStations",
                columns: new[] { "TenantId", "BranchId", "ProductId" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_RestoProductStations_TenantId_StationId",
                table: "RestoProductStations",
                columns: new[] { "TenantId", "StationId" });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "RestoProductStations");

            migrationBuilder.DropIndex(
                name: "UX_RestoTables_TenantId_BranchId_Name",
                table: "RestoTables");

            migrationBuilder.DropIndex(
                name: "UX_RestoStations_TenantId_BranchId_Name",
                table: "RestoStations");

            migrationBuilder.DropIndex(
                name: "UX_ModifierOptions_TenantId_ModifierGroupId_Name",
                table: "ModifierOptions");

            migrationBuilder.DropIndex(
                name: "UX_ModifierGroups_TenantId_Name",
                table: "ModifierGroups");
        }
    }
}
