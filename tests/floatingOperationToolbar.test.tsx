import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FloatingOperationToolbar } from "../src/components/FloatingOperationToolbar";
import type { EditOperation, TextOperation } from "../src/types/editor";

function baseText(overrides: Partial<TextOperation> = {}): TextOperation {
  return {
    id: "t1",
    type: "text",
    pageIndex: 0,
    rect: { x: 10, y: 20, width: 60, height: 20 },
    createdAt: 1,
    text: "Hi",
    fontFamily: "Inter",
    fontSize: 16,
    color: "#112233",
    align: "left",
    ...overrides,
  };
}

function renderToolbar(operation: EditOperation, props: Partial<React.ComponentProps<typeof FloatingOperationToolbar>> = {}) {
  const onDelete = vi.fn();
  const onDuplicate = vi.fn();
  const onDone = vi.fn();
  const onLink = vi.fn();
  const onMoveToggle = vi.fn();
  const onProperties = vi.fn();
  const onUpdate = vi.fn();
  const utils = render(
    <FloatingOperationToolbar
      operation={operation}
      moveModeActive={props.moveModeActive ?? false}
      onDelete={onDelete}
      onDuplicate={onDuplicate}
      onDone={"onDone" in props ? props.onDone : onDone}
      onLink={onLink}
      onMoveToggle={onMoveToggle}
      onProperties={props.onProperties ?? onProperties}
      onUpdate={onUpdate}
    />,
  );
  return { ...utils, onDelete, onDuplicate, onDone, onLink, onMoveToggle, onProperties, onUpdate };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("FloatingOperationToolbar", () => {
  it("renders the text toolbar with all controls", () => {
    renderToolbar(baseText());
    expect(screen.getByRole("toolbar")).toHaveClass("floating-toolbar--text");
    expect(screen.getByLabelText("Bold")).toBeInTheDocument();
    expect(screen.getByLabelText("Italic")).toBeInTheDocument();
    expect(screen.getByLabelText("Text color")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Font family" })).toBeInTheDocument();
  });

  it("renders a stable contextual text toolbar with an explicit Done action", () => {
    const { onDone } = renderToolbar(baseText());
    const toolbar = screen.getByRole("toolbar", { name: "Inline edit tools" });
    expect(toolbar).toHaveClass("floating-toolbar--contextual");
    expect(toolbar).not.toHaveAttribute("data-placement");
    expect((toolbar as HTMLElement).style.left).toBe("");
    expect((toolbar as HTMLElement).style.top).toBe("");
    expect(screen.getByText("Editing text")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("ends contextual text editing when Escape is pressed from a toolbar control", () => {
    const { onDone } = renderToolbar(baseText());
    const bold = screen.getByRole("button", { name: "Bold" });
    bold.focus();

    const notPrevented = fireEvent.keyDown(bold, { key: "Escape" });

    expect(notPrevented).toBe(false);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("closes the font-size menu before ending contextual text editing", () => {
    const { onDone } = renderToolbar(baseText());
    const sizeButton = screen.getByRole("button", { name: "Font size 16" });
    fireEvent.click(sizeButton);

    const menu = screen.getByRole("menu", { name: "Font size options" });
    const firstEscapeNotPrevented = fireEvent.keyDown(menu, { key: "Escape" });

    expect(firstEscapeNotPrevented).toBe(false);
    expect(screen.queryByRole("menu", { name: "Font size options" })).toBeNull();
    expect(onDone).not.toHaveBeenCalled();

    fireEvent.keyDown(sizeButton, { key: "Escape" });
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("does not end contextual text editing when a nested font control handled Escape", () => {
    const { onDone } = renderToolbar(baseText());
    const handledEscape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    handledEscape.preventDefault();

    fireEvent(screen.getByRole("combobox", { name: "Font family" }), handledEscape);

    expect(onDone).not.toHaveBeenCalled();
  });

  it("ignores unrelated keys while contextual text editing remains active", () => {
    const { onDone } = renderToolbar(baseText());
    fireEvent.keyDown(screen.getByRole("button", { name: "Bold" }), { key: "ArrowRight" });
    expect(onDone).not.toHaveBeenCalled();
  });

  it("labels the toolbar without a Done action when text is selected but not being edited", () => {
    renderToolbar(baseText(), { onDone: undefined });
    expect(screen.getByText("Text")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
    fireEvent.keyDown(screen.getByRole("button", { name: "Bold" }), { key: "Escape" });
    expect(screen.getByRole("toolbar")).toBeInTheDocument();
  });

  it("offers a labelled Properties action", () => {
    const onProperties = vi.fn();
    renderToolbar(baseText(), { onProperties });
    const contextualProperties = screen.getByRole("button", { name: "Properties" });
    expect(contextualProperties).toHaveTextContent("Properties");
    fireEvent.click(contextualProperties);
    expect(onProperties).toHaveBeenCalledOnce();
  });

  it("toggles bold on and off with the right patch", () => {
    const { onUpdate, rerender } = renderToolbar(baseText({ bold: false }));
    fireEvent.click(screen.getByLabelText("Bold"));
    expect(onUpdate).toHaveBeenCalledWith("t1", { bold: true, fontWeight: 700 });
    rerender(
      <FloatingOperationToolbar
        operation={baseText({ bold: true })}
        moveModeActive={false}
        onDelete={vi.fn()}
        onDuplicate={vi.fn()}
        onLink={vi.fn()}
        onMoveToggle={vi.fn()}
        onProperties={vi.fn()}
        onUpdate={onUpdate}
      />,
    );
    fireEvent.click(screen.getByLabelText("Bold"));
    expect(onUpdate).toHaveBeenLastCalledWith("t1", { bold: false, fontWeight: 400 });
  });

  it("toggles italic on and off with the right patch", () => {
    const { onUpdate } = renderToolbar(baseText({ italic: true }));
    fireEvent.click(screen.getByLabelText("Italic"));
    expect(onUpdate).toHaveBeenCalledWith("t1", { italic: false, fontStyle: "normal" });
  });

  it("toggles italic from off to on", () => {
    const { onUpdate } = renderToolbar(baseText({ italic: false }));
    fireEvent.click(screen.getByLabelText("Italic"));
    expect(onUpdate).toHaveBeenCalledWith("t1", { italic: true, fontStyle: "italic" });
  });

  it("opens and closes the font-size menu and picks a size", () => {
    const { onUpdate } = renderToolbar(baseText({ fontSize: 16 }));
    const sizeButton = screen.getByLabelText("Font size 16");
    // open
    fireEvent.click(sizeButton);
    const menu = screen.getByRole("menu", { name: "Font size options" });
    expect(menu).toBeInTheDocument();
    // a standard size in the list
    fireEvent.click(within(menu).getByRole("menuitemradio", { name: "24" }));
    expect(onUpdate).toHaveBeenCalledWith(
      "t1",
      expect.objectContaining({ fontSize: 24, rect: expect.objectContaining({ height: Math.max(20, 24 * 1.3) }) }),
    );
    // menu closes after a pick
    expect(screen.queryByRole("menu", { name: "Font size options" })).toBeNull();
  });

  it("toggles the size menu closed when clicked twice", () => {
    renderToolbar(baseText());
    const sizeButton = screen.getByLabelText(/Font size/);
    fireEvent.click(sizeButton);
    expect(screen.getByRole("menu", { name: "Font size options" })).toBeInTheDocument();
    fireEvent.click(sizeButton);
    expect(screen.queryByRole("menu", { name: "Font size options" })).toBeNull();
  });

  it("injects a non-standard current font size into the options list", () => {
    renderToolbar(baseText({ fontSize: 13 }));
    fireEvent.click(screen.getByLabelText("Font size 13"));
    const menu = screen.getByRole("menu", { name: "Font size options" });
    expect(within(menu).getByRole("menuitemradio", { name: "13" })).toBeInTheDocument();
    // checked reflects the current size
    expect(within(menu).getByRole("menuitemradio", { name: "13" })).toHaveAttribute("aria-checked", "true");
  });

  it("changes the text color", () => {
    const { onUpdate } = renderToolbar(baseText());
    fireEvent.change(screen.getByLabelText("Text color"), { target: { value: "#ff8800" } });
    expect(onUpdate).toHaveBeenCalledWith("t1", { color: "#ff8800" });
  });

  it("rounds the displayed font size", () => {
    renderToolbar(baseText({ fontSize: 15.6 }));
    expect(screen.getByLabelText("Font size 16")).toBeInTheDocument();
  });

  it("applies a picked font family, closing the size menu when the picker takes focus", () => {
    const { onUpdate } = renderToolbar(baseText());
    fireEvent.click(screen.getByLabelText("Font size 16"));
    const picker = screen.getByRole("combobox", { name: "Font family" });
    fireEvent.focus(picker);
    expect(screen.queryByRole("menu", { name: "Font size options" })).toBeNull();
    fireEvent.change(picker, { target: { value: "Courier" } });
    expect(onUpdate).toHaveBeenCalledWith("t1", { fontFamily: "Courier" });
  });

  describe("non-text operation", () => {
    const whiteout: EditOperation = {
      id: "w1", type: "whiteout", pageIndex: 0,
      rect: { x: 0, y: 0, width: 10, height: 10 }, createdAt: 1, color: "#000",
    };

    it("renders only the common buttons (no text controls)", () => {
      renderToolbar(whiteout);
      expect(screen.queryByLabelText("Bold")).toBeNull();
      expect(screen.queryByRole("combobox", { name: "Font family" })).toBeNull();
      expect(screen.getByLabelText("Add link")).toBeInTheDocument();
      expect(screen.getByRole("toolbar")).not.toHaveClass("floating-toolbar--text");
      expect(screen.getByText("whiteout")).toBeInTheDocument();
    });

    it("fires link, duplicate, delete and move-toggle", () => {
      const { onLink, onDuplicate, onDelete, onMoveToggle } = renderToolbar(whiteout);
      fireEvent.click(screen.getByLabelText("Add link"));
      expect(onLink).toHaveBeenCalledWith(whiteout);
      fireEvent.click(screen.getByLabelText("Duplicate"));
      expect(onDuplicate).toHaveBeenCalledWith(whiteout);
      fireEvent.click(screen.getByLabelText("Delete"));
      expect(onDelete).toHaveBeenCalledWith("w1");
      fireEvent.click(screen.getByLabelText("Move"));
      expect(onMoveToggle).toHaveBeenCalledTimes(1);
    });

    it("shows the active move-mode title and pressed state", () => {
      renderToolbar(whiteout, { moveModeActive: true });
      const move = screen.getByLabelText("Move");
      expect(move).toHaveAttribute("aria-pressed", "true");
      expect(move).toHaveAttribute("title", expect.stringContaining("Move mode on"));
    });
  });

  describe("shape operation", () => {
    function shape(overrides: Partial<Extract<EditOperation, { type: "shape" }>> = {}): EditOperation {
      return {
        id: "s1", type: "shape", kind: "rectangle", pageIndex: 0,
        rect: { x: 0, y: 0, width: 80, height: 40 }, createdAt: 1,
        stroke: "#ef4444", fill: "transparent", strokeWidth: 2, ...overrides,
      };
    }

    it("renders stroke/fill/width controls (no text controls)", () => {
      renderToolbar(shape());
      expect(screen.queryByLabelText("Bold")).toBeNull();
      expect(screen.getByLabelText("Border color")).toBeInTheDocument();
      expect(screen.getByLabelText("Fill color")).toBeInTheDocument();
      expect(screen.getByLabelText("No fill")).toBeInTheDocument();
      expect(screen.getByLabelText("Border width")).toBeInTheDocument();
    });

    it("updates the stroke color", () => {
      const { onUpdate } = renderToolbar(shape());
      fireEvent.change(screen.getByLabelText("Border color"), { target: { value: "#00ff00" } });
      expect(onUpdate).toHaveBeenCalledWith("s1", { stroke: "#00ff00" });
    });

    it("updates the fill color", () => {
      const { onUpdate } = renderToolbar(shape());
      fireEvent.change(screen.getByLabelText("Fill color"), { target: { value: "#0000ff" } });
      expect(onUpdate).toHaveBeenCalledWith("s1", { fill: "#0000ff" });
    });

    it("shows a transparent fill as white and marks No fill pressed", () => {
      renderToolbar(shape({ fill: "transparent" }));
      expect((screen.getByLabelText("Fill color") as HTMLInputElement).value).toBe("#ffffff");
      expect(screen.getByLabelText("No fill")).toHaveAttribute("aria-pressed", "true");
    });

    it("reflects a concrete fill and lets No fill clear it", () => {
      const { onUpdate } = renderToolbar(shape({ fill: "#ffcc00" }));
      expect((screen.getByLabelText("Fill color") as HTMLInputElement).value).toBe("#ffcc00");
      expect(screen.getByLabelText("No fill")).toHaveAttribute("aria-pressed", "false");
      fireEvent.click(screen.getByLabelText("No fill"));
      expect(onUpdate).toHaveBeenCalledWith("s1", { fill: "transparent" });
    });

    it("updates the border width", () => {
      const { onUpdate } = renderToolbar(shape());
      fireEvent.change(screen.getByLabelText("Border width"), { target: { value: "6" } });
      expect(onUpdate).toHaveBeenCalledWith("s1", { strokeWidth: 6 });
    });
  });

  it("stops propagation on click and pointerdown", () => {
    renderToolbar(baseText());
    const toolbar = screen.getByRole("toolbar");
    const clickHandled = fireEvent.click(toolbar);
    const pdHandled = fireEvent.pointerDown(toolbar);
    expect(clickHandled).toBe(true);
    expect(pdHandled).toBe(true);
  });
});
