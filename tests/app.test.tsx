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

vi.mock("../src/routes/PricingRoute", () => ({
  PricingRoute: () => <div data-testid="pricing">Pricing</div>,
}));

vi.mock("../src/routes/PricingSuccessRoute", () => ({
  PricingSuccessRoute: () => <div data-testid="pricing-success">Pricing success</div>,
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

  it("mounts the pricing route directly", async () => {
    window.history.replaceState({}, "", "/pricing");
    render(<App />);
    expect(await screen.findByTestId("pricing")).toBeInTheDocument();
  });

  it("mounts the Polar return route directly", async () => {
    window.history.replaceState({}, "", "/pricing/success");
    render(<App />);
    expect(await screen.findByTestId("pricing-success")).toBeInTheDocument();
  });
});
