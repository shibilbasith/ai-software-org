import { GitBranch, Link2, MessageSquareWarning } from "lucide-react";
import { useState } from "react";
import { AgentName, Avatar, EmptyState, IdText, KindTag } from "@/components/common";
import { FilterSelect } from "@/components/FilterSelect";
import { Dot, PriorityMark, StatusBadge, type Tone } from "@/components/status";
import { Switch } from "@/components/ui/switch";
import { useAgentMap } from "@/hooks/queries";
import type { ProjectDetail, Task, TaskStatus } from "@/lib/api";
import { ago } from "@/lib/format";
import { cn } from "@/lib/utils";

const COLUMNS: { key: string; label: string; statuses: TaskStatus[]; tone: Tone }[] = [
  { key: "queued", label: "Created / assigned", statuses: ["created", "assigned"], tone: "neutral" },
  { key: "running", label: "In progress", statuses: ["in_progress"], tone: "running" },
  { key: "review", label: "Under review / approved", statuses: ["under_review", "approved"], tone: "waiting" },
  { key: "waiting", label: "Waiting / blocked", statuses: ["waiting", "blocked"], tone: "blocked" },
  { key: "failed", label: "Failed", statuses: ["failed"], tone: "blocked" },
  { key: "done", label: "Completed", statuses: ["completed", "cancelled"], tone: "done" },
];

const PRIORITY_ORDER: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };

function TaskCard({ t, onOpen, all }: { t: Task; onOpen: () => void; all: Map<string, Task> }) {
  const openDeps = t.depends_on.filter((d) => all.get(d)?.status !== "completed");
  return (
    <button
      onClick={onOpen}
      className={cn(
        "group flex w-full flex-col gap-1.5 rounded-md border bg-card px-2.5 py-2 text-left transition-colors hover:border-foreground/25",
        t.status === "cancelled" && "opacity-55",
        t.status === "blocked" && "border-blocked/40",
        t.status === "failed" && "border-blocked/50 bg-blocked/5",
      )}
    >
      <div className="flex items-center gap-1.5">
        <IdText>{t.id}</IdText>
        <KindTag kind={t.kind} className="h-4 text-[10.5px]" />
        <span className="ml-auto">
          <PriorityMark priority={t.priority} />
        </span>
      </div>
      <div className={cn("line-clamp-2 text-[12.5px] leading-snug font-medium", t.status === "cancelled" && "line-through")}>{t.title}</div>
      {t.blocked_reason && ["blocked", "waiting", "failed"].includes(t.status) && (
        <div className={cn("line-clamp-2 text-[11.5px]", /awaiting (approval|client)/i.test(t.blocked_reason) ? "text-waiting-fg" : "text-blocked")}>{t.blocked_reason}</div>
      )}
      <div className="flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
        {t.assignee ? <Avatar id={t.assignee} className="size-4.5 text-[9.5px]" /> : null}
        <AgentName id={t.assignee} link={false} className="truncate" />
        <span className="ml-auto flex shrink-0 items-center gap-2">
          {t.depends_on.length > 0 && (
            <span className={cn("inline-flex items-center gap-0.5", openDeps.length && "text-foreground")} title={`Depends on ${t.depends_on.join(", ")}`}>
              <Link2 className="size-3" />
              {openDeps.length ? `${openDeps.length}/${t.depends_on.length}` : t.depends_on.length}
            </span>
          )}
          {t.parent_id && (
            <span className="inline-flex items-center gap-0.5" title={`Child of ${t.parent_id}`}>
              <GitBranch className="size-3" />
            </span>
          )}
          {!!t.feedback_count && (
            <span className="inline-flex items-center gap-0.5" title={`${t.feedback_count} feedback notes`}>
              <MessageSquareWarning className="size-3" />
              {t.feedback_count}
            </span>
          )}
        </span>
      </div>
      <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <span className="truncate">{t.milestone}</span>
        {t.status !== "completed" && t.status !== "cancelled" && COLUMNS.find((c) => c.statuses.includes(t.status))!.statuses.length > 1 && (
          <StatusBadge status={t.status} className="h-4 text-[10.5px]" />
        )}
        <span className="ml-auto shrink-0">{ago(t.updated_at)}</span>
      </div>
    </button>
  );
}

export function BoardTab({ p, onOpenTask }: { p: ProjectDetail; onOpenTask: (id: string) => void }) {
  const agents = useAgentMap();
  const [assignee, setAssignee] = useState("");
  const [milestone, setMilestone] = useState("");
  const [showCancelled, setShowCancelled] = useState(false);
  const all = new Map(p.tasks.map((t) => [t.id, t]));
  const tasks = p.tasks.filter(
    (t) => (!assignee || t.assignee === assignee) && (!milestone || t.milestone === milestone) && (showCancelled || t.status !== "cancelled"),
  );
  const assignees = [...new Set(p.tasks.map((t) => t.assignee).filter(Boolean) as string[])];
  const milestones = [...new Set(p.tasks.map((t) => t.milestone).filter(Boolean))].sort();

  if (!p.tasks.length) return <EmptyState title="No tasks yet" hint="Tasks appear once intake starts; the PM creates the full plan during planning." />;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <FilterSelect
          label="Assignee"
          value={assignee}
          onChange={setAssignee}
          options={assignees.map((a) => ({ value: a, label: agents.get(a)?.name ?? a }))}
        />
        <FilterSelect label="Milestone" value={milestone} onChange={setMilestone} options={milestones.map((m) => ({ value: m, label: m }))} />
        <label className="flex items-center gap-2 text-[12px] text-muted-foreground">
          <Switch size="sm" checked={showCancelled} onCheckedChange={setShowCancelled} /> Show cancelled
        </label>
        <span className="ml-auto text-[12px] text-muted-foreground">
          {tasks.length} of {p.tasks.length} tasks · click a card for details and actions
        </span>
      </div>
      <div className="grid auto-cols-[minmax(184px,1fr)] grid-flow-col gap-2 overflow-x-auto pb-1 scrollbar-thin">
        {COLUMNS.map((c) => {
          const col = tasks
            .filter((t) => c.statuses.includes(t.status))
            .sort((a, b) => (PRIORITY_ORDER[a.priority] ?? 9) - (PRIORITY_ORDER[b.priority] ?? 9) || a.id.localeCompare(b.id));
          return (
            <div key={c.key} className="flex min-w-0 flex-col rounded-lg bg-muted/50 ring-1 ring-border">
              <div className="flex items-center gap-1.5 px-2.5 py-2 text-[12px] font-semibold">
                <Dot tone={c.tone} />
                {c.label}
                <span className="ml-auto font-medium text-muted-foreground tabular">{col.length}</span>
              </div>
              <div className="flex max-h-[68vh] flex-col gap-1.5 overflow-y-auto px-1.5 pb-1.5 scrollbar-thin">
                {col.length === 0 ? (
                  <div className="px-1 py-3 text-center text-[11.5px] text-muted-foreground/70">Empty</div>
                ) : (
                  col.map((t) => <TaskCard key={t.id} t={t} all={all} onOpen={() => onOpenTask(t.id)} />)
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
