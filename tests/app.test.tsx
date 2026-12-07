import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/state/EditorProvider", () => ({
  EditorProvider: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));

vi.mock("../src/routes/LandingRoute", () => ({
  LandingRoute: () => <div data-testid="landing">Landing</div>,
}));

vi.mock("../src/routes/EditorRoute", () => ({
  EditorRoute: () => <div>Editor</div>,
}));

import { App } from "../src/App";

afterEach(() => {
  window.history.replaceState({}, "", "/");
});

describe("App", () => {
  it("mounts the landing route without loading a route chunk", () => {
    render(<App />);
    expect(screen.getByTestId("landing")).toBeInTheDocument();
  });

  it("lazy-loads the editor route", async () => {
    window.history.replaceState({}, "", "/pdf-editor");
    render(<App />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading");
    expect(await screen.findByText("Editor")).toBeInTheDocument();
  });

  it("sends removed pages, such as the old pricing page, to the landing page", async () => {
    window.history.replaceState({}, "", "/pricing");
    render(<App />);
    expect(await screen.findByTestId("landing")).toBeInTheDocument();
    expect(window.location.pathname).toBe("/");
  });
});
