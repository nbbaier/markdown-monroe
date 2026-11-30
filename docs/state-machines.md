# State machines

Coverage: every file under `src/` (`content.ts`, `detect.ts`, `viewer.ts`, `markdown.ts`, `platform.ts`, `styles/viewer.css`, `vite-env.d.ts`). Scripts, fixtures, and docs were read as the contract and the tests. Generated output and dependencies were out of scope. This is a full sweep of the extension, not a sample.

There is no XState machine in the source. The machines below are implicit. Stately is not connected in this session, and the Stately CLI is not installed, so there is no hosted diagram link. Each machine has an XState v6 config under `artifacts/state-check/` that can be imported into the Stately editor. In Claude Code, run `/mcp` and authenticate `stately`. In Codex, run `codex mcp login stately`.

Checks ran locally with the Stately native checker (XState 6.0.0-beta.3). The reports were not attached to a hosted model. Application replay is `bun run verify:fixtures`, which runs `scripts/verify-fixtures.ts` and `scripts/verify-state.ts`.

Guards and actions in the checked models cite `src/` lines. The reports list no uncited guarded transitions, so a rule that holds is confirmed against those lines within the stated bounds.

## Ranked inventory

| Rank | Machine | Source | State | Risk | What can go wrong |
| --- | --- | --- | --- | --- | --- |
| 1 | Theme preference | `src/viewer.ts`, `src/platform.ts` | on-screen theme, stored theme, in-flight write | High | An older save finishes last and the next reload shows the wrong theme |
| 2 | Storage settlement | `src/platform.ts` | pending, saved, failed | High | An error callback counts as success, or a callback with no payload leaves the viewer unmounted |
| 3 | Code structure | `src/viewer.ts`, `src/markdown.ts` | open fence, fold sections, preview headings | High | Code view folds or highlights a line the preview does not treat as a heading |
| 4 | Fragment restore | `src/viewer.ts` | URL fragment, heading ids | Medium | Reloading an outline link leaves the page at the top |
| 5 | Heading identity | `src/markdown.ts` | slug counts | Low | The second duplicate heading is `#slug-2` instead of `#slug-1` |
| 6 | Reading surface | `src/viewer.ts` | Preview/Code/Raw, outline open or closed | Low | None confirmed. Remembering the outline across Code and Raw is intentional |
| 7 | Viewer session | `src/content.ts`, `src/detect.ts`, `src/viewer.ts` | `data-markdown-monroe`, document listeners | Low | A second `createViewer` replaces the first root. Its Escape listener leaks and does not change the visible outline |

## Issues

These are grouped by owner. They are not filed.

1. **Preference storage** (`src/platform.ts`). Serialize writes per key, and treat a storage error or a missing payload as failure so the read falls back instead of hanging. Regression: theme write order and both storage failures in `scripts/verify-state.ts`.
2. **Code view structure** (`src/markdown.ts`, `src/viewer.ts`). Take foldable headings from the same parse as the preview, and close a fence only on a matching marker of sufficient length. Regression: fence, indent, setext, blockquote, HTML heading, and frontmatter cases in `scripts/verify-state.ts`.
3. **Fragment restore** (`src/viewer.ts`). After heading ids exist, scroll to the fragment again once the stylesheet has loaded. Regression: `scripts/verify-state.ts`. Browser check: `viewer.html#fenced-code` left that heading 64px from the top of the viewport.
4. **Heading anchors** (`src/markdown.ts`). The duplicate suffix is the number of earlier headings with that slug. Regression: three `# Same` headings become `same`, `same-1`, `same-2`.

A denied storage write still leaves the on-screen theme ahead of the stored theme. That is the existing best-effort preference behavior in `writePreference`. Reload then shows the last value that actually landed. The theme check assumes writes succeed and models denial on the storage machine instead.

## Theme preference

**States.** Idle, or one write in flight. The page shows `auto`, `light`, or `dark` (`#mm-root[data-theme]` and `#mm-theme`). Storage holds the same three values under `markdown-monroe-theme`.

**Invariant.** When no write is in flight and the latest write succeeded, the stored theme is the theme on screen.

| State | Event | Guard | Next | Effect | Source |
| --- | --- | --- | --- | --- | --- |
| Idle | Select a theme |  | Writing | Show it and start its save | `src/viewer.ts` change handler, `src/platform.ts` `writePreference` |
| Writing | Select a theme |  | Writing | Show it and remember it as the next save; do not start a second save | `src/platform.ts` `preferenceWriteTails` |
| Writing | The in-flight save finishes, and another selection is waiting | A newer selection is pending | Writing | Store the finished value, then start the pending save | `src/platform.ts` `writePreference` |
| Writing | The in-flight save finishes, and nothing is waiting | No newer selection | Idle | Store that value | `src/platform.ts` `setStorageValue` |

**Reached before the fix.** Select Light, then Dark, and let the Light save finish after the Dark save. Storage stays Light while the page shows Dark. The checker found `invariant:IdleThemeAgrees` broken at `SELECT light -> SELECT dark -> FINISH_NEWEST -> FINISH_OLDEST` (51 states, 141 transitions). `StartsAgreed` and `NoDeadEnds` held.

**After the fix.** The same rules hold (39 states, 153 transitions). Comparison: `IdleThemeAgrees` fixed, nothing newly broken. `scripts/verify-state.ts` drives `createViewer`, selects light then dark, and finishes whichever save is currently in flight, newest call first. Storage and the page both end on dark. The test is the application replay of that counterexample. Chromium currently runs `storage.local` FIFO, but that order is not the API contract (W3C webextensions issue 292), so the page no longer depends on it.

```json
{
  "id": "themePreference",
  "initial": "idle",
  "states": {
    "idle": {
      "on": {
        "SELECT": { "target": "writing", "actions": "selectFirst" }
      }
    },
    "writing": {
      "on": {
        "SELECT": { "actions": "selectPending" },
        "FINISH_OLDEST": [
          { "guard": "hasNewest", "actions": "rotateOldest" },
          { "guard": "onlyOldest", "target": "idle", "actions": "finishOnly" }
        ]
      }
    }
  }
}
```

Bounds: one viewer, at most one in-flight write plus one pending selection, themes `auto | light | dark`, writes succeed. Rules and actions: `artifacts/state-check/theme/Flow.rules.json`.

## Storage settlement

**States.** Pending, saved, or failed. One request may complete through the callback, the returned promise, or both. The first completion wins.

**Invariants.** A callback that sets `runtime.lastError`, throws, or omits its payload is not a successful read. The read always settles, and `readPreference` returns the fallback.

| State | Event | Next | Effect | Source |
| --- | --- | --- | --- | --- |
| Pending | Callback or promise with a record and no `lastError` | Saved | Resolve with the stored value or the fallback | `src/platform.ts` `getStorageValue` |
| Pending | `lastError`, a missing payload, or a rejected promise | Failed | Reject; `readPreference` returns the fallback and the viewer still mounts | `src/platform.ts` `storageError`, `readPreference` |
| Saved or failed | Later completion of the same request | Same | Ignored | `settled` in `getStorageValue` and `setStorageValue` |

**Reached before the fix.** `CALLBACK_ERROR` moved to saved, and `CALLBACK_THROW` left the read pending (`invariant:ErrorIsNotSuccess` and `invariant:ReadDoesNotHang` broken; 8 states, 10 transitions). An async callback of `undefined` with no promise threw `TypeError: undefined is not an object` at the old `items[key]` read and never resolved `createViewer`. A callback that carried `lastError` plus a theme object was accepted as that theme.

**After the fix.** Both rules hold (4 states, 5 transitions). Both counterexamples are fixed. `scripts/verify-state.ts` mounts the viewer for a missing payload and for `lastError`, and the theme is Auto in both cases.

```json
{
  "id": "storageSettlement",
  "initial": "pending",
  "states": {
    "pending": {
      "on": {
        "CALLBACK_OK": { "target": "saved" },
        "CALLBACK_ERROR": { "target": "failed", "actions": "markFailed" },
        "CALLBACK_THROW": { "target": "failed", "actions": "clearHung" },
        "PROMISE_OK": { "target": "saved" },
        "PROMISE_FAIL": { "target": "failed", "actions": "markFailed" }
      }
    },
    "saved": { "type": "final" },
    "failed": { "type": "final" }
  }
}
```

Bounds: one request, callback and promise are two completions of that request. Rules: `artifacts/state-check/storage/Flow.rules.json`.

## Code structure

Two phases for one document. Preview headings come from Marked plus the rendered DOM. Code view used a second scanner: any fence-shaped line toggled `fenceLanguage`, and only column-0 ATX lines became folds.

**States.** Fence closed, or open on a backtick or tilde marker with a length. Each heading section is expanded or collapsed. A row is hidden when a collapsed section contains it.

**Invariants.** A line inside an open fence is not a fold and is not highlighted as a Markdown heading. The foldable lines are the headings the preview outline lists, including indented ATX, setext, blockquote headings, and a raw HTML heading on its own line. Frontmatter is not a heading. Collapsing a section hides the lines until the next heading of equal or higher depth.

| State | Event | Guard | Next | Effect | Source |
| --- | --- | --- | --- | --- | --- |
| Closed | Opening fence (` ``` ` or `~~~`, 0–3 spaces, length at least 3) | Backtick info strings cannot contain a backtick | Open | Later lines highlight in that language | `src/viewer.ts` `nextFence` |
| Open | Closing fence of the same marker, at least as long, only trailing space |  | Closed |  | `src/viewer.ts` `nextFence` |
| Open | A shorter fence or the other marker |  | Open | The line stays inside the fence | `src/viewer.ts` `nextFence` |
| Any | Heading from `listSourceHeadings` | Not inside a fence in the Marked parse | Fold section on that source line | Toggle starts expanded | `src/markdown.ts` `listSourceHeadings`, `src/viewer.ts` `buildCodeView` |
| Expanded section | Click its toggle |  | Collapsed | Hide following lines until `section.end` | `src/viewer.ts` `renderCollapsedSections` |
| Collapsed section | Click its toggle |  | Expanded | Show those lines again | same |

**Reached before the fix.** The checker path `OPEN -> ALIEN -> HEADING` set `illegal` (`invariant:NoFoldInsideFence` broken; 6 states, 14 transitions). Through `createViewer`:

- `` ```js `` closed by `~~~` folded `# Not a heading` and highlighted it as Markdown. Preview's only heading was `Real`.
- A four-backtick fence closed by a three-backtick line folded `# Inside`.
- `  # Indented`, a setext title, `> # Quoted`, and `<h2>Html heading</h2>` were in the outline and had no fold.

**After the fix.** `NoFoldInsideFence` holds (2 states, 5 transitions). `scripts/verify-state.ts` asserts the fold line numbers for each case above, and that the line still inside the tilde mismatch has no `hljs-section`. The fixture still has one fold per preview heading (`scripts/verify-fixtures.ts`). In the browser harness, Code view showed five collapse controls for the five fixture headings, and collapsing Fenced code hid 91 source lines.

The fence model does not by itself prove the setext, indent, quote, and HTML cases. Those are source findings, replayed by the test, because the fold list is now the Marked token walk rather than a second heading grammar. A heading buried in a multi-line HTML block that is not a single heading line is still not folded.

```json
{
  "id": "fenceTracker",
  "initial": "closed",
  "states": {
    "closed": {
      "on": {
        "OPEN": { "target": "inFence", "actions": "openFence" },
        "HEADING": { "guard": "stillClosed" }
      }
    },
    "inFence": {
      "on": {
        "ALIEN": {},
        "CLOSE": { "target": "closed", "actions": "goodClose" },
        "HEADING": {}
      }
    }
  }
}
```

Rules: `artifacts/state-check/fence/Flow.rules.json`.

## Fragment restore

**States.** Loading, then ready. The fragment is either absent or names a rendered heading.

**Invariant.** Once the viewer is ready, a fragment that names a heading has been scrolled into view as far as the page allows.

| State | Event | Next | Effect | Source |
| --- | --- | --- | --- | --- |
| Loading | The URL has a heading fragment | Loading | Remember it | `location.hash` |
| Loading | The viewer assigns heading ids | Ready | `scrollIntoView` now, again on the next frames, and again when `content.css` loads | `src/viewer.ts` `scrollToLocationHash` |

**Reached before the fix.** `OPEN_HASH -> MOUNT` left `scrolled` at none (`invariant:ReadyHashIsInView` broken; 4 states, 4 transitions). `scrollIntoView` was never called.

**After the fix.** The rule holds (4 states, 4 transitions). The test records `scrollIntoView` for `#real`. In the browser, `#fenced-code` was 64px from the top of the viewport (`scrollY` 625, not pinned to the bottom). `#final-section` is near the end of the fixture, so the page stops with that heading still in view rather than at the top (`scrollY` at the maximum, 1548 of 1547).

```json
{
  "id": "fragmentRestore",
  "initial": "loading",
  "states": {
    "loading": {
      "on": {
        "OPEN_HASH": { "actions": "rememberHash" },
        "MOUNT": { "target": "ready", "actions": "scrollToHash" }
      }
    },
    "ready": { "type": "final" }
  }
}
```

Rules: `artifacts/state-check/fragment/Flow.rules.json`.

## Heading identity

**States.** For each slug, how many headings have used it, and the suffix of the latest one. Suffix 0 means the bare slug.

**Invariant.** The second heading is `slug-1`. The third is `slug-2`.

| Seen before this heading | Next id | Source |
| --- | --- | --- |
| 0 | bare slug | `src/markdown.ts` `prepareFormattedContent` |
| 1 | `slug-1` | same |
| 2 | `slug-2` | same |

**Reached before the fix.** `NEXT -> NEXT` produced suffix 2, and `NEXT -> NEXT -> NEXT` produced suffix 3 (`SecondUsesSuffixOne` and `ThirdUsesSuffixTwo` broken; 4 states, 7 transitions). Three `# Same` headings were `same`, `same-2`, `same-3`. Outline links still matched those ids, so navigation inside the page worked. The gap was the anchor a reader would expect.

**After the fix.** Both rules hold (4 states, 7 transitions). The test expects `same`, `same-1`, `same-2`.

```json
{
  "id": "headingIdentity",
  "initial": "counting",
  "states": {
    "counting": {
      "on": {
        "NEXT": { "guard": "canTake", "actions": "assignOrdinal" },
        "STAY": {}
      }
    }
  }
}
```

Bounds: one slug, at most three headings. Rules: `artifacts/state-check/headings/Flow.rules.json`.

## Reading surface

**States.** View is Preview, Code, or Raw. The outline is open or closed. The panel is shown only when the view is Preview and the outline is open. Code and Raw keep the open or closed choice.

**Invariants.** The panel is never shown outside Preview or while the outline is closed. Preview with the outline open shows the panel. No headings disables the outline control and starts it closed (`renderToc`, then `tocOpen = headings.length > 0`) before any click listener exists.

| State | Event | Next | Source |
| --- | --- | --- | --- |
| Any view | Preview, Code, or Raw | That view; panel follows the rule above | `src/viewer.ts` `setView` |
| Preview, outline open | Outline, Close, backdrop, or Escape | Outline closed, panel hidden | toggle and `closeToc` |
| Preview, outline closed | Outline | Outline open, panel shown | toggle |
| Narrow preview | A heading link in the outline | Outline closed | `isNarrowScreen` |
| Code or Raw | Escape | No outline change | Escape requires Preview and an open outline |

The checker explored 6 states and 30 transitions. `PanelOnlyInPreviewWhenOpen`, `OpenPreviewShowsPanel`, and `NoDeadEnds` hold. `scripts/verify-fixtures.ts` switches to Code, closes the outline, and checks that Preview keeps it closed, and that an outline left open is restored. The browser harness did the same: Code hid the outline button, collapsing a section worked, and Preview showed the outline expanded again. The theme control stayed on Light across that switch.

```json
{
  "id": "readingSurface",
  "initial": "showing",
  "states": {
    "showing": {
      "on": {
        "SHOW_CODE": { "actions": "showCode" },
        "SHOW_RAW": { "actions": "showRaw" },
        "SHOW_PREVIEW": { "actions": "showPreview" },
        "TOGGLE_OUTLINE": { "actions": "toggleOutline" },
        "CLOSE_OUTLINE": { "actions": "closeOutline" }
      }
    }
  }
}
```

Rules: `artifacts/state-check/reading/Flow.rules.json`. Clicks are synchronous, so the model is one reader.

## Viewer session

**States.** Not Markdown, reading the theme preference, or the viewer document. `document.documentElement.dataset.markdownMonroe === "viewer"` is set after the preference read and before the document is replaced.

**Invariant.** One content-script run produces one visible viewer. `src/content.ts` calls `init` once. After `readPreference` resolves, replacement of the document and appending the root happen in one turn (`createViewer`), so a later overlapping call replaces the earlier root instead of leaving two viewers.

The `keydown` listener on `document` is not removed. A second `createViewer` in the same document, which the fixture test does when it rebuilds the viewer, leaves the previous Escape listener attached to a detached root. Escape still closes only the visible outline. That leak is not a visible outline bug, and it is not reachable from the single `init` call. It is left as-is.

## Checker comparison

| Machine | Before | After |
| --- | --- | --- |
| Theme | `IdleThemeAgrees` broken. 51 states, 141 transitions | Holds. 39 states, 153 transitions |
| Storage | `ErrorIsNotSuccess`, `ReadDoesNotHang` broken. 8 states, 10 transitions | Hold. 4 states, 5 transitions |
| Fence | `NoFoldInsideFence` broken. 6 states, 14 transitions | Holds. 2 states, 5 transitions |
| Headings | `SecondUsesSuffixOne`, `ThirdUsesSuffixTwo` broken. 4 states, 7 transitions | Hold. 4 states, 7 transitions |
| Fragment | `ReadyHashIsInView` broken. 4 states, 4 transitions | Holds. 4 states, 4 transitions |
| Reading | Holds. 6 states, 30 transitions | Same model |

`stately-check compare` reported every previously broken rule fixed, none still broken, and none broken by the fix. `simulate_machine` is not available without a Stately connection. The counterexample events were replayed through `createViewer` in `scripts/verify-state.ts` instead. Re-run a check with a new `--out` directory. `stately-check` is the Stately skill's checker, not a script in this repository. Local run outputs under `artifacts/state-check/<machine>/*/run/` are gitignored.
