# Lead ledger

Resolution: the findings below are fixed in `src/platform.ts`, `src/markdown.ts`, and `src/viewer.ts`, with regressions in `scripts/verify-state.ts`. The inventory is `docs/state-machines.md`. The viewer-session listener leak stays a question. The reading surface and the best-effort storage denial stay as designed.

Search boundary: every file under `src/` (`content.ts`, `detect.ts`, `viewer.ts`, `markdown.ts`, `platform.ts`, `styles/viewer.css`, `vite-env.d.ts`). `scripts/`, `fixtures/`, and `docs/` were read as contracts and tests, not as product machines. `node_modules/` excluded. No generated source in `src/`. Coverage is complete for this repository.

## Viewer session

- **Lead:** `dataset.markdownMonroe` is set only after `await readPreference` (`src/viewer.ts:257-260`). A second `createViewer` can pass detection before the flag exists.
- **Close:** Cleared for a double document. After the await, replacement and append are synchronous (`src/viewer.ts:260-276`), so the later continuation replaces the earlier root before yielding. Production `src/content.ts:5-8` calls `init` once.
- **Residue:** The `document` `keydown` listener (`src/viewer.ts:333-336`) is not removed. A second `createViewer` leaks a listener. Escape still closes only the visible outline, because each listener closes its own root. Question for a user-visible effect; not fixed.

## Theme preference

- **Lead:** Each theme `change` writes storage without waiting for the previous write (`src/viewer.ts:338-342`, `src/platform.ts:93-101`).
- **Kind:** Event order / retries. Two selections overlap.
- **Evidence:** Selecting `light` then `auto` and completing the `light` write last leaves storage at `light` while the page shows `auto`. Reproduced through `createViewer` with a storage port whose completions reorder. The storage API does not promise completion order (W3C webextensions#292; Chromium currently queues FIFO, which is not a contract).
- **Close:** Finding. Modeled and checked.

## Storage settlement

- **Lead:** `get` / `set` callbacks call `finish` without reading `runtime.lastError`, and `reject` is not paired with the `settled` flag (`src/platform.ts:42-49`, `src/platform.ts:70-74`). A callback that omits `items` throws outside the `try` when it is asynchronous (`src/platform.ts:43`).
- **Kind:** Error path, stuck state, event order.
- **Evidence:** An async callback of `undefined` and no returned promise throws `TypeError` and leaves `readPreference` pending, so `createViewer` never mounts. A callback that arrives with `lastError` set is treated as success.
- **Close:** Finding. Modeled and checked.

## Reading surface (view + outline)

- **Lead:** `currentView` and `tocOpen` are independent; the outline can be remembered open while Code or Raw is showing.
- **Close:** Cleared as intended. `scripts/verify-fixtures.ts` asserts the outline returns to its previous open or closed state in Preview. `setView` (`src/viewer.ts:230-233`) shows it only for Preview when `tocOpen` is true and the toggle is enabled. No headings disables the toggle (`src/viewer.ts:252-253`) and forces `tocOpen` false (`src/viewer.ts:294`) before listeners exist. A disabled button does not fire `click`.

## Code fold / fence tracker

- **Lead:** `fenceLanguage` toggles on any fence-shaped line (`src/viewer.ts:165-172`) and ATX detection allows no indent and no setext (`src/viewer.ts:138-139`). Preview headings come from Marked (`src/markdown.ts:76-84`, `src/markdown.ts:140-156`).
- **Kind:** Invalid transition; two derivations of the same phase.
- **Evidence:** Reproduced through `createViewer`. `` ``` `` closed by `~~~`, and a longer fence closed by a shorter one, creates a fold for a line Preview does not treat as a heading. Indented ATX, setext, blockquote headings, and raw HTML headings are in the outline and not foldable.
- **Close:** Finding. Fence tracker modeled and checked. The cross-check against Preview headings is a source finding the fence model does not fully express; replay covers it.

## Heading identity

- **Lead:** Duplicate slugs store `count + 1` and then emit `count + 1` (`src/markdown.ts:150-153`).
- **Kind:** Invalid transition of the slug counter.
- **Evidence:** `# Same` three times yields `same`, `same-2`, `same-3`.
- **Close:** Finding. Modeled and checked.

## Fragment restore

- **Lead:** Outline links set `location.hash`, but mount never scrolls after heading ids exist (`src/viewer.ts:288-295`).
- **Kind:** Lifecycle order.
- **Evidence:** `location.hash = "#one"` before `createViewer("# One")` leaves `scrollIntoView` uncalled.
- **Close:** Finding. Modeled and checked.

## Frontmatter

- **Lead:** Parse failure returns the original body (`src/markdown.ts:71-73`).
- **Close:** Cleared. One-shot function, no persistent phase. Invalid YAML is covered by `scripts/verify-fixtures.ts`.
