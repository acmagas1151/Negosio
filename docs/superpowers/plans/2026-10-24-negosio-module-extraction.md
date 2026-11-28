# Negosio module extraction - phased plan (planning only)

Written 2026-10-24 against `master` @ `d01ae55` (9 commits ahead of `origin/master`, not pushed; working tree clean at the time of writing). **Extraction has not started; no production code has moved and no project was created.** Decisions D1-D6 are recorded (below) and the Step 1 guards were added as tests on 2026-10-24 (uncommitted). No commit/merge/push was made for this task and no migration was applied.

Read with `docs/architecture/negosio-module-boundaries.md` (facts, options, ownership matrix, dependency graphs, cycle analysis). Section numbers below refer to this file unless stated.

## 0. Baseline: what is verified, what is only recorded

| Item | Status | Source |
|---|---|---|
| Branch/commit/upstream | **Checked 2026-10-24:** `master` @ `d01ae55`, upstream `origin/master`, 9 ahead, clean | `git` |
| Full backend suite | **Run 2026-10-24 before the merge:** 271 unit + 590 integration, 0 failed | assistant run, local SQL Server |
| Resto integration subset | recorded earlier: 230/230 (filtered run) | acceptance notes |
| Frontend | **Run 2026-10-24:** `tsc` clean, build clean, Vitest 147/147; setup 231/231 and counter 125/125 scenes re-run after the alignment fixes. Other scene totals (payment 105, module 46, design 36, retail dialogs 34, retail+stage1 90) are **recorded**, not re-run today | |
| Every browser scene | **STUB API only.** Not real-API evidence | tooling README |
| Real-API acceptance | **Not complete.** Batch 1 partly evidenced (3 tables, 1 station, 2 products, 1 modifier group exist; stock for Batch 2 not yet as required); Batch 2, lost-response L1-L9, role checks, manual/automatic release: **not run**. Automatic release worker disabled and untested. | `2026-10-18-resto-m7-acceptance-results.md` |
| Migration `20261018041255_...` | applied to disposable test DBs and the acceptance tenant DB only; **not** to the 40 older tenant DBs | acceptance results |

## 0.5 Decisions recorded (owner, 2026-10-24)

D1 finish real-API acceptance **before** moving production code (pushing `master` is a separate decision, not a prerequisite for branching). D2 namespace `Negosio.Resto`, organised by feature. D3 controllers, authorization policies and worker hosting stay in `Negosio.Api` (Step 7 is no longer on the intended path). D4 keep the shared `ReportsService` arrangement as a documented transitional boundary (Step 6 deferred). D5 defer `Negosio.Retail` (Step 9 deferred). D6 frontend folder move is its own step before Stage 5 and after acceptance; use existing lint tooling if it can enforce the rule, otherwise an import-scan test (the repository uses oxlint with no boundary rule configured, so the default is the import-scan test). Full table and consequences: `docs/architecture/negosio-module-boundaries.md`.

The generic full-sale void of a Resto sale was verified against the approved behaviour (stock reversal, order left `Settled`, session-open and same-day rules, KDS exclusion); no origin restriction is to be added. Evidence is in the boundaries document.

## 0.6 Implementation status (updated 2026-10-24)

The owner set Resto acceptance testing aside and asked to proceed with the architecture redesign, so Steps 2-4 were implemented on branch `refactor/resto-module` (created from `master` @ `d01ae55`; **working tree only, nothing committed**). D1 (finish acceptance first) was the owner's recommendation; the owner then chose to pause acceptance, and acceptance remains incomplete (see the acceptance results). The refactor changes no behavior and no schema; acceptance findings, when testing resumes, will be fixed on top of it.

| Step | Status | Notes |
|---|---|---|
| 1 Guards | done (tests) | see the boundaries document |
| 2 Registration extension | done | 16 service registrations + 2 singletons left `AddApplication`; the host calls `AddRestoModule` |
| 3 Create `Negosio.Resto`, move the 36 files | done | `git mv` (history kept); project references added (Api, both test projects); solution updated |
| 4 Namespace rename | done | `Negosio.Application.Resto` -> `Negosio.Resto` in 73 files (src + tests); flat public namespace |
| Feature organisation (D2) | done as **folders** | `Orders`, `Settlement`, `Release`, `Kds`, `Setup`, `Menu`, `Common` under `src/Negosio.Resto`; the namespace stays flat so controllers and tests need a single `using`. Feature sub-namespaces were not introduced (would add several usings per consumer for no boundary benefit) - say if you want them |
| 5-10 | not started | 7 and 9 are off the intended path (D3, D5) |

Deviations from the Step 2/3 text above, found while implementing:
- `AddRestoModule` takes `IConfiguration` and also owns the `Resto:Reconciliation` options binding/validation (moved out of `Program.cs`) **and the validator scan**: the Resto FluentValidation validators used to be registered by `AddValidatorsFromAssemblyContaining<RegisterRequestValidator>` over the Application assembly, so they would have silently stopped being registered after the move. The module now scans its own assembly (`RestoModuleMarker`). The DI composition guard would have failed on the missing `IValidator<T>` dependencies.
- `Program.cs` still calls `AddHostedService<PayoReleaseWorker>()` (D3). The host's `PayoReleaseWorker`, controllers, and `AuthorizationPolicies` are unchanged.
- `Negosio.Resto.csproj` needed one package (`Microsoft.Extensions.Options.ConfigurationExtensions`) for options binding; everything else flows from Application. No `internal` member of shared code was needed (the build proves it).
- The `ProjectDependencyTests` allow-list was tightened (the `DependencyInjection.cs` exception is gone) and the expected graph now includes `Negosio.Resto -> Application, Domain` and `Api -> Resto`.

Verification run after Steps 2-4 (this working tree, 2026-10-24): solution builds clean; unit suite 277/277; integration subset 100/100 (architecture guards - route, schema, contract-shape, project graph, DI - plus `RestoPayoReleaseTests`, `RestoSettlement*`, `RestoOrderVersionTests`, `RestoKds*`, `RestoAuthorization*`). All baselines were **unchanged** (no regeneration), which is the evidence that routes, authorization, JSON contract shapes and the tenant schema did not move. The full backend suite on the final code is reported separately (section 0.7).

### 0.7 Full backend suite results (run 2026-10-24, local SQL Server; exact output)

| Run | Code | Unit | Integration |
|---|---|---|---|
| Baseline | `master` + guard tests, pre-extraction, run in an isolated copy | 277 passed, 0 failed, 0 skipped | 598 passed, 0 failed, 0 skipped (42 m 50 s) |
| Final | working tree of `refactor/resto-module` after Steps 2-4 | 277 passed, 0 failed, 0 skipped | 598 passed, 0 failed, 0 skipped (42 m 15 s) |

Identical totals before and after. The earlier 590 integration figure (run before the merge) did not yet include the 5 architecture guards and 3 Resto-void tests. These are backend tests on throw-away databases; they are not real-API acceptance and say nothing about the frontend.

## 1. Prerequisites (separate from extraction)

P1. **Acceptance gaps stated or closed.** Either finish Batch 2 / L1-L9 / role checks first (preferred: acceptance fixes then land before any move, so refactor and bug-fix evidence never mix), or record in the acceptance document that extraction proceeds with acceptance open and that any acceptance fix goes in its own commit **before** or **after** (never inside) an extraction step.
P2. **Committed baseline.** Already committed locally. Pushing is the owner's decision (D1). Extraction work happens on a new refactor branch created from `master` **only when authorised**; no stash/reset/force.
P3. **Regression evidence captured** (Step 1 below produces committed baselines: EF model fingerprint, API route inventory, Swagger path/schema snapshot, project-graph test). Record the suite counts above in the PR description; compare after each step.
P4. **No feature work or unrelated bug fixes in the same commits as the refactor** (including Stage 5 table service).

## 2. Recommended end state (backend)

`Negosio.Domain` (unchanged), `Negosio.Application` (shared core, unchanged except Resto registrations leave), `Negosio.Infrastructure` (unchanged), **new `Negosio.Resto`** (-> Application, Domain), `Negosio.Api` (composition root, controllers initially stay). `Negosio.Retail` optional and later; `Negosio.Clinic` not created. See the boundaries document, sections 5 and 7.

## 3. Backend steps

Each step: builds on its own, preserves behavior, is one reviewable commit (or two where noted), and is reverted by reverting that commit (no schema change anywhere, so there is no data rollback).

### Step 1 - Guardrails only (no production code moves) - IMPLEMENTED 2026-10-24 as tests (uncommitted)
Status: done, narrower than first drafted. The Swagger snapshot was dropped (Swagger is only mapped in Development and a full schema snapshot is brittle); API contracts are pinned by reflection over the Resto and shared sale contracts (`ApiContractShapeTests`), routes and authorization by `HostCompositionTests`, the schema by `TenantSchemaStabilityTests`, and the project graph plus the shared-code-does-not-use-Resto rule by `ProjectDependencyTests`. What each protects, how each was mutation-checked and where the baselines live is in the boundaries document ("Architectural guards now in the repository"). The text below is the original specification, kept for the allow-list and rollback notes.

- **Adds (tests only):**
  - `tests/Negosio.UnitTests/Architecture/ProjectDependencyTests.cs`: parses every `src/**/*.csproj`, asserts the project-reference graph equals an allow-list (today: Application->Domain; Infrastructure->Application,Domain; Api->all three), and asserts no cycle. Source scan asserting no file under `src/Negosio.Application` outside `Resto/` mentions `Negosio.Application.Resto` except `DependencyInjection.cs` (explicit allow-list, documented). The allow-lists are the thing later steps edit.
  - `tests/Negosio.IntegrationTests/Platform/TenantModelFingerprintTests.cs` + `Baselines/tenant-model.txt`: build `TenantDbContext` from `UseSqlServer` options **without connecting**, read the design-time model (`IDesignTimeModel`), write a sorted, stable text dump (table, column + store type + nullability + default, PK, alternate keys, indexes with uniqueness/filter, foreign keys with delete behaviour, concurrency tokens, check constraints) and compare to the committed baseline. Also assert `Database.HasPendingModelChanges()` is false. A deliberate schema change must edit the baseline in the same commit, so an accidental one fails CI.
  - `tests/Negosio.IntegrationTests/Infrastructure/ApiSurfaceTests.cs` + baselines: dump `EndpointDataSource` (HTTP method, route template, `[Authorize]` policy/roles, controller action) and the Swagger document's paths and schema property names/types; compare to baselines. Detects route, policy and JSON-contract drift.
  - `tests/Negosio.IntegrationTests/Infrastructure/DependencyInjectionTests.cs`: build the host with `ValidateOnBuild`/`ValidateScopes` and resolve every public Resto service interface from a scope.
- **What moves:** nothing. **Namespace/DI changes:** none.
- **Risks:** baselines too brittle (mitigate: dump only structural facts); Swagger snapshot noise from XML comments (exclude descriptions).
- **Verification:** the new tests pass on `master` unchanged; deliberately renaming one column in a scratch copy fails the fingerprint test (mutation check, then discard).
- **Completion:** guard tests green; baselines committed; counts recorded.
- **This is the smallest safe first step** (section 7).

### Step 2 - Resto registration extension inside the existing project
- **Files:** new `src/Negosio.Application/Resto/RestoServiceCollectionExtensions.cs` (`AddRestoModule(IServiceCollection, IConfiguration)`); edit `src/Negosio.Application/DependencyInjection.cs` (remove the 16 Resto service registrations and 2 singleton registrations and `using Negosio.Application.Resto`); edit `src/Negosio.Api/Program.cs` (move the `Resto:Reconciliation` options binding/validation and singleton registration into the extension; keep `AddHostedService<PayoReleaseWorker>()` in the host; call `AddRestoModule(builder.Configuration)`).
- **Moves/stays:** no file moves; registrations move. Lifetimes unchanged (all `AddScoped`; `FailureBackoff<(Guid,Guid)>` and `PayoReleaseCursorStore` singletons).
- **Namespace changes:** none. **Risk:** a registration lost or lifetime changed; options validation lost (it uses `Validate().Count == 0`).
- **Verification:** Step 1 DI test; `RestoPayoReleaseTests`; full Resto filter; host starts with `Resto:Reconciliation:Enabled=false` (integration factory) and the disabled-worker log still appears when run by the owner.
- **Rollback:** revert the commit. **Completion:** `Application/DependencyInjection.cs` mentions no Resto type; suite counts unchanged.

### Step 3 - Create `Negosio.Resto` and move the Resto application code
- **Creates:** `src/Negosio.Resto/Negosio.Resto.csproj` (net9.0; `ProjectReference` to Application and Domain; add only packages the build actually demands, expected: `Microsoft.Extensions.Options`/`Options.ConfigurationExtensions` for `AddRestoModule` binding; `FluentValidation`, EF Relational and logging abstractions flow transitively from Application).
- **Moves (`git mv`, history preserved):** all 36 files in `src/Negosio.Application/Resto/` -> `src/Negosio.Resto/`: services (`RestoOrderService`, `RestoSettlementService`, `RestoKdsService`, `RestoMenuService`, `RestoModifierService`, `RestoProductSetupService`, `RestoStationService`, `RestoTableService`, `RestoTableBoardService`, `RestoOrderListService`, `RestoStockCheckService`, `RestoReleaseQueryService`), contracts/queries, validators, authorization resolvers, `PayoRoundReleaseCore`, `PayoReleaseWorkerService`, `RestoKdsTransitionCore`, `RestoOrderLocking`, `RestoSettlementPayloadComparer`, `RestoSqlConflicts`, `RestoWastePolicy`, `FailureBackoff`, `PayoReleaseCursorStore`, `RestoReconciliationOptions`, the extension from Step 2.
- **Stays:** `ITenantDbContext` and every entity/enum; `ErrorCodes` (shared constants); `UserPermission` and Staff contracts; `AuthorizationPolicies`; `ReportsService.Resto.cs`; `SaleModifierLoader`; the Resto EF configurations (Infrastructure); the 7 controllers and the worker (Api).
- **Project/solution edits:** add the project to `Negosio.sln`; `Negosio.Api.csproj`, `Negosio.IntegrationTests.csproj` and `Negosio.UnitTests.csproj` gain a `ProjectReference` to it. **Do not** add a reference from Application or Infrastructure.
- **Namespace changes:** none yet (files keep `namespace Negosio.Application.Resto`, which is legal across assemblies and keeps this diff to file moves + csproj edits). Update the Step 1 allow-lists: Resto -> Application, Domain; Application/Infrastructure -> not Resto.
- **Dependency risks:** (a) any shared member Resto uses that is `internal` - none found, the build proves it; (b) the 20 `internal` declarations in Resto stay internal; no test uses them (no `InternalsVisibleTo` exists), and the build proves that too; (c) `RestoReconciliationOptions` consumed by `Api/Hosting/PayoReleaseWorker.cs` - it must stay `public`.
- **Verification:** solution builds; project-graph test (new allowed edge only); `TenantModelFingerprintTests` and `ApiSurfaceTests` unchanged; full unit + integration suites (expect 271 + 590 + the Step 1 additions, same failures: none); `RestoSettlementTests`, `RestoSettlementConflictPathTests`, `RestoSettlementRetryTests`, `RestoOrderVersionTests`, `RestoKdsTests`, `RestoPayoReleaseTests`, `RestoAuthorizationTests`, `RestoServiceTypeEnforcementTests`, `RestoStockCheckTests`.
- **Rollback:** revert the single commit (files return to their folder). **Completion:** `Negosio.Application.csproj` compiles with no knowledge of Resto; the Resto folder no longer exists in Application; all guard tests and suites green.

### Step 4 - Namespace rename (mechanical, separate commit)
- `Negosio.Application.Resto` -> `Negosio.Resto` (name subject to D2). Files: the 36 moved files; `RestoMenuController`, `RestoModifiersController`, `RestoOrdersController`, `RestoProductSetupController`, `RestoStationsController`, `RestoTablesController`, `RestoKdsController`; `PayoReleaseWorker.cs`; `Program.cs`; ~24 test files that `using Negosio.Application.Resto` (listed by grep in the boundaries document's evidence).
- **Risks:** type-name ambiguity between namespace `Negosio.Resto` and `Negosio.Domain.Entities.Resto`/`SaleOrigin.Resto` (resolve with the compiler; do not rename entity namespaces); Swagger schema ids if they ever included namespaces (the ApiSurface baseline detects).
- **Verification:** same as Step 3; the API surface baseline must be byte-identical for routes and JSON property names.
- **Rollback:** revert the commit. **Completion:** no `Negosio.Application.Resto` string left in `src` or `tests`.

### Step 5 (optional) - Resto error codes
Create `RestoErrorCodes` in `Negosio.Resto` for the 44 Resto string constants; keep the string **values** byte-identical (the frontend matches on values). Update usages. Low value; skip unless the shared `ErrorCodes` becomes noisy.

### Step 6 (optional, decision D4) - Resto reports
`ReportsService.Resto.cs` is a partial of the shared `ReportsService`. Moving it needs an `IRestoReportsService` and a controller change while keeping the same routes/JSON. Verification: `RestoReportsTests` plus the API surface baseline. Skip until the owner wants Resto reports module-owned.

### Step 7 (optional, decision D3) - Controllers, policies and worker into the module
- Controllers move with `FrameworkReference Microsoft.AspNetCore.App`; host adds `AddApplicationPart(typeof(...).Assembly)`; policy-name constants must live where both host and module can reference them without a module->Api reference (a small shared constants file in Application); worker needs `Microsoft.Extensions.Hosting.Abstractions` and its registration inside `AddRestoModule`.
- Verification: API surface baseline identical (routes, policies); `RestoAuthorizationTests`; worker behavior tests with the flag on and off.
- Benefit is cohesion only; cost is the discovery/policy wiring above. Not recommended before Stage 5 lands.

### Step 8 (optional) - Resto EF configurations into the module
Move the Resto `IEntityTypeConfiguration` classes (about ten, in `Infrastructure/Persistence/Configurations`) to `Negosio.Resto`; `Infrastructure` then references `Negosio.Resto` (allowed direction) and adds a second `ApplyConfigurationsFromAssembly` call because the current filter is the Infrastructure namespace. Migrations stay in Infrastructure. Verification: fingerprint **byte-identical** and `HasPendingModelChanges()` false (configuration application order must not change the model). Marginal value; skip unless a reason appears.

### Step 9 (later, decision D5) - `Negosio.Retail`
Candidates: `CheckoutService`, `TransactionCancellationService`, `ReturnService`, `Delivery/*` (the 887-line `DeliveryReceiptService`), their contracts and controllers. Prerequisites: make the `internal` members shared with `SaleQueryService` (`LoadReturnsAsync`, `GuardBranchAsync`) explicit public contracts or move them; keep `SaleTotals`, `PaymentResolver`, `IInventoryPosting`, sales query, void, receipts in Application so Resto never depends on Retail; no Retail<->Resto reference. Only worth doing if the Retail-specific set remains substantial after Steps 3-4 and the Resto pattern has been in use for a while.

### Step 10 (only when Clinic development starts)
Create `Negosio.Clinic` with the narrow-contract pattern from section 5.3 of the boundaries document. Do not reserve an empty project now; do not assume Clinic uses registers, sales or inventory.

## 4. Frontend steps (independent of the C# steps)

Moving C# projects does not change the React app. Plan, one commit per step:

- **F0 - Guard:** a Vitest test (same style as `designTokens.test.ts`) that scans imports: nothing under a feature folder may import another feature; shared code may not import a feature except through the module registry. Starts with an allow-list that matches today's reality and shrinks. Capture the scene totals (Retail+Stage1 90, setup 231, counter 125, payment 105, module 46, design 36, Retail dialogs 34) as the baseline.
- **F1 - Module registry:** a small `modules/registry.ts` (module id, label, capability gate, route table, nav items, theme scale) consumed by `App.tsx`, `Sidebar.tsx` and `lib/nav.ts`, replacing the inline Resto routes and the `restoGated` flags. Behavior identical; `lib/appModule.ts` keeps module selection **separate from any future light/dark mode** (`data-module` vs `data-mode`).
- **F2 - Resto feature folder:** `git mv` into `src/features/resto/{api,components,hooks,lib,pages}` (`api/resto*.ts`, `components/resto/*`, `hooks/useResto*.ts` and `useKeysetList` if only Resto uses it, `lib/resto*.ts` and tests, `pages/resto/*`), with an `index.ts` public surface and a path alias. Update imports mechanically. Payment-attempt recovery (`restoSettlement*`, `useRestoSettlement`, `RestoPaymentModal`, recovery page) moves **unchanged**; its tests move with it.
- **F3 - Shared surface:** declare `shared/` (ui controls, tokens, auth, API client/query helpers, branch context, layout shell) by alias and lint rule first; physical moves of Retail/shared files only if F2 shows value. Retail blue, Restaurant teal, the persistent module badge, `ModuleScope` themed portals stay in shared theme code.
- **F4 (later):** `features/retail` for POS terminal, sales, delivery. **Clinic:** nothing until it exists.
- **Verification for every F-step:** `tsc`, Vitest 147, production build, oxlint (only the pre-existing `PosTerminal` warning), all browser scenes against the stub with unchanged totals, plus before/after screenshots for the landing, counter, a dialog and a Retail screen. These are **stub** results and are labelled so; they never stand in for real-API acceptance.
- **Rollback:** revert the commit (file moves + import edits only).

## 5. Verification matrix

| Area | Existing coverage (names are real test files/scenes) | Added by this plan | Real-API evidence today |
|---|---|---|---|
| Forbidden dependencies / cycles | none | `ProjectDependencyTests` (Step 1) | n/a |
| API compatibility | none | `ApiSurfaceTests` route + policy + Swagger baselines (Step 1) | n/a |
| Tenant / branch isolation | `RestoAuthorizationTests`, `Branches/*`, `Platform/*` integration tests | none new; re-run | not run on the acceptance tenant |
| Retail checkout, void, return | `Pos/*`, `Sales/*` integration tests; Retail dialog scenes (stub) | none new; re-run | not run in acceptance |
| PAYO and Bill-Out settlement | `RestoSettlementTests`, `RestoSettlementConflictPathTests`, `RestoOrderLifecycleTests` | none new; re-run | **not run** (acceptance pending) |
| Payment replay, mismatch, uncertain response | `RestoSettlementRetryTests` (backend); payment scenes (stub); fault-proxy self-test | none new; re-run | **L1-L9 not run** |
| Stock deduction, unpaid-close waste | `RestoStockCheckTests`, lifecycle and report tests | none new; re-run | not run |
| Manual / automatic release, KDS | `RestoPayoReleaseTests`, `RestoKdsTests` | worker flag on/off check (Step 2/7) | manual release not run; **automatic release disabled and untested** |
| EF model stability, migration discovery | `SchemaUniquenessMigrationGuardTests` | model fingerprint + `HasPendingModelChanges` (Step 1); `dotnet ef migrations list --no-connect` after each backend step | n/a |
| Frontend build, themes, scenes | Vitest 147; scene suites (stub) | import-boundary test (F0) | n/a |

## 6. Acceptance criteria for the whole programme (Resto first)

1. `Negosio.Application` and `Negosio.Infrastructure` build without referencing `Negosio.Resto`; the project-graph test enforces it.
2. No migration was added; fingerprint baseline and `HasPendingModelChanges` unchanged.
3. API surface baseline unchanged (routes, policies, JSON property names/types).
4. Full unit + integration suites pass with the same counts plus the added guard tests.
5. Settlement atomicity, lock order, idempotency/replay, `RowVersion` advancement, conditional KDS transitions, authorization and branch scope are exercised by the **unchanged** existing tests.
6. Frontend: stub scenes unchanged in total; Retail blue/Resto teal/badge/payment-recovery verified by the same scenes.
7. Real-API acceptance results, once run, are recorded separately and are not inferred from any of the above.

## 7. Conclusions

**Recommended structure and why.** Option B in stages: add `Negosio.Resto` (-> Application, Domain) beside the shared layers; keep entities, `ITenantDbContext`, EF configurations and migrations where they are; keep controllers in the host; do not create `Negosio.Retail` yet and never `Negosio.Clinic` until needed. Why: it is the smallest change that makes an **already-true** boundary (Resto depends on shared code; shared code never calls Resto) a compiler-enforced one, with no cycle and no schema change, while the expensive options (entity moves, per-module Domain/Application/Infrastructure) solve problems we do not have yet.

**Is extraction worth doing now?** Partially. The guardrails (Step 1) are worth doing immediately regardless: they are cheap and protect every future change. The Resto extraction (Steps 2-4) is worth doing **after acceptance closes and before Stage 5**, because Stage 5 (table service/Bill-Out) will add many more Resto files, and moving 36 files now is cheaper than moving 60 later. A full programme (Retail project, entity moves, controllers/worker/EF configs into modules) is **not** worth doing now.

**Smallest safe first implementation step.** Step 1: add the four guard tests and their committed baselines on a refactor branch from `master`, moving no production code. It cannot change behavior, produces the evidence every later step compares against, and would have caught every drift risk listed above.

**Decisions that need your input**
- **D1 Timing and branch:** finish acceptance before any move (recommended), and do you want `master` pushed before a refactor branch is created? (No push or branch creation happens without your instruction.)
- **D2 Namespace target:** `Negosio.Resto` (recommended: matches the project name) versus keeping `Negosio.Application.Resto` inside the new assembly.
- **D3 Controllers, policies and the worker:** keep in the host (recommended) or move into the module (Step 7).
- **D4 Resto reports:** keep in the shared `ReportsService` (recommended for now) or split into a module service (Step 6).
- **D5 Retail:** create `Negosio.Retail` at all, or keep Retail-specific code in the shared core for the foreseeable future (recommended until Resto proves the pattern).
- **D6 Frontend:** do the feature-folder move (F1-F3) before Stage 5 UI work (recommended) or alongside it; and which enforcement tool you prefer (Vitest import scan, as proposed, or a lint rule).
