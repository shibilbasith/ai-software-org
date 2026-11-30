import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { api, type Agent } from "@/lib/api";

// Polling cadence: live views every ~2.5 s, slower-moving data every 5-10 s.
export const LIVE = 2500;
export const SLOW = 5000;

export const useStatus = () => useQuery({ queryKey: ["status"], queryFn: api.status, refetchInterval: 3000 });
export const useLive = () => useQuery({ queryKey: ["live"], queryFn: api.live, refetchInterval: 1500 });
export const useAgents = () => useQuery({ queryKey: ["agents"], queryFn: api.agents, refetchInterval: SLOW });
export const useAgent = (id: string) =>
  useQuery({ queryKey: ["agent", id], queryFn: () => api.agent(id), refetchInterval: LIVE });
export const useProjects = () => useQuery({ queryKey: ["projects"], queryFn: api.projects, refetchInterval: LIVE });
export const useProject = (id: string) =>
  useQuery({ queryKey: ["project", id], queryFn: () => api.project(id), refetchInterval: LIVE });
export const useTask = (id: string | null) =>
  useQuery({ queryKey: ["task", id], queryFn: () => api.task(id!), enabled: !!id, refetchInterval: LIVE });
/** Polls while the run is live (running or waiting to resume); stops once it has ended. */
export const useRun = (id: string) =>
  useQuery({
    queryKey: ["run", id],
    queryFn: () => api.run(id),
    refetchInterval: (q) => (!q.state.data || ["running", "waiting", "paused"].includes(q.state.data.status) ? LIVE : false),
  });
export const useActivity = () => useQuery({ queryKey: ["activity"], queryFn: api.activity, refetchInterval: LIVE });
export const usePendingApprovals = () =>
  useQuery({ queryKey: ["approvals", "pending"], queryFn: () => api.approvals("pending"), refetchInterval: LIVE });
export const useApprovals = () => useQuery({ queryKey: ["approvals", "all"], queryFn: () => api.approvals(), refetchInterval: SLOW });
export const useOpenClarifications = () =>
  useQuery({ queryKey: ["clarifications", "open"], queryFn: () => api.clarifications("open"), refetchInterval: LIVE });
export const useEscalations = () =>
  useQuery({
    queryKey: ["messages", { to: "human", kind: "escalation" }],
    queryFn: () => api.messages({ to: "human", kind: "escalation", limit: 200 }),
    refetchInterval: SLOW,
  });

/** Lookup of agents by id, plus pseudo-actors the backend uses. */
export function useAgentMap() {
  const { data } = useAgents();
  return useMemo(() => {
    const m = new Map<string, Agent>();
    for (const a of data ?? []) m.set(a.id, a);
    return m;
  }, [data]);
}
