import type { ReactNode } from "react";

type AppShellProps = {
  header: ReactNode;
  rail: ReactNode;
  inspector?: ReactNode;
  status: ReactNode;
  children: ReactNode;
  /**
   * Wrapper around the canvas + inspector only (not header, sidebar, or status).
   * Used so high-frequency preview state does not re-render ToolRibbon.
   */
  wrapStage: (stage: ReactNode) => ReactNode;
};

export function AppShell({ header, rail, inspector, status, children, wrapStage }: AppShellProps) {
  const stage = (
    <>
      <section className="canvas-region" id="editor-canvas" aria-label="PDF editor canvas">
        {children}
      </section>
      {inspector ? (
        <aside className="inspector" id="editor-properties" aria-label="Properties">
          {inspector}
        </aside>
      ) : null}
    </>
  );

  return (
    <div className="app-shell app-shell--studio">
      <a className="skip-link" href="#editor-canvas">
        Skip to editor
      </a>
      <header className="app-header">{header}</header>
      <main className="app-main">
        <aside className="studio-sidebar" aria-label="Workspace">
          {rail}
        </aside>
        {wrapStage(stage)}
      </main>
      <footer className="status-region">{status}</footer>
    </div>
  );
}
