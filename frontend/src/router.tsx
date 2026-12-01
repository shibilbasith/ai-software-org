import { createBrowserRouter } from "react-router";
import { RouteError } from "@/components/RouteError";
import Shell from "@/layouts/Shell";

const page = (load: () => Promise<{ default: React.ComponentType }>) => () => load().then((m) => ({ Component: m.default }));

export const router = createBrowserRouter([
  // Full-screen live view of the team, outside the normal layout.
  { path: "/live", lazy: page(() => import("@/pages/LiveTeam")), ErrorBoundary: RouteError, HydrateFallback: () => null },
  {
    path: "/",
    Component: Shell,
    ErrorBoundary: RouteError,
    HydrateFallback: () => null,
    children: [
      {
        ErrorBoundary: RouteError,
        children: [
          { index: true, lazy: page(() => import("@/pages/Overview")) },
          { path: "approvals", lazy: page(() => import("@/pages/Approvals")) },
          { path: "clarifications", lazy: page(() => import("@/pages/Clarifications")) },
          { path: "comms", lazy: page(() => import("@/pages/Communication")) },
          { path: "quick", lazy: page(() => import("@/pages/QuickBuild")) },
          { path: "quick/:id", lazy: page(() => import("@/pages/QuickBuild")) },
          { path: "projects", lazy: page(() => import("@/pages/Projects")) },
          { path: "projects/:id", lazy: page(() => import("@/pages/project/ProjectDetail")) },
          { path: "agents", lazy: page(() => import("@/pages/Agents")) },
          { path: "agents/:id", lazy: page(() => import("@/pages/AgentDetail")) },
          { path: "monitoring", lazy: page(() => import("@/pages/Monitoring")) },
          { path: "runs/:id", lazy: page(() => import("@/pages/RunInspector")) },
          { path: "router", lazy: page(() => import("@/pages/ModelRouter")) },
          { path: "*", lazy: page(() => import("@/pages/NotFound")) },
        ],
      },
    ],
  },
]);
