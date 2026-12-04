import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { ToolHub } from "../components/ToolHub";
import { useEditor } from "../state/editorContext";

export const EDITOR_PREFETCH_DELAY_MS = 1_000;

export function LandingRoute() {
  const editor = useEditor();
  const navigate = useNavigate();
  const { refreshRecentSessions } = editor;

  useEffect(() => {
    void refreshRecentSessions();
  }, [refreshRecentSessions]);

  // Warm the editor chunks once the landing page has settled, so opening a
  // PDF does not wait on the network.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      // A failed prefetch (offline) is harmless: navigation imports again.
      /* v8 ignore next */
      void Promise.all([import("./EditorRoute"), import("../engine/pdfEngine")]).catch(() => undefined);
    }, EDITOR_PREFETCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <ToolHub
      isBusy={editor.isBusy}
      status={editor.status}
      recentSessions={editor.recentSessions}
      onBlank={async () => {
        if (await editor.openBlank()) navigate("/pdf-editor");
      }}
      onClearSessions={editor.clearSavedSessions}
      onDeleteSession={editor.removeSavedSession}
      onOpen={async (file) => {
        if (await editor.openFile(file)) navigate("/pdf-editor");
      }}
      onResume={async (id) => {
        if (await editor.resumeSession(id)) navigate("/pdf-editor");
      }}
    />
  );
}
