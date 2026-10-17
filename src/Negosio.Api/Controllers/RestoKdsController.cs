using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Negosio.Api.Authorization;
using Negosio.Application.Resto;

namespace Negosio.Api.Controllers;

/// <summary>
/// Kitchen display (design spec O9): the polling feed and the three ack/ready/served transitions. A separate
/// route and policy from <see cref="RestoOrdersController"/> — O9 never addresses an order by id, carries no
/// RowVersion, and is gated by <see cref="AuthorizationPolicies.KdsOperate"/> (which includes KitchenStaff), not
/// <see cref="AuthorizationPolicies.PosOperate"/>.
/// </summary>
[ApiController]
[Authorize(Policy = AuthorizationPolicies.KdsOperate)]
[Route("api/resto/kds")]
public sealed class RestoKdsController : ControllerBase
{
    private readonly IRestoKdsService _kds;

    public RestoKdsController(IRestoKdsService kds) => _kds = kds;

    /// <summary>Active tickets (released, non-voided, not yet Served), oldest first. <c>limit</c> defaults to 50,
    /// capped at 200.</summary>
    [HttpGet("tickets")]
    [ProducesResponseType(typeof(RestoKeysetPageDto<RestoKdsTicketDto>), StatusCodes.Status200OK)]
    public async Task<ActionResult<RestoKeysetPageDto<RestoKdsTicketDto>>> Tickets(
        [FromQuery] Guid? branchId, [FromQuery] Guid? stationId, [FromQuery] Guid? afterItemId, [FromQuery] int? limit,
        CancellationToken cancellationToken)
        => Ok(await _kds.ListActiveTicketsAsync(branchId, stationId, afterItemId, limit, cancellationToken));

    [HttpPost("items/{itemId:guid}/acknowledge")]
    [ProducesResponseType(typeof(RestoKdsTicketDto), StatusCodes.Status200OK)]
    public async Task<ActionResult<RestoKdsTicketDto>> Acknowledge(Guid itemId, CancellationToken cancellationToken)
        => Ok(await _kds.AcknowledgeAsync(itemId, cancellationToken));

    [HttpPost("items/{itemId:guid}/ready")]
    [ProducesResponseType(typeof(RestoKdsTicketDto), StatusCodes.Status200OK)]
    public async Task<ActionResult<RestoKdsTicketDto>> Ready(Guid itemId, CancellationToken cancellationToken)
        => Ok(await _kds.MarkReadyAsync(itemId, cancellationToken));

    [HttpPost("items/{itemId:guid}/served")]
    [ProducesResponseType(typeof(RestoKdsTicketDto), StatusCodes.Status200OK)]
    public async Task<ActionResult<RestoKdsTicketDto>> Served(Guid itemId, CancellationToken cancellationToken)
        => Ok(await _kds.MarkServedAsync(itemId, cancellationToken));
}
