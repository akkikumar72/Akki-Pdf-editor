import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-pdf", async () => {
  const { useEffect } = await import("react");
  return {
    Document: ({ children, onLoadSuccess }: { children?: ReactNode; onLoadSuccess?: () => void }) => {
      useEffect(() => onLoadSuccess?.(), [onLoadSuccess]);
      return <div>{children}</div>;
    },
    Page: (_props: Record<string, unknown>) => <div data-testid="pdf-page" />,
    pdfjs: { GlobalWorkerOptions: {} },
  };
});

import { PageRail } from "../src/components/PageRail";

describe("PageRail", () => {
  it("renders thumbnails, marks the active page, and fires onSelect", () => {
    const onSelect = vi.fn();
    render(
      <PageRail
        activePage={1}
        pageCount={3}
        pdfBytes={new Uint8Array([1, 2, 3])}
        onSelect={onSelect}
      />,
    );

    expect(screen.getByText("Pages")).toBeInTheDocument();
    expect(document.querySelector(".panel-heading strong")?.textContent).toBe("3");

    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(3);

    // active page (index 1) has aria-current="page", others do not (covers ternary)
    expect(buttons[1]).toHaveAttribute("aria-current", "page");
    expect(buttons[0]).not.toHaveAttribute("aria-current");
    expect(buttons[2]).not.toHaveAttribute("aria-current");

    expect(screen.getAllByTestId("pdf-page")).toHaveLength(3);

    fireEvent.click(buttons[2]);
    expect(onSelect).toHaveBeenCalledWith(2);
  });
});

describe("PageRail page actions", () => {
  const renderRail = (props: Partial<Parameters<typeof PageRail>[0]> = {}) =>
    render(
      <PageRail activePage={0} pageCount={3} pdfBytes={new Uint8Array([1])} onSelect={vi.fn()} {...props} />,
    );

  it("moves a page up or down and duplicates it, with no move past either end", () => {
    const onMovePage = vi.fn();
    const onDuplicatePage = vi.fn();
    const onSelect = vi.fn();
    renderRail({ onMovePage, onDuplicatePage, onSelect });

    expect(screen.getByRole("button", { name: "Move page 1 up" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Move page 3 down" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Move page 1 down" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Move page 3 up" })).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: "Move page 2 up" }));
    expect(onMovePage).toHaveBeenLastCalledWith(1, 0);
    fireEvent.click(screen.getByRole("button", { name: "Move page 2 down" }));
    expect(onMovePage).toHaveBeenLastCalledWith(1, 2);
    fireEvent.click(screen.getByRole("button", { name: "Duplicate page 3" }));
    expect(onDuplicatePage).toHaveBeenCalledWith(2);
    // Page actions do not also navigate to the page.
    expect(onSelect).not.toHaveBeenCalled();

    expect(screen.getAllByTestId("pdf-page")).toHaveLength(3);
  });

  it("disables every page action while the document is busy", () => {
    renderRail({ onMovePage: vi.fn(), onDuplicatePage: vi.fn(), disabled: true });
    const actions = screen.getAllByRole("button", { name: /^(Move|Duplicate) page/ });
    expect(actions).toHaveLength(9);
    for (const action of actions) expect(action).toBeDisabled();
  });

  it("offers only the actions it has a handler for", () => {
    const { unmount } = renderRail({ onDuplicatePage: vi.fn() });
    expect(screen.getAllByRole("button", { name: /^Duplicate page/ })).toHaveLength(3);
    expect(screen.queryByRole("button", { name: /^Move page/ })).toBeNull();
    unmount();

    renderRail({ onMovePage: vi.fn() });
    expect(screen.getAllByRole("button", { name: /^Move page/ })).toHaveLength(6);
    expect(screen.queryByRole("button", { name: /^Duplicate page/ })).toBeNull();
  });
});

describe("PageRail thumbnail rendering", () => {
  type Callback = (entries: Array<{ isIntersecting: boolean; target: Element }>, observer: unknown) => void;
  const observers: Array<{ callback: Callback; observed: Set<Element>; disconnected: boolean }> = [];

  beforeEach(() => {
    observers.length = 0;
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observed = new Set<Element>();
        disconnected = false;
        constructor(public callback: Callback) {
          observers.push(this);
        }
        observe(target: Element) {
          this.observed.add(target);
        }
        unobserve(target: Element) {
          this.observed.delete(target);
        }
        disconnect() {
          this.disconnected = true;
        }
      },
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders only thumbnails that came near the rail's visible area, keeping the others' place", () => {
    const { unmount, container, rerender } = render(
      <PageRail
        activePage={0}
        pageCount={4}
        pdfBytes={new Uint8Array([1])}
        pageSizes={[{ width: 612, height: 792 }, { width: 792, height: 612 }]}
        onSelect={vi.fn()}
      />,
    );
    const [observer] = observers;
    const placeholders = () => [...container.querySelectorAll<HTMLElement>(".thumbnail-placeholder")];
    expect(screen.queryAllByTestId("pdf-page")).toHaveLength(0);
    expect(placeholders().map((node) => node.style.height)).toEqual(["140px", "83px", "140px", "140px"]);

    const buttons = screen.getAllByRole("button");
    expect(observer.observed.size).toBe(4);
    act(() => observer.callback([{ isIntersecting: true, target: buttons[0] }, { isIntersecting: true, target: buttons[1] }], observer));
    expect(screen.getAllByTestId("pdf-page")).toHaveLength(2);
    expect(observer.observed.has(buttons[0])).toBe(false);

    // Seeing the same pages again changes nothing; a removed thumbnail stops being watched.
    act(() => observer.callback([{ isIntersecting: true, target: buttons[1] }], observer));
    const detached = document.createElement("button");
    observer.observed.add(detached);
    act(() => observer.callback([{ isIntersecting: false, target: detached }], observer));
    expect(observer.observed.has(detached)).toBe(false);
    // A thumbnail scrolled out of reach but still in the rail keeps being watched.
    act(() => observer.callback([{ isIntersecting: false, target: buttons[3] }], observer));
    expect(observer.observed.has(buttons[3])).toBe(true);
    expect(screen.getAllByTestId("pdf-page")).toHaveLength(2);

    // New bytes: shown thumbnails wait for the new document before rendering again.
    rerender(
      <PageRail activePage={0} pageCount={4} pdfBytes={new Uint8Array([2])} onSelect={vi.fn()} />,
    );
    expect(screen.getAllByTestId("pdf-page")).toHaveLength(2);

    unmount();
    expect(observer.disconnected).toBe(true);
  });
});
