BEGIN TRANSACTION;

IF EXISTS (SELECT 1 FROM [RestoTables] GROUP BY [TenantId], [BranchId], [Name] HAVING COUNT(*) > 1)
    THROW 51001, 'Cannot add UX_RestoTables_TenantId_BranchId_Name: duplicate table names exist in a branch. Run the preflight script and rename the duplicates first.', 1;


IF EXISTS (SELECT 1 FROM [RestoStations] GROUP BY [TenantId], [BranchId], [Name] HAVING COUNT(*) > 1)
    THROW 51002, 'Cannot add UX_RestoStations_TenantId_BranchId_Name: duplicate station names exist in a branch. Run the preflight script and rename the duplicates first.', 1;


IF EXISTS (SELECT 1 FROM [ModifierGroups] GROUP BY [TenantId], [Name] HAVING COUNT(*) > 1)
    THROW 51003, 'Cannot add UX_ModifierGroups_TenantId_Name: duplicate modifier group names exist. Run the preflight script and rename the duplicates first.', 1;


IF EXISTS (SELECT 1 FROM [ModifierOptions] GROUP BY [TenantId], [ModifierGroupId], [Name] HAVING COUNT(*) > 1)
    THROW 51004, 'Cannot add UX_ModifierOptions_TenantId_ModifierGroupId_Name: duplicate option names exist in a group. Run the preflight script and rename the duplicates first.', 1;

CREATE TABLE [RestoProductStations] (
    [Id] uniqueidentifier NOT NULL,
    [TenantId] uniqueidentifier NOT NULL,
    [BranchId] uniqueidentifier NOT NULL,
    [ProductId] uniqueidentifier NOT NULL,
    [StationId] uniqueidentifier NOT NULL,
    [CreatedAtUtc] datetime2 NOT NULL,
    [UpdatedAtUtc] datetime2 NOT NULL,
    CONSTRAINT [PK_RestoProductStations] PRIMARY KEY ([Id]),
    CONSTRAINT [FK_RestoProductStations_Branches_BranchId] FOREIGN KEY ([BranchId]) REFERENCES [Branches] ([Id]) ON DELETE NO ACTION,
    CONSTRAINT [FK_RestoProductStations_Products_ProductId] FOREIGN KEY ([ProductId]) REFERENCES [Products] ([Id]) ON DELETE NO ACTION,
    CONSTRAINT [FK_RestoProductStations_RestoStations_StationId] FOREIGN KEY ([StationId]) REFERENCES [RestoStations] ([Id]) ON DELETE NO ACTION
);

CREATE UNIQUE INDEX [UX_RestoTables_TenantId_BranchId_Name] ON [RestoTables] ([TenantId], [BranchId], [Name]);

CREATE UNIQUE INDEX [UX_RestoStations_TenantId_BranchId_Name] ON [RestoStations] ([TenantId], [BranchId], [Name]);

CREATE UNIQUE INDEX [UX_ModifierOptions_TenantId_ModifierGroupId_Name] ON [ModifierOptions] ([TenantId], [ModifierGroupId], [Name]);

CREATE UNIQUE INDEX [UX_ModifierGroups_TenantId_Name] ON [ModifierGroups] ([TenantId], [Name]);

CREATE INDEX [IX_RestoProductStations_BranchId] ON [RestoProductStations] ([BranchId]);

CREATE INDEX [IX_RestoProductStations_ProductId] ON [RestoProductStations] ([ProductId]);

CREATE INDEX [IX_RestoProductStations_StationId] ON [RestoProductStations] ([StationId]);

CREATE UNIQUE INDEX [IX_RestoProductStations_TenantId_BranchId_ProductId] ON [RestoProductStations] ([TenantId], [BranchId], [ProductId]);

CREATE INDEX [IX_RestoProductStations_TenantId_StationId] ON [RestoProductStations] ([TenantId], [StationId]);

INSERT INTO [__EFMigrationsHistory] ([MigrationId], [ProductVersion])
VALUES (N'20261018041255_AddRestoProductStationsAndNameUniqueness', N'9.0.0');

COMMIT;
GO

