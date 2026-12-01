import { Ban, Bot, CircleCheck, Cog, Hand, ShieldAlert, ShieldCheck, UserRound } from "lucide-react";
import { cn } from "@/lib/utils";
import { humanize } from "@/lib/format";

export type Tone = "running" | "waiting" | "blocked" | "done" | "idle" | "neutral" | "accent";

const TONE_CLASSES: Record<Tone, string> = {
  running: "bg-running/10 text-running ring-transparent",
  waiting: "bg-waiting/16 text-waiting-fg ring-transparent",
  blocked: "bg-blocked/10 text-blocked ring-transparent",
  done: "bg-done/12 text-done ring-transparent",
  idle: "bg-muted text-muted-foreground ring-transparent",
  neutral: "bg-muted text-foreground/75 ring-transparent",
  accent: "bg-accent text-accent-foreground ring-transparent",
};

const DOT_CLASSES: Record<Tone, string> = {
  running: "bg-running",
  waiting: "bg-waiting",
  blocked: "bg-blocked",
  done: "bg-done",
  idle: "bg-idle",
  neutral: "bg-idle",
  accent: "bg-primary",
};

export function toneOf(status: string | null | undefined): Tone {
  switch (status) {
    case "in_progress":
    case "running":
    case "executing":
    case "planning":
    case "evaluation":
    case "intake":
    case "delivering":
    case "deploying":
    case "queued":
    case "building":
    case "integrating":
      return "running";
    case "waiting":
    case "awaiting_client":
    case "pending":
    case "paused":
    case "under_review":
    case "approved_pending":
      return "waiting";
    case "blocked":
    case "failed":
    case "rejected":
    case "terminated":
    case "error":
    case "denied":
    case "unhealthy":
    case "auth_failed":
    case "unavailable":
    case "rate_limited":
    case "bad_output":
      return "blocked";
    case "completed":
    case "delivered":
    case "approved":
    case "healthy":
    case "answered":
    case "ok":
    case "active":
    case "available":
    case "done":
      return "done";
    case "cancelled":
    case "superseded":
      return "idle";
    case "created":
    case "assigned":
      return "neutral";
    default:
      return "idle";
  }
}

const LABELS: Record<string, string> = {
  in_progress: "Working",
  under_review: "In review",
  awaiting_client: "Awaiting client",
  created: "Created",
  assigned: "Queued",
};

export function Dot({ tone, pulse, className }: { tone: Tone; pulse?: boolean; className?: string }) {
  return (
    <span
      className={cn("inline-block size-2 shrink-0 rounded-full", DOT_CLASSES[tone], pulse && "animate-pulse-dot", className)}
    />
  );
}

export function Pill({ tone, children, className, title }: { tone: Tone; children: React.ReactNode; className?: string; title?: string }) {
  return (
    <span
      title={title}
      className={cn(
        "inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium whitespace-nowrap ring-1 ring-inset",
        TONE_CLASSES[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

export function StatusBadge({ status, label, className }: { status: string | null | undefined; label?: string; className?: string }) {
  const tone = toneOf(status);
  return (
    <Pill tone={tone} className={className}>
      <Dot tone={tone} pulse={status === "in_progress" || status === "running"} />
      {label ?? LABELS[status ?? ""] ?? humanize(status)}
    </Pill>
  );
}

/** Permission / audit modes are a supervision concept, so they get shapes and icons, not just colour. */
export function ModeBadge({ mode, className }: { mode: string; className?: string }) {
  const base = "inline-flex h-6 items-center gap-1 rounded-full px-2.5 text-[11.5px] font-medium whitespace-nowrap";
  if (mode === "autonomous")
    return (
      <span className={cn(base, "text-muted-foreground ring-1 ring-border ring-inset", className)}>
        <Bot className="size-3" /> autonomous
      </span>
    );
  if (mode.startsWith("approval"))
    return (
      <span className={cn(base, "bg-accent text-accent-foreground ring-1 ring-primary/25 ring-inset", className)}>
        <ShieldCheck className="size-3" /> {mode.replace("approval:", "approval · ")}
      </span>
    );
  if (mode === "prohibited")
    return (
      <span className={cn(base, "bg-blocked/10 text-blocked ring-1 ring-blocked/30 ring-inset", className)}>
        <Ban className="size-3" /> prohibited
      </span>
    );
  if (mode === "human")
    return (
      <span className={cn(base, "bg-foreground text-background", className)}>
        <UserRound className="size-3" /> human
      </span>
    );
  if (mode === "system")
    return (
      <span className={cn(base, "border border-dashed border-border text-muted-foreground", className)}>
        <Cog className="size-3" /> system
      </span>
    );
  if (mode === "approved" || mode === "rejected")
    return (
      <span className={cn(base, mode === "approved" ? "text-done" : "text-blocked", "ring-1 ring-current/25 ring-inset", className)}>
        {mode === "approved" ? <CircleCheck className="size-3" /> : <ShieldAlert className="size-3" />} {mode}
      </span>
    );
  return (
    <span className={cn(base, "text-muted-foreground ring-1 ring-border ring-inset", className)}>
      <Hand className="size-3" /> {mode || "—"}
    </span>
  );
}

export function OutcomeBadge({ outcome }: { outcome: string }) {
  const tone: Tone = outcome === "ok" ? "done" : outcome === "pending" ? "waiting" : outcome ? "blocked" : "idle";
  return <Pill tone={tone}>{outcome || "—"}</Pill>;
}

export function PriorityMark({ priority }: { priority: string }) {
  const map: Record<string, string> = {
    critical: "text-blocked",
    high: "text-foreground",
    medium: "text-muted-foreground",
    low: "text-muted-foreground/70",
  };
  const bars = priority === "critical" ? 4 : priority === "high" ? 3 : priority === "medium" ? 2 : 1;
  return (
    <span className={cn("inline-flex items-end gap-[2px]", map[priority] ?? "text-muted-foreground")} title={`${priority} priority`}>
      {[1, 2, 3, 4].map((i) => (
        <span key={i} className={cn("w-[3px] rounded-[1px] bg-current", i > bars && "opacity-20")} style={{ height: 3 + i * 2 }} />
      ))}
    </span>
  );
}
