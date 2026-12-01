import {
  ArrowRight,
  CheckCircle2,
  Clock3,
  Cpu,
  ExternalLink,
  Hourglass,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  Coffee,
  ShieldAlert,
  TriangleAlert,
  X,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { LoadingRows } from "@/components/common";
import { useLive } from "@/hooks/queries";
import { useAction } from "@/hooks/useAction";
import { lookOf, RoleAvatar } from "@/lib/agentLook";
import { api, type LiveAgent, type LiveState } from "@/lib/api";
import { ago, usd } from "@/lib/format";
import { duration, KIND_LABEL, liveAction, modelName, waitingReason } from "@/lib/liveAction";
import { narrate } from "@/lib/narrate";
import { cn } from "@/lib/utils";

/* ------------------------------------------------------------------ small hooks */

function useNow(ms = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

function useFullscreen() {
  const [on, setOn] = useState(() => !!document.fullscreenElement);
  useEffect(() => {
    const f = () => setOn(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", f);
    return () => document.removeEventListener("fullscreenchange", f);
  }, []);
  const toggle = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void document.documentElement.requestFullscreen?.().catch(() => {});
  };
  return { on, toggle };
}

/* ------------------------------------------------------------------ state styling */

const STATE: Record<LiveState, { label: string; pill: string; card: string; icon: LucideIcon }> = {
  working: { label: "Working", pill: "bg-running/12 text-running", card: "ring-2 ring-running/35 shadow-lift", icon: Play },
  needs_you: { label: "Needs you", pill: "bg-tint-amber text-tint-amber-fg", card: "ring-2 ring-tint-amber-fg/40", icon: ShieldAlert },
  blocked: { label: "Stuck", pill: "bg-blocked/12 text-blocked", card: "ring-2 ring-blocked/30", icon: TriangleAlert },
  waiting: { label: "Waiting", pill: "bg-tint-sand text-tint-sand-fg", card: "", icon: Hourglass },
  queued: { label: "Up next", pill: "bg-tint-violet text-tint-violet-fg", card: "", icon: Clock3 },
  in_review: { label: "In review", pill: "bg-tint-mint text-tint-mint-fg", card: "", icon: Hourglass },
  idle: { label: "Available", pill: "bg-muted text-muted-foreground", card: "opacity-[0.88]", icon: Coffee },
  paused: { label: "Paused", pill: "bg-muted text-foreground/70", card: "opacity-70", icon: Pause },
  terminated: { label: "Stopped", pill: "bg-blocked/10 text-blocked", card: "opacity-70", icon: X },
};

function StatePill({ state, className }: { state: LiveState; className?: string }) {
  const s = STATE[state];
  return (
    <span className={cn("inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-semibold", s.pill, className)}>
      {state === "working" ? <span className="size-2 animate-pulse-dot rounded-full bg-running" /> : <s.icon className="size-3.5" />}
      {s.label}
    </span>
  );
}

function TypingDots() {
  return (
    <span className="ml-1 inline-flex gap-0.5 align-middle" aria-hidden>
      {[0, 1, 2].map((i) => (
        <span key={i} className="size-1 animate-pulse-dot rounded-full bg-current" style={{ animationDelay: `${i * 0.2}s` }} />
      ))}
    </span>
  );
}

/* ------------------------------------------------------------------ "right now" block */

function NowBlock({ a, now, large }: { a: LiveAgent; now: number; large?: boolean }) {
  const t = a.current;
  if (a.state === "working" && a.run) {
    const act = liveAction(a.run.last_activity);
    return (
      <div className="rounded-2xl bg-running/8 p-3.5">
        <div className={cn("flex items-center gap-2.5 font-semibold text-running", large ? "text-[18px]" : "text-[15px]")}>
          <span className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-card text-running shadow-soft">
            <act.icon className="size-4" />
          </span>
          <span className="min-w-0 truncate">
            {act.verb}
            <TypingDots />
          </span>
        </div>
        {act.detail && <div className="mt-1.5 truncate pl-[2.6rem] font-mono text-[12px] text-foreground/65">{act.detail}</div>}
        <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 pl-[2.6rem] text-[12px] text-muted-foreground">
          <span className="inline-flex items-center gap-1">
            <Clock3 className="size-3.5" /> {duration(a.run.started_at, now)}
          </span>
          <span>step {a.run.turns + 1}</span>
          {a.run.model && (
            <span className="inline-flex items-center gap-1" title={a.run.model}>
              <Cpu className="size-3.5" /> {modelName(a.run.model)}
            </span>
          )}
          <span className="tabular">{usd(a.run.cost_usd)}</span>
        </div>
      </div>
    );
  }
  const box = (tone: string, Icon: LucideIcon, title: string, sub?: React.ReactNode, action?: React.ReactNode) => (
    <div className={cn("rounded-2xl p-3.5", tone)}>
      <div className={cn("flex items-center gap-2.5 font-semibold", large ? "text-[17px]" : "text-[14.5px]")}>
        <Icon className="size-4.5 shrink-0" />
        <span className="min-w-0 truncate">{title}</span>
      </div>
      {sub && <div className="mt-1 pl-7 text-[12.5px] leading-snug opacity-80">{sub}</div>}
      {action && <div className="mt-2.5 pl-7">{action}</div>}
    </div>
  );
  switch (a.state) {
    case "needs_you":
      return box(
        "bg-tint-amber/80 text-tint-amber-fg",
        ShieldAlert,
        waitingReason(a.state_reason),
        "The agent paused this task until you decide.",
        <Button size="xs" asChild onClick={(e) => e.stopPropagation()}>
          <Link to={/client/i.test(a.state_reason) && t ? `/projects/${t.project_id}` : "/approvals"}>
            Decide now <ArrowRight />
          </Link>
        </Button>,
      );
    case "blocked":
      return box("bg-blocked/8 text-blocked", TriangleAlert, "Stuck: the Project Manager is helping", waitingReason(a.state_reason));
    case "waiting":
      return box(
        "bg-tint-sand/80 text-tint-sand-fg",
        Hourglass,
        waitingReason(a.state_reason) || "Waiting for another task",
        a.waiting_on.length ? (
          <>
            {a.waiting_on
              .slice(0, large ? 6 : 2)
              .map((d) => `${d.title} (${lookOf(d.assignee).short})`)
              .join(", ")}
            {!large && a.waiting_on.length > 2 && ` and ${a.waiting_on.length - 2} more`}
          </>
        ) : undefined,
      );
    case "queued":
      return box("bg-tint-violet/70 text-tint-violet-fg", Clock3, "Starting soon", "Waiting for a free slot or for earlier work to finish.");
    case "in_review":
      return box("bg-tint-mint/80 text-tint-mint-fg", Hourglass, "Work handed in for review", `The Code Reviewer is checking “${a.in_review[0]?.title}”.`);
    case "paused":
      return box("bg-muted text-foreground/70", Pause, "Paused by you", "Resume the agent from its details.");
    case "terminated":
      return box("bg-blocked/8 text-blocked", X, "Stopped by you");
    default: {
      const last = a.done[0];
      return box(
        "bg-muted/70 text-foreground/65",
        Coffee,
        "Available for work",
        last ? (
          <>
            Last finished “{last.title}” · {ago(last.completed_at)}
          </>
        ) : (
          "Hasn't been needed yet"
        ),
      );
    }
  }
}

/* ------------------------------------------------------------------ desks */

/** Opens the drawer on click / Enter without nesting buttons (the desk can hold a link). */
function clickable(onOpen: () => void) {
  return {
    role: "button" as const,
    tabIndex: 0,
    onClick: onOpen,
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        onOpen();
      }
    },
  };
}

function ScreenLine({ a }: { a: LiveAgent }) {
  const t = a.current;
  if (a.state === "working" && a.run) {
    const act = liveAction(a.run.last_activity);
    return (
      <div className="flex items-center gap-2 rounded-lg bg-running/8 px-3 py-2 text-[13px] text-running">
        <act.icon className="size-4 shrink-0" />
        <span className="min-w-0 truncate font-medium">
          {act.verb}
          {act.detail && <span className="font-mono text-[12px] font-normal text-foreground/60"> · {act.detail}</span>}
        </span>
        <TypingDots />
      </div>
    );
  }
  if (a.state === "needs_you") {
    return (
      <div className="flex items-center gap-2 rounded-lg bg-tint-amber/80 px-3 py-2 text-[13px] text-tint-amber-fg">
        <ShieldAlert className="size-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate font-medium">{waitingReason(a.state_reason)}</span>
        <Button size="xs" asChild onClick={(e) => e.stopPropagation()}>
          <Link to={/client/i.test(a.state_reason) && t ? `/projects/${t.project_id}` : "/approvals"}>
            Decide <ArrowRight />
          </Link>
        </Button>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-2 rounded-lg bg-blocked/8 px-3 py-2 text-[13px] text-blocked">
      <TriangleAlert className="size-4 shrink-0" />
      <span className="min-w-0 truncate font-medium">Stuck · {waitingReason(a.state_reason) || "the Project Manager is helping"}</span>
    </div>
  );
}

/** A working agent: a monitor showing the task, with the person sitting below it. */
function Desk({ a, now, onOpen }: { a: LiveAgent; now: number; onOpen: () => void }) {
  const look = lookOf(a.id);
  const t = a.current;
  const recent = a.recent
    .map((e) => ({ e, x: narrate(e) }))
    .filter((r) => r.x && r.x.tone !== "quiet")
    .slice(0, 2);
  return (
    <div {...clickable(onOpen)} className="group flex cursor-pointer flex-col text-left outline-none">
      <div
        className={cn(
          "soft-card overflow-hidden transition-shadow group-hover:shadow-lift group-focus-visible:ring-2 group-focus-visible:ring-ring",
          STATE[a.state].card,
        )}
      >
        {/* window title bar */}
        <div className="flex items-center gap-2.5 border-b border-border/70 bg-muted/50 px-3.5 py-2">
          <span className="flex gap-1.5" aria-hidden>
            <span className="size-2.5 rounded-full bg-foreground/12" />
            <span className="size-2.5 rounded-full bg-foreground/12" />
            <span className="size-2.5 rounded-full bg-foreground/12" />
          </span>
          <span className="min-w-0 flex-1 truncate text-[12px] text-muted-foreground">{t?.project_name ?? "No project"}</span>
          {a.run && (
            <span className="inline-flex shrink-0 items-center gap-1 text-[12px] text-muted-foreground tabular">
              <Clock3 className="size-3.5" /> {duration(a.run.started_at, now)}
            </span>
          )}
        </div>
        {/* screen */}
        <div className="flex flex-col gap-3 p-4">
          <div>
            {t && (
              <span className="rounded-full bg-muted px-2 py-0.5 text-[11.5px] font-medium text-muted-foreground">
                {KIND_LABEL[t.kind] ?? t.kind}
              </span>
            )}
            <div className="mt-1.5 line-clamp-2 min-h-[2.6em] text-[17px] leading-snug font-semibold">{t?.title ?? "Picking up work…"}</div>
          </div>
          <ScreenLine a={a} />
          <ul className="flex min-h-[2.5rem] flex-col gap-1">
            {recent.map(({ e, x }) => (
              <li key={e.id} className="flex items-baseline gap-2 text-[12px] text-foreground/55">
                <CheckCircle2 className="size-3 shrink-0 translate-y-0.5 text-done/70" />
                <span className="min-w-0 flex-1 truncate">
                  {x!.text}
                  {x!.detail && <span className="text-muted-foreground">: {x!.detail}</span>}
                </span>
                <span className="shrink-0 text-[11px] text-muted-foreground">{ago(e.ts)}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
      {/* monitor stand */}
      <div className="mx-auto h-2.5 w-14 bg-border/80" aria-hidden />
      <div className="mx-auto h-1 w-24 rounded-full bg-border/80" aria-hidden />
      {/* the person */}
      <div className="mt-2 flex items-center gap-2.5 px-1">
        <span className="relative">
          <RoleAvatar id={a.id} size="md" />
          {a.state === "working" && (
            <span className="absolute -right-0.5 -bottom-0.5 size-3 animate-pulse-dot rounded-full border-2 border-background bg-running" />
          )}
        </span>
        <div className="min-w-0 flex-1 leading-tight">
          <div className="truncate text-[14px] font-semibold">{a.name}</div>
          <div className="truncate text-[12px] text-muted-foreground">{look.short}</div>
        </div>
        {a.run ? (
          <div className="shrink-0 text-right text-[11.5px] leading-tight text-muted-foreground">
            <div className="inline-flex items-center gap-1" title={a.run.model ?? ""}>
              <Cpu className="size-3" /> {modelName(a.run.model)}
            </div>
            <div className="tabular">
              step {a.run.turns + 1} · {usd(a.run.cost_usd)}
            </div>
          </div>
        ) : (
          <StatePill state={a.state} className="h-6 px-2.5 text-[11.5px]" />
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ side panel rows */

/** An earlier task this agent depends on that failed: nothing will move until someone retries it. */
const failedDep = (a: LiveAgent) => a.waiting_on.find((d) => d.status === "failed");

function QueueRow({ a, nameOf, onOpen }: { a: LiveAgent; nameOf: (id: string | null) => string; onOpen: () => void }) {
  const task = a.current ?? a.queue[0];
  const deps = [...new Set(a.waiting_on.map((d) => d.assignee).filter(Boolean))] as string[];
  const blockers = deps.filter((id) => id !== a.id);
  const ownWork = deps.includes(a.id);
  const failed = failedDep(a);
  let status: React.ReactNode;
  if (failed) {
    status = (
      <span className="flex min-w-0 items-center gap-1.5 font-medium text-blocked">
        <TriangleAlert className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate">
          Stuck: “{failed.title}” failed{failed.assignee && failed.assignee !== a.id ? ` (${nameOf(failed.assignee)})` : ""}
        </span>
      </span>
    );
  } else if (a.state === "waiting" && blockers.length) {
    status = (
      <>
        <Hourglass className="size-3.5 shrink-0" />
        <span className="shrink-0">Waiting on</span>
        <span className="flex -space-x-1.5">
          {blockers.slice(0, 3).map((id) => (
            <RoleAvatar key={id} id={id} size="sm" className="size-5 rounded-md ring-2 ring-card [&_svg]:size-3" />
          ))}
        </span>
        <span className="min-w-0 truncate">
          {blockers.map(nameOf).join(", ")}
          {ownWork && " and their own earlier task"}
        </span>
      </>
    );
  } else {
    const S = STATE[a.state];
    const text = ownWork
      ? "Finishing their own earlier task first"
      : a.state === "queued"
        ? "Starting soon"
        : a.state === "in_review"
          ? "Handed in, being reviewed"
          : waitingReason(a.state_reason) || S.label;
    status = (
      <>
        <S.icon className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate">{text}</span>
      </>
    );
  }
  return (
    <button
      onClick={onOpen}
      className={cn(
        "flex w-full items-start gap-3 rounded-xl px-2.5 py-2.5 text-left outline-none hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-ring",
        failed && "bg-blocked/6",
      )}
    >
      <RoleAvatar id={a.id} size="md" />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-1.5">
          <span className="text-[13.5px] font-semibold">{a.name}</span>
          <span className="truncate text-[12px] text-muted-foreground">{lookOf(a.id).short}</span>
        </div>
        <div className="truncate text-[13px] text-foreground/85">{task?.title ?? (a.in_review[0]?.title || "—")}</div>
        <div className="mt-1 flex items-center gap-1.5 text-[12px] text-muted-foreground">{status}</div>
      </div>
    </button>
  );
}

function FreeChip({ a, onOpen }: { a: LiveAgent; onOpen: () => void }) {
  const last = a.done[0];
  const sub = a.state === "paused" ? "Paused" : a.state === "terminated" ? "Stopped" : last ? `Done: ${last.title}` : lookOf(a.id).short;
  return (
    <button
      onClick={onOpen}
      title={last ? `Last finished “${last.title}” ${ago(last.completed_at)}` : undefined}
      className={cn(
        "flex min-w-0 items-center gap-2.5 rounded-xl px-2.5 py-2 text-left outline-none hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-ring",
        a.state !== "idle" && "opacity-70",
      )}
    >
      <RoleAvatar id={a.id} size="sm" />
      <div className="min-w-0 leading-tight">
        <div className="truncate text-[13px] font-medium">{a.name}</div>
        <div className="truncate text-[11.5px] text-muted-foreground">{sub}</div>
      </div>
    </button>
  );
}

function PanelHeading({ title, count, hint }: { title: string; count: number; hint?: string }) {
  return (
    <div className="mb-1.5 flex items-baseline gap-2 px-2.5">
      <h2 className="text-[13px] font-semibold">{title}</h2>
      <span className="text-[12px] text-muted-foreground tabular">{count}</span>
      {hint && <span className="ml-auto text-[11.5px] text-muted-foreground">{hint}</span>}
    </div>
  );
}

/* ------------------------------------------------------------------ details drawer */

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="px-6 py-4">
      <h3 className="mb-2.5 text-[12px] font-semibold tracking-wide text-muted-foreground uppercase">{title}</h3>
      {children}
    </section>
  );
}

function AgentDrawer({ a, now, onClose }: { a: LiveAgent | null; now: number; onClose: () => void }) {
  // The id is an argument (not read from `a` in the closure): the React Compiler
  // reads closure dependencies during render, and `a` is null when the drawer is closed.
  const setStatus = useAction((id: string, s: "active" | "paused") => api.setAgentStatus(id, s), "Agent updated");
  const t = a?.current;
  return (
    <Sheet open={!!a} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full gap-0 overflow-y-auto p-0 scrollbar-thin data-[side=right]:sm:max-w-[560px]">
        {a && (
          <>
            <SheetHeader className="border-b bg-gradient-to-b from-muted/60 to-transparent px-6 pt-6 pb-5">
              <div className="flex items-center gap-4">
                <RoleAvatar id={a.id} size="xl" />
                <div className="min-w-0 flex-1">
                  <SheetTitle className="font-display text-[28px] leading-tight font-normal">{a.name}</SheetTitle>
                  <SheetDescription className="text-[13.5px]">
                    {a.role} · {a.department}
                  </SheetDescription>
                </div>
                <StatePill state={a.state} />
              </div>
            </SheetHeader>

            <Section title="Right now">
              <NowBlock a={a} now={now} large />
              {a.run && (
                <Button variant="outline" size="sm" className="mt-3" asChild>
                  <Link to={`/runs/${a.run.id}`}>
                    Watch the full conversation <ExternalLink />
                  </Link>
                </Button>
              )}
            </Section>

            {t && (
              <Section title="Current task">
                <div className="soft-card p-4">
                  <div className="text-[16px] font-semibold">{t.title}</div>
                  <div className="mt-1 flex flex-wrap gap-1.5 text-[12px] text-muted-foreground">
                    <span className="rounded-full bg-muted px-2 py-0.5">{KIND_LABEL[t.kind] ?? t.kind}</span>
                    <span className="rounded-full bg-muted px-2 py-0.5">{t.project_name}</span>
                    {t.milestone && <span className="rounded-full bg-muted px-2 py-0.5">{t.milestone}</span>}
                    <span className="rounded-full bg-muted px-2 py-0.5">{t.priority} priority</span>
                    {t.started_at && <span className="rounded-full bg-muted px-2 py-0.5">started {ago(t.started_at)}</span>}
                  </div>
                  <p className="mt-3 line-clamp-6 text-[13.5px] leading-relaxed whitespace-pre-wrap text-foreground/80">{t.description}</p>
                  {t.completion_criteria.length > 0 && (
                    <>
                      <div className="mt-3 text-[12.5px] font-semibold">Done when</div>
                      <ul className="mt-1 flex flex-col gap-1">
                        {t.completion_criteria.map((c) => (
                          <li key={c} className="flex gap-2 text-[13px] text-foreground/75">
                            <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-tint-mint-fg" /> {c}
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                  {t.deliverables.length > 0 && (
                    <div className="mt-3 flex flex-wrap gap-1.5">
                      {t.deliverables.map((d) => (
                        <span key={d} className="rounded-full bg-tint-blue px-2.5 py-0.5 text-[12px] text-tint-blue-fg">
                          {d.replace(/^doc:/, "📄 ").replace(/^file:/, "🗂 ")}
                        </span>
                      ))}
                    </div>
                  )}
                  {(t.review_cycles > 0 || t.attempts > 0) && (
                    <div className="mt-3 text-[12.5px] text-muted-foreground">
                      {t.review_cycles > 0 && `Sent back by code review ${t.review_cycles}× · `}
                      {t.attempts > 0 && `retried ${t.attempts}× (on a stronger AI model)`}
                    </div>
                  )}
                  <Link
                    to={`/projects/${t.project_id}?tab=board&task=${t.id}`}
                    className="mt-3 inline-flex items-center gap-1 text-[13px] font-medium text-primary hover:underline"
                  >
                    Open task on the board <ArrowRight className="size-3.5" />
                  </Link>
                </div>
              </Section>
            )}

            {a.queue.length > 0 && (
              <Section title={`Up next (${a.queue.length})`}>
                <ul className="flex flex-col gap-2">
                  {a.queue.map((q) => (
                    <li key={q.id} className="flex items-center gap-3 rounded-xl bg-muted/60 px-3 py-2">
                      <Clock3 className="size-4 shrink-0 text-muted-foreground" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[13.5px] font-medium">{q.title}</div>
                        <div className="text-[12px] text-muted-foreground">
                          {KIND_LABEL[q.kind] ?? q.kind} · {q.project_name}
                          {q.status !== "assigned" && ` · ${waitingReason(q.blocked_reason) || q.status}`}
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              </Section>
            )}

            <Section title="What they did recently">
              {a.recent.length ? (
                <ul className="flex flex-col gap-2">
                  {a.recent
                    .map((e) => ({ e, x: narrate(e) }))
                    .filter((r) => r.x)
                    .map(({ e, x }) => (
                      <li key={e.id} className="flex items-baseline gap-2.5 text-[13.5px]">
                        <span className="size-1.5 shrink-0 -translate-y-0.5 rounded-full bg-tint-blue-fg/50" />
                        <span className="min-w-0 flex-1">
                          {x!.text}
                          {x!.detail && <span className="text-muted-foreground">: {x!.detail}</span>}
                        </span>
                        <span className="shrink-0 text-[12px] text-muted-foreground">{ago(e.ts)}</span>
                      </li>
                    ))}
                </ul>
              ) : (
                <p className="text-[13.5px] text-muted-foreground">Nothing yet.</p>
              )}
            </Section>

            {a.done.length > 0 && (
              <Section title={`Finished work (${a.completed_count})`}>
                <ul className="flex flex-col gap-2">
                  {a.done.map((d) => (
                    <li key={d.id} className="flex items-center gap-2.5 text-[13.5px]">
                      <CheckCircle2 className="size-4 shrink-0 text-tint-mint-fg" />
                      <span className="min-w-0 flex-1 truncate">{d.title}</span>
                      <span className="shrink-0 text-[12px] text-muted-foreground">{ago(d.completed_at)}</span>
                    </li>
                  ))}
                </ul>
              </Section>
            )}

            <Section title="Responsibilities">
              <ul className="flex flex-col gap-1.5">
                {a.responsibilities.map((r) => (
                  <li key={r} className="flex gap-2 text-[13.5px] text-foreground/80">
                    <span className="mt-2 size-1 shrink-0 rounded-full bg-foreground/40" /> {r}
                  </li>
                ))}
              </ul>
              <div className="mt-3 text-[12.5px] text-muted-foreground">
                AI spend so far {usd(a.cost_usd)} · thinking effort {a.effort}
              </div>
            </Section>

            <div className="sticky bottom-0 flex gap-2 border-t bg-popover/95 px-6 py-3 backdrop-blur">
              {a.status === "active" ? (
                <Button variant="outline" disabled={setStatus.pending} onClick={() => void setStatus.run(a.id, "paused").catch(() => {})}>
                  <Pause /> Pause agent
                </Button>
              ) : (
                <Button disabled={setStatus.pending} onClick={() => void setStatus.run(a.id, "active").catch(() => {})}>
                  <Play /> Resume agent
                </Button>
              )}
              <Button variant="ghost" asChild>
                <Link to={`/agents/${a.id}`}>Settings & permissions</Link>
              </Button>
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

/* ------------------------------------------------------------------ page */

export default function LiveTeam() {
  const { data, dataUpdatedAt, error } = useLive();
  const now = useNow();
  const fs = useFullscreen();
  // The open agent lives in the URL (/live?agent=qa) so a view can be linked to.
  const [params, setParams] = useSearchParams();
  const openId = params.get("agent");
  const setOpenId = (id: string | null) => setParams(id ? { agent: id } : {}, { replace: true });
  const agents = data?.agents ?? [];
  const open = agents.find((a) => a.id === openId) ?? null;
  const count = (s: LiveState[]) => agents.filter((a) => s.includes(a.state)).length;
  const working = count(["working"]);
  const nameOf = (id: string | null) => agents.find((x) => x.id === id)?.name ?? lookOf(id).short;
  // Attention first, then the people actually working.
  const ORDER: Partial<Record<LiveState, number>> = { needs_you: 0, blocked: 1, working: 2, waiting: 0, in_review: 1, queued: 2 };
  const pick = (s: LiveState[]) => agents.filter((a) => s.includes(a.state)).sort((x, y) => (ORDER[x.state] ?? 9) - (ORDER[y.state] ?? 9));
  const active = pick(["needs_you", "blocked", "working"]);
  const lined = pick(["waiting", "in_review", "queued"]).sort((x, y) => Number(!!failedDep(y)) - Number(!!failedDep(x)));
  const stuckOnFailure = lined.filter((a) => failedDep(a)).length;
  const free = pick(["idle", "paused", "terminated"]);

  return (
    <div className="flex h-screen flex-col overflow-hidden">
      <header className="flex h-[72px] shrink-0 items-center gap-4 px-6">
        <Link to="/" className="flex items-center gap-2.5" title="Back to the dashboard">
          <svg viewBox="0 0 32 32" className="size-8" aria-hidden>
            <rect x="3" y="3" width="15" height="15" rx="5" className="fill-tint-blue-fg" opacity="0.9" />
            <rect x="14" y="14" width="15" height="15" rx="5" className="fill-tint-amber-fg" opacity="0.85" />
            <circle cx="24" cy="8" r="4.5" className="fill-tint-mint-fg" />
          </svg>
        </Link>
        <div className="min-w-0">
          <h1 className="font-display text-[28px] leading-none">Your team, live</h1>
          <div className="mt-1 flex items-center gap-1.5 text-[12.5px] text-muted-foreground">
            <span className={cn("size-2 rounded-full", error ? "bg-blocked" : "animate-pulse-dot bg-done")} />
            {error ? "Connection lost, retrying…" : `Live · updated ${dataUpdatedAt ? ago(new Date(dataUpdatedAt).toISOString()) : "…"}`}
            {data?.llm_mode === "scripted" && <span className="ml-1 rounded-full bg-tint-amber px-2 text-tint-amber-fg">demo mode, no AI</span>}
          </div>
        </div>
        <div className="mx-auto hidden items-center gap-2 lg:flex">
          {([
            ["working", `${working} working`],
            ["needs_you", `${count(["needs_you"])} need you`],
            ["blocked", `${count(["blocked"]) + stuckOnFailure} stuck`],
            ["queued", `${count(["queued", "waiting", "in_review"]) - stuckOnFailure} waiting`],
            ["idle", `${count(["idle", "paused", "terminated"])} available`],
          ] as [LiveState, string][]).map(([s, label]) => (
            <span key={s} className={cn("inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-medium", STATE[s].pill)}>
              {s === "working" && working > 0 ? <span className="size-2 animate-pulse-dot rounded-full bg-running" /> : null}
              {label}
            </span>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-2 lg:ml-0">
          <Button variant="outline" onClick={fs.toggle}>
            {fs.on ? <Minimize2 /> : <Maximize2 />} {fs.on ? "Exit full screen" : "Full screen"}
          </Button>
          <Button variant="ghost" size="icon" asChild title="Close">
            <Link to="/">
              <X />
            </Link>
          </Button>
        </div>
      </header>

      <main className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 pb-6 scrollbar-thin lg:flex-row lg:overflow-hidden">
        {!data ? (
          <LoadingRows rows={8} />
        ) : (
          <>
            {/* the office floor: everyone who is at work right now */}
            <section className="min-w-0 flex-1 lg:overflow-y-auto lg:pr-1 scrollbar-thin">
              <div className="mb-3 flex items-baseline gap-2">
                <h2 className="text-[15px] font-semibold">At their desks</h2>
                <span className="text-[13px] text-muted-foreground tabular">{active.length}</span>
              </div>
              {active.length ? (
                <div className="grid gap-x-6 gap-y-7 pt-1 [grid-template-columns:repeat(auto-fill,minmax(340px,1fr))]">
                  {active.map((a) => (
                    <Desk key={a.id} a={a} now={now} onOpen={() => setOpenId(a.id)} />
                  ))}
                </div>
              ) : (
                <div className="flex h-60 flex-col items-center justify-center gap-2 rounded-2xl border border-dashed text-center text-muted-foreground">
                  <Coffee className="size-6" />
                  <div className={cn("text-[14px] font-medium", stuckOnFailure ? "text-blocked" : "text-foreground/75")}>
                    {stuckOnFailure ? "Nobody can work right now" : "Nobody is working right now"}
                  </div>
                  <div className="text-[12.5px]">
                    {stuckOnFailure
                      ? "Work has stalled because an earlier task failed. See the red items on the right."
                      : lined.length
                      ? "Between steps. The next person starts as soon as earlier work finishes."
                      : "Start a project and the team will show up here."}
                  </div>
                </div>
              )}
            </section>

            {/* everyone else, compact */}
            <aside className="soft-card flex shrink-0 flex-col gap-4 p-3 lg:w-[380px] lg:overflow-y-auto scrollbar-thin">
              <div>
                <PanelHeading title="Up next" count={lined.length} hint="waiting for earlier work" />
                {lined.length ? (
                  <div className="flex flex-col">
                    {lined.map((a) => (
                      <QueueRow key={a.id} a={a} nameOf={nameOf} onOpen={() => setOpenId(a.id)} />
                    ))}
                  </div>
                ) : (
                  <p className="px-2.5 py-2 text-[12.5px] text-muted-foreground">No one is waiting.</p>
                )}
              </div>
              <div className="border-t border-border/70 pt-3">
                <PanelHeading title="Available" count={free.length} />
                <div className="grid grid-cols-2 gap-0.5">
                  {free.map((a) => (
                    <FreeChip key={a.id} a={a} onOpen={() => setOpenId(a.id)} />
                  ))}
                </div>
              </div>
            </aside>
          </>
        )}
      </main>
      <AgentDrawer a={open} now={now} onClose={() => setOpenId(null)} />
    </div>
  );
}
