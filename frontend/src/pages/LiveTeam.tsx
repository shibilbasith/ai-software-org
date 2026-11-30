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

/* ------------------------------------------------------------------ card */

function TaskLine({ a }: { a: LiveAgent }) {
  const t = a.current;
  if (!t) return null;
  return (
    <div className="px-0.5">
      <div className="text-[11px] font-semibold tracking-wide text-muted-foreground/80 uppercase">Current task</div>
      <div className="mt-0.5 line-clamp-2 text-[14px] leading-snug font-medium">{t.title}</div>
      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[12px] text-muted-foreground">
        <span className="rounded-full bg-muted px-2 py-0.5">{KIND_LABEL[t.kind] ?? t.kind}</span>
        <span className="truncate">{t.project_name}</span>
      </div>
    </div>
  );
}

function RecentList({ a, n }: { a: LiveAgent; n: number }) {
  const items = a.recent
    .map((e) => ({ e, x: narrate(e) }))
    .filter((r) => r.x && r.x.tone !== "quiet")
    .slice(0, n);
  if (!items.length) return null;
  return (
    <ul className="flex flex-col gap-1">
      {items.map(({ e, x }) => (
        <li key={e.id} className="flex items-baseline gap-2 text-[12px] text-foreground/65">
          <span className="mt-1 size-1.5 shrink-0 translate-y-[-1px] rounded-full bg-border" />
          <span className="min-w-0 flex-1 truncate">
            {x!.text}
            {x!.detail && <span className="text-muted-foreground">: {x!.detail}</span>}
          </span>
          <span className="shrink-0 text-[11px] text-muted-foreground">{ago(e.ts)}</span>
        </li>
      ))}
    </ul>
  );
}

function AgentCard({ a, now, onOpen }: { a: LiveAgent; now: number; onOpen: () => void }) {
  const look = lookOf(a.id);
  return (
    <button
      onClick={onOpen}
      className={cn(
        "soft-card soft-card-hover flex min-h-0 flex-col gap-3 overflow-hidden p-4 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring",
        STATE[a.state].card,
      )}
    >
      <div className="flex items-start gap-3">
        <span className="relative">
          <RoleAvatar id={a.id} size="lg" />
          {a.state === "working" && (
            <span className="absolute -right-1 -bottom-1 size-4 animate-pulse-dot rounded-full border-[3px] border-card bg-running" />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[15px] font-semibold">{a.name}</div>
          <div className="truncate text-[12.5px] text-muted-foreground">
            {look.short} · {look.focus}
          </div>
        </div>
        <StatePill state={a.state} />
      </div>
      <NowBlock a={a} now={now} />
      <TaskLine a={a} />
      <div className="min-h-0 flex-1 overflow-hidden">
        <RecentList a={a} n={!a.current ? 3 : ["working", "queued"].includes(a.state) ? 2 : 1} />
      </div>
      <div className="flex items-center justify-between border-t border-border/70 pt-2.5 text-[12px] text-muted-foreground">
        <span>
          {a.queue.length ? `${a.queue.length} more in queue · ` : ""}
          {a.completed_count} done
        </span>
        <span className="inline-flex items-center gap-1 font-medium text-foreground/70">
          Details <ArrowRight className="size-3.5" />
        </span>
      </div>
    </button>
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
            ["blocked", `${count(["blocked"])} stuck`],
            ["queued", `${count(["queued", "waiting", "in_review"])} waiting`],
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

      <main className="min-h-0 flex-1 overflow-y-auto px-6 pb-6 scrollbar-thin xl:overflow-hidden">
        {!data ? (
          <LoadingRows rows={8} />
        ) : (
          <div className="grid h-full grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 xl:grid-rows-3">
            {agents.map((a) => (
              <AgentCard key={a.id} a={a} now={now} onOpen={() => setOpenId(a.id)} />
            ))}
          </div>
        )}
      </main>
      <AgentDrawer a={open} now={now} onClose={() => setOpenId(null)} />
    </div>
  );
}
