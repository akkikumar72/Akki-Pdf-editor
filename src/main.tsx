import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
// Pricing styles stay in the entry bundle, first, so their cascade order matches
// main's single bundle: lazy-loading them after app.css would let them win ties.
import "./styles/pricing.css";
import "./styles/tokens.css";
import "../tokens.css";
import "./styles/app.css";
import "./styles/studio.css";
import "react-pdf/dist/Page/AnnotationLayer.css";
import "react-pdf/dist/Page/TextLayer.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
