using FluentValidation;
using Microsoft.Extensions.DependencyInjection;
using Negosio.Application.Auth;
using Negosio.Application.Branches;
using Negosio.Application.Catalog;
using Negosio.Application.Common;
using Negosio.Application.Dashboard;
using Negosio.Application.Inventory;
using Negosio.Application.Platform;
using Negosio.Application.Pos;
using Negosio.Application.Registers;
using Negosio.Application.Reports;
using Negosio.Application.Reports.Export;
using Negosio.Application.Sales;
using Negosio.Application.Settings;
using Negosio.Application.Staff;

namespace Negosio.Application;

public static class DependencyInjection
{
    public static IServiceCollection AddApplication(this IServiceCollection services)
    {
        services.AddValidatorsFromAssemblyContaining<RegisterRequestValidator>(ServiceLifetime.Scoped);

        services.AddScoped<IAuthService, AuthService>();
        services.AddScoped<IApproverVerificationService, ApproverVerificationService>();
        services.AddScoped<IDashboardService, DashboardService>();

        // Phase 2.5: platform / tenant provisioning
        services.AddScoped<ITenantProvisioningService, TenantProvisioningService>();

        // Phase 2: Catalog + Inventory
        services.AddScoped<IBranchQueryService, BranchQueryService>();

        // Phase 5: Branch management & branch-scoped access
        services.AddScoped<IBranchManagementService, BranchManagementService>();
        services.AddScoped<IBranchAccessResolver, BranchAccessResolver>();
        services.AddScoped<ICategoryService, CategoryService>();
        services.AddScoped<IProductService, ProductService>();
        services.AddScoped<IProductVariantService, ProductVariantService>();
        services.AddScoped<IInventoryService, InventoryService>();
        services.AddScoped<IInventoryPosting, InventoryPosting>();

        // Phase 3: Retail POS
        services.AddScoped<IDocumentNumberService, DocumentNumberService>();
        services.AddScoped<IRegisterService, RegisterService>();
        services.AddScoped<IRegisterSessionService, RegisterSessionService>();
        services.AddScoped<ICashMovementAuthorizationResolver, CashMovementAuthorizationResolver>();
        services.AddScoped<IRegisterCashMovementService, RegisterCashMovementService>();
        services.AddScoped<ICashDrawerService, CashDrawerService>();
        services.AddScoped<IPosCatalogService, PosCatalogService>();
        services.AddScoped<IPosContextService, PosContextService>();
        services.AddScoped<ICheckoutService, CheckoutService>();
        services.AddScoped<ITransactionCancellationService, TransactionCancellationService>();
        services.AddScoped<SaleQueryService>();
        services.AddScoped<ISaleQueryService>(sp => sp.GetRequiredService<SaleQueryService>());
        services.AddScoped<IReceiptService, ReceiptService>();
        services.AddScoped<IReturnAuthorizationResolver, ReturnAuthorizationResolver>();
        services.AddScoped<IReturnService, ReturnService>();
        services.AddScoped<ITenantSettingsService, TenantSettingsService>();

        // Delivery receipts
        services.AddScoped<Delivery.IFulfillmentCancelAuthorizationResolver, Delivery.FulfillmentCancelAuthorizationResolver>();
        services.AddScoped<Delivery.IDeliveryReceiptService, Delivery.DeliveryReceiptService>();

        // Receipt settings
        services.AddScoped<IReceiptSettingsService, ReceiptSettingsService>();
        services.AddScoped<IReceiptSettingsResolver, ReceiptSettingsResolver>();

        // Phase 4: Staff & access management
        services.AddScoped<IStaffService, StaffService>();
        services.AddScoped<IStaffInvitationService, StaffInvitationService>();

        // Phase 6: Void sales & cash operations
        services.AddScoped<IUserPermissionGrantService, UserPermissionGrantService>();
        services.AddScoped<IVoidAuthorizationResolver, VoidAuthorizationResolver>();
        services.AddScoped<IVoidSaleService, VoidSaleService>();

        // Reports
        services.AddScoped<IReportPeriodResolver, ReportPeriodResolver>();
        services.AddScoped<ReportsService>();
        services.AddScoped<IReportsService>(sp => sp.GetRequiredService<ReportsService>());

        // Report exports: the data source is the same scoped ReportsService instance (it reuses the
        // report's private building blocks); renderers are registered by Infrastructure.
        services.AddOptions<ReportExportOptions>();
        services.AddScoped<IReportExportDataSource>(sp => sp.GetRequiredService<ReportsService>());
        services.AddScoped<IReportExportService, ReportExportService>();
        services.AddSingleton<ReportExportGate>();

        return services;
    }
}
