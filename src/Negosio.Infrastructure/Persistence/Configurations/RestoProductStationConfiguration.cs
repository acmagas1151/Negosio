using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Negosio.Domain.Entities;

namespace Negosio.Infrastructure.Persistence.Configurations;

public sealed class RestoProductStationConfiguration : IEntityTypeConfiguration<RestoProductStation>
{
    public void Configure(EntityTypeBuilder<RestoProductStation> builder)
    {
        builder.ToTable("RestoProductStations");

        builder.HasKey(x => x.Id);
        builder.Property(x => x.Id).ValueGeneratedNever();

        builder.Property(x => x.TenantId).IsRequired();
        builder.Property(x => x.BranchId).IsRequired();
        builder.Property(x => x.ProductId).IsRequired();
        builder.Property(x => x.StationId).IsRequired();
        builder.Property(x => x.CreatedAtUtc).IsRequired();
        builder.Property(x => x.UpdatedAtUtc).IsRequired();

        builder.HasOne<Branch>().WithMany().HasForeignKey(x => x.BranchId).OnDelete(DeleteBehavior.Restrict);
        builder.HasOne<Product>().WithMany().HasForeignKey(x => x.ProductId).OnDelete(DeleteBehavior.Restrict);
        builder.HasOne<RestoStation>().WithMany().HasForeignKey(x => x.StationId).OnDelete(DeleteBehavior.Restrict);

        builder.HasIndex(x => new { x.TenantId, x.BranchId, x.ProductId }).IsUnique()
            .HasDatabaseName("IX_RestoProductStations_TenantId_BranchId_ProductId");
        builder.HasIndex(x => new { x.TenantId, x.StationId })
            .HasDatabaseName("IX_RestoProductStations_TenantId_StationId");
    }
}
