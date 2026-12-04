import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ToolRibbon } from "../src/components/ToolRibbon";
import type { EditHistoryEntry } from "../src/state/editModel";

function makeProps(overrides: Partial<React.ComponentProps<typeof ToolRibbon>> = {}) {
  return {
    canRedo: true,
    canUndo: true,
    disabled: false,
    documentName: "sample-invoice.pdf",
    historyEntries: [] as EditHistoryEntry[],
    scale: 1,
    selectedIds: ["sel-1"],
    onExport: vi.fn(),
    onFit: vi.fn(),
    onDeletePage: vi.fn(),
    onFindReplace: vi.fn(),
    onHome: vi.fn(),
    onInsertPage: vi.fn(),
    onRedo: vi.fn(),
    onRemove: vi.fn(),
    onRestoreHistory: vi.fn(),
    onRotate: vi.fn(),
    onRotatePage: vi.fn(),
    onUndo: vi.fn(),
    onZoomIn: vi.fn(),
    onZoomOut: vi.fn(),
    ...overrides,
  };
}

function entry(id: string, ts: number, ops = 1): EditHistoryEntry {
  return { id, label: `Entry ${id}`, timestamp: ts, operations: Array.from({ length: ops }, () => ({}) as never) };
}

describe("ToolRibbon", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows the current document filename", () => {
    render(<ToolRibbon {...makeProps({ documentName: "client-contract.pdf" })} />);
    expect(screen.getByText("client-contract.pdf").closest(".tool-ribbon__filename")).toHaveAttribute(
      "title",
      "client-contract.pdf",
    );
  });

  it("keeps Properties out of the document bar", () => {
    render(<ToolRibbon {...makeProps()} />);
    expect(screen.queryByRole("button", { name: "Properties" })).not.toBeInTheDocument();
  });

  it("renders zoom readout and fires home/zoom/rotate/insert/delete handlers", () => {
    const props = makeProps({ scale: 1.25 });
    render(<ToolRibbon {...props} />);
    expect(screen.getByText("125%")).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText("Akkivo home"));
    expect(props.onHome).toHaveBeenCalled();

    fireEvent.click(screen.getByTitle("Zoom in"));
    expect(props.onZoomIn).toHaveBeenCalled();
    fireEvent.click(screen.getByTitle("Zoom out"));
    expect(props.onZoomOut).toHaveBeenCalled();
    fireEvent.click(screen.getByTitle("Rotate view"));
    expect(props.onRotate).toHaveBeenCalled();
    fireEvent.click(screen.getByTitle("Rotate page permanently"));
    expect(props.onRotatePage).toHaveBeenCalled();
    fireEvent.click(screen.getByTitle("Insert blank page after current page"));
    expect(props.onInsertPage).toHaveBeenCalled();
    fireEvent.click(screen.getByTitle("Delete current page"));
    expect(props.onDeletePage).toHaveBeenCalled();
  });

  it("fires onFindReplace from the Find & replace button", () => {
    const props = makeProps();
    render(<ToolRibbon {...props} />);
    fireEvent.click(screen.getByTitle("Find & replace"));
    expect(props.onFindReplace).toHaveBeenCalled();
  });

  it("fires undo/redo/remove when enabled", () => {
    const props = makeProps();
    render(<ToolRibbon {...props} />);
    fireEvent.click(screen.getByTitle("Undo"));
    expect(props.onUndo).toHaveBeenCalled();
    fireEvent.click(screen.getByTitle("Redo"));
    expect(props.onRedo).toHaveBeenCalled();
    fireEvent.click(screen.getByTitle("Remove selected"));
    expect(props.onRemove).toHaveBeenCalled();
  });

  it("disables undo/redo/remove based on canUndo/canRedo/selectedIds", () => {
    render(<ToolRibbon {...makeProps({ canUndo: false, canRedo: false, selectedIds: [] })} />);
    expect(screen.getByTitle("Undo")).toBeDisabled();
    expect(screen.getByTitle("Redo")).toBeDisabled();
    expect(screen.getByTitle("Remove selected")).toBeDisabled();
    expect(screen.getByTitle("Undo history")).toBeDisabled();
  });

  it("disables every control when disabled is true", () => {
    render(<ToolRibbon {...makeProps({ disabled: true })} />);
    expect(screen.getByTitle("Zoom in")).toBeDisabled();
    expect(screen.getByTitle("Undo")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Fit page" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Download PDF" })).toBeDisabled();
  });

  describe("export", () => {
    it("downloads the edited PDF from the primary button", () => {
      const props = makeProps();
      render(<ToolRibbon {...props} />);
      fireEvent.click(screen.getByRole("button", { name: "Download PDF" }));
      expect(props.onExport).toHaveBeenCalledWith("pdf");
    });

    it("exports a chosen format and resets the select", () => {
      const props = makeProps();
      render(<ToolRibbon {...props} />);
      const select = screen.getByLabelText("Export format") as HTMLSelectElement;
      fireEvent.change(select, { target: { value: "csv" } });
      expect(props.onExport).toHaveBeenCalledWith("csv");
      expect(select.value).toBe("");
    });

    it("ignores the empty export selection", () => {
      const props = makeProps();
      render(<ToolRibbon {...props} />);
      const select = screen.getByLabelText("Export format") as HTMLSelectElement;
      fireEvent.change(select, { target: { value: "" } });
      expect(props.onExport).not.toHaveBeenCalled();
    });
  });

  describe("history dialog", () => {
    it("opens, lists entries newest-first, and shows the newest selected by default", () => {
      const entries = [entry("a", 1000, 0), entry("b", 2000, 2)];
      const props = makeProps({ historyEntries: entries });
      render(<ToolRibbon {...props} />);

      fireEvent.click(screen.getByTitle("Undo history"));
      const dialog = screen.getByRole("dialog");
      const radios = within(dialog).getAllByRole("radio") as HTMLInputElement[];
      // Reversed: newest "b" first and checked.
      expect(radios[0].checked).toBe(true);
      expect(within(dialog).getByText("Entry b")).toBeInTheDocument();
      expect(within(dialog).getByText("2 edits before this change")).toBeInTheDocument();
    });

    it("selects a different entry then reverts it", () => {
      const entries = [entry("a", 1000), entry("b", 2000)];
      const props = makeProps({ historyEntries: entries });
      render(<ToolRibbon {...props} />);

      fireEvent.click(screen.getByTitle("Undo history"));
      const dialog = screen.getByRole("dialog");
      const radios = within(dialog).getAllByRole("radio");
      // radios[1] corresponds to the older "a" entry.
      fireEvent.click(radios[1]);
      fireEvent.click(within(dialog).getByRole("button", { name: /Revert selected/ }));
      expect(props.onRestoreHistory).toHaveBeenCalledWith("a");
      // Dialog closes after revert.
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it("shows an empty message and a disabled revert when there is no history", () => {
      render(<ToolRibbon {...makeProps({ historyEntries: [] })} />);
      fireEvent.click(screen.getByTitle("Undo history"));
      expect(screen.getByText("No edit history yet.")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Revert selected/ })).toBeDisabled();
    });

    it("closes via the Cancel button", () => {
      render(<ToolRibbon {...makeProps({ historyEntries: [entry("a", 1)] })} />);
      fireEvent.click(screen.getByTitle("Undo history"));
      fireEvent.click(screen.getByRole("button", { name: /Cancel/ }));
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it("closes via the X button", () => {
      render(<ToolRibbon {...makeProps({ historyEntries: [entry("a", 1)] })} />);
      fireEvent.click(screen.getByTitle("Undo history"));
      fireEvent.click(screen.getByTitle("Close history"));
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it("closes when the backdrop is clicked but not when the dialog body is clicked", () => {
      render(<ToolRibbon {...makeProps({ historyEntries: [entry("a", 1)] })} />);
      fireEvent.click(screen.getByTitle("Undo history"));
      const dialog = screen.getByRole("dialog");
      // Click inside the dialog: stopPropagation keeps it open.
      fireEvent.click(dialog);
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      // Click the backdrop: closes.
      const backdrop = dialog.parentElement as HTMLElement;
      fireEvent.click(backdrop);
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it("closes with Escape and returns focus to the history button", () => {
      const { container } = render(<ToolRibbon {...makeProps({ historyEntries: [entry("a", 1)] })} />);
      const root = container.firstChild as HTMLElement;
      const historyButton = screen.getByTitle("Undo history");
      fireEvent.click(historyButton);
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      fireEvent.keyDown(root, { key: "Escape" });
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(document.activeElement).toBe(historyButton);
    });

    it("ignores non-Escape keys and Escape with nothing open", () => {
      const { container } = render(<ToolRibbon {...makeProps({ historyEntries: [entry("a", 1)] })} />);
      const root = container.firstChild as HTMLElement;
      fireEvent.keyDown(root, { key: "Escape" });
      fireEvent.click(screen.getByTitle("Undo history"));
      fireEvent.keyDown(root, { key: "Enter" });
      expect(screen.getByRole("dialog")).toBeInTheDocument();
    });
  });
});

it("provides a studio header with fit and download actions", () => {
  const props = makeProps();
  render(<ToolRibbon {...props} />);
  expect(screen.queryByRole("toolbar", { name: "Editing tools" })).toBeNull();
  expect(screen.getByText("PDF studio")).toBeInTheDocument();
  expect(screen.getByText("Local workspace")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Fit page" }));
  expect(props.onFit).toHaveBeenCalledOnce();
});
