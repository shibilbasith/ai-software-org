import { Link } from "react-router";
import { Avatar, EmptyState, PageHeader, QueryView } from "@/components/common";
import { Dot, StatusBadge } from "@/components/status";
import { useActivity, useAgents } from "@/hooks/queries";
import type { Activity, Agent } from "@/lib/api";
import { pct, usd } from "@/lib/format";
import { cn } from "@/lib/utils";

function Count({ label, n, tone }: { label: string; n: number; tone?: "running" | "blocked" | "waiting" | "done" }) {
  return (
    <div className="flex flex-col items-center">
      <span
        className={cn(
          "text-[13px] font-semibold tabular",
          !n && "text-muted-foreground/50",
          n > 0 && tone === "running" && "text-running",
          n > 0 && tone === "blocked" && "text-blocked",
          n > 0 && tone === "waiting" && "text-waiting-fg",
          n > 0 && tone === "done" && "text-done",
        )}
      >
        {n}
      </span>
      <span className="text-[10.5px] text-muted-foreground">{label}</span>
    </div>
  );
}

function AgentCard({ a, running }: { a: Agent; running: Activity["running"] }) {
  const w = a.workload;
  const mine = running.filter((r) => r.agent === a.id);
  return (
    <Link
      to={`/agents/${a.id}`}
      className={cn(
        "flex flex-col gap-2.5 rounded-lg border bg-card p-3 transition-colors hover:border-foreground/25",
        a.status === "terminated" && "opacity-60",
      )}
    >
      <div className="flex items-start gap-2.5">
        <Avatar id={a.id} className="size-8 text-[13px]" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="text-[13.5px] font-semibold">{a.name}</span>
            {a.status !== "active" && <StatusBadge status={a.status} />}
            {w?.at_capacity && <span className="text-[11px] font-medium text-running">at capacity</span>}
          </div>
          <div className="truncate text-[12px] text-muted-foreground">{a.role}</div>
        </div>
        <span className="font-mono text-[10.5px] text-muted-foreground">{a.id}</span>
      </div>
      <div className="min-h-9 rounded-md bg-muted/60 px-2 py-1.5 text-[12px]">
        {mine.length ? (
          mine.map((r) => (
            <div key={r.id} className="flex items-center gap-1.5">
              <Dot tone="running" pulse />
              <span className="truncate font-medium">{r.task_title}</span>
              <span className="ml-auto shrink-0 font-mono text-[10.5px] text-muted-foreground">{r.task_id}</span>
            </div>
          ))
        ) : (
          <div className="flex items-center gap-1.5 text-muted-foreground">
            <Dot tone="idle" />
            {a.status === "active" ? (w && w.queued ? `Idle · ${w.queued} queued` : "Idle") : `Not taking work (${a.status})`}
          </div>
        )}
      </div>
      {w && (
        <>
          <div className="grid grid-cols-5 gap-1">
            <Count label="queued" n={w.queued} />
            <Count label="running" n={w.running} tone="running" />
            <Count label="blocked" n={w.blocked + w.waiting} tone="blocked" />
            <Count label="done" n={w.completed} tone="done" />
            <Count label="failed" n={w.failed} tone="blocked" />
          </div>
          <div className="flex items-center justify-between border-t pt-2 text-[11.5px] text-muted-foreground">
            <span>
              success <span className="font-medium text-foreground tabular">{w.success_rate === null ? "—" : pct(w.success_rate * 100)}</span>
            </span>
            <span>
              review rejections <span className="font-medium text-foreground tabular">{w.review_rejections}</span>
            </span>
            <span>
              cost <span className="font-medium text-foreground tabular">{usd(w.cost_usd)}</span>
            </span>
          </div>
        </>
      )}
    </Link>
  );
}

export default function Agents() {
  const q = useAgents();
  const act = useActivity();
  return (
    <>
      <PageHeader title="Agents" description="The organisation chart. Open an agent to change its responsibilities, permissions and effort, pause it, or send it a message." />
      <QueryView q={q} empty={<EmptyState title="No agents" hint="The backend seeds the 12 agents on boot." />}>
        {(agents) => {
          const depts: [string, Agent[]][] = [];
          for (const a of agents) {
            const g = depts.find(([d]) => d === a.department);
            if (g) g[1].push(a);
            else depts.push([a.department, [a]]);
          }
          return (
            <div className="flex flex-wrap gap-x-4 gap-y-5">
              {depts.map(([dept, list]) => (
                <section key={dept} className="min-w-0" style={{ flex: `${list.length} 1 ${list.length * 290}px` }}>
                  <h2 className="mb-2 flex items-center gap-2 text-[11.5px] font-semibold tracking-wider text-muted-foreground uppercase">
                    {dept}
                    <span className="h-px flex-1 bg-border" />
                    <span className="font-medium tracking-normal normal-case tabular">{list.length}</span>
                  </h2>
                  <div className="grid gap-2.5" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(270px, 1fr))" }}>
                    {list.map((a) => (
                      <AgentCard key={a.id} a={a} running={act.data?.running ?? []} />
                    ))}
                  </div>
                </section>
              ))}
            </div>
          );
        }}
      </QueryView>
    </>
  );
}
