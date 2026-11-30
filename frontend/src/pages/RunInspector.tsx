import { ArrowLeft, Square } from "lucide-react";
import { Link, useNavigate, useParams } from "react-router";
import { AgentName, ConfirmAction, EmptyState, ErrorState, IdText, KeyVal, LoadingRows, Panel, Pre, ProjectLink, TaskLink } from "@/components/common";
import { Conversation } from "@/components/Conversation";
import { StatusBadge } from "@/components/status";
import { Button } from "@/components/ui/button";
import { useRun } from "@/hooks/queries";
import { useAction } from "@/hooks/useAction";
import { api } from "@/lib/api";
import { dateTime, duration, num, usd } from "@/lib/format";

export default function RunInspector() {
  const { id = "" } = useParams();
  const nav = useNavigate();
  const q = useRun(id);
  const term = useAction(() => api.terminateRun(id), `Termination requested for ${id}`);

  if (q.isLoading) return <LoadingRows rows={10} />;
  if (!q.data) return <ErrorState error={q.error ?? "Run not found"} onRetry={() => q.refetch()} />;
  const r = q.data;
  const extraRouting = Object.entries(r.routing ?? {}).filter(([k]) => !["sticky", "models_used"].includes(k));

  return (
    <>
      <div className="mb-4 rounded-lg border bg-card">
        <div className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
          <div>
            <button onClick={() => nav(-1)} className="mb-0.5 inline-flex items-center gap-1 text-[12px] text-muted-foreground hover:text-foreground">
              <ArrowLeft className="size-3" /> Back
            </button>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-[17px] font-semibold tracking-tight">Run {r.id}</h1>
              <StatusBadge status={r.status} />
            </div>
            <div className="text-[12.5px] text-muted-foreground">
              <AgentName id={r.agent} showRole /> on <TaskLink id={r.task_id} projectId={r.project_id} /> · project <ProjectLink id={r.project_id} />
            </div>
          </div>
          {r.status === "running" && (
            <ConfirmAction
              title={`Terminate run ${r.id}?`}
              description="The run stops after its current model call; the task is blocked until you retry or reassign it."
              confirmLabel="Terminate run"
              destructive
              onConfirm={() => term.run()}
              trigger={(o) => (
                <Button size="sm" variant="outline" className="text-blocked" onClick={o}>
                  <Square /> Terminate run
                </Button>
              )}
            />
          )}
        </div>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 border-t px-4 py-3 sm:grid-cols-4 lg:grid-cols-9">
          <KeyVal k="Turns">
            <span className="tabular">{r.turns}</span>
          </KeyVal>
          <KeyVal k="Cost">
            <span className="tabular">{usd(r.cost_usd)}</span>
          </KeyVal>
          <KeyVal k="Input tokens">
            <span className="tabular">{num(r.input_tokens)}</span>
          </KeyVal>
          <KeyVal k="Output tokens">
            <span className="tabular">{num(r.output_tokens)}</span>
          </KeyVal>
          <KeyVal k="Cache read / write">
            <span className="tabular">
              {num(r.cache_read_tokens)} / {num(r.cache_write_tokens)}
            </span>
          </KeyVal>
          <KeyVal k="Started">{dateTime(r.started_at)}</KeyVal>
          <KeyVal k="Duration">{duration(r.started_at, r.ended_at)}</KeyVal>
          <KeyVal k="Models" className="col-span-2">
            <span className="font-mono text-[12px]">
              {(r.routing?.models_used ?? []).join(", ") || "—"}
              {r.routing?.sticky && <span className="text-muted-foreground"> (sticky: {r.routing.sticky})</span>}
            </span>
          </KeyVal>
        </dl>
        {(r.last_activity || r.error || extraRouting.length > 0) && (
          <div className="flex flex-col gap-2 border-t px-4 py-3 text-[12.5px]">
            {r.last_activity && (
              <div>
                <span className="text-muted-foreground">Last activity: </span>
                <span className="font-mono">{r.last_activity}</span>
              </div>
            )}
            {r.error && <div className="rounded-md border border-blocked/30 bg-blocked/5 px-3 py-2 font-mono text-[12px] text-blocked">{r.error}</div>}
            {extraRouting.length > 0 && (
              <details>
                <summary className="cursor-pointer text-muted-foreground">Router state</summary>
                <Pre className="mt-1">{JSON.stringify(r.routing, null, 2)}</Pre>
              </details>
            )}
          </div>
        )}
      </div>
      <Panel
        title="Conversation"
        count={r.messages.length}
        description="The full model conversation: the system-assembled briefing, the agent's text and tool calls, and the tool results it received."
        bodyClassName="p-4"
        actions={
          <Link to={`/projects/${r.project_id}?tab=board&task=${r.task_id}`} className="text-[12px] text-primary hover:underline">
            Open task <IdText>{r.task_id}</IdText>
          </Link>
        }
      >
        {r.messages.length ? <Conversation messages={r.messages} /> : <EmptyState title="No messages yet" hint="The run has not completed its first turn." />}
      </Panel>
    </>
  );
}
