# Plan 023 (spike): Keyboard path for placing new overlays

> **Executor instructions**: Design/spike — deliverable is a working prototype
> for ONE tool (text) plus a written recommendation appended under
> "## Findings", not a full rollout. Update `plans/README.md` when done.
>
> **Drift check (run first)**: `git diff --stat <planned-at SHA>..HEAD -- src/components/PdfCanvas.tsx src/components/useStagePointerGestures.ts`
> On mismatch, STOP.

## Status

- **Priority**: P2
- **Effort**: L (full), M (this spike)
- **Risk**: MED
- **Depends on**: none
- **Category**: accessibility
- **Planned at**: commit `41f0dd9`, 2026-07-18

## Why this matters

Every path that creates a new overlay is pointer-only: the stage div has
`onClick`/pointer gestures and no `tabIndex`/`onKeyDown`
(`PdfCanvas.tsx` stage element), and drag-to-draw lives entirely in
`useStagePointerGestures`. Tool switching and editing existing overlays are
keyboard-operable (ribbon buttons, floating toolbar, `text-hit` buttons), but
a keyboard-only user cannot originate a text box, shape, whiteout, or link —
a full-workflow blocker for the core loop, and the largest accessibility gap
found in the deep audit.

## Spike scope

1. Make the stage focusable (`tabIndex=0`, visible focus outline via tokens)
   with an aria-label describing the interaction.
2. With the Text tool armed and stage focused: Enter places a text box at the
   page center (reusing `createOperationsForTool` with a synthetic viewport
   rect); arrow keys nudge the pending position before Enter confirms; Escape
   cancels. Reuse the existing `CanvasHintBanner` to announce the mode.
3. Write up: how the pattern generalizes to region tools (arrow-key rect
   sizing vs. fixed default sizes), what `aria-live` feedback is needed, and
   whether the gesture hook or a sibling keyboard hook should own it.

## Verification

- Unit test: focused stage + Enter with text tool → `onOperationAdd` called
  with a centered rect; Escape → no op added.
- `bun run typecheck && bun run lint && bun run test:coverage` green.
- Manual: Tab from the ribbon reaches the stage; no keyboard trap.

## STOP conditions

- Stage focus steals arrow-key scrolling in a way that breaks existing
  scroll/zoom UX — report with the observed behavior and options.
- The synthetic-rect path through `createOperationsForTool` needs style
  sampling that requires a real pointer position (check
  `sampledBackgroundColor` handling) — if so, document the degraded default.

## Findings

Spike shipped on `feat/editor-improvements` for the Text tool only.

- **Drift check**: the planned-at SHA `41f0dd9` no longer resolves in this clone
  (history was rewritten), so the diff could not run. The spike was built against
  the current `PdfCanvas.tsx`/`useStagePointerGestures.ts` instead.
- **What shipped**: `.page-stage` is now `tabIndex=0` with a tool-aware
  `aria-label` and a `:focus-visible` outline (`--color-focus`).
  `src/components/useKeyboardPlacement.ts` owns the pending point: Enter places at
  the page center (or the pending point), arrows move it 10 pt (Shift: 25 pt, PDF
  y up) kept 16 pt inside the page, Escape cancels. A `.keyboard-placement-reticle`
  marks the point and `CanvasHintBanner` (new optional `message` prop) shows the
  mode with its "Press ESC to cancel" affordance. Placement goes through the same
  `addAt` → `createOperationsForTool` path as a click, with a 1×1 viewport rect.
- **Scroll/selection STOP condition: not hit.** The handler acts only when the
  Text tool is armed, nothing is selected, the canvas is enabled, no
  Ctrl/Meta/Alt is held, and the key targets the stage itself. Everything else
  falls through: other tools and the Select tool keep native arrow scrolling,
  selected objects keep EditorRoute's arrow nudge, overlays and crop/callout
  handles keep their own keys, PageUp/PageDown still change page, Escape with
  nothing pending still reaches the other Escape handlers. Tradeoff: with the
  Text tool armed and the stage focused, arrow keys move the marker instead of
  scrolling; Space/PageUp/PageDown and the scrollbar still scroll.
- **Style sampling (`sampledBackgroundColor`): no degraded default needed.**
  Sampling doesn't depend on a pointer: `findNearbyTextRunForStyle` uses the
  synthetic rect's center and samples the matched run's own rect, so a keyboard
  placement next to text inherits its font/color like a click. The background
  color is used only for replacements (`whiteoutColor`), never for a new box.
  The one difference: the click path passes a 160×42 rect, so a clicked box is
  160 pt wide while a keyboard box gets the factory minimum of 130 pt.

### Recommendations for the full rollout

1. **Region tools** (shape, whiteout, link, redact-area, highlight area,
   callout): use a two-phase keyboard rect. Enter at the marker drops a
   tool-specific default size (for example shapes 140×70, whiteout 120×24, link
   160×24), centered on the point, then the existing selection chrome takes over:
   arrows nudge, and resize handles need a keyboard affordance (Shift+Alt+Arrow
   to grow/shrink, like the crop handles' `aria-keyshortcuts`). Don't size with
   arrows before commit: it needs a second mode and more key overloads. Link and
   annotation tools go through their existing dialogs/popovers, which are
   already keyboard-operable. Text-snapped annotate/redact (highlight, strikeout,
   underline, redact) need a different model (keyboard text-run selection
   through `text-hit` buttons), not a free marker.
2. **`aria-live` feedback**: `CanvasHintBanner` is already `role=status`
   `aria-live=polite` and announces the mode change. The rollout should add
   (a) a throttled position readout ("Marker at 316, 421 pt"), ideally only on
   key release or every Nth step so screen readers aren't flooded, (b) "Text box
   added, editing" on commit (focus moves into the editable box, which also
   announces), and (c) "Placement cancelled" on Escape. Keep one live region, the
   banner, rather than adding a second.
3. **Ownership**: keep it in a sibling hook, not `useStagePointerGestures`. The
   gesture hook is all pointer state (capture, samplers, marquee); keyboard
   placement shares only `addAt` and the page geometry, and the separate hook
   kept `PdfCanvas.tsx` to wiring plus the reticle. Generalize
   `useKeyboardPlacement` by taking a per-tool `{ enabled, defaultRect }` map
   from the tool registry instead of the hard-coded `"text"` check.
