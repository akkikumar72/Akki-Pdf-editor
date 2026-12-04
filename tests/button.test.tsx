import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Button } from "../src/components/ui/button";

describe("Button", () => {
  it("renders a native button by default", () => {
    render(<Button>Hello</Button>);
    const btn = screen.getByRole("button", { name: "Hello" });
    expect(btn.tagName).toBe("BUTTON");
    expect(btn).toHaveClass("button");
  });

  it("appends a caller className after the variant classes", () => {
    render(
      <Button variant="quiet" size="sm" className="extra">
        Delete
      </Button>,
    );
    expect(screen.getByRole("button", { name: "Delete" })).toHaveAttribute(
      "class",
      "button button--quiet button--sm extra",
    );
  });

  it.each([
    ["primary", "button--primary"],
    ["quiet", "button--quiet"],
  ] as const)("applies the %s variant class", (variant, expectedClass) => {
    render(<Button variant={variant}>v</Button>);
    const btn = screen.getByRole("button");
    expect(btn).toHaveClass("button");
    expect(btn).toHaveClass(expectedClass);
  });

  it("applies the sm size class", () => {
    render(<Button size="sm">s</Button>);
    const btn = screen.getByRole("button");
    expect(btn).toHaveClass("button");
    expect(btn).toHaveClass("button--sm");
  });
});
