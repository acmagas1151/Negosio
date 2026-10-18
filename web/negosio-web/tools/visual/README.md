# Visual / behaviour checks

Repeatable, dependency-free checks (Node 24 + Chrome via CDP) used by the RestoPOS M7 stages.

- **Isolated ports** (`config.mjs`): stub API `5571`, Vite `5573`, Chrome debugging `9335`. The runner refuses to start if a port is busy and only ever stops the processes it spawned — it can never collide with, or replace, a dev API (`5170`) or dev server (`5173`).
- **Stub API** (`stub-api.mjs`): fixtures for the Retail screens that shared code can affect (Sales list/detail, Staff, Products, Reports overview) plus the Stage 1 screens. Unknown `/api/*` requests are logged and answered 404, and the run fails if any occurred.
- **Strict assertions** (`scenes.mjs`): a missing dialog/button/fixture fails the run. The modal contract checks every Tab and Shift+Tab press (one step, wraps inside the dialog), Escape, body scroll lock/restore, focus restore to the trigger, and the theme token actually in effect. Modal *content* scrolling is not changed by M7 and is not asserted.
- **Stabilisation** (`cdp.mjs`): fixed viewport/scale, `Asia/Manila` timezone, `en-PH` locale, sRGB, no LCD text/hinting, animations and transitions disabled, fonts awaited, fixed fixture timestamps.
- **Screenshots are supporting evidence, not proof** (`diff.mjs`): pixel diff with bounding boxes; any difference is investigated by looking at both images.

```bash
# from web/negosio-web
node tools/visual/serve.mjs tools/visual/scenes.mjs <outDir> --baseline   # Retail set only
node tools/visual/serve.mjs tools/visual/scenes.mjs <outDir>              # Retail + Stage 1 scenes
node tools/visual/diff.mjs <beforeDir> <afterDir>                          # compare the retail-* images
```
Coverage is stated, not implied: Sale detail, a Retail modal, Staff + permissions modal, Products, Reports overview, Sales list (the Retail before/after set), plus the Stage 1 screens and the **POS Returns lookup** (`/pos` with stubbed context/register/session/catalog: a Retail sale can continue to a return and opens the return dialog; a Resto sale shows the void-only warning and no continue button). The rest of the POS terminal (cart, checkout, payment) is **not** covered by the visual run. The POS check was mutation-tested: removing the guard in `PosTerminal.returnEligibility` makes it fail.
