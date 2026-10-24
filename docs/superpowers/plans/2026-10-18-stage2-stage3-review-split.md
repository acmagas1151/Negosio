# Stage 2 / Stage 3 — separate review split (manifest)

Branch `resto_pos_m7_stage2`, HEAD `7b4aad2`. Both stages are **uncommitted** in one working tree. Nothing here commits, stages, merges or pushes; the commands below are for you to run (or instruct me to run) when you decide.

## Suggested commit order
1. **Stage 2 (backend)** — reviewable and testable without any frontend file.
2. **Stage 3 (frontend setup UI)** — reviewable without any backend file; it only talks to the Stage 2 contract through the stub.
3. **Shared docs/status** last, as a small docs-only commit (or folded into whichever commit you prefer).

## Stage 2 — backend (+ its docs)
```
git add -- src tests docs/superpowers/plans/sql docs/superpowers/plans/2026-10-17-restopos-m7-stage2-backend.md
```
Contents: all `src/Negosio.*` changes (controllers, `Resto*Service`, `RestoSqlConflicts`, stock check, station resolver, settlement hardening B9, domain/config/`TenantDbContext`, **migration** `20261018041255_AddRestoProductStationsAndNameUniqueness` + snapshot), all `tests/**` changes, and the preflight/migration SQL review artifacts. The migration is applied only to disposable `Negosio_Test_*` databases.

## Stage 3 — frontend setup UI (+ its docs)
```
git add -- web/negosio-web/src web/negosio-web/tools docs/superpowers/plans/2026-10-18-restopos-m7-stage3-setup-ui.md \n  ':(exclude)web/negosio-web/src/api/restoOrders.ts' ':(exclude)web/negosio-web/src/lib/restoOrder*' ':(exclude)web/negosio-web/src/hooks/useRestoCounter.ts' \n  ':(exclude)web/negosio-web/src/components/resto/counter' ':(exclude)web/negosio-web/src/pages/resto/CounterPage.tsx' \n  ':(exclude)web/negosio-web/src/components/layout/Sidebar.tsx' ':(exclude)web/negosio-web/tools/visual/stub-orders.mjs' ':(exclude)web/negosio-web/tools/visual/counter-scenes.mjs'
# then use `git add -p` to leave out the Stage 4a hunks in the shared files listed in the addendum
```
Contents: `src/api/{restoSetup,restoTypes}.ts`, `src/lib/resto*` (+ `restoSetup.test.ts`), `src/hooks/useRestoBranch.ts`, `src/components/resto/**`, `src/pages/resto/Setup*Page.tsx`, `App.tsx` (six setup routes), `lib/nav.ts` (Restaurant setup entry), `pages/resto/RestoHomePage.tsx` (link), and `tools/visual/{setup-scenes,stub-resto,stub-api,cdp}.mjs` + `README.md`.

`web/negosio-web/src/...` contains no Stage 2 file, and `src`/`tests` (backend) contains no Stage 3 file, so the two pathspecs above do not overlap.

## Shared / cross-cutting docs (commit separately or with the stage that fits)
```
git add -- handover.md docs/superpowers/specs/2026-10-17-restopos-m7-frontend-design.md docs/superpowers/plans/2026-10-18-restopos-m7-stage4-counter-ordering-settlement.md docs/superpowers/plans/2026-10-18-stage2-stage3-review-split.md
```
`handover.md` and the spec status lines describe **both** stages, so they cannot be cleanly attributed to one; the Stage 4 plan and this manifest are new docs for review. `C:\Users\Ace\Desktop\negosio-status.md` is outside the repo.

Check before each commit: `git diff --cached --stat` should list only that group's paths.

## Evidence that the stages are independent (run 2026-10-18)
- **Stage 3 alone on the committed baseline:** a temporary `git worktree` of `7b4aad2` with *only* the Stage 3 frontend files copied in (no backend change, no Stage 2 file): `tsc -b` clean and Vitest **54/54 passed**. The worktree was removed afterwards (`git worktree list` shows only the main tree; the real `node_modules` untouched).
- **Stage 2 alone:** the backend has no reference to `web/`; Stage 2 backend + test suites were run on the working tree before Stage 3 existed (Stage 2 plan execution record: full unit + integration suites, with the documented flaky `DeliveryReceiptConcurrencyTests`).
- **Not run:** the stub-browser scenes on the isolated Stage 3 worktree (they were run on the combined tree: 231/231 setup, 90/90 regression). They only use the stub, so they do not depend on Stage 2 code; this is an inference, not a separate run.

## Still pending (unchanged)
Real-API acceptance for Stages 2 and 3 and the Stage 1 permissions round trip; applying the migration to any persistent database; any commit, merge or push.

## Addendum 2026-10-18 - Stage 4a is a THIRD, separate group
Stage 4a (counter ordering) was added to the same working tree. Keep it out of the Stage 2 and Stage 3 commits:
```
# Stage 4a - frontend ordering (depends on Stage 3's useRestoBranch/restoErrors/ThemeScope usage and Stage 1's theme)
git add -- web/negosio-web/src/api/restoOrders.ts web/negosio-web/src/lib/restoOrder*.ts web/negosio-web/src/hooks/useRestoCounter.ts web/negosio-web/src/components/resto/counter web/negosio-web/src/pages/resto/CounterPage.tsx web/negosio-web/tools/visual/stub-orders.mjs web/negosio-web/tools/visual/counter-scenes.mjs docs/superpowers/plans/2026-10-18-restopos-m7-stage4-counter-ordering-settlement.md
# Backend test only (Stage 2 group, no production code): tests/Negosio.IntegrationTests/Resto/RestoOrderVersionTests.cs
```
**Files that now carry changes from more than one stage** (stage them with `git add -p`, not whole-file): `web/negosio-web/src/api/restoTypes.ts` (Stage 3 setup types + Stage 4a menu/order types), `src/App.tsx` (Stage 3 setup routes + 4a counter route), `src/lib/nav.ts` (Stage 3 setup entry + 4a Counter entry and `businessTypes`), `src/components/layout/Sidebar.tsx` (4a only), `src/pages/resto/RestoHomePage.tsx` (Stage 3 link + 4a link), `tools/visual/stub-resto.mjs` and `stub-api.mjs` (Stage 3 controls + 4a wiring/controls), `tools/visual/README.md`.
Because of that overlap Stage 4a does not compile-test in isolation from Stage 3 in this tree; the earlier "Stage 3 alone on the baseline" worktree proof still holds for Stage 3 only if the 4a hunks above are excluded. That exclusion was **not** re-run after Stage 4a was added (inference, not verified).

## Addendum 2 (2026-10-18) - Stage 4b and the one production backend change
- **Stage 4b files (frontend, third group with 4a, or a fourth if you prefer):** `api/restoOrders.ts` (settle/release/lists added), `lib/restoSettlement*.ts`, `lib/restoRelease.ts`, `lib/restoKey.ts`, `lib/restoNav.ts`, `hooks/useRestoSettlement.ts`, `hooks/useRestoRelease.ts`, `hooks/useKeysetList.ts`, `hooks/useRestoNavVisible.ts`, `components/resto/counter/{RestoPaymentModal,PaidPanel}.tsx`, `pages/resto/RestoRecoveryPage.tsx`, `tools/visual/payment-scenes.mjs`, plus 4b hunks in `CartPanel.tsx`, `CounterPage.tsx`, `useRestoCounter.ts`, `App.tsx`, `nav.ts`, `Sidebar.tsx`, `stub-orders.mjs`, `stub-api.mjs`, `README.md`.
- **Production backend change since Stage 2:** `RestoItemDto.KitchenNote` (optional trailing member in `RestoOrderContracts.cs`, set in `RestoOrderService.ToItemDto`) with its test in `RestoOrderVersionTests.cs`. It belongs with the Stage 2 backend group.
- The "Stage 3 alone on the baseline" proof was not re-run after 4a/4b were added; it holds only if the 4a/4b hunks in the shared files are excluded (`git add -p`).

## Addendum 3 (2026-10-18) - conflict-path proof
- Backend test only (Stage 2 group, no production change): `tests/Negosio.IntegrationTests/Resto/Setup/RestoSettlementConflictPathTests.cs`.
- Frontend (Stage 4b group): `lib/restoSettlement.ts` (classification, proofs, `held` state), `lib/restoSettlementStorage.ts`, `hooks/useRestoSettlement.ts`, `components/resto/counter/RestoPaymentModal.tsx`, `pages/resto/CounterPage.tsx`, `tools/visual/stub-orders.mjs`, `tools/visual/payment-scenes.mjs`, `lib/restoSettlement.test.ts`.
- Docs: the preflight / real-API instructions file is a new shared doc.

## Addendum 4 (2026-10-18)
New tooling/doc files with no production code: `web/negosio-web/tools/visual/fault-proxy.mjs`, `fault-proxy.selftest.mjs`, `docs/superpowers/plans/sql/tenant-schema-snapshot.ps1`, and `docs/superpowers/plans/2026-10-18-resto-m7-dev-preflight-and-real-api-acceptance.md` (shared docs group). Wording change in `lib/restoSettlement.ts` / its test and scenes belongs to the Stage 4b group.

## Addendum 5 (2026-10-18) - Restaurant experience theme (frontend, own group)
`lib/appModule.ts` (+test), `theme/{moduleContext.ts,ModuleProvider.tsx,ModuleScope.tsx}`, `components/layout/ModuleSwitcher.tsx`, `pages/DashboardEntry.tsx`, `pages/resto/RestoHomePage.tsx` (rewritten as the landing page); hunks in `main.tsx`, `App.tsx`, `index.css` (accent token), `DashboardLayout.tsx`, `DashboardHeader.tsx`, `Sidebar.tsx`, `lib/restoSettlementStorage.ts` (`attemptsForTenant`); tools `module-scenes.mjs`, `theme-shots.mjs`, `compare-sheet.mjs`, stub `pendingFirst` fault, and the Retail-selection edits in `scenes.mjs`, `setup-scenes.mjs`, `counter-scenes.mjs`, `payment-scenes.mjs`. Screenshots under `docs/superpowers/plans/screenshots/theme/` (exclude `.profile`). No backend or schema change.

## Addendum 6 (2026-10-18) - POS module theming + design-system pass (frontend, own group)
`index.css` (tokens), `components/ui/{Button,Badge,StatusBadge,Callout,Card,TextField,TextArea,SearchInput,index}.tsx`, `components/pos/{PosActionBar,CartItem,CartPanel,ProductCard,PosTopNav}.tsx`, `pages/PosPage.tsx`, `App.tsx` (ModuleScope around /pos), `lib/appModule.ts` (+test), `lib/designTokens.test.ts`, Resto counter components (MenuGrid, CartPanel, ItemModal, RestoPaymentModal, PaidPanel), `pages/resto/RestoHomePage.tsx`, tools `design-scenes.mjs`, `module-scenes.mjs`, doc `2026-10-18-design-system-pass.md`. No backend/schema change. These hunks overlap earlier groups in shared files; use `git add -p`.
