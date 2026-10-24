-- PREFLIGHT for migration 20261018041255_AddRestoProductStationsAndNameUniqueness. READ-ONLY. Not run by any automated step.
-- The migration itself has only been applied to disposable test databases (Negosio_Test_*). It has NOT been applied to any
-- persistent database (development, staging or production); run this script against each of those BEFORE that happens.
--
-- Run against EACH tenant database BEFORE the migration is applied. Any row returned is a duplicate name that must be
-- renamed by a person (never auto-deleted). The migration itself also refuses to proceed while duplicates exist
-- (THROW 51001..51004, nothing applied), so this script is how you find them first.
--
-- Later apply procedure (needs an explicit instruction; none is given by the Stage 2 work):
--   1. List the tenant databases from the platform database (Negosio_Platform.dbo.TenantDatabases) and run this script in each.
--   2. Rename every returned duplicate through the application or an audited UPDATE.
--   3. Only then apply the migration, with Database:MigrateOnStartup deliberately enabled for that one run or via
--      `dotnet ef database update --context TenantDbContext` against ONE tenant first.
--   4. Verify: the four UX_* indexes and dbo.RestoProductStations exist.
-- The sibling file 2026-10-18-resto-uniqueness-migration.sql is the generated SQL for REVIEW only - do not run it by hand
-- (a THROW inside a hand-run BEGIN TRANSACTION leaves the transaction open; EF rolls back correctly).

SELECT 'RestoTables' AS [Table], TenantId, BranchId AS ScopeId, Name, COUNT(*) AS Copies
FROM RestoTables GROUP BY TenantId, BranchId, Name HAVING COUNT(*) > 1
UNION ALL
SELECT 'RestoStations', TenantId, BranchId, Name, COUNT(*) FROM RestoStations GROUP BY TenantId, BranchId, Name HAVING COUNT(*) > 1
UNION ALL
SELECT 'ModifierGroups', TenantId, CAST(NULL AS uniqueidentifier), Name, COUNT(*) FROM ModifierGroups GROUP BY TenantId, Name HAVING COUNT(*) > 1
UNION ALL
SELECT 'ModifierOptions', TenantId, ModifierGroupId, Name, COUNT(*) FROM ModifierOptions GROUP BY TenantId, ModifierGroupId, Name HAVING COUNT(*) > 1;
