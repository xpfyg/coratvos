import * as React from "react";
import * as ReactDOM from "react-dom";
import * as jsxRuntime from "react/jsx-runtime";
import * as MotionReact from "motion/react";
import * as CoraSDK from "../../sdk";

declare global {
  var __CORA_RUNTIME__:
    | {
        React: typeof React;
        ReactDOM: typeof ReactDOM;
        jsxRuntime: typeof jsxRuntime;
        MotionReact: typeof MotionReact;
        CoraSDK: typeof CoraSDK;
      }
    | undefined;
}

/**
 * Expose shared runtime modules for dynamically loaded `cora-react` marketplace packages
 * so installed apps share FocusEngine, AudioSession, DRM underlay, and React context cleanly.
 */
if (typeof globalThis !== "undefined") {
  globalThis.__CORA_RUNTIME__ = {
    React,
    ReactDOM,
    jsxRuntime,
    MotionReact,
    CoraSDK
  };
}
