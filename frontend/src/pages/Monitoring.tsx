import { useQuery } from "@tanstack/react-query";
import { Square } from "lucide-react";
import { useState } from "react";
import {
  AgentName,
  ConfirmAction,
  EmptyState,
  IdText,
  PageHeader,
  Panel,
  ProjectLink,
  QueryView,
  RunLink,
  TaskLink,
} from "@/components/common";
import { FilterSelect } from "@/components/FilterSelect";
import { ModeBadge, OutcomeBadge, StatusBadge } from "@/components/status";
import { Button } from "@/components/ui/button";
import { LIVE, useActivity, useAgents, usePendingApprovals, useProjects } from "@/hooks/queries";
import { useAction } from "@/hooks/useAction";
import { api } from "@/lib/api";
import { ago, dateTime, duration, usd } from "@/lib/format";
import { cn } from "@/lib/utils";
import { PendingApprovals } from "./Approvals";

function TerminateRun({ id }: { id: string }) {
  const t = useAction(() => api.terminateRun(id), `Termination requested for ${id}`);
  return (
    <ConfirmAction
      title={`Terminate run ${id}?`}
      description="The run stops after its current model call; the task is blocked until you retry or reassign it."
      confirmLabel="Terminate run"
      destructive
      onConfirm={() => t.run()}
      trigger={(o) => (
        <Button size="xs" variant="outline" className="text-blocked" onClick={o}>
          <Square /> Terminate
        </Button>
      )}
    />
  );
}

function Running() {
  const q = useActivity();
  return (
    <Panel title="Running now" count={q.data?.running.length}>
      <QueryView q={q} isEmpty={(a) => a.running.length === 0} empty={<EmptyState title="No agent is running" hint="Runs appear here the moment the scheduler starts a task." />}>
        {(a) => (
          <table className="w-full text-[12.5px]">
            <thead className="text-left text-[11px] text-muted-foreground">
              <tr className="border-b">
                <th className="px-3 py-1.5 font-medium">Agent</th>
                <th className="px-3 py-1.5 font-medium">Task</th>
                <th className="px-3 py-1.5 font-medium">Last activity</th>
                <th className="px-3 py-1.5 text-right font-medium">Turns</th>
                <th className="px-3 py-1.5 text-right font-medium">Cost</th>
                <th className="px-3 py-1.5 font-medium">Elapsed</th>
                <th className="px-3 py-1.5" />
              </tr>
            </thead>
            <tbody className="divide-y">
              {a.running.map((r) => (
                <tr key={r.id}>
                  <td className="px-3 py-1.5">
                    <AgentName id={r.agent} />
                  </td>
                  <td className="px-3 py-1.5">
                    <div className="flex items-center gap-1.5">
                      <TaskLink id={r.task_id} projectId={r.project_id} />
                      <span className="truncate">{r.task_title}</span>
                    </div>
                    <RunLink id={r.id} />
                  </td>
                  <td className="max-w-72 truncate px-3 py-1.5 font-mono text-[11.5px]" title={r.last_activity}>
                    {r.last_activity || "starting…"}
                  </td>
                  <td className="px-3 py-1.5 text-right tabular">{r.turns}</td>
                  <td className="px-3 py-1.5 text-right tabular">{usd(r.cost_usd)}</td>
                  <td className="px-3 py-1.5 tabular">{duration(r.started_at, null)}</td>
                  <td className="px-3 py-1.5 text-right">
                    <TerminateRun id={r.id} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </QueryView>
    </Panel>
  );
}

function Failures() {
  const q = useActivity();
  return (
    <Panel title="Recent failed runs" count={q.data?.errors.length}>
      <QueryView q={q} isEmpty={(a) => a.errors.length === 0} empty={<EmptyState title="No failed runs" />}>
        {(a) => (
          <ul className="max-h-96 divide-y overflow-y-auto scrollbar-thin">
            {a.errors.map((e) => (
              <li key={e.id} className="px-3 py-2 text-[12.5px]">
                <div className="flex items-center gap-2">
                  <RunLink id={e.id} />
                  <AgentName id={e.agent} />
                  <TaskLink id={e.task_id} projectId={e.project_id} />
                  <span className="ml-auto text-[11.5px] text-muted-foreground">{ago(e.ended_at)}</span>
                </div>
                <div className="mt-0.5 font-mono text-[11.5px] break-words text-blocked">{e.error || "no error message recorded"}</div>
              </li>
            ))}
          </ul>
        )}
      </QueryView>
    </Panel>
  );
}

function Runs() {
  const [status, setStatus] = useState("");
  const q = useQuery({ queryKey: ["runs", status], queryFn: () => api.runs(status || undefined, 150), refetchInterval: LIVE });
  return (
    <Panel
      title="Runs"
      count={q.data?.length}
      description="Open a run to inspect its full model conversation."
      actions={
        <FilterSelect
          label="Status"
          value={status}
          onChange={setStatus}
          options={["running", "waiting", "paused", "completed", "failed", "terminated"].map((s) => ({ value: s, label: s }))}
        />
      }
    >
      <QueryView q={q} empty={<EmptyState title="No runs" />}>
        {(rs) => (
          <div className="max-h-[420px] overflow-y-auto scrollbar-thin">
            <table className="w-full text-[12.5px]">
              <thead className="sticky top-0 bg-card text-left text-[11px] text-muted-foreground">
                <tr className="border-b">
                  <th className="px-3 py-1.5 font-medium">Run</th>
                  <th className="px-3 py-1.5 font-medium">Agent</th>
                  <th className="px-3 py-1.5 font-medium">Task</th>
                  <th className="px-3 py-1.5 font-medium">Status</th>
                  <th className="px-3 py-1.5 text-right font-medium">Turns</th>
                  <th className="px-3 py-1.5 text-right font-medium">Cost</th>
                  <th className="px-3 py-1.5 font-medium">Started</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {rs.map((r) => (
                  <tr key={r.id} className="align-top">
                    <td className="px-3 py-1.5">
                      <RunLink id={r.id} />
                    </td>
                    <td className="px-3 py-1.5">
                      <AgentName id={r.agent} />
                    </td>
                    <td className="px-3 py-1.5">
                      <div className="flex items-center gap-1.5">
                        <TaskLink id={r.task_id} projectId={r.project_id} />
                        <span className="max-w-72 truncate">{r.task_title}</span>
                      </div>
                    </td>
                    <td className="px-3 py-1.5">
                      <StatusBadge status={r.status} />
                    </td>
                    <td className="px-3 py-1.5 text-right tabular">{r.turns}</td>
                    <td className="px-3 py-1.5 text-right tabular">{usd(r.cost_usd)}</td>
                    <td className="px-3 py-1.5 whitespace-nowrap text-muted-foreground" title={dateTime(r.started_at)}>
                      {ago(r.started_at)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </QueryView>
    </Panel>
  );
}

const MODES = ["autonomous", "approval:ceo", "approval:human", "prohibited", "human", "system"];
const OUTCOMES = ["ok", "denied", "pending", "error"];

function Audit() {
  const [actor, setActor] = useState("");
  const [mode, setMode] = useState("");
  const [outcome, setOutcome] = useState("");
  const [project, setProject] = useState("");
  const q = useQuery({
    queryKey: ["audit", { actor, mode, outcome, project }],
    queryFn: () => api.audit({ actor, mode, outcome, project_id: project, limit: 500 }),
    refetchInterval: LIVE,
  });
  const agents = useAgents();
  const projects = useProjects();
  const actors = [
    { value: "human", label: "You (administrator)" },
    { value: "system", label: "System" },
    { value: "router", label: "Router" },
    { value: "judge", label: "Judge" },
    ...(agents.data ?? []).map((a) => ({ value: a.id, label: a.name })),
  ];

  return (
    <Panel
      title="Audit log"
      count={q.data?.length}
      description="Every action an agent attempted, with the permission mode that applied and the outcome."
      actions={
        <div className="flex flex-wrap items-center gap-3">
          <FilterSelect label="Actor" value={actor} onChange={setActor} options={actors} />
          <FilterSelect label="Mode" value={mode} onChange={setMode} options={MODES.map((m) => ({ value: m, label: m }))} />
          <FilterSelect label="Outcome" value={outcome} onChange={setOutcome} options={OUTCOMES.map((m) => ({ value: m, label: m }))} />
          <FilterSelect label="Project" value={project} onChange={setProject} options={(projects.data ?? []).map((p) => ({ value: p.id, label: p.id }))} />
        </div>
      }
    >
      <QueryView q={q} empty={<EmptyState title="No audit entries match" />}>
        {(rows) => (
          <div className="max-h-[560px] overflow-y-auto scrollbar-thin">
            <table className="w-full text-[12.5px]">
              <thead className="sticky top-0 z-[1] bg-card text-left text-[11px] text-muted-foreground">
                <tr className="border-b">
                  <th className="px-3 py-1.5 font-medium">Time</th>
                  <th className="px-3 py-1.5 font-medium">Actor</th>
                  <th className="px-3 py-1.5 font-medium">Action</th>
                  <th className="px-3 py-1.5 font-medium">Mode</th>
                  <th className="px-3 py-1.5 font-medium">Outcome</th>
                  <th className="px-3 py-1.5 font-medium">Project / task</th>
                  <th className="px-3 py-1.5 font-medium">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {rows.map((e) => (
                  <tr
                    key={e.id}
                    className={cn(
                      "align-top",
                      (e.mode === "prohibited" || e.outcome === "denied" || e.outcome === "error") && "bg-blocked/5",
                      e.mode === "human" && "bg-muted/50",
                      e.outcome === "pending" && "bg-waiting/8",
                    )}
                  >
                    <td className="px-3 py-1.5 font-mono text-[11px] whitespace-nowrap text-muted-foreground" title={dateTime(e.ts)}>
                      {dateTime(e.ts)}
                    </td>
                    <td className="px-3 py-1.5 whitespace-nowrap">
                      <AgentName id={e.actor} />
                    </td>
                    <td className="px-3 py-1.5 font-mono text-[12px] whitespace-nowrap">{e.action}</td>
                    <td className="px-3 py-1.5">
                      <ModeBadge mode={e.mode} />
                    </td>
                    <td className="px-3 py-1.5">
                      <OutcomeBadge outcome={e.outcome} />
                    </td>
                    <td className="px-3 py-1.5 whitespace-nowrap">
                      {e.project_id ? <ProjectLink id={e.project_id} /> : <IdText>—</IdText>}{" "}
                      {e.task_id && <TaskLink id={e.task_id} projectId={e.project_id} />}
                    </td>
                    <td className="max-w-[460px] px-3 py-1.5">
                      <div className="line-clamp-2 font-mono text-[11.5px] break-all text-muted-foreground" title={e.details}>
                        {e.details}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </QueryView>
    </Panel>
  );
}

export default function Monitoring() {
  const pending = usePendingApprovals();
  return (
    <>
      <PageHeader title="Monitoring" description="Live runs, failures, approvals waiting on you, and the audit trail of every agent action." />
      <div className="flex flex-col gap-4">
        <Running />
        <div className="grid gap-4 xl:grid-cols-2">
          <Panel title="Pending approvals" count={pending.data?.length}>
            <PendingApprovals />
          </Panel>
          <Failures />
        </div>
        <Runs />
        <Audit />
      </div>
    </>
  );
}
