using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Negosio.Api.Authorization;
using Negosio.Application.Common;
using Negosio.Application.Resto;

namespace Negosio.Api.Controllers;

/// <summary>The orderable RestoPOS menu for a branch (Owner/Admin/Manager/Cashier).</summary>
[ApiController]
[Authorize(Policy = AuthorizationPolicies.PosOperate)]
[Route("api/resto/menu")]
public sealed class RestoMenuController : ControllerBase
{
    private readonly IRestoMenuService _menu;

    public RestoMenuController(IRestoMenuService menu)
    {
        _menu = menu;
    }

    [HttpGet]
    [ProducesResponseType(typeof(PagedResult<RestoMenuItemDto>), StatusCodes.Status200OK)]
    public async Task<ActionResult<PagedResult<RestoMenuItemDto>>> List([FromQuery] RestoMenuQuery query, CancellationToken cancellationToken)
        => Ok(await _menu.ListAsync(query, cancellationToken));
}
