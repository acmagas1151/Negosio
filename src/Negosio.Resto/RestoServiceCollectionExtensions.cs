using FluentValidation;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;

namespace Negosio.Resto;

/// <summary>
/// Composition entry point for the Restaurant module. The host calls it explicitly (no scanning across modules, no
/// reflection dispatch); shared code never calls it. It registers the module's own services, validators and options only -
/// the shared services it consumes (tenant context, branch access, inventory posting, numbering, permission grants) are
/// registered by <c>AddApplication</c> and <c>AddInfrastructure</c>. The background worker is hosted by the API host
/// (<c>PayoReleaseWorker</c>); this module supplies its options and the services it calls.
/// </summary>
public static class RestoServiceCollectionExtensions
{
    public static IServiceCollection AddRestoModule(this IServiceCollection services, IConfiguration configuration)
    {
        // The module's validators moved out of the Application assembly with their services, so they are scanned here.
        services.AddValidatorsFromAssemblyContaining<RestoModuleMarker>(ServiceLifetime.Scoped);

        // PAYO release worker and kitchen-ticket alert settings (section Resto:Reconciliation). Bound through IOptions so the
        // values are read after the host is built; invalid values stop startup (ValidateOnStart).
        services.AddOptions<RestoReconciliationOptions>()
            .Bind(configuration.GetSection("Resto:Reconciliation"))
            .Validate(options => options.Validate().Count == 0, "Invalid Resto:Reconciliation settings; see RestoReconciliationOptions.Validate.")
            .ValidateOnStart();
        services.AddSingleton(sp => sp.GetRequiredService<IOptions<RestoReconciliationOptions>>().Value);

        services.AddScoped<IRestoItemVoidAuthorizationResolver, RestoItemVoidAuthorizationResolver>();
        services.AddScoped<IRestoOrderCancelAuthorizationResolver, RestoOrderCancelAuthorizationResolver>();
        services.AddScoped<IRestoUnpaidCloseAuthorizationResolver, RestoUnpaidCloseAuthorizationResolver>();
        services.AddScoped<IRestoOrderService, RestoOrderService>();
        services.AddScoped<IRestoSettlementService, RestoSettlementService>();
        services.AddScoped<IRestoReleaseQueryService, RestoReleaseQueryService>();
        services.AddScoped<IPayoReleaseWorkerService, PayoReleaseWorkerService>();
        services.AddScoped<IRestoKdsService, RestoKdsService>();
        services.AddScoped<IRestoTableService, RestoTableService>();
        services.AddScoped<IRestoStationService, RestoStationService>();
        services.AddScoped<IRestoModifierService, RestoModifierService>();
        services.AddScoped<IRestoProductSetupService, RestoProductSetupService>();
        services.AddScoped<IRestoMenuService, RestoMenuService>();
        services.AddScoped<IRestoTableBoardService, RestoTableBoardService>();
        services.AddScoped<IRestoOrderListService, RestoOrderListService>();
        services.AddScoped<IRestoStockCheckService, RestoStockCheckService>();

        // Process-wide: failing orders stay in backoff across worker cycles. Resets on restart by design (M3).
        services.AddSingleton<FailureBackoff<(Guid TenantId, Guid OrderId)>>();
        // Process-wide resume point per tenant, so a pass that stops at its page budget continues on the next poll.
        services.AddSingleton<PayoReleaseCursorStore>();

        return services;
    }
}

/// <summary>Assembly marker for validator scanning.</summary>
public sealed class RestoModuleMarker;
