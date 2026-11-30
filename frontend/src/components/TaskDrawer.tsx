import { Ban, RotateCw, UserRoundCog } from "lucide-react";
import { useState, type ReactNode } from "react";
import { AgentName, ConfirmAction, EmptyState, ErrorState, IdText, KeyVal, KindTag, LoadingRows, Pre, RunLink, Spinner } from "@/components/common";
import { Markdown } from "@/components/Markdown";
import { OutcomeBadge, PriorityMark, StatusBadge } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { useAgents, useTask } from "@/hooks/queries";
import { useAction } from "@/hooks/useAction";
import { api, type FeedbackItem, type TaskDetail } from "@/lib/api";
import { ago, dateTime, duration, num, usd } from "@/lib/format";

function Section({ title, children, count }: { title: string; children: ReactNode; count?: number }) {
  return (
    <section className="flex flex-col gap-1.5">
      <h3 className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
        {title}
        {count !== undefined && <span className="font-medium tabular">({count})</span>}
      </h3>
      {children}
    </section>
  );
}

function TaskLinkBtn({ id, onOpen }: { id: string; onOpen: (id: string) => void }) {
  return (
    <button className="font-mono text-[11.5px] text-primary hover:underline" onClick={() => onOpen(id)}>
      {id}
    </button>
  );
}

function Actions({ t }: { t: TaskDetail }) {
  const agents = useAgents();
  const [assignee, setAssignee] = useState(t.assignee ?? "");
  const retry = useAction((note: string) => api.retryTask(t.id, note), `${t.id} queued for retry`);
  const cancel = useAction(() => api.cancelTask(t.id), `${t.id} cancelled`);
  const reassign = useAction(() => api.reassignTask(t.id, assignee), `${t.id} reassigned`);
  const canRetry = ["failed", "blocked", "cancelled", "waiting"].includes(t.status);
  const canCancel = !["completed", "cancelled"].includes(t.status);
  const canReassign = t.status !== "in_progress";

  return (
    <div className="flex flex-wrap items-center gap-2">
      <ConfirmAction
        title={`Retry ${t.id}?`}
        description="Resets the attempt counter and resumes the task. The note is shown to the agent."
        confirmLabel="Retry"
        withNote
        notePlaceholder="Guidance for the next attempt (optional)"
        onConfirm={(n) => retry.run(n)}
        trigger={(o) => (
          <Button size="sm" variant="outline" onClick={o} disabled={!canRetry} title={canRetry ? "" : "Only failed, blocked, waiting or cancelled tasks can be retried"}>
            <RotateCw /> Retry
          </Button>
        )}
      />
      <ConfirmAction
        title={`Cancel ${t.id}?`}
        description="The task is marked cancelled. Tasks that depend on it will not start until it is retried."
        confirmLabel="Cancel task"
        destructive
        onConfirm={() => cancel.run()}
        trigger={(o) => (
          <Button size="sm" variant="outline" className="text-blocked" onClick={o} disabled={!canCancel}>
            <Ban /> Cancel
          </Button>
        )}
      />
      <div className="ml-auto flex items-center gap-1.5">
        <Select value={assignee} onValueChange={setAssignee} disabled={!canReassign}>
          <SelectTrigger size="sm" className="min-w-40 text-[12.5px]">
            <SelectValue placeholder="Assignee" />
          </SelectTrigger>
          <SelectContent position="popper">
            {(agents.data ?? []).map((a) => (
              <SelectItem key={a.id} value={a.id}>
                {a.name} · {a.role.replace(/^AI /, "")}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button
          size="sm"
          variant="outline"
          disabled={!canReassign || !assignee || assignee === t.assignee || reassign.pending}
          onClick={() => void reassign.run().catch(() => {})}
          title={canReassign ? "" : "The task is running; terminate its run first"}
        >
          {reassign.pending ? <Spinner /> : <UserRoundCog />} Reassign
        </Button>
      </div>
    </div>
  );
}

function feedbackText(f: FeedbackItem | string) {
  if (typeof f === "string") return { who: "", when: "", text: f };
  return { who: String(f.from ?? f.by ?? f.author ?? ""), when: String(f.ts ?? ""), text: String(f.note ?? f.text ?? JSON.stringify(f)) };
}

function Body({ t, onOpen }: { t: TaskDetail; onOpen: (id: string) => void }) {
  return (
    <div className="flex flex-col gap-5 px-4 pb-6">
      <dl className="grid grid-cols-3 gap-x-4 gap-y-3">
        <KeyVal k="Assignee">
          <AgentName id={t.assignee} showRole />
        </KeyVal>
        <KeyVal k="Priority">
          <span className="inline-flex items-center gap-1.5">
            <PriorityMark priority={t.priority} /> {t.priority}
          </span>
        </KeyVal>
        <KeyVal k="Milestone">{t.milestone || "—"}</KeyVal>
        <KeyVal k="Attempts">
          <span className="tabular">
            {t.attempts} · review {t.review_cycles} · QA {t.qa_cycles}
          </span>
        </KeyVal>
        <KeyVal k="Escalation">
          <span className="tabular" title="Raises the model-capability bar for the next attempt">
            {t.escalation ? `level ${t.escalation}` : "none"}
            {t.judge_failures ? ` · judge ✗${t.judge_failures}` : ""}
          </span>
        </KeyVal>
        <KeyVal k="Created">
          <span title={dateTime(t.created_at)}>
            {ago(t.created_at)} by <AgentName id={t.created_by} />
          </span>
        </KeyVal>
      </dl>

      {t.blocked_reason && ["blocked", "waiting", "failed"].includes(t.status) && (
        <div className="rounded-md border border-blocked/30 bg-blocked/5 px-3 py-2 text-[13px]">
          <span className="font-medium text-blocked">Blocked: </span>
          {t.blocked_reason}
        </div>
      )}

      <Actions t={t} />

      <Section title="Description">
        <Markdown className="text-[13px]">{t.description || "_No description_"}</Markdown>
      </Section>

      <div className="grid gap-5 sm:grid-cols-2">
        <Section title="Deliverables" count={t.deliverables.length}>
          {t.deliverables.length ? (
            <ul className="flex flex-col gap-1">
              {t.deliverables.map((d) => {
                const done = (t.outputs as unknown[]).some((o) => String(o) === d);
                return (
                  <li key={d} className="flex items-center gap-1.5 font-mono text-[12px]">
                    <span className={done ? "text-done" : "text-muted-foreground"}>{done ? "✓" : "○"}</span>
                    {d}
                  </li>
                );
              })}
            </ul>
          ) : (
            <span className="text-[12.5px] text-muted-foreground">None declared</span>
          )}
        </Section>
        <Section title="Completion criteria" count={t.completion_criteria.length}>
          <ul className="list-disc pl-4 text-[12.5px]">
            {t.completion_criteria.map((c, i) => (
              <li key={i}>{c}</li>
            ))}
          </ul>
        </Section>
      </div>

      {t.result_summary && (
        <Section title="Result">
          <Markdown className="text-[13px]">{t.result_summary}</Markdown>
        </Section>
      )}

      <div className="grid gap-5 sm:grid-cols-2">
        <Section title="Depends on" count={t.depends_on.length}>
          <div className="flex flex-wrap gap-2">
            {t.depends_on.length ? t.depends_on.map((d) => <TaskLinkBtn key={d} id={d} onOpen={onOpen} />) : <span className="text-[12.5px] text-muted-foreground">Nothing</span>}
          </div>
        </Section>
        <Section title="Child tasks" count={t.children.length}>
          {t.children.length ? (
            <ul className="flex flex-col gap-1">
              {t.children.map((c) => (
                <li key={c.id} className="flex items-center gap-2 text-[12.5px]">
                  <TaskLinkBtn id={c.id} onOpen={onOpen} />
                  <KindTag kind={c.kind} />
                  <span className="min-w-0 flex-1 truncate">{c.title}</span>
                  <StatusBadge status={c.status} />
                </li>
              ))}
            </ul>
          ) : (
            <span className="text-[12.5px] text-muted-foreground">None (reviews and defect fixes appear here)</span>
          )}
        </Section>
      </div>
      {t.parent_id && (
        <div className="text-[12.5px] text-muted-foreground">
          Child of <TaskLinkBtn id={t.parent_id} onOpen={onOpen} />
        </div>
      )}

      <Section title="Feedback" count={t.feedback.length}>
        {t.feedback.length ? (
          <ul className="flex flex-col gap-2">
            {t.feedback.map((f, i) => {
              const x = feedbackText(f);
              return (
                <li key={i} className="rounded-md border px-2.5 py-2">
                  <div className="mb-1 flex items-center gap-2 text-[11.5px] text-muted-foreground">
                    {x.who && <AgentName id={x.who} />}
                    {x.when && <span>{ago(x.when)}</span>}
                  </div>
                  <div className="text-[12.5px] whitespace-pre-wrap">{x.text}</div>
                </li>
              );
            })}
          </ul>
        ) : (
          <span className="text-[12.5px] text-muted-foreground">No review, QA or administrator feedback</span>
        )}
      </Section>

      <Section title="Runs" count={t.runs.length}>
        {t.runs.length ? (
          <div className="overflow-hidden rounded-md border">
            <table className="w-full text-[12.5px]">
              <thead className="bg-muted/60 text-left text-[11px] text-muted-foreground">
                <tr>
                  <th className="px-2 py-1 font-medium">Run</th>
                  <th className="px-2 py-1 font-medium">Agent</th>
                  <th className="px-2 py-1 font-medium">Status</th>
                  <th className="px-2 py-1 text-right font-medium">Turns</th>
                  <th className="px-2 py-1 text-right font-medium">Tokens in/out</th>
                  <th className="px-2 py-1 text-right font-medium">Cost</th>
                  <th className="px-2 py-1 font-medium">Models</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {t.runs.map((r) => (
                  <tr key={r.id} className="align-top">
                    <td className="px-2 py-1.5">
                      <RunLink id={r.id} />
                      <div className="text-[11px] text-muted-foreground">{duration(r.started_at, r.ended_at)}</div>
                    </td>
                    <td className="px-2 py-1.5">
                      <AgentName id={r.agent} />
                    </td>
                    <td className="px-2 py-1.5">
                      <StatusBadge status={r.status} />
                      {r.error && <div className="mt-1 max-w-48 text-[11px] text-blocked">{r.error}</div>}
                    </td>
                    <td className="px-2 py-1.5 text-right tabular">{r.turns}</td>
                    <td className="px-2 py-1.5 text-right tabular">
                      {num(r.input_tokens)} / {num(r.output_tokens)}
                    </td>
                    <td className="px-2 py-1.5 text-right tabular">{usd(r.cost_usd)}</td>
                    <td className="px-2 py-1.5 font-mono text-[11px]">{(r.routing?.models_used ?? []).join(", ") || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <span className="text-[12.5px] text-muted-foreground">Not started yet</span>
        )}
      </Section>

      <Section title="LLM calls & routing reasons" count={t.llm_calls.length}>
        {t.llm_calls.length ? (
          <ul className="flex flex-col divide-y rounded-md border">
            {t.llm_calls.map((c, i) => (
              <li key={i} className="flex flex-col gap-0.5 px-2.5 py-1.5">
                <div className="flex items-center gap-2 text-[12px]">
                  <span className="font-mono">{c.model_id}</span>
                  <OutcomeBadge outcome={c.outcome} />
                  <span className="ml-auto text-[11.5px] text-muted-foreground tabular">
                    {usd(c.cost_usd)} · {c.latency_ms ? `${c.latency_ms} ms` : "—"} · {ago(c.ts)}
                  </span>
                </div>
                <div className="font-mono text-[11.5px] text-muted-foreground">{c.reason}</div>
                {c.error && <div className="text-[11.5px] text-blocked">{c.error}</div>}
              </li>
            ))}
          </ul>
        ) : (
          <span className="text-[12.5px] text-muted-foreground">No model calls yet</span>
        )}
      </Section>

      <Section title="Event history" count={t.events.length}>
        <ol className="relative flex flex-col gap-2 border-l pl-3">
          {t.events.map((e) => (
            <li key={e.id} className="relative text-[12.5px]">
              <span className="absolute top-1.5 -left-[16.5px] size-2 rounded-full border-2 border-background bg-foreground/40" />
              <div className="flex flex-wrap items-center gap-1.5">
                {e.from_status && <StatusBadge status={e.from_status} />}
                {e.from_status !== e.to_status && (
                  <>
                    <span className="text-muted-foreground">→</span>
                    <StatusBadge status={e.to_status} />
                  </>
                )}
                <span className="text-muted-foreground">
                  by <AgentName id={e.actor} />
                </span>
                <span className="ml-auto text-[11.5px] text-muted-foreground" title={dateTime(e.ts)}>
                  {dateTime(e.ts)}
                </span>
              </div>
              {e.note && <div className="mt-0.5 text-muted-foreground">{e.note}</div>}
            </li>
          ))}
        </ol>
      </Section>

      {t.outputs.length > 0 && (
        <Section title="Outputs">
          <Pre>{JSON.stringify(t.outputs, null, 2)}</Pre>
        </Section>
      )}
    </div>
  );
}

export function TaskDrawer({ taskId, onClose, onOpen }: { taskId: string | null; onClose: () => void; onOpen: (id: string) => void }) {
  const q = useTask(taskId);
  const t = q.data;
  return (
    <Sheet open={!!taskId} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full gap-0 overflow-y-auto p-0 scrollbar-thin data-[side=right]:sm:max-w-[760px]">
        <SheetHeader className="sticky top-0 z-10 border-b bg-popover px-4 py-3">
          <div className="flex items-center gap-2 pr-8">
            <IdText>{taskId}</IdText>
            {t && <KindTag kind={t.kind} />}
            {t && <StatusBadge status={t.status} />}
          </div>
          <SheetTitle className="text-[15px]">{t?.title ?? (q.isLoading ? "Loading…" : "Task")}</SheetTitle>
          <SheetDescription className="sr-only">Task details, history, runs and actions</SheetDescription>
        </SheetHeader>
        <div className="pt-4">
          {q.isLoading ? (
            <LoadingRows rows={8} />
          ) : q.error && !t ? (
            <ErrorState error={q.error} onRetry={() => q.refetch()} />
          ) : t ? (
            <Body key={t.id} t={t} onOpen={onOpen} />
          ) : (
            <EmptyState title="Task not found" />
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
