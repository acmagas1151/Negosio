SET NOCOUNT ON;
SET XACT_ABORT ON;

DECLARE @T uniqueidentifier = '4D0B8C16-051A-48B7-B0E6-F04949319A75';
DECLARE @B uniqueidentifier = 'F0402C1E-72EF-4221-8668-68315145CA9A';
DECLARE @U uniqueidentifier = '9173A4ED-58CD-4AEE-BDF3-8A0B546A4D55'; -- Owner
DECLARE @now datetime2 = SYSUTCDATETIME();

IF EXISTS (SELECT 1 FROM Products) OR EXISTS (SELECT 1 FROM Categories)
BEGIN
    RAISERROR('Catalog is not empty - aborting sample seed.', 16, 1);
    RETURN;
END

CREATE TABLE #seed (
    Category nvarchar(150), Product nvarchar(150), Descr nvarchar(1000), Variant nvarchar(150) NULL,
    Sku varchar(64), Cost decimal(18,2), Price decimal(18,2), Qty decimal(18,3), Reorder decimal(18,3));

INSERT #seed VALUES
-- Hand Tools
(N'Hand Tools', N'Claw Hammer 16oz', N'Fiberglass handle, forged steel head', NULL, 'HT-HAM-16', 210, 325, 24, 5),
(N'Hand Tools', N'Screwdriver Set 6pcs', N'Phillips and flat, magnetic tips', NULL, 'HT-SDS-6', 180, 289, 18, 4),
(N'Hand Tools', N'Adjustable Wrench 10"', N'Chrome vanadium', NULL, 'HT-ADW-10', 165, 259, 15, 4),
(N'Hand Tools', N'Combination Pliers 8"', N'Insulated grips', NULL, 'HT-PLR-8', 120, 189, 20, 5),
(N'Hand Tools', N'Measuring Tape', N'Steel blade with lock', N'5 m', 'HT-TAPE-5M', 85, 135, 30, 8),
(N'Hand Tools', N'Measuring Tape', N'Steel blade with lock', N'7.5 m', 'HT-TAPE-75M', 120, 189, 20, 5),
(N'Hand Tools', N'Hacksaw Frame 12"', N'Includes one blade', NULL, 'HT-HKS-12', 150, 235, 10, 3),
(N'Hand Tools', N'Utility Cutter 18mm', N'Snap-off blade, auto-lock', NULL, 'HT-CUT-18', 35, 65, 40, 10),
-- Power Tools
(N'Power Tools', N'Cordless Drill 12V', N'2 batteries, charger and case', NULL, 'PT-DRL-12V', 1850, 2690, 6, 2),
(N'Power Tools', N'Angle Grinder 4"', N'750W', NULL, 'PT-AGR-4', 1250, 1850, 5, 2),
(N'Power Tools', N'Jigsaw 550W', N'Variable speed', NULL, 'PT-JIG-550', 1450, 2150, 3, 2),
(N'Power Tools', N'Cutting Disc 4"', N'For metal, per piece', NULL, 'PT-CDISC-4', 18, 35, 100, 25),
-- Fasteners
(N'Fasteners', N'Common Wire Nails', N'Sold per kilo', N'1 inch', 'FS-NAIL-1', 72, 95, 50, 10),
(N'Fasteners', N'Common Wire Nails', N'Sold per kilo', N'2 inch', 'FS-NAIL-2', 70, 92, 60, 10),
(N'Fasteners', N'Common Wire Nails', N'Sold per kilo', N'3 inch', 'FS-NAIL-3', 68, 90, 60, 10),
(N'Fasteners', N'Common Wire Nails', N'Sold per kilo', N'4 inch', 'FS-NAIL-4', 68, 90, 40, 10),
(N'Fasteners', N'Concrete Nails 2" (box of 100)', NULL, NULL, 'FS-CNAIL-2', 55, 85, 25, 5),
(N'Fasteners', N'Gypsum Screws 1" (box of 100)', N'Black phosphate', NULL, 'FS-GYP-1', 45, 75, 35, 8),
(N'Fasteners', N'Tekscrew 2" (box of 100)', N'Self-drilling, for roofing', NULL, 'FS-TEK-2', 180, 265, 20, 5),
(N'Fasteners', N'Plastic Wall Plug 6mm (pack of 50)', NULL, NULL, 'FS-PLUG-6', 20, 39, 45, 10),
-- Plumbing
(N'Plumbing', N'PVC Pipe 10ft', N'Pressure pipe, blue', N'1/2 inch', 'PL-PVC-050', 95, 145, 40, 10),
(N'Plumbing', N'PVC Pipe 10ft', N'Pressure pipe, blue', N'3/4 inch', 'PL-PVC-075', 125, 189, 30, 8),
(N'Plumbing', N'PVC Pipe 10ft', N'Pressure pipe, blue', N'1 inch', 'PL-PVC-100', 165, 245, 20, 6),
(N'Plumbing', N'PVC Elbow 1/2"', NULL, NULL, 'PL-ELB-050', 8, 15, 150, 30),
(N'Plumbing', N'Teflon Tape', N'12mm x 10m', NULL, 'PL-TEF', 10, 20, 120, 30),
(N'Plumbing', N'PVC Solvent Cement 100ml', NULL, NULL, 'PL-SOLV-100', 55, 85, 30, 8),
(N'Plumbing', N'Faucet Brass 1/2"', N'Garden / utility', NULL, 'PL-FCT-050', 165, 249, 12, 4),
-- Electrical
(N'Electrical', N'THHN Stranded Wire (75 m roll)', NULL, N'2.0 mm', 'EL-THHN-20', 1450, 1950, 8, 2),
(N'Electrical', N'THHN Stranded Wire (75 m roll)', NULL, N'3.5 mm', 'EL-THHN-35', 2350, 3150, 6, 2),
(N'Electrical', N'THHN Stranded Wire (75 m roll)', NULL, N'5.5 mm', 'EL-THHN-55', 3550, 4650, 3, 2),
(N'Electrical', N'LED Bulb 9W Daylight', N'E27 base', NULL, 'EL-LED-9', 55, 95, 60, 15),
(N'Electrical', N'Convenience Outlet, Duplex', N'Universal, with plate', NULL, 'EL-OUT-2', 85, 135, 25, 6),
(N'Electrical', N'Electrical Tape', N'Black, 19mm', NULL, 'EL-TAPE', 22, 40, 80, 20),
(N'Electrical', N'Extension Cord 4-gang 3 m', N'With switch and fuse', NULL, 'EL-EXT-4', 280, 420, 10, 3),
-- Paint & Supplies
(N'Paint & Supplies', N'Latex Paint 4L', N'Interior/exterior, flat finish', N'White', 'PS-LTX-WHT', 520, 735, 12, 4),
(N'Paint & Supplies', N'Latex Paint 4L', N'Interior/exterior, flat finish', N'Cream', 'PS-LTX-CRM', 540, 760, 8, 3),
(N'Paint & Supplies', N'Latex Paint 4L', N'Interior/exterior, flat finish', N'Sky Blue', 'PS-LTX-SKY', 540, 760, 2, 3),
(N'Paint & Supplies', N'Paint Brush 2"', NULL, NULL, 'PS-BRS-2', 25, 45, 50, 12),
(N'Paint & Supplies', N'Paint Roller 7" with Tray', NULL, NULL, 'PS-ROL-7', 120, 185, 15, 4),
(N'Paint & Supplies', N'Paint Thinner 1L', NULL, NULL, 'PS-THN-1', 75, 115, 20, 6),
(N'Paint & Supplies', N'Masking Tape 1"', NULL, NULL, 'PS-MSK-1', 28, 49, 40, 10),
-- Building Materials
(N'Building Materials', N'Portland Cement 40kg', N'Type 1', NULL, 'BM-CEM-40', 235, 275, 80, 20),
(N'Building Materials', N'Plywood 1/4" 4x8', N'Marine grade', NULL, 'BM-PLY-025', 420, 545, 20, 5),
(N'Building Materials', N'Deformed Steel Bar 10mm x 6m', N'Grade 33', NULL, 'BM-RSB-10', 185, 235, 100, 25),
(N'Building Materials', N'Tie Wire #16 (per kilo)', NULL, NULL, 'BM-TIE-16', 75, 105, 30, 8),
(N'Building Materials', N'Hollow Block 4"', NULL, NULL, 'BM-CHB-4', 12, 16, 500, 100),
-- Safety Gear
(N'Safety Gear', N'Safety Goggles', N'Clear, anti-fog', NULL, 'SG-GOG', 65, 110, 20, 5),
(N'Safety Gear', N'Work Gloves', N'Cotton, dotted grip (pair)', NULL, 'SG-GLV', 30, 55, 50, 12),
(N'Safety Gear', N'Hard Hat', N'Adjustable suspension', N'Yellow', 'SG-HAT-YEL', 145, 225, 8, 3),
(N'Safety Gear', N'Hard Hat', N'Adjustable suspension', N'White', 'SG-HAT-WHT', 145, 225, 6, 3),
(N'Safety Gear', N'Dust Mask (pack of 10)', NULL, NULL, 'SG-MSK-10', 45, 79, 25, 6);

BEGIN TRANSACTION;

-- Categories
CREATE TABLE #cat (Id uniqueidentifier, Name nvarchar(150));
INSERT #cat (Id, Name) SELECT NEWID(), Category FROM (SELECT DISTINCT Category FROM #seed) c;
INSERT Categories (Id, TenantId, Name, NormalizedName, Description, IsActive, CreatedAtUtc, UpdatedAtUtc)
SELECT Id, @T, Name, UPPER(Name), NULL, 1, @now, @now FROM #cat;

-- Products
CREATE TABLE #prod (Id uniqueidentifier, Name nvarchar(150), CategoryId uniqueidentifier, Descr nvarchar(1000), HasVariants bit);
INSERT #prod
SELECT NEWID(), s.Product, c.Id, MAX(s.Descr), CASE WHEN MAX(CASE WHEN s.Variant IS NULL THEN 0 ELSE 1 END) = 1 THEN 1 ELSE 0 END
FROM #seed s JOIN #cat c ON c.Name = s.Category
GROUP BY s.Product, c.Id;
INSERT Products (Id, TenantId, CategoryId, Name, Description, TrackInventory, IsActive, HasVariants, CreatedAtUtc, UpdatedAtUtc)
SELECT Id, @T, CategoryId, Name, Descr, 1, 1, HasVariants, @now, @now FROM #prod;

-- Variants (simple product = one hidden "Default" variant; variant product = named, non-default variants)
CREATE TABLE #var (Id uniqueidentifier, ProductId uniqueidentifier, Qty decimal(18,3), Reorder decimal(18,3));
INSERT #var
SELECT NEWID(), p.Id, s.Qty, s.Reorder FROM #seed s JOIN #prod p ON p.Name = s.Product;
-- keep the seed row alongside the variant id
ALTER TABLE #var ADD Sku varchar(64);
;WITH x AS (SELECT v.Id, ROW_NUMBER() OVER (PARTITION BY v.ProductId ORDER BY v.Id) rn, v.ProductId FROM #var v),
      y AS (SELECT s.Sku, p.Id ProductId, ROW_NUMBER() OVER (PARTITION BY p.Id ORDER BY s.Sku) rn FROM #seed s JOIN #prod p ON p.Name = s.Product)
UPDATE v SET v.Sku = y.Sku FROM #var v JOIN x ON x.Id = v.Id JOIN y ON y.ProductId = x.ProductId AND y.rn = x.rn;
UPDATE v SET v.Qty = s.Qty, v.Reorder = s.Reorder FROM #var v JOIN #seed s ON s.Sku = v.Sku;

INSERT ProductVariants (Id, TenantId, ProductId, Name, IsDefault, Sku, Barcode, CostPrice, SellingPrice, IsActive, CreatedAtUtc, UpdatedAtUtc)
SELECT v.Id, @T, v.ProductId, COALESCE(s.Variant, N'Default'), CASE WHEN s.Variant IS NULL THEN 1 ELSE 0 END,
       s.Sku, NULL, s.Cost, s.Price, 1, @now, @now
FROM #var v JOIN #seed s ON s.Sku = v.Sku;

-- Opening stock at Main branch
INSERT BranchInventories (Id, TenantId, BranchId, ProductVariantId, QuantityOnHand, ReorderLevel, CreatedAtUtc, UpdatedAtUtc)
SELECT NEWID(), @T, @B, v.Id, v.Qty, v.Reorder, @now, @now FROM #var v;

INSERT StockMovements (Id, TenantId, BranchId, ProductVariantId, Type, Quantity, QuantityBefore, QuantityAfter,
                       ReferenceType, ReferenceId, Reason, CreatedByUserId, CreatedAtUtc, UpdatedAtUtc)
SELECT NEWID(), @T, @B, v.Id, 1, v.Qty, 0, v.Qty, NULL, NULL, N'Opening stock (sample data)', @U, @now, @now FROM #var v;

COMMIT;

SELECT (SELECT COUNT(*) FROM Categories) Categories, (SELECT COUNT(*) FROM Products) Products,
       (SELECT COUNT(*) FROM ProductVariants) Variants, (SELECT COUNT(*) FROM BranchInventories) Inventory,
       (SELECT COUNT(*) FROM StockMovements) Movements,
       (SELECT COUNT(*) FROM BranchInventories WHERE QuantityOnHand <= ReorderLevel) AtOrBelowReorder;
