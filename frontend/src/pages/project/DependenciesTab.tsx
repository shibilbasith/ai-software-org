import { useMemo, useState } from "react";
import { EmptyState, IdText, KindTag, Panel } from "@/components/common";
import { StatusBadge, toneOf } from "@/components/status";
import { Button } from "@/components/ui/button";
import type { ProjectDetail, Task } from "@/lib/api";
import { cn } from "@/lib/utils";

const W = 196;
const H = 48;
const COL_GAP = 64;
const ROW_GAP = 10;
const PAD = 16;

const TONE_VAR: Record<string, string> = {
  running: "var(--st-running)",
  waiting: "var(--st-waiting)",
  blocked: "var(--st-blocked)",
  done: "var(--st-done)",
  idle: "var(--st-idle)",
  neutral: "var(--st-idle)",
};

type Edge = { from: string; to: string; dashed: boolean };

function layout(tasks: Task[]) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const depth = new Map<string, number>();
  const visiting = new Set<string>();
  const d = (id: string): number => {
    if (depth.has(id)) return depth.get(id)!;
    if (visiting.has(id)) return 0; // cycle guard
    visiting.add(id);
    const t = byId.get(id)!;
    const preds = [...t.depends_on.filter((x) => byId.has(x)), ...(t.parent_id && byId.has(t.parent_id) ? [t.parent_id] : [])];
    const v = preds.length ? Math.max(...preds.map(d)) + 1 : 0;
    visiting.delete(id);
    depth.set(id, v);
    return v;
  };
  tasks.forEach((t) => d(t.id));

  const cols: string[][] = [];
  for (const t of tasks) (cols[depth.get(t.id)!] ??= []).push(t.id);
  cols.forEach((c) => c.sort());

  // One barycentre sweep to reduce crossings.
  const pos = new Map<string, number>();
  cols.forEach((c) => c.forEach((id, i) => pos.set(id, i)));
  for (let ci = 1; ci < cols.length; ci++) {
    const bc = (id: string) => {
      const t = byId.get(id)!;
      const preds = [...t.depends_on, ...(t.parent_id ? [t.parent_id] : [])].filter((x) => pos.has(x));
      return preds.length ? preds.reduce((s, x) => s + pos.get(x)!, 0) / preds.length : pos.get(id)!;
    };
    cols[ci].sort((a, b) => bc(a) - bc(b));
    cols[ci].forEach((id, i) => pos.set(id, i));
  }

  const maxRows = Math.max(...cols.map((c) => c.length));
  const xy = new Map<string, { x: number; y: number }>();
  cols.forEach((c, ci) => {
    const offset = ((maxRows - c.length) * (H + ROW_GAP)) / 2;
    c.forEach((id, ri) => xy.set(id, { x: PAD + ci * (W + COL_GAP), y: PAD + offset + ri * (H + ROW_GAP) }));
  });

  const edges: Edge[] = [];
  for (const t of tasks) {
    for (const dep of t.depends_on) if (byId.has(dep)) edges.push({ from: dep, to: t.id, dashed: false });
    if (t.parent_id && byId.has(t.parent_id)) edges.push({ from: t.parent_id, to: t.id, dashed: true });
  }
  return {
    xy,
    edges,
    width: PAD * 2 + cols.length * W + (cols.length - 1) * COL_GAP,
    height: PAD * 2 + maxRows * H + (maxRows - 1) * ROW_GAP,
  };
}

function Graph({ tasks, onOpenTask }: { tasks: Task[]; onOpenTask: (id: string) => void }) {
  const { xy, edges, width, height } = useMemo(() => layout(tasks), [tasks]);
  const [hover, setHover] = useState<string | null>(null);
  const related = useMemo(() => {
    if (!hover) return null;
    const s = new Set([hover]);
    edges.forEach((e) => {
      if (e.from === hover) s.add(e.to);
      if (e.to === hover) s.add(e.from);
    });
    return s;
  }, [hover, edges]);

  return (
    <div className="overflow-auto rounded-lg border bg-card scrollbar-thin">
      <svg width={width} height={height} className="block">
        <defs>
          <marker id="arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
            <path d="M0,0 L8,4 L0,8 z" fill="var(--muted-foreground)" />
          </marker>
        </defs>
        {edges.map((e, i) => {
          const a = xy.get(e.from)!;
          const b = xy.get(e.to)!;
          const x1 = a.x + W;
          const y1 = a.y + H / 2;
          const x2 = b.x - 2;
          const y2 = b.y + H / 2;
          const mx = (x1 + x2) / 2;
          const on = !related || (related.has(e.from) && related.has(e.to) && (e.from === hover || e.to === hover));
          return (
            <path
              key={i}
              d={`M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`}
              fill="none"
              stroke={on && related ? "var(--primary)" : "var(--muted-foreground)"}
              strokeOpacity={on ? (related ? 0.9 : 0.35) : 0.08}
              strokeWidth={on && related ? 1.6 : 1}
              strokeDasharray={e.dashed ? "4 3" : undefined}
              markerEnd="url(#arrow)"
            />
          );
        })}
        {tasks.map((t) => {
          const p = xy.get(t.id)!;
          const tone = toneOf(t.status);
          const dim = related && !related.has(t.id);
          return (
            <g
              key={t.id}
              transform={`translate(${p.x},${p.y})`}
              className="cursor-pointer"
              opacity={dim ? 0.3 : 1}
              onMouseEnter={() => setHover(t.id)}
              onMouseLeave={() => setHover(null)}
              onClick={() => onOpenTask(t.id)}
            >
              <rect width={W} height={H} rx={6} fill="var(--card)" stroke={hover === t.id ? "var(--primary)" : "var(--border)"} />
              <rect width={3} height={H - 12} y={6} x={0} rx={1.5} fill={TONE_VAR[tone]} />
              <text x={10} y={17} fontSize={10.5} fontFamily="var(--font-mono)" fill="var(--muted-foreground)">
                {t.id} · {t.kind}
              </text>
              <text x={10} y={34} fontSize={12} fontWeight={500} fill="var(--foreground)">
                {t.title.length > 27 ? `${t.title.slice(0, 26)}…` : t.title}
              </text>
              <title>{`${t.id} ${t.title}\nstatus: ${t.status}\nassignee: ${t.assignee ?? "—"}\ndepends on: ${t.depends_on.join(", ") || "nothing"}`}</title>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function List({ tasks, onOpenTask }: { tasks: Task[]; onOpenTask: (id: string) => void }) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const dependents = new Map<string, string[]>();
  tasks.forEach((t) => t.depends_on.forEach((d) => dependents.set(d, [...(dependents.get(d) ?? []), t.id])));
  return (
    <Panel title="Dependency list">
      <table className="w-full text-[12.5px]">
        <thead className="text-left text-[11px] text-muted-foreground">
          <tr className="border-b">
            <th className="px-3 py-1.5 font-medium">Task</th>
            <th className="px-3 py-1.5 font-medium">Status</th>
            <th className="px-3 py-1.5 font-medium">Depends on</th>
            <th className="px-3 py-1.5 font-medium">Unblocks</th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {tasks.map((t) => (
            <tr key={t.id} className="align-top">
              <td className="px-3 py-1.5">
                <button className="flex items-center gap-1.5 text-left hover:underline" onClick={() => onOpenTask(t.id)}>
                  <IdText>{t.id}</IdText>
                  <KindTag kind={t.kind} />
                  <span>{t.title}</span>
                </button>
              </td>
              <td className="px-3 py-1.5">
                <StatusBadge status={t.status} />
              </td>
              <td className="px-3 py-1.5">
                <div className="flex flex-wrap gap-1.5">
                  {t.depends_on.length === 0 && <span className="text-muted-foreground">—</span>}
                  {t.depends_on.map((d) => (
                    <button
                      key={d}
                      onClick={() => onOpenTask(d)}
                      className={cn(
                        "font-mono text-[11.5px] hover:underline",
                        byId.get(d)?.status === "completed" ? "text-muted-foreground line-through" : "font-medium text-foreground",
                      )}
                      title={byId.get(d)?.title}
                    >
                      {d}
                    </button>
                  ))}
                </div>
              </td>
              <td className="px-3 py-1.5">
                <div className="flex flex-wrap gap-1.5">
                  {(dependents.get(t.id) ?? []).map((d) => (
                    <button key={d} onClick={() => onOpenTask(d)} className="font-mono text-[11.5px] text-primary hover:underline">
                      {d}
                    </button>
                  ))}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Panel>
  );
}

export function DependenciesTab({ p, onOpenTask }: { p: ProjectDetail; onOpenTask: (id: string) => void }) {
  const [view, setView] = useState<"graph" | "list">("graph");
  if (!p.tasks.length) return <EmptyState title="No tasks yet" />;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex rounded-md border p-0.5">
          {(["graph", "list"] as const).map((v) => (
            <Button key={v} size="xs" variant={view === v ? "secondary" : "ghost"} onClick={() => setView(v)} className="capitalize">
              {v}
            </Button>
          ))}
        </div>
        <span className="text-[12px] text-muted-foreground">
          Solid arrows: <code className="font-mono">depends_on</code>. Dashed: child tasks (code reviews, defect fixes). Hover a task to trace it; click to open.
        </span>
      </div>
      {view === "graph" ? <Graph tasks={p.tasks} onOpenTask={onOpenTask} /> : <List tasks={p.tasks} onOpenTask={onOpenTask} />}
    </div>
  );
}
