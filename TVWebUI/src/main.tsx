import React from "react";
import ReactDOM from "react-dom/client";
import "./system/apps/coraRuntimeGlobals";
import { App } from "./App";
import "./system/theme/tokens.css";
import "./system/theme/base.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
