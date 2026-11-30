import { Check } from "lucide-react";
import type { StageInfo } from "@/lib/stages";
import { cn } from "@/lib/utils";

const SEG: Record<StageInfo["state"], string> = {
  done: "bg-done",
  active: "bg-running",
  blocked: "bg-blocked",
  waiting: "bg-waiting",
  queued: "bg-foreground/25",
  pending: "bg-muted",
  skipped: "bg-muted opacity-50",
};

export function StageStrip({ stages, compact }: { stages: StageInfo[]; compact?: boolean }) {
  return (
    <ol className="grid grid-cols-8 gap-1">
      {stages.map((s, i) => (
        <li key={s.key} className="min-w-0" title={`${s.label}: ${s.state}${s.total ? ` (${s.completed}/${s.total} tasks)` : ""}`}>
          <div className={cn("h-1.5 rounded-full", SEG[s.state], s.state === "active" && "animate-pulse-dot")} />
          {!compact && (
            <div className="mt-1.5 flex items-center gap-1 text-[11.5px]">
              <span
                className={cn(
                  "flex size-4 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold tabular",
                  s.state === "done" ? "bg-done/15 text-done" : "bg-muted text-muted-foreground",
                  s.state === "active" && "bg-running/15 text-running",
                  s.state === "blocked" && "bg-blocked/15 text-blocked",
                  s.state === "waiting" && "bg-waiting/20 text-foreground",
                )}
              >
                {s.state === "done" ? <Check className="size-2.5" /> : i + 1}
              </span>
              <span className={cn("truncate", s.state === "pending" || s.state === "skipped" ? "text-muted-foreground" : "font-medium")}>
                {s.label}
              </span>
              {s.total > 0 && s.state !== "done" && (
                <span className="ml-auto shrink-0 text-[10.5px] text-muted-foreground tabular">
                  {s.completed}/{s.total}
                </span>
              )}
            </div>
          )}
        </li>
      ))}
    </ol>
  );
}
