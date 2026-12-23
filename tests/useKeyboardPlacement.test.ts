import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  clampPlacementPoint,
  KEYBOARD_PLACEMENT_SHIFT_STEP,
  KEYBOARD_PLACEMENT_STEP,
  useKeyboardPlacement,
} from "../src/components/useKeyboardPlacement";
import type { EditorTool } from "../src/types/editor";

const PAGE = { pageWidth: 612, pageHeight: 792 };

type Options = Parameters<typeof useKeyboardPlacement>[0];

function setup(overrides: Partial<Options> = {}) {
  const onPlace = vi.fn();
  const initialProps: Options = {
    activeTool: "text",
    disabled: false,
    hasSelection: false,
    pageIndex: 0,
    ...PAGE,
    onPlace,
    ...overrides,
  };
  const hook = renderHook((props: Options) => useKeyboardPlacement(props), { initialProps });
  return { ...hook, onPlace, initialProps };
}

type KeyInit = { key: string; shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; onChild?: boolean };

/** Presses a key on the stage and reports whether the hook claimed it (preventDefault). */
function press(hook: ReturnType<typeof setup>, init: KeyInit) {
  const stage = document.createElement("div");
  const child = document.createElement("button");
  stage.append(child);
  const preventDefault = vi.fn();
  const event = {
    key: init.key,
    shiftKey: Boolean(init.shiftKey),
    ctrlKey: Boolean(init.ctrlKey),
    metaKey: Boolean(init.metaKey),
    altKey: Boolean(init.altKey),
    target: init.onChild ? child : stage,
    currentTarget: stage,
    preventDefault,
  } as unknown as React.KeyboardEvent<HTMLDivElement>;
  act(() => hook.result.current.handleStageKeyDown(event));
  return preventDefault.mock.calls.length > 0;
}

describe("clampPlacementPoint", () => {
  it("keeps a point inside the page unchanged", () => {
    expect(clampPlacementPoint({ x: 306, y: 396 }, 612, 792)).toEqual({ x: 306, y: 396 });
  });

  it("pulls a point back to 16 pt inside every edge", () => {
    expect(clampPlacementPoint({ x: -50, y: -50 }, 612, 792)).toEqual({ x: 16, y: 16 });
    expect(clampPlacementPoint({ x: 900, y: 900 }, 612, 792)).toEqual({ x: 596, y: 776 });
  });

  it("pins to the center of a page smaller than two margins instead of inverting the bounds", () => {
    expect(clampPlacementPoint({ x: 0, y: 100 }, 20, 10)).toEqual({ x: 10, y: 5 });
    expect(clampPlacementPoint({ x: 100, y: 0 }, 20, 10)).toEqual({ x: 10, y: 5 });
  });
});

describe("useKeyboardPlacement", () => {
  it("places at the page center on Enter when nothing is pending", () => {
    const hook = setup();
    expect(press(hook, { key: "Enter" })).toBe(true);
    expect(hook.onPlace).toHaveBeenCalledOnce();
    expect(hook.onPlace).toHaveBeenCalledWith({ x: 306, y: 396 });
    expect(hook.result.current.pendingPoint).toBeNull();
  });

  it("moves the pending point by the arrow step, with PDF y growing upward", () => {
    const hook = setup();
    expect(KEYBOARD_PLACEMENT_STEP).toBe(10);
    expect(press(hook, { key: "ArrowRight" })).toBe(true);
    expect(hook.result.current.pendingPoint).toEqual({ x: 316, y: 396 });
    press(hook, { key: "ArrowUp" });
    expect(hook.result.current.pendingPoint).toEqual({ x: 316, y: 406 });
    press(hook, { key: "ArrowLeft" });
    press(hook, { key: "ArrowLeft" });
    expect(hook.result.current.pendingPoint).toEqual({ x: 296, y: 406 });
    press(hook, { key: "ArrowDown" });
    expect(hook.result.current.pendingPoint).toEqual({ x: 296, y: 396 });
    expect(hook.onPlace).not.toHaveBeenCalled();
  });

  it("moves by the larger step with Shift held", () => {
    const hook = setup();
    expect(KEYBOARD_PLACEMENT_SHIFT_STEP).toBe(25);
    press(hook, { key: "ArrowDown", shiftKey: true });
    expect(hook.result.current.pendingPoint).toEqual({ x: 306, y: 371 });
  });

  it("stops the pending point at the page margin", () => {
    const hook = setup({ pageWidth: 40, pageHeight: 40 });
    press(hook, { key: "ArrowRight", shiftKey: true });
    expect(hook.result.current.pendingPoint).toEqual({ x: 24, y: 20 });
  });

  it("places at the pending point on Enter and clears it", () => {
    const hook = setup();
    press(hook, { key: "ArrowRight" });
    press(hook, { key: "ArrowUp", shiftKey: true });
    expect(press(hook, { key: "Enter" })).toBe(true);
    expect(hook.onPlace).toHaveBeenCalledWith({ x: 316, y: 421 });
    expect(hook.result.current.pendingPoint).toBeNull();
  });

  it("cancels a pending point on Escape without placing", () => {
    const hook = setup();
    press(hook, { key: "ArrowRight" });
    expect(press(hook, { key: "Escape" })).toBe(true);
    expect(hook.result.current.pendingPoint).toBeNull();
    expect(hook.onPlace).not.toHaveBeenCalled();
  });

  it("leaves Escape alone when nothing is pending, so other Escape handlers still run", () => {
    const hook = setup();
    expect(press(hook, { key: "Escape" })).toBe(false);
  });

  it("ignores keys it does not handle", () => {
    const hook = setup();
    expect(press(hook, { key: "PageDown" })).toBe(false);
    expect(press(hook, { key: " " })).toBe(false);
    expect(hook.result.current.pendingPoint).toBeNull();
  });

  it.each([
    ["another tool is armed", { activeTool: "shape" as EditorTool }],
    ["the canvas is disabled", { disabled: true }],
    ["an operation is selected", { hasSelection: true }],
  ])("does nothing when %s", (_label, overrides) => {
    const hook = setup(overrides);
    expect(press(hook, { key: "ArrowRight" })).toBe(false);
    expect(press(hook, { key: "Enter" })).toBe(false);
    expect(hook.result.current.pendingPoint).toBeNull();
    expect(hook.onPlace).not.toHaveBeenCalled();
  });

  it.each([["ctrlKey"], ["metaKey"], ["altKey"]] as const)("does nothing with %s held", (modifier) => {
    const hook = setup();
    expect(press(hook, { key: "ArrowRight", [modifier]: true })).toBe(false);
    expect(press(hook, { key: "Enter", [modifier]: true })).toBe(false);
    expect(hook.onPlace).not.toHaveBeenCalled();
  });

  it("leaves keys aimed at a control inside the stage to that control", () => {
    const hook = setup();
    expect(press(hook, { key: "ArrowRight", onChild: true })).toBe(false);
    expect(press(hook, { key: "Enter", onChild: true })).toBe(false);
    expect(hook.onPlace).not.toHaveBeenCalled();
  });

  it.each([
    ["the tool changes", { activeTool: "select" as EditorTool }],
    ["the canvas becomes disabled", { disabled: true }],
    ["an operation becomes selected", { hasSelection: true }],
    ["the page changes", { pageIndex: 1 }],
  ])("clears the pending point when %s", (_label, change) => {
    const hook = setup();
    press(hook, { key: "ArrowRight" });
    expect(hook.result.current.pendingPoint).not.toBeNull();
    hook.rerender({ ...hook.initialProps, ...change });
    expect(hook.result.current.pendingPoint).toBeNull();
  });

  it("clears the pending point on request", () => {
    const hook = setup();
    press(hook, { key: "ArrowRight" });
    act(() => hook.result.current.clearPendingPoint());
    expect(hook.result.current.pendingPoint).toBeNull();
  });
});
