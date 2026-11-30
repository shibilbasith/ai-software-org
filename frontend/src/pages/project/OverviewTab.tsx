import { requestText } from "@/lib/format";
import { ApprovalCard } from "@/components/ApprovalCard";
import { ClarificationForm } from "@/components/ClarificationForm";
import { AgentName, Bar, EmptyState, IdText, KindTag, Panel } from "@/components/common";
import { Markdown } from "@/components/Markdown";
import { StatusBadge } from "@/components/status";
import type { ProjectDetail } from "@/lib/api";
import { ago } from "@/lib/format";

export function OverviewTab({ p, onOpenTask }: { p: ProjectDetail; onOpenTask: (id: string) => void }) {
  const openQs = p.clarifications.filter((c) => c.status === "open");
  const answered = p.clarifications.filter((c) => c.status !== "open");
  const pending = p.approvals.filter((a) => a.status === "pending");
  const attention = p.tasks.filter((t) => ["blocked", "failed"].includes(t.status));

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_380px]">
      <div className="flex min-w-0 flex-col gap-4">
        {openQs.length > 0 && (
          <Panel
            title="The PM is waiting for the client"
            count={openQs.length}
            className="border-waiting/50"
            description="Answer as the client's representative, or let the PM proceed with stated assumptions."
            bodyClassName="p-3"
          >
            <ClarificationForm projectId={p.id} questions={openQs} />
          </Panel>
        )}
        {pending.length > 0 && (
          <Panel title="Pending approvals" count={pending.length} bodyClassName="flex flex-col gap-3 p-3">
            {pending.map((a) => (
              <ApprovalCard key={a.id} a={a} />
            ))}
          </Panel>
        )}
        <Panel title="Client request" bodyClassName="p-3">
          <p className="text-[13.5px] whitespace-pre-wrap">{requestText(p.request)}</p>
          {p.summary && (
            <div className="mt-3 border-t pt-3">
              <div className="mb-1 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">Summary</div>
              <Markdown>{p.summary}</Markdown>
            </div>
          )}
        </Panel>
        {answered.length > 0 && (
          <Panel title="Clarifications answered" count={answered.length}>
            <ul className="divide-y">
              {answered.map((c) => (
                <li key={c.id} className="px-3 py-2 text-[13px]">
                  <div className="flex gap-2">
                    <span className="flex-1 font-medium">{c.question}</span>
                    <IdText>{c.id}</IdText>
                  </div>
                  <div className="text-muted-foreground">{c.answer || <em>No answer — PM proceeded with assumptions</em>}</div>
                </li>
              ))}
            </ul>
          </Panel>
        )}
      </div>
      <div className="flex min-w-0 flex-col gap-4">
        <Panel title="Milestones" count={p.milestones.length}>
          {p.milestones.length === 0 ? (
            <EmptyState title="No milestones yet" hint="The PM creates them during planning." />
          ) : (
            <ul className="divide-y">
              {p.milestones.map((m) => {
                const done = m.tasks > 0 && m.completed === m.tasks;
                return (
                  <li key={m.name} className="px-3 py-2">
                    <div className="mb-1 flex items-center justify-between text-[13px]">
                      <span className="font-medium">{m.name}</span>
                      <span className="text-[12px] text-muted-foreground tabular">
                        {m.completed}/{m.tasks}
                      </span>
                    </div>
                    <Bar value={m.completed} max={m.tasks || 1} tone={done ? "done" : "accent"} />
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
        <Panel title="Blocked or failed tasks" count={attention.length}>
          {attention.length === 0 ? (
            <EmptyState title="Nothing blocked" />
          ) : (
            <ul className="divide-y">
              {attention.map((t) => (
                <li key={t.id}>
                  <button className="w-full px-3 py-2 text-left hover:bg-muted/50" onClick={() => onOpenTask(t.id)}>
                    <div className="flex items-center gap-2 text-[13px]">
                      <IdText>{t.id}</IdText>
                      <KindTag kind={t.kind} />
                      <span className="min-w-0 flex-1 truncate font-medium">{t.title}</span>
                      <StatusBadge status={t.status} />
                    </div>
                    <div className="mt-0.5 text-[12px] text-muted-foreground">
                      <AgentName id={t.assignee} link={false} /> · {t.blocked_reason || "no reason recorded"} · {ago(t.updated_at)}
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  );
}
