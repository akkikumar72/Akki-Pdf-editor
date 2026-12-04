import { lazy, Suspense } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { EditorProvider } from "./state/EditorProvider";
import { LandingRoute } from "./routes/LandingRoute";

// The landing page stays in the entry chunk; the editor (react-pdf, PDF.js,
// pdf-lib, fontkit) loads only when its route is visited.
const EditorRoute = lazy(() => import("./routes/EditorRoute").then((module) => ({ default: module.EditorRoute })));

export function App() {
  return (
    <ErrorBoundary>
      <BrowserRouter>
        <EditorProvider>
          <Suspense fallback={<div className="route-loading" role="status">Loading…</div>}>
            <Routes>
              <Route path="/" element={<LandingRoute />} />
              <Route path="/pdf-editor" element={<EditorRoute />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Suspense>
        </EditorProvider>
      </BrowserRouter>
    </ErrorBoundary>
  );
}
