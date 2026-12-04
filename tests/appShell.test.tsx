import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { AppShell } from "../src/components/AppShell";

const passThrough = (stage: ReactNode) => stage;

describe("AppShell", () => {
  it("renders all regions and children", () => {
    render(
      <AppShell
        wrapStage={passThrough}
        header={<div>HEADER</div>}
        rail={<div>RAIL</div>}
        inspector={<div>INSPECTOR</div>}
        status={<div>STATUS</div>}
      >
        <div>CANVAS</div>
      </AppShell>,
    );

    expect(screen.getByText("HEADER")).toBeInTheDocument();
    expect(screen.getByText("RAIL")).toBeInTheDocument();
    expect(screen.getByText("INSPECTOR")).toBeInTheDocument();
    expect(screen.getByText("STATUS")).toBeInTheDocument();
    expect(screen.getByText("CANVAS")).toBeInTheDocument();
    expect(screen.getByText("Skip to editor")).toHaveAttribute("href", "#editor-canvas");
  });

  it("renders without the optional inspector", () => {
    render(
      <AppShell wrapStage={passThrough} header={<div>HEADER</div>} rail={<div>RAIL</div>} status={<div>STATUS</div>}>
        <div>CANVAS</div>
      </AppShell>,
    );

    expect(screen.getByText("CANVAS")).toBeInTheDocument();
    expect(screen.queryByRole("complementary", { name: "Properties" })).not.toBeInTheDocument();
  });

  it("wrapStage wraps canvas + inspector but not header, rail, or status", () => {
    render(
      <AppShell
        wrapStage={(stage) => <div data-testid="stage-wrap">{stage}</div>}
        header={<div>HEADER</div>}
        rail={<div>RAIL</div>}
        inspector={<div>INSPECTOR</div>}
        status={<div>STATUS</div>}
      >
        <div>CANVAS</div>
      </AppShell>,
    );

    const wrap = screen.getByTestId("stage-wrap");
    expect(wrap).toContainElement(screen.getByText("CANVAS"));
    expect(wrap).toContainElement(screen.getByText("INSPECTOR"));
    expect(wrap).not.toContainElement(screen.getByText("HEADER"));
    expect(wrap).not.toContainElement(screen.getByText("RAIL"));
    expect(wrap).not.toContainElement(screen.getByText("STATUS"));
  });
});

it("reserves the studio sidebar for tools while keeping the canvas landmark", () => {
  render(
    <AppShell wrapStage={passThrough} header={<div>Header</div>} rail={<div>Tools</div>} status={<div>Status</div>}>
      <div>Page</div>
    </AppShell>,
  );
  expect(screen.getByRole("complementary", { name: "Workspace" })).toHaveTextContent("Tools");
  expect(screen.getByRole("region", { name: "PDF editor canvas" })).toHaveTextContent("Page");
});
