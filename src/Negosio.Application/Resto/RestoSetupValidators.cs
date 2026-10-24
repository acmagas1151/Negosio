using FluentValidation;

namespace Negosio.Application.Resto;

public sealed class CreateRestoTableRequestValidator : AbstractValidator<CreateRestoTableRequest>
{
    public CreateRestoTableRequestValidator() => RuleFor(x => x.Name).NotEmpty().MaximumLength(100);
}

public sealed class RenameRestoTableRequestValidator : AbstractValidator<RenameRestoTableRequest>
{
    public RenameRestoTableRequestValidator() => RuleFor(x => x.Name).NotEmpty().MaximumLength(100);
}

public sealed class CreateRestoStationRequestValidator : AbstractValidator<CreateRestoStationRequest>
{
    public CreateRestoStationRequestValidator() => RuleFor(x => x.Name).NotEmpty().MaximumLength(100);
}

public sealed class RenameRestoStationRequestValidator : AbstractValidator<RenameRestoStationRequest>
{
    public RenameRestoStationRequestValidator() => RuleFor(x => x.Name).NotEmpty().MaximumLength(100);
}

public sealed class CreateModifierOptionRequestValidator : AbstractValidator<CreateModifierOptionRequest>
{
    public CreateModifierOptionRequestValidator()
    {
        RuleFor(x => x.Name).NotEmpty().MaximumLength(100);
        RuleFor(x => x.PriceDelta).GreaterThanOrEqualTo(0m).LessThanOrEqualTo(9_999_999_999_999_999m)
            .PrecisionScale(18, 2, ignoreTrailingZeros: true);
    }
}

public sealed class UpdateModifierOptionRequestValidator : AbstractValidator<UpdateModifierOptionRequest>
{
    public UpdateModifierOptionRequestValidator()
    {
        RuleFor(x => x.Name).NotEmpty().MaximumLength(100);
        RuleFor(x => x.PriceDelta).GreaterThanOrEqualTo(0m).LessThanOrEqualTo(9_999_999_999_999_999m)
            .PrecisionScale(18, 2, ignoreTrailingZeros: true);
    }
}

public sealed class CreateModifierGroupRequestValidator : AbstractValidator<CreateModifierGroupRequest>
{
    public CreateModifierGroupRequestValidator()
    {
        RuleFor(x => x.Name).NotEmpty().MaximumLength(100);
        RuleFor(x => x.SelectionType).IsInEnum();
        RuleFor(x => x.Options).Must(o => o is null || o.Count <= 50).WithMessage("A group can start with at most 50 options.");
        RuleForEach(x => x.Options).SetValidator(new CreateModifierOptionRequestValidator());
    }
}

public sealed class RenameModifierGroupRequestValidator : AbstractValidator<RenameModifierGroupRequest>
{
    public RenameModifierGroupRequestValidator() => RuleFor(x => x.Name).NotEmpty().MaximumLength(100);
}

public sealed class SetProductModifierGroupsRequestValidator : AbstractValidator<SetProductModifierGroupsRequest>
{
    public SetProductModifierGroupsRequestValidator()
    {
        RuleFor(x => x.Groups).NotNull();
        RuleFor(x => x.Groups).Must(g => g is null || g.Count <= 20).WithMessage("A product can have at most 20 modifier groups.");
        RuleFor(x => x.Groups)
            .Must(g => g is null || g.Select(x => x.ModifierGroupId).Distinct().Count() == g.Count)
            .WithMessage("Each modifier group can be attached only once.");
        RuleForEach(x => x.Groups).ChildRules(g => g.RuleFor(x => x.DisplayOrder).GreaterThanOrEqualTo(0));
    }
}

public sealed class SetProductStationRequestValidator : AbstractValidator<SetProductStationRequest>
{
    public SetProductStationRequestValidator() =>
        RuleFor(x => x.StationId).Must(id => id is null || id != Guid.Empty).WithMessage("Station is invalid.");
}

public sealed class BulkAssignStationRequestValidator : AbstractValidator<BulkAssignStationRequest>
{
    public BulkAssignStationRequestValidator() => RuleFor(x => x.StationId).NotEmpty();
}
