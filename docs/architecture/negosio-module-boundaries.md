# Negosio module boundaries (proposal)

Status: **decisions D1-D6 recorded (2026-10-24); the architectural guards exist as tests; extraction steps 2-4 (Negosio.Resto project, registration extension, namespace rename) are implemented in the working tree of branch `refactor/resto-module`, uncommitted. Sections that describe the "current" structure below describe the structure BEFORE that work.** Written 2026-10-24 from the repository at `master` @ `d01ae55` (9 commits ahead of `origin/master`, working tree clean). Every claim in "Verified facts" was checked against source on that date; historical documents (`handover.md`, the status file) were used only as leads.

Companion: `docs/superpowers/plans/2026-10-24-negosio-module-extraction.md` (phased plan, verification, rollback).

## 1. Goal and non-goals

Keep Negosio a **modular monolith**: one API host, one deployment, the existing Platform DB plus one database per tenant, one React application. Add compile-time ownership and dependency boundaries where they pay for themselves.

Non-goals: microservices, a second API, message brokers, distributed transactions, per-module databases, events replacing synchronous operations whose atomicity matters, a `Shared`/`Common` dumping project, service location, or reflection-based dispatch.

## 2. Verified facts about the current structure

| Fact | Evidence |
|---|---|
| Four source projects: `Negosio.Domain` (no references), `Negosio.Application` (-> Domain), `Negosio.Infrastructure` (-> Application, Domain), `Negosio.Api` (-> all three). Two test projects. | `.csproj` files |
| No `Retail` or `Resto` project/namespace boundary exists. Resto is a folder in each layer: `Application/Resto` (36 files), `Domain/Entities/Resto` (10), 10 EF configurations, 7 controllers, one hosted worker, 6 tests folders. | tree inspection |
| `ITenantDbContext` (Application) exposes **every** `DbSet`, including 11 restaurant ones (`RestoStations`, `RestoProductStations`, `RestoTables`, `ModifierGroups`, `ModifierOptions`, `ProductModifierGroups`, `RestoOrders`, `RestoOrderRounds`, `RestoOrderItems`, `RestoOrderItemModifiers`, `SaleItemModifiers`). `TenantDbContext` implements it; DI forwards `ITenantDbContext` to the **same scoped** `TenantDbContext`. | `ITenantDbContext.cs`, `Infrastructure/DependencyInjection.cs` |
| **Shared Application code never calls a Resto service or uses a type from `Negosio.Application.Resto`.** The only non-Resto references to that namespace are `Application/DependencyInjection.cs` (registration), `Api` controllers/worker/`Program.cs`. | grep of `Application.Resto` |
| Shared code does read Resto **data**: `ReportsService.Resto.cs` (partial class of the shared `ReportsService`) reads `RestoOrders` and `Sale.Origin`; `SaleModifierLoader` reads `SaleItemModifiers` for receipts and sale detail; `ReturnService` rejects `SaleOrigin.Resto`; `BranchManagementService.UpdateRestoServiceTypesAsync` and `Branch.ConfigureRestoServiceTypes` own the branch flags; `Staff*` service/contracts carry three Resto permission flags (`UserPermission.RestoItemVoid/OrderCancel/UnpaidClose`). All of this goes through **Domain types**, not Resto Application types. | grep results |
| Resto **does** depend heavily on shared services: `ITenantDbContext` (45 uses), `ICurrentUser`, `IBranchAccessResolver`, `IUserPermissionGrantService`, `IApproverVerificationService`, `IInventoryPosting`, `IDocumentNumberService`, and the static calculators `SaleLineCalculator`, `SaleTotals`, `PaymentResolver` (all `public`, in `Application/Pos`). | grep results |
| No `internal` member of shared Application code is used by Resto (the few shared `internal` members - `SaleQueryService.LoadReturnsAsync/GuardBranchAsync`, `SaleModifierLoader`, `ProductService.BuildDetailAsync` - are used only inside their own areas; Resto has its own private `GuardBranchAsync`). Resto's own `internal` types (e.g. `PayoRoundReleaseCore`) are used only within Resto. No `InternalsVisibleTo` exists. | grep results |
| Both modules already share the sale pipeline: a Resto settlement writes an ordinary `Sale` (`Origin = Resto`) with `Payments`, posts inventory through `IInventoryPosting`, numbers it via `IDocumentNumberService`, inside the same transaction as the order-state change. `SaleTotals` and `PaymentResolver` say in their own comments that they are shared by Retail checkout and Resto settlement. | `PaymentResolver.cs`, `SaleTotals.cs`, `RestoSettlementService.cs` |
| `Common/ErrorCodes.cs` holds 44 Resto codes alongside the shared ones; `Api/Authorization/AuthorizationPolicies.cs` registers Resto policies beside the shared ones; `Application/DependencyInjection.cs` registers all services (16 Resto service registrations plus 2 Resto singletons). | grep results |
| Tenant model: one `TenantDbContext`; configurations applied by `ApplyConfigurationsFromAssembly(Executing assembly, namespace == "Negosio.Infrastructure.Persistence.Configurations")`; 47 migration files in `Infrastructure/Persistence/Migrations/Tenant`; migrations assembly = the Infrastructure assembly. | `TenantDbContext.cs`, `DependencyInjection.cs` |
| Tests: UnitTests -> Application, Domain; IntegrationTests -> Api, Application, Infrastructure, Domain (SQL Server via Testcontainers/LocalDB). No architecture/dependency test exists. | `.csproj`, test search |
| Frontend: single Vite app, organised **by type** (`api`, `components`, `hooks`, `lib`, `pages`, `theme`, `auth`), no `features/` folder. Resto code is spread across `api/resto*.ts` (3), `components/resto/{counter,setup}`, `hooks/useResto*.ts` (6), `lib/resto*.ts` (~15), `pages/resto/*` (9), plus `theme/Module*`; `lib/appModule.ts` already models the active module; `lib/nav.ts` carries `restoGated` items. | tree inspection |

### Discrepancies between documents and source (found while verifying)

1. The status file and `handover.md` described branch `resto_pos_m7_stage2` with ~146 uncommitted paths. Source reality now: committed in `343635f`/`013df45`/`ebb94d7`/`d01ae55`, fast-forwarded into **local** `master`, **not pushed**.
2. `handover.md` still contains older "uncommitted" paragraphs below the "COMMITTED AND MERGED" note; read them as history.
3. Two handover files exist: root `handover.md` (current) and `docs/handover.md` (old, "For delivery" session). Only the root file is maintained.
4. The "Retail POS" comment group in `ITenantDbContext` (registers, sales, payments, returns...) is shared infrastructure for both modules; the `Pos` namespace is likewise not Retail-only.
5. There is no `CLAUDE.md`/`AGENTS.md`; the only project instructions are the handover and the memory notes.
6. Resto integration result "230/230" in the notes is a filtered run. The **full** suite run on 2026-10-24 before the merge: 271 unit + 590 integration passed, 0 failed (run locally by the assistant that day).
7. `VoidSaleService` has no `SaleOrigin` check (unlike `ReturnService`). **Resolved 2026-10-24: this is the approved behaviour, not a defect** (spec section 2.2 and the inventory table: "Void of a settled Sale (paid void) - restore via the existing `VoidSaleService`"). No origin restriction is to be added. The flow was verified against the approved behaviour; see "Verified: full-sale void of a Resto sale" below.

### Verified: full-sale void of a Resto sale (2026-10-24)

| Approved behaviour | Evidence |
|---|---|
| A Resto sale is voided as a whole through the generic flow; Resto stays void-only, returns are rejected | `SaleOriginAndModifierTests.Void_response_carries_the_same_origin`, `Returns_on_a_resto_sale_are_still_rejected_so_resto_stays_void_only` (existing) |
| Stock is restored for every tracked line | new `RestoSaleVoidTests.Voiding_a_settled_resto_sale_restores_stock_and_leaves_the_order_settled` (stock 10 -> 8 at settlement -> 10 after void; one `SaleVoid` movement of 2) |
| The `RestoOrder` is left alone (R9: stays `Settled`, keeps its `SaleId`) | same test; `VoidSaleService` never touches `RestoOrder` |
| Register-session rule applies (void rejected once the session is closed) | new `Voiding_a_resto_sale_after_its_register_session_closed_is_rejected_and_stock_stays_deducted` (`VOID_SESSION_CLOSED`, stock unchanged) |
| Same-UTC-day cutoff applies | new `Voiding_a_resto_sale_from_a_prior_day_is_rejected` (`VOID_CUTOFF_EXPIRED`, stock unchanged) |
| Kitchen display excludes the voided sale's tickets and refuses further transitions | existing `RestoKdsTests.A_voided_sale_removes_its_tickets_from_the_feed_and_blocks_further_transitions` |
| An automatic/manual release never fires for a voided sale | existing `RestoPayoReleaseTests.A_settled_order_whose_sale_was_voided_is_never_released` |
| Role/approval rules (Owner/Admin/Manager direct; Cashier needs a grant or approval) | generic `VoidSaleTests` and the authorization resolver (unchanged, shared) |

Run result: the three new tests pass (3/3, local SQL Server, 2026-10-24). Nothing in production code changed. Terminology note: the approved "waste" rules concern **item** voids and unpaid closure; a paid sale void restores stock for the lines that were sold and does **not** reverse waste recorded earlier for separately voided items.

### Decisions recorded (owner, 2026-10-24)

| ID | Decision | Consequence in this plan |
|---|---|---|
| D1 | Finish real-API acceptance **before** moving production code. Pushing `master` is a separate decision, not a technical prerequisite for branching. | Extraction steps 2-4 stay blocked behind acceptance; only tests and documents are added now. |
| D2 | Namespace `Negosio.Resto`, organised by feature. | Step 4 target is `Negosio.Resto`; feature sub-namespaces (for example `Negosio.Resto.Orders`, `.Settlement`, `.Kds`, `.Setup`, `.Menu`) are a Step 4 detail to settle then, without changing public type names. |
| D3 | Controllers, authorization policies and worker hosting stay in `Negosio.Api`. Restaurant business logic is in the module. | Plan step 7 is dropped from the intended path (kept only as a documented option). |
| D4 | Keep the shared `ReportsService` arrangement; document it as a **transitional boundary**. | `ReportsService.Resto.cs` stays in Application and reads Resto entities from Domain; listed under "Transitional boundaries" below. |
| D5 | Defer `Negosio.Retail`; create it only when there is a concrete extraction benefit. | Not created; the ownership matrix keeps Retail-specific code in the shared core. |
| D6 | Frontend folder move is a separate step **before Stage 5, after acceptance**. Prefer existing lint tooling; use an import-scan test if a lint dependency would be necessary. | The repository's lint tool is oxlint; no import-boundary rule is configured. Default is a Vitest import-scan test in the style of `designTokens.test.ts`; confirm whether oxlint has a usable restriction rule before adding anything. |

### Transitional boundaries (known, accepted, listed so they are not forgotten)
1. `ReportsService.Resto.cs` (shared `ReportsService` reads `RestoOrders`, `Sale.Origin`).
2. `SaleModifierLoader` and the sale/receipt DTOs read the shared `SaleItemModifier` snapshot.
3. `UserPermission`, the Staff DTO flags and `AuthorizationPolicies` carry Resto permission names.
4. `ITenantDbContext` exposes the Resto `DbSet`s; Resto entities, enums and EF configurations stay in Domain/Infrastructure.
5. `Application/DependencyInjection.cs` still registers the Resto services until extraction step 2.

### Architectural guards now in the repository (tests only)

None of these moves or changes production code. Baselines are plain text, regenerated only with `NEGOSIO_UPDATE_BASELINES=1`, and must be reviewed in the diff of the change that edits them.

| Guard (file) | What it protects | Baseline |
|---|---|---|
| `tests/Negosio.UnitTests/Architecture/ProjectDependencyTests.cs` | The reviewed project graph (Domain none; Application -> Domain; Infrastructure -> Application, Domain; Api -> all three), no cycles, shared projects never reference a module project, modules reference only Application/Domain and never each other, Domain has no packages, no source project references a test project; and no shared source file names a Resto application namespace (only `Application/DependencyInjection.cs` is allowed, to be removed in step 2). Mutation-checked: planting a forbidden `using` in Domain fails it. | the expected graph inside the test |
| `tests/Negosio.UnitTests/Architecture/ApiContractShapeTests.cs` | JSON property names/types of every Resto contract record plus the shared sale/receipt/checkout/void contracts, and enum members (the API writes enums as strings). Keyed by simple type name, so moving a type to another assembly or namespace does not change it. Nullable-reference annotations are not visible to reflection, so `string` vs `string?` is not covered. | `tests/Negosio.UnitTests/Architecture/Baselines/api-contract-shapes.txt` (about 600 lines, one block per type) |
| `tests/Negosio.IntegrationTests/Architecture/TenantSchemaStabilityTests.cs` | Tenant schema stability for code-only refactors: the relational model built from entities and configurations (tables, columns, store types, nullability, concurrency tokens, keys, indexes with uniqueness/filters, foreign keys with delete behaviour) against a baseline, **and** EF's `HasPendingModelChanges()` against the migration snapshot. No database connection. Mutation-checked. | `.../Architecture/Baselines/tenant-schema.txt` (35 tables) |
| `tests/Negosio.IntegrationTests/Architecture/HostCompositionTests.cs` | (a) Route inventory: method, route, authorization requirement, controller.action for every controller endpoint (144 lines); mutation-checked. (b) Every registered Negosio service has satisfiable constructor dependencies and every `IResto*` contract is registered. (c) The test host runs with the release worker disabled. Runs only in the integration test configuration (Testing environment, startup migrations off, worker disabled, a throw-away platform DB); calls no endpoint and provisions no tenant. | `.../Architecture/Baselines/api-routes.txt` |

What the guards deliberately do **not** do: snapshot every DTO field of every API, snapshot Swagger, dump column defaults, or check runtime behaviour. Behaviour stays covered by the existing integration suites.

## 3. Options compared

| | A. Stronger feature folders in the existing layers | B. Module projects beside shared layers | C. Full Domain/Application/Infrastructure per module |
|---|---|---|---|
| Shape | Same four projects; namespaces and folders tightened; analyzers/tests enforce rules | `Negosio.Resto` holds the module's application services, contracts, validators, worker core and DI; Domain/Application(shared)/Infrastructure stay | `Negosio.Resto.Domain`, `.Application`, `.Infrastructure` (and the same for Retail) |
| Enforcement | Convention + test only; the compiler cannot stop Retail code using Resto types | **The compiler stops shared code and Retail code from using Resto services** (Application cannot reference Resto) | Strongest, including entities |
| Cycle risk | none | none **if entities stay in Domain** (section 5) | real: entities + `ITenantDbContext` + shared services cross-reference; needs narrow DB contracts |
| EF / migrations | untouched | untouched | needs multi-assembly configuration, model-snapshot governance, migration ownership decision |
| Cost | lowest | low-medium: one project, DI move, namespace rename, test references | high: 3-6 projects per module, shared-kernel extraction, many `InternalsVisibleTo`/public-surface decisions |
| Benefit | modest | **real boundary at the point where the dependency analysis shows one already exists** | highest isolation, most cost; justified only when a module has its own entities (Clinic) |

**Recommendation: B, staged, with A's guard tests first.** It is the smallest structure that turns an existing de-facto boundary (Resto -> shared, never the reverse) into a compiler-enforced one. C is not justified now and should be revisited only for Clinic, whose entities will be genuinely module-owned (see section 5.3).

Costs of B, stated plainly: one more project and DI extension to maintain; a namespace rename touching ~8 controllers, the worker, `Program.cs` and ~24 test files; shared types the module needs must be `public` (they already are); Resto keeps depending on shared entities and shared DbSets, so the module is a **dependency boundary, not a data-ownership boundary**; and the benefit is partly preventive (it pays off when Clinic arrives or when someone is tempted to call Resto from Retail code).

## 4. Four kinds of boundary (kept distinct on purpose)

| Boundary | Today | After the recommended structure |
|---|---|---|
| **Compile-time project dependency** | Application, Infrastructure, Api, Domain only; Resto invisible to the compiler | `Negosio.Resto -> Application, Domain`; Application and Infrastructure do not reference it; Api composes it |
| **Runtime service call** | Resto services call shared services (DbContext, branch access, inventory posting, numbering, permission grants). Shared code calls no Resto service. | Same. Allowed direction: module -> shared. Forbidden: shared -> module, Retail <-> Resto |
| **Entity ownership** | All entities in `Negosio.Domain`; Resto entities in `Domain/Entities/Resto` | Unchanged in phase 1-4. `Sale`, `Payment`, `SaleItem`, `SaleItemModifier`, inventory, registers: shared. `Resto*`, `Modifier*`, `ProductModifierGroup`, `RestoProductStation`: Resto-owned (by folder/namespace/doc, not by assembly) |
| **Database / transaction** | One tenant database, one scoped `TenantDbContext`, explicit transactions inside services | Unchanged. A module service gets the same scoped context through `ITenantDbContext`, so settlement, stock posting, numbering and order-state change stay in **one** transaction with the same lock order |

## 5. The potential cycle, analysed

### 5.1 The cycle as stated
- `Negosio.Application` owns `ITenantDbContext`.
- `ITenantDbContext` exposes restaurant entity types.
- `Negosio.Resto` needs Application services (and `ITenantDbContext`).

If restaurant **entities lived in `Negosio.Resto`**, `ITenantDbContext` (Application) would need `Negosio.Resto`, while `Negosio.Resto` needs Application -> **cycle**. That is exactly why entities must not move yet.

### 5.2 How the recommended extraction avoids it
```mermaid
flowchart LR
  %% arrow A --> B means: A has a compile-time ProjectReference to B
  Api --> Resto[Negosio.Resto]
  Api --> Infrastructure
  Api --> Application
  Api --> Domain
  Infrastructure --> Application
  Infrastructure --> Domain
  Resto --> Application
  Resto --> Domain
  Application --> Domain
```
- The restaurant **entities, enums and the `ITenantDbContext` DbSets stay in `Negosio.Domain` / `Negosio.Application`**, so `Application` never needs `Negosio.Resto`.
- `Negosio.Resto` references `Application` (for `ITenantDbContext`, `ICurrentUser`, `IBranchAccessResolver`, `IInventoryPosting`, `IDocumentNumberService`, `SaleTotals`, ...) and `Domain`.
- `Application/DependencyInjection.cs` stops registering Resto services; `Negosio.Resto` exposes `AddRestoModule(IServiceCollection, IConfiguration)`; `Program.cs` calls it. This is the only place the two meet, in the **host**, with explicit calls (no scanning, no reflection, no service locator).
- Verified precondition: no shared Application code references `Negosio.Application.Resto` types, so nothing needs to point "up" at the module.

### 5.3 If a module ever needs to own entities (Clinic, possibly Resto later)
Do **not** move entities into a module while `ITenantDbContext` lists them. Instead, use a **narrow, module-owned contract**:
- The module defines `IClinicDbContext` (its own `DbSet`s plus the shared pieces it needs via a small shared interface), implemented by `TenantDbContext`.
- `Negosio.Infrastructure` references the module project (allowed: the module does not reference Infrastructure) to apply its EF configurations and expose its sets.
- DI forwards `IClinicDbContext` to the **same scoped** `TenantDbContext` instance (the repository already does this for `ITenantDbContext`), so transactions stay single-instance.
- Shared code that reads module data (reports, receipts) must go through a query contract, not through `ITenantDbContext`. For Resto today that means `ReportsService.Resto.cs` and `SaleModifierLoader` would need a narrow read interface, which is the main reason **not** to move Resto entities in this plan.
- Cost to state: cross-module reads need explicit contracts, EF model assembly scanning must include the module assembly (the current namespace filter `Negosio.Infrastructure.Persistence.Configurations` would need an additional `ApplyConfigurationsFromAssembly`), and the migration assembly stays the Infrastructure one.

Rejected as hiding the problem: a giant `Negosio.Shared`/`Common` project holding "everything both sides need"; resolving services by `IServiceProvider` or by reflection; MediatR-style dynamic dispatch between modules.

## 6. Responsibility matrix (who owns what)

"Shared core" = today's `Negosio.Domain` + `Negosio.Application` + `Negosio.Infrastructure` (not a new project). "Direction" shows the allowed call direction.

| Concern | Owner | Notes / who uses it | Why |
|---|---|---|---|
| Authentication, tenancy, provisioning, platform DB | Shared core | all modules | control plane; ADR 0008-0012 |
| Users, roles, approvals, branch access, permission grants | Shared core | Retail, Resto (and later Clinic) | `IBranchAccessResolver`, `IApproverVerificationService`, `IUserPermissionGrantService` are used by every module. The `UserPermission` enum values prefixed `Resto*` and the Staff DTO flags are a **registry in the shared core** (extraction may later let modules contribute permissions; not needed now) |
| Catalog (categories, products, variants) | Shared core | Retail, Resto menu | one sellable-item model (ADR 0001) |
| Inventory and stock posting (`IInventoryPosting`, `BranchInventory`, `StockMovement`) | Shared core | Retail checkout/returns/voids, Resto settlement and waste | both write stock; Resto must not depend on Retail |
| Registers, register sessions, cash movements, cash drawer | Shared core | Retail POS; Resto requires an open session at settlement | not Retail-only |
| Money calculations (`SaleLineCalculator`, `SaleTotals`, `PaymentResolver`), sale numbering | Shared core | Retail checkout, Resto settlement | comments in the code already say "shared by Retail checkout and RestoPOS settlement" |
| `Sale`, `SaleItem`, `Payment`, `SaleItemModifier`, sale queries, void, receipts, receipt settings | Shared core | both | a Resto sale is an ordinary `Sale` (`Origin`); the receipt shows modifiers |
| Shared reporting (overview, performance) | Shared core | both | totals computed from `Sale` rows |
| Resto reports (`ReportsService.Resto.cs`) | Shared core for now; candidate to move to Resto later | reads `RestoOrders` + `Sale.Origin` | partial of a shared class; moving needs an `IReportsService` split and routing check (decision D4) |
| Retail checkout, transaction cancel, returns, delivery/pickup, delivery receipts | Retail-specific, but **not extracted yet** | `CheckoutService`, `ReturnService`, `Delivery/*` (887-line `DeliveryReceiptService`) | candidates for `Negosio.Retail` later; today they share `internal` members with `SaleQueryService` (`LoadReturnsAsync`, `GuardBranchAsync`) that would have to become public contracts first |
| Restaurant setup: tables, stations, station assignments, menu read model, stock check, table board, order list | `Negosio.Resto` | Resto UI, counter | module-owned |
| Modifiers (definitions, option prices, product attachments, order-item modifier snapshots) | `Negosio.Resto` (definitions and order flow); `SaleItemModifier` snapshot rows stay shared | **verified usage:** only Resto services create or edit modifier groups/options/attachments; Retail checkout does not read or write them; the only non-Resto consumers are `SaleModifierLoader` (receipt and sale detail display of the snapshot) | ownership follows use, not the name. A `Modifier*` name does not make it a shared concept; the **snapshot on the sale** is shared because receipts print it |
| Restaurant orders, rounds, settlement, unpaid closure, reconciliation/release worker, kitchen display (KDS) | `Negosio.Resto` | the settlement writes shared `Sale`/`Payment`/stock in the same transaction | module logic over shared money/stock |
| Clinic: patients, encounters, clinical results, diagnostics | **Future; not created.** No requirements exist, so nothing is reserved for it and no shared POS concept is assumed to apply | | do not assume Clinic uses registers, sales or inventory |

## 7. Proposed structure (backend)

### 7.1 Current
```mermaid
flowchart LR
  Api --> Infrastructure --> Application --> Domain
  Api --> Application
  Api --> Domain
  Infrastructure --> Domain
  %% Resto and Retail exist only as folders inside these four projects
```

### 7.2 Proposed (end state of the recommended phases; Retail optional and later)
```mermaid
flowchart LR
  %% A --> B : A has a compile-time ProjectReference to B
  Api --> Resto[Negosio.Resto]
  Api --> Infrastructure
  Api --> Application
  Resto --> Application
  Resto --> Domain
  Infrastructure --> Application
  Application --> Domain
  Api -.-> Retail["Negosio.Retail (optional, later)"]
  Retail -.-> Application
  %% no arrow between Resto and Retail in either direction
  %% Negosio.Clinic: future only, not drawn, not created
```

### 7.3 Project contracts

| Project | Responsibilities | Allowed references | Forbidden | Public vs internal | DI composition |
|---|---|---|---|---|---|
| `Negosio.Domain` | entities (incl. Resto, for now), enums, value logic | none | everything | public | none |
| `Negosio.Application` (shared core) | auth/tenancy, branches, staff/permissions, catalog, inventory, registers, pos money math, sales/receipts/void, reports, `ITenantDbContext` | Domain | `Negosio.Resto`, `Negosio.Retail`, Infrastructure | public: shared service interfaces and static calculators the modules consume; keep `internal` members internal to avoid widening | `AddApplication()` (no Resto registrations after Step 2) |
| `Negosio.Infrastructure` | EF contexts, configurations, migrations, tenancy, security | Application, Domain | `Negosio.Resto` (until/unless configurations move, Step 9 option), Api | public: `AddInfrastructure()` | unchanged |
| `Negosio.Resto` | Resto services, contracts/DTOs, validators, authorization resolvers, settlement/KDS/release cores, `RestoReconciliationOptions`, `AddRestoModule()` | Application, Domain | Infrastructure, Api, Retail | public: service interfaces + contracts used by controllers/tests; `internal`: the release/transition cores and helpers | `AddRestoModule(services, configuration)` registers services, options, the singleton backoff/cursor store |
| `Negosio.Api` (host) | controllers (initially all), authorization policies, middleware, hosted worker, composition root | all | n/a | | calls `AddApplication()`, `AddInfrastructure()`, `AddRestoModule()` |
| `Negosio.Retail` (optional) | `CheckoutService`, returns, delivery/pickup, cancellation | Application, Domain | Resto, Infrastructure | | `AddRetailModule()` |

Controllers stay in the Api host initially: discovery is automatic, policies are constants in `AuthorizationPolicies`, and every integration test already targets the host. Moving them to the module (Step 7 option) requires a `FrameworkReference` to `Microsoft.AspNetCore.App`, `AddApplicationPart(typeof(RestoModule).Assembly)` in the host, moving the policy-name constants to a place the module can reference without referencing Api, a route-and-policy inventory test to prove nothing changed, and Swagger XML-comment wiring. It buys little now and is optional.

## 8. What must be preserved (from the code, not from memory)

Existing `TenantDbContext` + migration assembly; table/column/index/FK definitions; database-per-tenant routing (`TenantConnectionAccessor` per request); the settlement lock order (session lock, re-read, order lock `UPDLOCK,HOLDLOCK`, version compare); idempotency keys and replay (`Settled -> replay/ALREADY_SETTLED/MISMATCH`); parent `RowVersion` advancement on every order mutation; conditional KDS transitions; authorization resolvers, approval audit, branch scope; routes and JSON; the `PayoReleaseWorker` behavior including `Resto:Reconciliation:Enabled`. A **code-only** extraction needs **no migration**; the plan proves that with a model fingerprint and `HasPendingModelChanges`.

## 9. Frontend organisation (one React app)

Moving C# projects does not separate frontend behaviour, so it is planned independently. Target (gradual, no big-bang):

```
web/negosio-web/src/
  shared/            ui (Button, Modal, Badge, StatusBadge...), design tokens, api client + query helpers,
                     auth (AuthContext, ProtectedRoute, RequireCapability), tenant/branch context, layout shell
  modules/           registry (what a module contributes: routes, nav items, capability gate, theme scale)
                     appModule (active-module selection; independent of any light/dark mode)
  features/
    resto/           api/ components/ hooks/ lib/ pages/ routes.tsx index.ts   (public surface = index.ts only)
    retail/          (later) pos terminal, sales, delivery/pickup, returns
    clinic/          (future only; not created)
```
Rules: `features/<x>` may import `shared/` and `modules/` but never another feature (enforced by a lint rule or a test that scans imports, like `designTokens.test.ts` already scans CSS); shared code never imports a feature except through the module registry. Preserved by design: Retail blue / Restaurant teal scales, the persistent module badge, themed portals (`ModuleScope`), payment-attempt recovery (`restoSettlement*`, `useRestoSettlement`), and `data-module` kept separate from a future `data-mode`. Today `lib/nav.ts` hard-codes `restoGated` items and `App.tsx` lists Resto routes inline; the registry replaces those two couplings.

## 10. Trade-offs, risks and unresolved decisions

- **Benefit is largely preventive today.** Nothing currently violates the boundary; the project makes a future violation a compile error and gives Clinic a template.
- **Data ownership does not change.** Entities, `ITenantDbContext` and EF configs stay shared, so a module project is not independent of the shared schema.
- **Shared types become de-facto contracts.** `SaleTotals`, `PaymentResolver`, `IInventoryPosting` etc. are consumed across an assembly boundary and need change discipline.
- **Retail extraction is genuinely harder than Resto's** because Retail code and shared sale code are intertwined (`internal` members, `Pos` naming). Do it only after Resto proves the pattern, and only if the Retail-specific set stays meaningful.
- **Acceptance is incomplete.** Real-API acceptance is not finished; extracting before it risks mixing refactor and bug-fix evidence. See the plan's prerequisites.

Decisions that need an owner decision are listed at the end of the plan (D1-D6).
