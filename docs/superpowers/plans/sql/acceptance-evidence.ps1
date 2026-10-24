# READ-ONLY evidence for the M7 acceptance tenant. Finds the tenant database registered as "M7 Acceptance Cafe" and prints the
# facts the acceptance checklist compares with the UI and the proxy log. It changes nothing and only ever reads that one database.
#   powershell -File docs\superpowers\plans\sql\acceptance-evidence.ps1
param([string]$Server = "(localdb)\MSSQLLocalDB", [string]$BusinessName = "M7 Acceptance Cafe")

$db = (sqlcmd -S $Server -d Negosio_Platform -E -W -h -1 -Q "SET NOCOUNT ON; SELECT TOP 1 d.DatabaseName FROM dbo.TenantDatabases d JOIN dbo.Tenants t ON t.Id = d.TenantId WHERE t.Name = N'$BusinessName'" | Select-Object -First 1)
if (-not $db) { Write-Output "No tenant named '$BusinessName' is registered yet."; exit 0 }
$db = $db.Trim()
Write-Output "TENANT DATABASE: $db"

function Q([string]$title, [string]$sql) {
    Write-Output ""
    Write-Output "== $title"
    sqlcmd -S $Server -d $db -E -W -s " | " -Q "SET NOCOUNT ON; $sql"
}

Q "migrations (latest 3)" "SELECT TOP 3 MigrationId FROM __EFMigrationsHistory ORDER BY MigrationId DESC"
Q "M7 schema objects" "SELECT OBJECT_ID('dbo.RestoProductStations') AS RestoProductStations, (SELECT COUNT(*) FROM sys.indexes WHERE name LIKE 'UX[_]Resto%[_]Name' OR name LIKE 'UX[_]Modifier%[_]Name') AS UxIndexes"
Q "tables / stations / station assignments" "SELECT (SELECT COUNT(*) FROM RestoTables) AS Tables_, (SELECT COUNT(*) FROM RestoStations) AS Stations, (SELECT COUNT(*) FROM RestoProductStations) AS Assignments, (SELECT COUNT(*) FROM ModifierGroups) AS Groups_"
Q "orders (Status 1 Open, 2 Settled, 3 Cancelled, 4 UnpaidClosed)" "SELECT o.Id, o.ServiceType, o.Status, o.SaleId, o.SettlementRequestId, CONVERT(varchar(23), o.CreatedAtUtc, 121) AS CreatedAtUtc FROM RestoOrders o ORDER BY o.CreatedAtUtc"
Q "rounds (Status 1 Draft, 2 Released)" "SELECT r.RestoOrderId, r.RoundNumber, r.Status, r.ReleasedAtUtc FROM RestoOrderRounds r ORDER BY r.CreatedAtUtc"
Q "items per order (live / voided)" "SELECT r.RestoOrderId, SUM(CASE WHEN i.VoidedAtUtc IS NULL THEN 1 ELSE 0 END) AS Live, SUM(CASE WHEN i.VoidedAtUtc IS NULL THEN 0 ELSE 1 END) AS Voided FROM RestoOrderItems i JOIN RestoOrderRounds r ON r.Id = i.RestoOrderRoundId GROUP BY r.RestoOrderId"
Q "items with a kitchen note / kitchen status (1 Pending)" "SELECT i.Id, i.ProductNameSnapshot, i.Quantity, i.KitchenStatus, i.KitchenNote FROM RestoOrderItems i ORDER BY i.CreatedAtUtc"
Q "sales (Origin, key, totals) - one row per settled order, exactly" "SELECT s.SaleNumber, s.Origin, s.Status, s.ClientRequestId, s.GrandTotal, s.AmountPaid, s.ChangeDue FROM Sales s ORDER BY s.CreatedAtUtc"
Q "duplicate sale keys (must be empty)" "SELECT ClientRequestId, COUNT(*) AS Copies FROM Sales GROUP BY ClientRequestId HAVING COUNT(*) > 1"
Q "stock on hand" "SELECT ProductVariantId, QuantityOnHand FROM BranchInventories ORDER BY ProductVariantId"
Q "latest stock movements (Type, before -> after, reference)" "SELECT TOP 10 Type, Quantity, QuantityBefore, QuantityAfter, ReferenceType, ReferenceId, CONVERT(varchar(23), CreatedAtUtc, 121) AS CreatedAtUtc FROM StockMovements ORDER BY CreatedAtUtc DESC"
