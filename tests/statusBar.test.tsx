import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { StatusBar } from "../src/components/StatusBar";

describe("StatusBar", () => {
  it("renders busy state with a loader and page count", () => {
    const { container } = render(
      <StatusBar
        documentName="report.pdf"
        isBusy
        operationCount={3}
        pageIndex={0}
        pageCount={5}
        scale={1.234}
        status="Working"
      />,
    );

    expect(screen.getByText("Working")).toBeInTheDocument();
    expect(screen.getByText("report.pdf")).toBeInTheDocument();
    expect(screen.getByText("Page 1/5")).toBeInTheDocument();
    expect(screen.getByText("3 edits")).toBeInTheDocument();
    expect(screen.getByText("123%")).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "Source repository" })[0]).toHaveAttribute(
      "href",
      "https://github.com/akkikumar72/Akki-Pdf-editor",
    );
    expect(screen.getByText("Legal")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Licence" })).toHaveAttribute("href", "/LICENSE.txt");
    expect(screen.getByRole("link", { name: "Third-party notices" })).toHaveAttribute(
      "href",
      "/THIRD_PARTY_NOTICES.txt",
    );
    expect(container.querySelector(".spin")).toBeInTheDocument();
  });

  it("shows Selected N objects while a multi-selection exists", () => {
    render(
      <StatusBar
        isBusy={false}
        operationCount={2}
        pageIndex={0}
        pageCount={1}
        scale={1}
        selectedCount={2}
        status="Ready"
      />,
    );
    expect(screen.getByText("Selected 2 objects")).toBeInTheDocument();
    expect(screen.queryByText("Ready")).not.toBeInTheDocument();
  });

  it("shows Moving N objects while a group drag is live, beating the selection readout", () => {
    render(
      <StatusBar
        isBusy={false}
        movingCount={3}
        operationCount={3}
        pageIndex={0}
        pageCount={1}
        scale={1}
        selectedCount={3}
        status="Ready"
      />,
    );
    expect(screen.getByText("Moving 3 objects")).toBeInTheDocument();
  });

  it("keeps the plain status for a single selection", () => {
    render(
      <StatusBar
        isBusy={false}
        movingCount={1}
        operationCount={1}
        pageIndex={0}
        pageCount={1}
        scale={1}
        selectedCount={1}
        status="Ready"
      />,
    );
    expect(screen.getByText("Ready")).toBeInTheDocument();
  });

  it("renders idle state, no document, and no pages", () => {
    const { container } = render(
      <StatusBar isBusy={false} operationCount={0} pageIndex={0} pageCount={0} scale={1} status="Ready" />,
    );

    expect(screen.getByText("Ready")).toBeInTheDocument();
    expect(screen.getByText("No document")).toBeInTheDocument();
    expect(screen.getByText("Page -")).toBeInTheDocument();
    expect(screen.getByText("0 edits")).toBeInTheDocument();
    expect(screen.getByText("100%")).toBeInTheDocument();
    expect(container.querySelector(".spin")).not.toBeInTheDocument();
  });
});

describe("StatusBar page navigation", () => {
  function renderNav(overrides: { isBusy?: boolean; pageIndex?: number; pageCount?: number } = {}) {
    const onSelectPage = vi.fn();
    const view = render(
      <StatusBar
        isBusy={overrides.isBusy ?? false}
        operationCount={0}
        pageIndex={overrides.pageIndex ?? 1}
        pageCount={overrides.pageCount ?? 5}
        scale={1}
        status="Ready"
        onSelectPage={onSelectPage}
      />,
    );
    const input = screen.getByRole("textbox", { name: "Current page" }) as HTMLInputElement;
    return { ...view, onSelectPage, input };
  }

  it("replaces the page readout with controls", () => {
    const { input } = renderNav();
    expect(screen.getByRole("group", { name: "Page navigation" })).toBeInTheDocument();
    expect(input.value).toBe("2");
    expect(screen.getByText("/ 5")).toBeInTheDocument();
    expect(screen.queryByText("Page 2/5")).not.toBeInTheDocument();
  });

  it("keeps the plain readout when the document has no pages", () => {
    const onSelectPage = vi.fn();
    render(
      <StatusBar isBusy={false} operationCount={0} pageIndex={0} pageCount={0} scale={1} status="Ready" onSelectPage={onSelectPage} />,
    );
    expect(screen.getByText("Page -")).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Page navigation" })).not.toBeInTheDocument();
  });

  it("moves to the previous and next page", () => {
    const { onSelectPage } = renderNav({ pageIndex: 2 });
    fireEvent.click(screen.getByRole("button", { name: "Previous page" }));
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(onSelectPage.mock.calls).toEqual([[1], [3]]);
  });

  it("disables Previous on the first page and Next on the last", () => {
    const { rerender, onSelectPage } = renderNav({ pageIndex: 0 });
    expect(screen.getByRole("button", { name: "Previous page" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Next page" })).toBeEnabled();
    rerender(
      <StatusBar isBusy={false} operationCount={0} pageIndex={4} pageCount={5} scale={1} status="Ready" onSelectPage={onSelectPage} />,
    );
    expect(screen.getByRole("button", { name: "Previous page" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Next page" })).toBeDisabled();
  });

  it("disables every control while busy", () => {
    const { input } = renderNav({ isBusy: true, pageIndex: 2 });
    expect(screen.getByRole("button", { name: "Previous page" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Next page" })).toBeDisabled();
    expect(input).toBeDisabled();
  });

  it("disables the page field for a single-page document", () => {
    const { input } = renderNav({ pageIndex: 0, pageCount: 1 });
    expect(input).toBeDisabled();
    expect(screen.getByRole("button", { name: "Previous page" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Next page" })).toBeDisabled();
  });

  it("jumps to a typed page on Enter", () => {
    const { input, onSelectPage } = renderNav();
    input.focus();
    fireEvent.change(input, { target: { value: "4" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSelectPage).toHaveBeenCalledWith(3);
  });

  it("jumps to a typed page on blur", () => {
    const { input, onSelectPage } = renderNav();
    input.focus();
    fireEvent.change(input, { target: { value: "5" } });
    fireEvent.blur(input);
    expect(onSelectPage).toHaveBeenCalledWith(4);
  });

  it.each(["9", "0", "abc", ""])("resets an invalid entry %j to the current page", (value) => {
    const { input, onSelectPage } = renderNav();
    input.focus();
    fireEvent.change(input, { target: { value } });
    expect(input.value).toBe(value);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSelectPage).not.toHaveBeenCalled();
    expect(input.value).toBe("2");
  });

  it("does not re-select the page that is already shown", () => {
    const { input, onSelectPage } = renderNav();
    input.focus();
    fireEvent.change(input, { target: { value: " 2 " } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSelectPage).not.toHaveBeenCalled();
    expect(input.value).toBe("2");
  });

  it("leaves focus alone without a change", () => {
    const { input, onSelectPage } = renderNav();
    input.focus();
    fireEvent.blur(input);
    fireEvent.keyDown(input, { key: "a" });
    expect(onSelectPage).not.toHaveBeenCalled();
    expect(input.value).toBe("2");
  });

  it("discards the draft and leaves the field on Escape", () => {
    const { input, onSelectPage } = renderNav();
    input.focus();
    fireEvent.change(input, { target: { value: "4" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onSelectPage).not.toHaveBeenCalled();
    expect(input.value).toBe("2");
    expect(input).not.toHaveFocus();
  });

  it("follows the current page from outside while not editing", () => {
    const { rerender, input, onSelectPage } = renderNav();
    rerender(
      <StatusBar isBusy={false} operationCount={0} pageIndex={3} pageCount={5} scale={1} status="Ready" onSelectPage={onSelectPage} />,
    );
    expect(input.value).toBe("4");
  });
});
