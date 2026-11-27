import React from "react";
import { SystemRoot } from "./system/SystemRoot";
import { appRegistry } from "./apps/registry";

export const App: React.FC = () => <SystemRoot apps={appRegistry} />;
