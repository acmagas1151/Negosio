# READ-ONLY. For every tenant database registered in the platform database it records
#   1. SCHEMA: the latest applied tenant migration and whether the M7 table exists, and
#   2. A DATA FINGERPRINT: row counts of the tables a Restaurant session could touch (sales, stock movements, Resto orders,
#      rounds by status, order items) - so "nothing in the existing tenants changed" can be checked for data as well, not only
#      for schema. Counts are a coarse fingerprint: they catch inserts, deletes and releases, not an in-place edit of a value.
# It also prints the platform database row counts. It changes nothing.
#
#   powershell -File docs\superpowers\plans\sql\tenant-schema-snapshot.ps1 > before.txt
#   ... session ...
#   powershell -File docs\superpowers\plans\sql\tenant-schema-snapshot.ps1 > after.txt
#   fc before.txt after.txt     # allowed differences: NEW lines for tenants created during the session, and the platform counts +1
param([string]$Server = "(localdb)\MSSQLLocalDB")

$platform = sqlcmd -S $Server -d Negosio_Platform -E -W -h -1 -Q "SET NOCOUNT ON; SELECT 'PLATFORM Tenants=' + CAST((SELECT COUNT(*) FROM dbo.Tenants) AS varchar) + ' Logins=' + CAST((SELECT COUNT(*) FROM dbo.PlatformUserLogins) AS varchar) + ' TenantDatabases=' + CAST((SELECT COUNT(*) FROM dbo.TenantDatabases) AS varchar)"
$platform

$names = sqlcmd -S $Server -d Negosio_Platform -E -W -h -1 -Q "SET NOCOUNT ON; SELECT DatabaseName FROM dbo.TenantDatabases ORDER BY DatabaseName"
$fingerprint = @"
SET NOCOUNT ON;
SELECT 'Sales=' + CAST((SELECT COUNT(*) FROM Sales) AS varchar)
  + ' StockMov=' + CAST((SELECT COUNT(*) FROM StockMovements) AS varchar)
  + ' RestoOrders=' + CAST((SELECT COUNT(*) FROM RestoOrders) AS varchar)
  + ' Rounds(draft/released)=' + CAST((SELECT COUNT(*) FROM RestoOrderRounds WHERE Status = 1) AS varchar) + '/' + CAST((SELECT COUNT(*) FROM RestoOrderRounds WHERE Status = 2) AS varchar)
  + ' Items=' + CAST((SELECT COUNT(*) FROM RestoOrderItems) AS varchar)
"@
foreach ($n in $names) {
    $n = $n.Trim()
    if (-not $n) { continue }
    $latest = (sqlcmd -S $Server -d $n -E -W -h -1 -Q "SET NOCOUNT ON; SELECT TOP 1 MigrationId FROM __EFMigrationsHistory ORDER BY MigrationId DESC" 2>&1 | Select-Object -First 1)
    $m7 = (sqlcmd -S $Server -d $n -E -W -h -1 -Q "SET NOCOUNT ON; SELECT CASE WHEN OBJECT_ID('dbo.RestoProductStations') IS NULL THEN 'no' ELSE 'YES' END" 2>&1 | Select-Object -First 1)
    $data = (sqlcmd -S $Server -d $n -E -W -h -1 -Q $fingerprint 2>&1 | Select-Object -First 1)
    "{0}`t{1}`tRestoProductStations={2}`t{3}" -f $n, $latest, $m7, $data
}
