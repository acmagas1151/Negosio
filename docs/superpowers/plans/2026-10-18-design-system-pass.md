# Design-system pass — shared foundation + highest-impact operational screens (2026-10-18)

Frontend only. No API, schema, calculation, permission, validation, state-transition, scanner or shortcut change. Nothing committed, pushed, deployed or migrated. Dark mode is **prepared, not exposed**. Checks are on the STUB API; nothing here is real-user or real-hardware validation.

## 1. What was found (audit)
React 19 + Vite + Tailwind v4; tokens in an `@theme` block in `index.css`; module scale via `.theme-resto` / `data-module`; shared controls in `components/ui`; no AGENTS.md; no dark mode, Clinic or KDS code; literal hex colours only in receipt print CSS.

| Priority issue | Before | Now |
|---|---|---|
| Muted text | `#94A3B8`, 2.56:1 on white | `#617086`, 5.04 white / 4.60 on `#F1F5F9` |
| Control boundary | `#CBD5E1`, 1.48:1 | `#64748B`, 4.76:1 (`border-border-strong` IS the control boundary); `border-subtle` is for grouping only |
| Destructive button | white on `#EF4444`, 3.76:1 | white on `#B91C1C`, 6.47:1 |
| Status colours | green/amber were light fills used as text | `#15803D / #B45309 / #B91C1C / #1D4ED8` + stronger text colours on tints (all >= 4.5:1) |
| Disabled | faded brand colour (opacity) | neutral grey, explicit per variant |
| Focus ring | soft 15–30% ring on several controls (~1.5:1) | one 2px solid `#2563EB` outline with 2px offset everywhere the base rule applies (inputs, buttons, Resto links/cards) |
| Touch targets | Retail stepper/remove 24–28px, toolbar 36px, product Add 32px | 44px (Retail), 48px primary actions (Resto) |
| Void in Retail | filled red next to "New transaction" | outlined, separated at the far end of the toolbar |
| Status = colour only | Badge text only | semantic Badge tones carry an icon; new `StatusBadge` = icon + specific label |
| Labels | menu search/category had aria-label only | persistent visible labels |
| Gradients | auth + welcome tints | flat tints |
| Sticky header vs focus | none | `scroll-padding-top: 5rem` |

## 2. Token architecture (index.css)
Three independent axes — **module** (primary scale: Retail blue default, `.theme-resto`, `.theme-clinic`; carried by `data-module`), **mode** (`data-mode` on `<html>`; dark tokens prepared only) and **status** (fixed meanings). Added: `--color-on-primary`, `--color-focus-ring`, `--color-primary-800` (pressed), `--color-border-subtle/-control`, `--color-info-strong`, `--text-kds` / `--text-kds-meta` (28px / 20px, prepared for a future KDS), `.theme-clinic` (prepared; no Clinic screens, routes or APIs were invented). Per-module mapping (light): action `#2563EB / #0F766E / #1769AA`, selection bg `#EFF6FF / #E6F7F5 / #E7F3FC`, selection text = the action colour; hover = 700, pressed = 800. Dark (prepared): action `#60A5FA / #5EEAD4 / #7DD3FC` with dark text `#0F172A`, selection bg `#1E293B`.
**One deliberate deviation from the brief:** `text.muted` is `#617086`, not `#64748B`, because the brief's value is 4.34:1 on `surface.subtle` (`#F1F5F9`) and fails AA there (asserted in the tests).

## 3. Contrast results (computed from the token values; `src/lib/designTokens.test.ts`, 41 tests, reads index.css)
Reference values from the brief reproduced: white/`#2563EB` 5.17, `#0F766E` 5.47, `#1769AA` 5.77, `#25B5AC` 2.54 (fails), `#217DBB` 4.45 (fails), `#CBD5E1` on white 1.48.
Light: primary text/canvas 17.06; secondary/surface 7.58; muted/white 5.04, /subtle 4.60; control border 4.76; focus ring/white 5.17. Module selection text on selection bg: Retail 4.75, Resto 4.95, Clinic 5.12. Status on white: success 5.02, warning 5.02, error 6.47, info 6.70; strong text on tint: 6.81 / 6.84 / 7.60 / 8.01. Dark (prepared): primary text 13.35, muted 5.71, focus ring 8.77, control border 3.07 (>= 3), dark action text on `#60A5FA` / `#5EEAD4` / `#7DD3FC` 7.02 / 12.07 / 10.71, status foregrounds and tints >= 4.5.
A source-guard test fails if any element combines `bg-accent` with white text.
**Rendered** (computed styles in headless Chrome, `design-scenes.mjs`): primary actions Resto/Retail >= 4.5, secondary boundary and input boundary >= 3 against white, muted helper text >= 4.5, selected navigation >= 4.5, status badges and error callout >= 4.5, focus outline 2px solid offset 2 in `rgb(37,99,235)` (5.17 on white).

## 4. What changed
Shared: `index.css` tokens, base focus/scroll-padding, flat tints; `Button` (explicit rest/hover/pressed/focus/disabled, `touch` size, `destructive-outline`, `on-primary`); `Badge` (icons on semantic tones, 12px); `StatusBadge` (new); `Callout` (info is the info blue, not the brand); `Card`, `TextField`, `TextArea`, `SearchInput` (optional persistent label); `ModuleSwitcher` (check mark on the selected module; focus ring).
Retail POS: `PosActionBar` (44px buttons; Void outlined and separated), `CartItem` (44px steppers/remove/quantity, 16px names, tabular numerals), `CartPanel` totals, `ProductCard` (44px Add, 16px price), `PosTopNav` (selected item underline indicator; search hidden below 1280px so the bar fits at 1024), `PosPage` (module badge on the register screens).
RestoPOS: `MenuGrid` (visible labels, 16px names, tabular prices), `CartPanel` (44px Remove, 48px Pay, larger total), `ItemModal` (48px actions and option rows), `RestoPaymentModal` (48px actions, larger amount due), `PaidPanel` (**Payment received** and **Kitchen release pending / Order released** are separate `StatusBadge`s), landing stat cards ("Needs attention" warning, 44px links).

## 5. Checks (all STUB; see limitations)
Vitest 147/147 (incl. 41 token tests); tsc, build clean; oxlint only the old `PosTerminal` warning. Browser: new `design-scenes.mjs` 36/36; module scenes 46/46; Retail + Stage 1 90/90; setup 231/231; counter 125/125; payment 105/105 (payment recovery, held/unresolved states, scanner-independent flows unchanged). POS quantity can still be committed from the keyboard (scene P). Screenshots: `design-paid-resto.png`, `design-pos-retail*.png` (in the harness output folder).

## 6. Not done / limitations (honest)
* **Not WCAG conformance.** Not covered: screen-reader behaviour, 200–400% zoom/reflow, high-contrast mode, real touch hardware, real users. Pointer-target sizes were measured only on the screens listed.
* Dark mode: tokens + a computed-style architecture check only. Not visually verified; no switcher.
* Clinic and KDS: tokens/type scale prepared only. KDS distance readability needs real hardware.
* **Remaining screens** still on the older density/controls: most Catalog, Inventory, Staff, Branches, Registers, Reports, Settings, Receipt, Sales list/detail pages and the Retail payment/void/return modals; many ad-hoc inputs there still use their own focus classes (`focus:ring-primary-500/15`) and 36px controls. They inherit the new text/border/status/button tokens but have not been audited screen by screen.
* Management: date/location/module context is visible on the Restaurant landing page and in the header badge; the Retail dashboard has no date/branch line (the dashboard API is tenant-wide). No report drill-down or chart changes.
* The two shell gradients were flattened everywhere (including login); the before/after theme sheet from the Restaurant-theme task predates this pass.

## 7. Usability hypotheses needing real users
Cashiers prefer the larger Retail stepper/Add targets even though fewer products fit per screen; the outlined, separated Void reduces mis-taps; "Kitchen release pending" + "Payment received" as two badges removes the "did it send?" doubt; 16px operational text at 1024×768 is enough without scrolling the cart; the mint/teal module identity plus a persistent "Restaurant" badge is enough to orient a user who switches modules; KDS 28px ticket text is readable at the real viewing distance.

## 8. Follow-up (2026-10-19): narrow-screen search and Retail dialog smoke checks
* **Narrow-screen search:** below 768px the inline header search is hidden, so a 44px **Search** icon button (`aria-expanded`, `aria-controls`) opens a full-width labelled row; Escape closes it and returns focus to the button. The header search box also lost its soft focus ring (it now uses the shared offset outline and the control-strength border). The POS top-bar global search remains a disabled placeholder (not wired), hidden below 1280px; the POS product search/scanner field is always visible and untouched.
* **Smoke checks** (`retail-dialog-scenes.mjs`, stub, Retail selected): payment, void and return dialogs open with focus inside, fit at 1280x800 and 1024x768 with the footer reachable, fields have accessible names, Tab never leaves the dialog, Escape closes without charging/voiding/returning, scanner focus returns to the product search after the payment dialog closes, and the existing F2 (Check price) shortcut still works. Scanner and shortcut hook files are untouched (no diff in `useBarcodeScanner`, `usePosShortcuts`, `usePosCart`).
* Fixes found by the smoke checks: Retail payment dialog buttons were 36px (now 48px), void/return dialog buttons 36px (now 44px); the Sale detail page overflowed horizontally at 1024px (`grid-cols-[1fr_260px]` let the items table force the width; now `minmax(0,1fr)`, table scrolls inside its own container).
* Still not done: the return dialog's inputs (>= 36px, not 44px), selected payment-method/quick-amount buttons rely on a border/tint change (no check mark), and the other screens listed in section 6.

