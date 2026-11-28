import React from "react";
import { SystemRoot } from "./system/SystemRoot";
import { devExternalApps, systemApps } from "./appCatalog";

export const App: React.FC = () => <SystemRoot systemApps={systemApps} devExternalApps={devExternalApps} />;
