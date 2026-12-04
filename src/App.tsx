import { lazy, Suspense } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { EditorProvider } from "./state/EditorProvider";
import { LandingRoute } from "./routes/LandingRoute";

// The landing page stays in the entry chunk; the editor (react-pdf, PDF.js,
// pdf-lib, fontkit) and pricing load only when their route is visited.
const EditorRoute = lazy(() => import("./routes/EditorRoute").then((module) => ({ default: module.EditorRoute })));
const PricingRoute = lazy(() => import("./routes/PricingRoute").then((module) => ({ default: module.PricingRoute })));
const PricingSuccessRoute = lazy(() =>
  import("./routes/PricingSuccessRoute").then((module) => ({ default: module.PricingSuccessRoute })),
);

export function App() {
  return (
    <ErrorBoundary>
      <BrowserRouter>
        <EditorProvider>
          <Suspense fallback={<div className="route-loading" role="status">Loading…</div>}>
            <Routes>
              <Route path="/" element={<LandingRoute />} />
              <Route path="/pdf-editor" element={<EditorRoute />} />
              <Route path="/pricing" element={<PricingRoute />} />
              <Route path="/pricing/success" element={<PricingSuccessRoute />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Suspense>
        </EditorProvider>
      </BrowserRouter>
    </ErrorBoundary>
  );
}
