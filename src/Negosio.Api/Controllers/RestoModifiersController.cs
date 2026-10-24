using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Negosio.Api.Authorization;
using Negosio.Application.Resto;

namespace Negosio.Api.Controllers;

/// <summary>Tenant-wide modifier groups and options. Reads are open to POS roles; writes are Owner/Admin only.</summary>
[ApiController]
[Route("api/resto/modifier-groups")]
public sealed class RestoModifiersController : ControllerBase
{
    private readonly IRestoModifierService _modifiers;

    public RestoModifiersController(IRestoModifierService modifiers)
    {
        _modifiers = modifiers;
    }

    [HttpGet]
    [Authorize(Policy = AuthorizationPolicies.PosOperate)]
    [ProducesResponseType(typeof(IReadOnlyList<ModifierGroupDto>), StatusCodes.Status200OK)]
    public async Task<ActionResult<IReadOnlyList<ModifierGroupDto>>> List([FromQuery] ModifierGroupListQuery query, CancellationToken cancellationToken)
        => Ok(await _modifiers.ListAsync(query, cancellationToken));

    [HttpPost]
    [Authorize(Policy = AuthorizationPolicies.RestoMenuManage)]
    [ProducesResponseType(typeof(ModifierGroupDto), StatusCodes.Status201Created)]
    public async Task<ActionResult<ModifierGroupDto>> Create([FromBody] CreateModifierGroupRequest request, CancellationToken cancellationToken)
    {
        var created = await _modifiers.CreateGroupAsync(request, cancellationToken);
        return Created($"/api/resto/modifier-groups/{created.Id}", created);
    }

    [HttpPut("{id:guid}")]
    [Authorize(Policy = AuthorizationPolicies.RestoMenuManage)]
    public async Task<ActionResult<ModifierGroupDto>> Rename(Guid id, [FromBody] RenameModifierGroupRequest request, CancellationToken cancellationToken)
        => Ok(await _modifiers.RenameGroupAsync(id, request, cancellationToken));

    [HttpPost("{id:guid}/deactivate")]
    [Authorize(Policy = AuthorizationPolicies.RestoMenuManage)]
    public async Task<ActionResult<ModifierGroupDto>> Deactivate(Guid id, CancellationToken cancellationToken)
        => Ok(await _modifiers.SetGroupActiveAsync(id, false, cancellationToken));

    [HttpPost("{id:guid}/reactivate")]
    [Authorize(Policy = AuthorizationPolicies.RestoMenuManage)]
    public async Task<ActionResult<ModifierGroupDto>> Reactivate(Guid id, CancellationToken cancellationToken)
        => Ok(await _modifiers.SetGroupActiveAsync(id, true, cancellationToken));

    [HttpPost("{id:guid}/options")]
    [Authorize(Policy = AuthorizationPolicies.RestoMenuManage)]
    [ProducesResponseType(typeof(ModifierGroupDto), StatusCodes.Status201Created)]
    public async Task<ActionResult<ModifierGroupDto>> AddOption(Guid id, [FromBody] CreateModifierOptionRequest request, CancellationToken cancellationToken)
    {
        var group = await _modifiers.AddOptionAsync(id, request, cancellationToken);
        return Created($"/api/resto/modifier-groups/{id}", group);
    }

    [HttpPut("{id:guid}/options/{optionId:guid}")]
    [Authorize(Policy = AuthorizationPolicies.RestoMenuManage)]
    public async Task<ActionResult<ModifierGroupDto>> UpdateOption(
        Guid id, Guid optionId, [FromBody] UpdateModifierOptionRequest request, CancellationToken cancellationToken)
        => Ok(await _modifiers.UpdateOptionAsync(id, optionId, request, cancellationToken));

    [HttpPost("{id:guid}/options/{optionId:guid}/deactivate")]
    [Authorize(Policy = AuthorizationPolicies.RestoMenuManage)]
    public async Task<ActionResult<ModifierGroupDto>> DeactivateOption(Guid id, Guid optionId, CancellationToken cancellationToken)
        => Ok(await _modifiers.SetOptionActiveAsync(id, optionId, false, cancellationToken));

    [HttpPost("{id:guid}/options/{optionId:guid}/reactivate")]
    [Authorize(Policy = AuthorizationPolicies.RestoMenuManage)]
    public async Task<ActionResult<ModifierGroupDto>> ReactivateOption(Guid id, Guid optionId, CancellationToken cancellationToken)
        => Ok(await _modifiers.SetOptionActiveAsync(id, optionId, true, cancellationToken));
}
