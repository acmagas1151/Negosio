using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Negosio.Api.Authorization;
using Negosio.Application.Resto;

namespace Negosio.Api.Controllers;

/// <summary>RestoPOS table setup and the table board. Writes are branch-owned (Owner/Admin any branch, Manager their own).</summary>
[ApiController]
[Route("api/resto/tables")]
public sealed class RestoTablesController : ControllerBase
{
    private readonly IRestoTableService _tables;
    private readonly IRestoTableBoardService _board;

    public RestoTablesController(IRestoTableService tables, IRestoTableBoardService board)
    {
        _tables = tables;
        _board = board;
    }

    [HttpGet]
    [Authorize(Policy = AuthorizationPolicies.PosOperate)]
    [ProducesResponseType(typeof(IReadOnlyList<RestoTableDto>), StatusCodes.Status200OK)]
    public async Task<ActionResult<IReadOnlyList<RestoTableDto>>> List([FromQuery] RestoTableListQuery query, CancellationToken cancellationToken)
        => Ok(await _tables.ListAsync(query, cancellationToken));

    /// <summary>The table board for one branch: free, in use (with its open order summary) or disabled.</summary>
    [HttpGet("board")]
    [Authorize(Policy = AuthorizationPolicies.PosOperate)]
    [ProducesResponseType(typeof(RestoTableBoardDto), StatusCodes.Status200OK)]
    public async Task<ActionResult<RestoTableBoardDto>> Board([FromQuery] Guid? branchId, CancellationToken cancellationToken)
        => Ok(await _board.GetAsync(branchId, cancellationToken));

    [HttpPost]
    [Authorize(Policy = AuthorizationPolicies.RestoSetupManage)]
    [ProducesResponseType(typeof(RestoTableDto), StatusCodes.Status201Created)]
    public async Task<ActionResult<RestoTableDto>> Create([FromBody] CreateRestoTableRequest request, CancellationToken cancellationToken)
    {
        var created = await _tables.CreateAsync(request, cancellationToken);
        return Created($"/api/resto/tables/{created.Id}", created);
    }

    [HttpPut("{id:guid}")]
    [Authorize(Policy = AuthorizationPolicies.RestoSetupManage)]
    public async Task<ActionResult<RestoTableDto>> Rename(Guid id, [FromBody] RenameRestoTableRequest request, CancellationToken cancellationToken)
        => Ok(await _tables.RenameAsync(id, request, cancellationToken));

    [HttpPost("{id:guid}/deactivate")]
    [Authorize(Policy = AuthorizationPolicies.RestoSetupManage)]
    public async Task<ActionResult<RestoTableDto>> Deactivate(Guid id, CancellationToken cancellationToken)
        => Ok(await _tables.DeactivateAsync(id, cancellationToken));

    [HttpPost("{id:guid}/reactivate")]
    [Authorize(Policy = AuthorizationPolicies.RestoSetupManage)]
    public async Task<ActionResult<RestoTableDto>> Reactivate(Guid id, CancellationToken cancellationToken)
        => Ok(await _tables.ReactivateAsync(id, cancellationToken));

    [HttpGet("{id:guid}/impact")]
    [Authorize(Policy = AuthorizationPolicies.RestoSetupManage)]
    public async Task<ActionResult<RestoTableImpactDto>> Impact(Guid id, CancellationToken cancellationToken)
        => Ok(await _tables.ImpactAsync(id, cancellationToken));
}
