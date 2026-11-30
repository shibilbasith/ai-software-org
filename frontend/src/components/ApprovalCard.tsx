import { Check, ChevronDown, ChevronRight, X } from "lucide-react";
import { useState } from "react";
import { AgentName, IdText, Pre, ProjectLink, RunLink, Spinner, TaskLink } from "@/components/common";
import { ModeBadge, StatusBadge } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useAction } from "@/hooks/useAction";
import { api, type Approval } from "@/lib/api";
import { ago, dateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { describeApproval } from "@/lib/narrate";
import { RoleAvatar } from "@/lib/agentLook";

export function ApprovalCard({ a, compact }: { a: Approval; compact?: boolean }) {
  const [note, setNote] = useState("");
  const [showPayload, setShowPayload] = useState(false);
  const decide = useAction((approve: boolean) => api.decide(a.id, approve, note), (r) => (r.result ? (r.result.length > 140 ? `${r.result.slice(0, 140)}…` : r.result) : "Decision recorded"));
  const [which, setWhich] = useState<boolean | null>(null);
  const pending = a.status === "pending";
  const [override, setOverride] = useState(false);
  const canDecide = pending && (a.approver === "human" || override);

  return (
    <div
      data-approval-id={a.id}
      className={cn("rounded-2xl border bg-card shadow-soft", pending && a.approver === "human" && "border-tint-amber-fg/30 bg-gradient-to-r from-tint-amber/40 to-card")}
    >
      <div className="flex items-start gap-3.5 px-5 pt-4">
        <RoleAvatar id={a.requested_by} size="lg" />
        <div className="min-w-0 flex-1">
          <div className="text-[15.5px] leading-snug">
            <AgentName id={a.requested_by} /> <span className="text-foreground/80">wants to</span>{" "}
            <span className="font-semibold">{describeApproval(a)}</span>
          </div>
          <div className="mt-0.5 text-[12.5px] text-muted-foreground">
            {pending
              ? a.approver === "human"
                ? "If you approve, exactly this action runs and the agent carries on. If you reject, the agent is told to adjust."
                : "The CEO decides this one. You can step in and decide yourself."
              : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <IdText>{a.id}</IdText>
            <span className="font-mono text-[12px] font-medium">{a.action}</span>
            <ModeBadge mode={`approval:${a.approver}`} />
            <StatusBadge status={a.status} />
          </div>

          <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12px] text-muted-foreground">
            <span>
              by <AgentName id={a.requested_by} />
            </span>
            {a.project_id && (
              <span>
                project <ProjectLink id={a.project_id} />
              </span>
            )}
            {a.task_id && (
              <span>
                task <TaskLink id={a.task_id} projectId={a.project_id} />
              </span>
            )}
            {a.run_id && (
              <span>
                run <RunLink id={a.run_id} />
              </span>
            )}
            <span title={dateTime(a.ts)}>{ago(a.ts)}</span>
          </div>
        </div>
      </div>
      <div className="px-5 pt-2 pb-4 pl-[4.6rem]">
        {!compact && (

          <button
            className="mt-1.5 flex items-center gap-1 text-[12px] text-muted-foreground hover:text-foreground"
            onClick={() => setShowPayload((v) => !v)}
          >
            {showPayload ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
            Technical details
          </button>
        )}
        {showPayload && (
          <>
            <Pre className="mt-1.5 max-h-40 overflow-y-auto">{a.details}</Pre>
            <Pre className="mt-1.5 max-h-60 overflow-y-auto">{JSON.stringify(a.payload, null, 2)}</Pre>
          </>
        )}
        {!pending && (
          <div className="mt-2 text-[12px] text-muted-foreground">
            {a.status} by <AgentName id={a.decided_by} /> {a.decided_at && <span title={dateTime(a.decided_at)}>{ago(a.decided_at)}</span>}
            {a.decision_note && <span> — “{a.decision_note}”</span>}
            {a.result && <Pre className="mt-1.5">{a.result}</Pre>}
          </div>
        )}
        {pending && !canDecide && (
          <div className="mt-2 flex items-center gap-2 text-[12px] text-muted-foreground">
            Waiting for the AI CEO to decide.
            <button className="underline underline-offset-2 hover:text-foreground" onClick={() => setOverride(true)}>
              Decide yourself instead
            </button>
          </div>
        )}
        {canDecide && (
          <div className="mt-2.5 flex flex-col gap-2 sm:flex-row sm:items-end">
            <Textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Note to the requester (optional; shown on rejection)"
              rows={1}
              className="min-h-8 flex-1 text-[13px]"
            />
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="outline"
                className="text-blocked"
                disabled={decide.pending}
                onClick={() => {
                  setWhich(false);
                  void decide.run(false).catch(() => {});
                }}
              >
                {decide.pending && which === false ? <Spinner /> : <X />} Reject
              </Button>
              <Button
                size="sm"
                disabled={decide.pending}
                onClick={() => {
                  setWhich(true);
                  void decide.run(true).catch(() => {});
                }}
              >
                {decide.pending && which === true ? <Spinner /> : <Check />} Approve
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
