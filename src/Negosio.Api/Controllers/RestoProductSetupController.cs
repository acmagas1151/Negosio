using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Negosio.Api.Authorization;
using Negosio.Application.Common;
using Negosio.Application.Resto;

namespace Negosio.Api.Controllers;

/// <summary>
/// Per-product RestoPOS setup: modifier-group attachments (tenant-wide, Owner/Admin write) and branch-owned
/// product-to-station assignment (Owner/Admin any branch, Manager own branch).
/// </summary>
[ApiController]
[Route("api/resto")]
public sealed class RestoProductSetupController : ControllerBase
{
    private readonly IRestoProductSetupService _setup;

    public RestoProductSetupController(IRestoProductSetupService setup)
    {
        _setup = setup;
    }

    [HttpGet("products/{productId:guid}/modifier-groups")]
    [Authorize(Policy = AuthorizationPolicies.RestoSetupManage)]
    [ProducesResponseType(typeof(IReadOnlyList<ProductModifierGroupDto>), StatusCodes.Status200OK)]
    public async Task<ActionResult<IReadOnlyList<ProductModifierGroupDto>>> GetModifierGroups(Guid productId, CancellationToken cancellationToken)
        => Ok(await _setup.GetModifierGroupsAsync(productId, cancellationToken));

    [HttpPut("products/{productId:guid}/modifier-groups")]
    [Authorize(Policy = AuthorizationPolicies.RestoMenuManage)]
    [ProducesResponseType(typeof(IReadOnlyList<ProductModifierGroupDto>), StatusCodes.Status200OK)]
    public async Task<ActionResult<IReadOnlyList<ProductModifierGroupDto>>> SetModifierGroups(
        Guid productId, [FromBody] SetProductModifierGroupsRequest request, CancellationToken cancellationToken)
        => Ok(await _setup.SetModifierGroupsAsync(productId, request, cancellationToken));

    [HttpGet("branches/{branchId:guid}/station-assignments")]
    [Authorize(Policy = AuthorizationPolicies.RestoSetupManage)]
    [ProducesResponseType(typeof(PagedResult<RestoProductStationRowDto>), StatusCodes.Status200OK)]
    public async Task<ActionResult<PagedResult<RestoProductStationRowDto>>> ListAssignments(
        Guid branchId, [FromQuery] RestoStationAssignmentQuery query, CancellationToken cancellationToken)
        => Ok(await _setup.ListAssignmentsAsync(branchId, query, cancellationToken));

    [HttpGet("branches/{branchId:guid}/station-assignments/summary")]
    [Authorize(Policy = AuthorizationPolicies.RestoSetupManage)]
    [ProducesResponseType(typeof(RestoStationAssignmentSummaryDto), StatusCodes.Status200OK)]
    public async Task<ActionResult<RestoStationAssignmentSummaryDto>> AssignmentSummary(Guid branchId, CancellationToken cancellationToken)
        => Ok(await _setup.GetAssignmentSummaryAsync(branchId, cancellationToken));

    [HttpPut("branches/{branchId:guid}/products/{productId:guid}/station")]
    [Authorize(Policy = AuthorizationPolicies.RestoSetupManage)]
    [ProducesResponseType(typeof(RestoProductStationRowDto), StatusCodes.Status200OK)]
    public async Task<ActionResult<RestoProductStationRowDto>> SetStation(
        Guid branchId, Guid productId, [FromBody] SetProductStationRequest request, CancellationToken cancellationToken)
        => Ok(await _setup.SetProductStationAsync(branchId, productId, request, cancellationToken));

    [HttpPost("branches/{branchId:guid}/station-assignments/bulk")]
    [Authorize(Policy = AuthorizationPolicies.RestoSetupManage)]
    [ProducesResponseType(typeof(BulkAssignStationResultDto), StatusCodes.Status200OK)]
    public async Task<ActionResult<BulkAssignStationResultDto>> BulkAssign(
        Guid branchId, [FromBody] BulkAssignStationRequest request, CancellationToken cancellationToken)
        => Ok(await _setup.BulkAssignAsync(branchId, request, cancellationToken));
}
