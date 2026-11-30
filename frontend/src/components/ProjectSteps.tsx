import {
  CircleCheck,
  Code2,
  Compass,
  FileText,
  FlaskConical,
  ListChecks,
  Rocket,
  type LucideIcon,
} from "lucide-react";
import type { ProjectDetail, Task } from "@/lib/api";
import { cn } from "@/lib/utils";

/**
 * The project's journey in six plain-language steps (grouping the eight
 * workflow stages), shared by the dashboard and the project page.
 */
export type StepState = "done" | "active" | "waiting" | "blocked" | "pending";

export interface Step {
  label: string;
  icon: LucideIcon;
  state: StepState;
  when?: string | null;
}

export const STEP_GROUPS: { label: string; flowLabel: string; icon: LucideIcon; kinds: string[] }[] = [
  { label: "Requirements", flowLabel: "Requirements analysed", icon: FileText, kinds: ["intake", "estimate", "evaluation"] },
  { label: "Planning", flowLabel: "Project plan created", icon: ListChecks, kinds: ["planning"] },
  { label: "Design", flowLabel: "Architecture designed", icon: Compass, kinds: ["architecture", "data_model"] },
  { label: "Development", flowLabel: "Development", icon: Code2, kinds: ["backend", "frontend", "bugfix", "review"] },
  { label: "Testing", flowLabel: "Testing", icon: FlaskConical, kinds: ["qa"] },
  { label: "Launch", flowLabel: "Deployment & delivery", icon: Rocket, kinds: ["deployment", "marketing", "final_qa", "final_arch_review", "delivery_verify", "final_approval"] },
];

const PEOPLE_WAIT = /awaiting (approval|client)/i;

export function steps(p: ProjectDetail): Step[] {
  return STEP_GROUPS.map((g) => {
    const ts = p.tasks.filter((t: Task) => g.kinds.includes(t.kind) && t.status !== "cancelled");
    const done = ts.length > 0 && ts.every((t) => t.status === "completed");
    let state: StepState = "pending";
    if (done) state = "done";
    else if (ts.some((t) => t.status === "failed" || (t.status === "blocked" && !PEOPLE_WAIT.test(t.blocked_reason))))
      state = "blocked";
    else if (ts.some((t) => t.status === "blocked") || (g.kinds.includes("intake") && p.status === "awaiting_client"))
      state = "waiting";
    else if (ts.some((t) => ["in_progress", "under_review", "approved", "waiting"].includes(t.status) || t.status === "completed"))
      state = "active";
    else if (ts.length && ts.some((t) => t.status === "assigned")) state = "active";
    const when = done
      ? ts.map((t) => t.completed_at).filter(Boolean).sort().at(-1)
      : ts.map((t) => t.started_at).filter(Boolean).sort()[0];
    return { label: g.label, icon: g.icon, state, when };
  });
}

const STEP_TEXT: Record<StepState, string> = {
  done: "Done",
  active: "In progress",
  waiting: "Waiting for you",
  blocked: "Needs help",
  pending: "Pending",
};

export function StepCircle({ s, size = "lg" }: { s: Step; size?: "lg" | "sm" }) {
  const Icon = s.state === "done" ? CircleCheck : s.icon;
  return (
    <span
      className={cn(
        "relative flex shrink-0 items-center justify-center rounded-full",
        size === "lg" ? "size-12" : "size-7",
        s.state === "done" && "bg-tint-mint text-tint-mint-fg",
        s.state === "active" && "animate-soft-pulse bg-primary text-primary-foreground shadow-[0_8px_20px_-8px_var(--primary)]",
        s.state === "waiting" && "bg-tint-amber text-tint-amber-fg ring-4 ring-tint-amber/60",
        s.state === "blocked" && "bg-blocked/12 text-blocked ring-4 ring-blocked/10",
        s.state === "pending" && "bg-muted text-muted-foreground/70",
      )}
    >
      <Icon className={size === "lg" ? "size-5" : "size-3.5"} strokeWidth={2} />
    </span>
  );
}


export function ProjectStepper({ steps: st, className }: { steps: Step[]; className?: string }) {
  return (
    <ol className={cn("grid grid-cols-6 gap-2", className)}>
      {st.map((s, i) => (
        <li key={s.label} className="relative flex flex-col items-center text-center">
          {i > 0 && (
            <span
              className={cn("absolute top-6 h-[2px]", st[i - 1].state === "done" ? "bg-tint-mint-fg/40" : "bg-border")}
              style={{ width: "calc(100% - 3rem)", right: "calc(50% + 1.5rem + 0.25rem)" }}
            />
          )}
          <StepCircle s={s} />
          <div className={cn("mt-2.5 text-[13.5px]", s.state === "active" || s.state === "waiting" ? "font-semibold" : "font-medium")}>
            {s.label}
          </div>
          <div
            className={cn(
              "text-[12px]",
              s.state === "active" && "text-primary",
              s.state === "waiting" && "text-tint-amber-fg",
              s.state === "blocked" && "text-blocked",
              (s.state === "done" || s.state === "pending") && "text-muted-foreground",
            )}
          >
            {STEP_TEXT[s.state]}
          </div>
        </li>
      ))}
    </ol>
  );
}
