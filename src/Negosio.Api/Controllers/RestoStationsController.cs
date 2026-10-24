using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Negosio.Api.Authorization;
using Negosio.Application.Resto;

namespace Negosio.Api.Controllers;

/// <summary>RestoPOS kitchen station setup. Writes are branch-owned (Owner/Admin any branch, Manager their own).</summary>
[ApiController]
[Route("api/resto/stations")]
public sealed class RestoStationsController : ControllerBase
{
    private readonly IRestoStationService _stations;

    public RestoStationsController(IRestoStationService tables)
    {
        _stations = tables;
    }

    [HttpGet]
    [Authorize(Policy = AuthorizationPolicies.KdsOperate)]
    [ProducesResponseType(typeof(IReadOnlyList<RestoStationDto>), StatusCodes.Status200OK)]
    public async Task<ActionResult<IReadOnlyList<RestoStationDto>>> List([FromQuery] RestoStationListQuery query, CancellationToken cancellationToken)
        => Ok(await _stations.ListAsync(query, cancellationToken));

    [HttpPost]
    [Authorize(Policy = AuthorizationPolicies.RestoSetupManage)]
    [ProducesResponseType(typeof(RestoStationDto), StatusCodes.Status201Created)]
    public async Task<ActionResult<RestoStationDto>> Create([FromBody] CreateRestoStationRequest request, CancellationToken cancellationToken)
    {
        var created = await _stations.CreateAsync(request, cancellationToken);
        return Created($"/api/resto/stations/{created.Id}", created);
    }

    [HttpPut("{id:guid}")]
    [Authorize(Policy = AuthorizationPolicies.RestoSetupManage)]
    public async Task<ActionResult<RestoStationDto>> Rename(Guid id, [FromBody] RenameRestoStationRequest request, CancellationToken cancellationToken)
        => Ok(await _stations.RenameAsync(id, request, cancellationToken));

    [HttpPost("{id:guid}/deactivate")]
    [Authorize(Policy = AuthorizationPolicies.RestoSetupManage)]
    public async Task<ActionResult<RestoStationDto>> Deactivate(Guid id, CancellationToken cancellationToken)
        => Ok(await _stations.DeactivateAsync(id, cancellationToken));

    [HttpPost("{id:guid}/reactivate")]
    [Authorize(Policy = AuthorizationPolicies.RestoSetupManage)]
    public async Task<ActionResult<RestoStationDto>> Reactivate(Guid id, CancellationToken cancellationToken)
        => Ok(await _stations.ReactivateAsync(id, cancellationToken));

    [HttpGet("{id:guid}/impact")]
    [Authorize(Policy = AuthorizationPolicies.RestoSetupManage)]
    public async Task<ActionResult<RestoStationImpactDto>> Impact(Guid id, CancellationToken cancellationToken)
        => Ok(await _stations.ImpactAsync(id, cancellationToken));
}
