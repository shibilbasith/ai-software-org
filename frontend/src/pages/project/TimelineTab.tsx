import { useQuery } from "@tanstack/react-query";
import { CircleDot, Gavel, Mail } from "lucide-react";
import { useState } from "react";
import { AgentName, EmptyState, IdText, Panel, QueryView } from "@/components/common";
import { FilterSelect } from "@/components/FilterSelect";
import { LIVE } from "@/hooks/queries";
import { api, type ProjectDetail, type TimelineItem } from "@/lib/api";
import { day, time } from "@/lib/format";
import { cn } from "@/lib/utils";

const ICON = {
  task: <CircleDot className="size-3.5 text-running" />,
  message: <Mail className="size-3.5 text-muted-foreground" />,
  decision: <Gavel className="size-3.5 text-primary" />,
};

export function TimelineTab({ p, onOpenTask }: { p: ProjectDetail; onOpenTask: (id: string) => void }) {
  const q = useQuery({ queryKey: ["timeline", p.id], queryFn: () => api.timeline(p.id), refetchInterval: LIVE });
  const [type, setType] = useState("");
  const [actor, setActor] = useState("");

  return (
    <Panel
      title="Timeline"
      count={q.data?.length}
      actions={
        <>
          <FilterSelect
            label="Type"
            value={type}
            onChange={setType}
            options={[
              { value: "task", label: "Task transitions" },
              { value: "message", label: "Messages" },
              { value: "decision", label: "Decisions" },
            ]}
          />
          <FilterSelect
            label="Actor"
            value={actor}
            onChange={setActor}
            options={[...new Set((q.data ?? []).map((e) => e.actor))].sort().map((a) => ({ value: a, label: a }))}
          />
        </>
      }
    >
      <QueryView q={q} empty={<EmptyState title="Nothing has happened yet" />}>
        {(items) => {
          const rows = items.filter((e) => (!type || e.type === type) && (!actor || e.actor === actor));
          if (!rows.length) return <EmptyState title="No events match the filters" />;
          const groups: [string, TimelineItem[]][] = [];
          for (const e of rows) {
            const d = day(e.ts);
            if (!groups.length || groups[groups.length - 1][0] !== d) groups.push([d, []]);
            groups[groups.length - 1][1].push(e);
          }
          return (
            <div className="flex flex-col">
              {groups.map(([d, es]) => (
                <div key={d}>
                  <div className="sticky top-0 border-b bg-muted/70 px-3 py-1 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase backdrop-blur">
                    {d}
                  </div>
                  <ol className="divide-y">
                    {es.map((e, i) => (
                      <li key={`${e.ref}-${i}`} className="grid grid-cols-[64px_18px_minmax(0,1fr)] gap-2 px-3 py-1.5 text-[12.5px]">
                        <span className="pt-px font-mono text-[11px] text-muted-foreground tabular">{time(e.ts)}</span>
                        <span className="pt-0.5">{ICON[e.type]}</span>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-x-2">
                            <AgentName id={e.actor} />
                            <span className={cn(e.type === "task" && "font-mono text-[12px]")}>{e.type === "task" ? e.title.replace(/^\s*→\s*/, "→ ") : e.title}</span>
                            {e.type === "task" ? (
                              <button className="font-mono text-[11.5px] text-primary hover:underline" onClick={() => onOpenTask(e.ref)}>
                                {e.ref}
                              </button>
                            ) : (
                              <IdText>{e.ref}</IdText>
                            )}
                          </div>
                          {e.detail && <div className="line-clamp-2 text-[12px] text-muted-foreground">{e.detail}</div>}
                        </div>
                      </li>
                    ))}
                  </ol>
                </div>
              ))}
            </div>
          );
        }}
      </QueryView>
    </Panel>
  );
}
