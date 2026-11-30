import { useQuery } from "@tanstack/react-query";
import {
  ArrowRight,
  Building2,
  CircleCheck,
  CircleHelp,
  Clock3,
  Inbox,
  ListChecks,
  PiggyBank,
  Plus,
  Rocket,
  ShieldCheck,
  Siren,
  Users,
  type LucideIcon,
} from "lucide-react";
import { Link } from "react-router";
import { AgentName, EmptyState, Kpi, LoadingRows } from "@/components/common";
import { Button } from "@/components/ui/button";
import {
  LIVE,
  useActivity,
  useAgents,
  useEscalations,
  useOpenClarifications,
  usePendingApprovals,
  useProjects,
  useStatus,
} from "@/hooks/queries";
import { lookOf, RoleAvatar, TINT, type Tint } from "@/lib/agentLook";
import { api, type ProjectListItem } from "@/lib/api";
import { ago, pct, requestText, usd } from "@/lib/format";
import { narrate, type NarrTone } from "@/lib/narrate";
import { cn } from "@/lib/utils";
import { ProjectStepper, STEP_GROUPS, StepCircle, steps, type StepState } from "@/components/ProjectSteps";

/* ------------------------------------------------------------------ helpers */

const LIVE_STATUSES = ["intake", "awaiting_client", "evaluation", "planning", "executing", "delivering"];

/** The project worth showing first: one with agents working, else the newest ongoing, else the newest. */
function pickCurrent(ps: ProjectListItem[]): ProjectListItem | undefined {
  const live = ps.filter((p) => LIVE_STATUSES.includes(p.status));
  return (
    ps.find((p) => p.running > 0) ??
    [...live].sort((a, b) => b.completion - a.completion)[0] ??
    ps[0]
  );
}

function cleanRequest(r: string) {
  const first = requestText(r).split(/(?<=[.!?])\s/)[0];
  return first.length > 170 ? `${first.slice(0, 168)}…` : first;
}

/* ------------------------------------------------------------------ welcome */

function Welcome({ current, attention }: { current?: ProjectListItem; attention: number }) {
  const { data } = useStatus();
  const working = data?.running_tasks.length ?? 0;
  let line = "Describe what you need and your team will take it from there.";
  if (current && working) line = `Your team is working on ${current.name} right now.`;
  else if (current && LIVE_STATUSES.includes(current.status)) line = `${current.name} is in progress.`;
  else if (current) line = `${current.name} is ${current.status === "delivered" ? "delivered" : current.status.replace(/_/g, " ")}.`;
  if (attention) line += ` ${attention} thing${attention > 1 ? "s" : ""} need${attention === 1 ? "s" : ""} your decision.`;
  return (
    <div className="mb-7 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="font-display text-[44px] leading-[1.05] text-foreground">
          Welcome to your
          <br />
          AI-powered organisation
        </h1>
        <p className="mt-3 text-[16px] text-foreground/70">{line}</p>
      </div>
      <Button asChild className="h-11 px-5 text-[14px]">
        <Link to="/projects?new=1">
          <Plus /> New project
        </Link>
      </Button>
    </div>
  );
}

/* ------------------------------------------------------------------ stats */

function Stats() {
  const { data } = useStatus();
  if (!data) return <LoadingRows rows={2} />;
  const o = data.overview;
  const saved = o.baseline_usd > 0 ? (1 - o.spend_usd / o.baseline_usd) * 100 : 0;
  return (
    <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-6">
      <Kpi icon={Users} tint="violet" label="AI agents" value={o.active_agents} sub={`of ${o.agents} on the team`} to="/agents" />
      <Kpi icon={Building2} tint="mint" label="Departments" value={o.departments} to="/agents" />
      <Kpi icon={Rocket} tint="blue" label="Active projects" value={o.ongoing_projects} sub={`${o.completed_projects} delivered`} to="/projects" />
      <Kpi icon={CircleCheck} tint="lime" label="Active tasks" value={o.active_tasks} sub={`${o.completed_tasks} completed`} />
      <Kpi
        icon={Clock3}
        tint="amber"
        label="Waiting for you"
        value={o.pending_approvals + o.open_clarifications}
        sub={`${o.pending_approvals} approval${o.pending_approvals === 1 ? "" : "s"} · ${o.open_clarifications} question${o.open_clarifications === 1 ? "" : "s"}`}
        to="/approvals"
      />
      <Kpi icon={PiggyBank} tint="rose" label="Saved on AI costs" value={pct(saved)} sub={`spent ${usd(o.spend_usd)}`} to="/router" />
    </div>
  );
}

/* ------------------------------------------------------------------ needs you */

function NeedsYou() {
  const approvals = usePendingApprovals();
  const clar = useOpenClarifications();
  const esc = useEscalations();
  const forHuman = (approvals.data ?? []).filter((a) => a.approver === "human");
  const byProject = new Map<string, { name: string; n: number; q: string }>();
  for (const c of clar.data ?? []) {
    const cur = byProject.get(c.project_id);
    byProject.set(c.project_id, { name: c.project_name ?? c.project_id, n: (cur?.n ?? 0) + 1, q: cur?.q ?? c.question });
  }
  const unread = (esc.data ?? []).filter((m) => !m.read);
  const rows: { icon: LucideIcon; tint: Tint; title: React.ReactNode; sub: React.ReactNode; to: string; cta: string }[] = [
    ...forHuman.map((a) => ({
      icon: ShieldCheck,
      tint: "amber" as Tint,
      title: (
        <>
          <AgentName id={a.requested_by} link={false} /> asks to{" "}
          {a.action === "deploy.production" ? "release to production" : a.title.replace(/^.*?: /, "")}
        </>
      ),
      sub: `${ago(a.ts)} · your approval runs exactly this action`,
      to: "/approvals",
      cta: "Review",
    })),
    ...[...byProject.entries()].map(([pid, v]) => ({
      icon: CircleHelp,
      tint: "violet" as Tint,
      title: (
        <>
          The client has {v.n} open question{v.n > 1 ? "s" : ""} on {v.name}
        </>
      ),
      sub: v.q,
      to: `/projects/${pid}`,
      cta: "Answer",
    })),
    ...unread.slice(0, 3).map((m) => ({
      icon: Siren,
      tint: "rose" as Tint,
      title: m.subject,
      sub: `${ago(m.ts)} · the team couldn't resolve this on its own`,
      to: "/comms?tab=escalations",
      cta: "Open",
    })),
  ];
  if (!rows.length) return null;
  return (
    <section className="soft-card mb-6 overflow-hidden border-tint-amber-fg/20 bg-gradient-to-r from-tint-amber/60 via-card to-card">
      <header className="flex items-center gap-2 px-5 pt-4 pb-1">
        <Inbox className="size-4 text-tint-amber-fg" />
        <h2 className="text-[15px] font-semibold">Needs your decision</h2>
        <span className="rounded-full bg-tint-amber px-2 text-[12px] font-semibold text-tint-amber-fg">{rows.length}</span>
      </header>
      <ul className="divide-y divide-border/60 px-2 pb-2">
        {rows.map((r, i) => (
          <li key={i} className="flex items-center gap-3.5 rounded-2xl px-3 py-3">
            <span className={cn("flex size-10 shrink-0 items-center justify-center rounded-xl", TINT[r.tint])}>
              <r.icon className="size-[18px]" strokeWidth={1.8} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[14px] font-medium">{r.title}</div>
              <div className="truncate text-[12.5px] text-muted-foreground">{r.sub}</div>
            </div>
            <Button size="sm" asChild>
              <Link to={r.to}>
                {r.cta} <ArrowRight />
              </Link>
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/* ------------------------------------------------------------------ current project */

function useCurrentProject(id?: string) {
  return useQuery({ queryKey: ["project", id], queryFn: () => api.project(id!), enabled: !!id, refetchInterval: LIVE });
}

/** An original isometric "building blocks" illustration: software being assembled. */
function BlocksArt({ className }: { className?: string }) {
  type Shade = readonly [string, string, string];
  // Box with top-face centre (cx, cy), half-width w (depth w/2) and height h.
  const box = (cx: number, cy: number, w: number, h: number, [top, left, right]: Shade, key: string) => {
    const d = w / 2;
    return (
      <g key={key}>
        <path d={`M${cx - w},${cy} L${cx},${cy + d} L${cx},${cy + d + h} L${cx - w},${cy + h} Z`} fill={left} />
        <path d={`M${cx + w},${cy} L${cx},${cy + d} L${cx},${cy + d + h} L${cx + w},${cy + h} Z`} fill={right} />
        <path d={`M${cx},${cy - d} L${cx + w},${cy} L${cx},${cy + d} L${cx - w},${cy} Z`} fill={top} />
      </g>
    );
  };
  const grey: Shade = ["oklch(0.9 0.008 268)", "oklch(0.78 0.012 268)", "oklch(0.7 0.012 268)"];
  const sand: Shade = ["oklch(0.94 0.045 82)", "oklch(0.86 0.06 76)", "oklch(0.8 0.065 72)"];
  const blue: Shade = ["oklch(0.88 0.06 258)", "oklch(0.76 0.1 258)", "oklch(0.68 0.12 258)"];
  const mint: Shade = ["oklch(0.92 0.06 165)", "oklch(0.82 0.08 162)", "oklch(0.75 0.09 162)"];
  const slab = { cx: 150, cy: 112, w: 104 };
  const bw = 30; // block half-width
  const gap = 1.16;
  // 3x3 grid on the slab; [i, j, height, colour]
  const blocks: [number, number, number, Shade][] = [
    [0, 0, 22, sand], [1, 0, 34, blue], [2, 0, 16, grey],
    [0, 1, 14, grey], [1, 1, 26, sand], [2, 1, 20, mint],
    [0, 2, 30, mint], [1, 2, 16, grey], [2, 2, 22, sand],
  ];
  const at = (i: number, j: number) => ({
    x: slab.cx + (i - j) * bw * gap,
    y: slab.cy + (i + j - 2) * (bw / 2) * gap,
  });
  const knob = at(1, 0);
  return (
    <svg viewBox="0 0 300 230" className={className} aria-hidden>
      <defs>
        <radialGradient id="blocks-shadow" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="oklch(0.4 0.02 268)" stopOpacity="0.16" />
          <stop offset="100%" stopColor="oklch(0.4 0.02 268)" stopOpacity="0" />
        </radialGradient>
      </defs>
      <ellipse cx="150" cy="190" rx="135" ry="32" fill="url(#blocks-shadow)" />
      {box(slab.cx, slab.cy, slab.w, 14, grey, "slab")}
      {blocks
        .sort((a, b) => a[0] + a[1] - (b[0] + b[1]))
        .map(([i, j, h, c]) => {
          const p = at(i, j);
          return box(p.x, p.y - h, bw, h, c, `${i}${j}`);
        })}
      <rect x={knob.x - 2.5} y={knob.y - 34 - 36} width="5" height="36" rx="2.5" fill="oklch(0.38 0.02 268)" />
      <ellipse cx={knob.x} cy={knob.y - 70} rx="13" ry="7" fill="oklch(0.8 0.15 92)" />
      <ellipse cx={knob.x} cy={knob.y - 74} rx="13" ry="7" fill="oklch(0.88 0.15 97)" />
    </svg>
  );
}

function CurrentProject({ current }: { current?: ProjectListItem }) {
  const q = useCurrentProject(current?.id);
  if (!current)
    return (
      <section className="soft-card flex min-h-64 flex-col items-center justify-center gap-3 p-8 text-center">
        <BlocksArt className="h-32" />
        <h2 className="font-display text-[26px]">No projects yet</h2>
        <p className="max-w-md text-muted-foreground">
          Describe what you need built. The team will analyse it, plan it, build it, test it and deliver it, and
          ask you whenever a decision is yours.
        </p>
        <Button asChild>
          <Link to="/projects?new=1">
            <Plus /> Start a project
          </Link>
        </Button>
      </section>
    );
  const p = q.data;
  const st = p ? steps(p) : [];
  const done = p?.tasks.filter((t) => t.status === "completed").length ?? 0;
  const total = p?.tasks.filter((t) => t.status !== "cancelled").length ?? 0;
  return (
    <section className="soft-card relative overflow-hidden p-6">
      <div className="flex gap-6">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2 text-[13px] font-medium text-tint-violet-fg">
            <span className="size-2 rounded-full bg-tint-violet-fg" /> Current project
          </div>
          <h2 className="mt-1.5 text-[26px] font-semibold tracking-tight">{current.name}</h2>
          <p className="mt-1 max-w-2xl text-[15px] leading-relaxed text-foreground/70">{cleanRequest(current.request)}</p>
          <div className="mt-3 flex flex-wrap gap-2 text-[12.5px]">
            <span className="rounded-full bg-muted px-3 py-1 text-foreground/75">for {current.client_name}</span>
            <span className="rounded-full bg-muted px-3 py-1 text-foreground/75 tabular">
              {done} of {total} tasks done · {pct(current.completion)}
            </span>
            <span className="rounded-full bg-muted px-3 py-1 text-foreground/75 tabular">
              {usd(current.spent_usd)} of {usd(current.budget_usd, 0)} budget
            </span>
          </div>
        </div>
        <BlocksArt className="hidden h-44 w-60 shrink-0 lg:block" />
      </div>
      {p ? (
        <ProjectStepper steps={st} className="mt-6" />
      ) : (
        <LoadingRows rows={2} className="mt-6" />
      )}
      <div className="mt-6 flex justify-end">
        <Button variant="outline" asChild>
          <Link to={`/projects/${current.id}`}>
            View project details <ArrowRight />
          </Link>
        </Button>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ health */

function Health() {
  const { data } = useStatus();
  const esc = useEscalations();
  if (!data) return <section className="soft-card p-6"><LoadingRows rows={3} /></section>;
  const o = data.overview;
  const unread = (esc.data ?? []).filter((m) => !m.read).length;
  const open = o.active_tasks + o.blocked_tasks + o.failed_tasks;
  const issues = o.failed_tasks + unread;
  const score = open ? Math.max(0, Math.round((100 * (open - issues)) / open)) : 100;
  const label = score >= 90 ? "On track" : score >= 70 ? "Minor issues" : "Needs attention";
  const color = score >= 90 ? "var(--st-done)" : score >= 70 ? "var(--st-waiting)" : "var(--st-blocked)";
  const r = 52;
  const c = 2 * Math.PI * r;
  const saved = o.baseline_usd > 0 ? o.baseline_usd - o.spend_usd : 0;
  return (
    <section className="soft-card flex flex-col p-6">
      <div className="flex items-center gap-2 text-[15px] font-semibold">
        <span className="size-2.5 rounded-full" style={{ background: color }} /> Organisation health
      </div>
      <div className="mt-5 flex items-center gap-6">
        <svg viewBox="0 0 128 128" className="size-32 shrink-0 -rotate-90">
          <circle cx="64" cy="64" r={r} fill="none" stroke="var(--muted)" strokeWidth="11" />
          <circle
            cx="64"
            cy="64"
            r={r}
            fill="none"
            stroke={color}
            strokeWidth="11"
            strokeLinecap="round"
            strokeDasharray={c}
            strokeDashoffset={c * (1 - score / 100)}
            style={{ transition: "stroke-dashoffset 0.6s ease" }}
          />
          <text x="64" y="64" textAnchor="middle" dominantBaseline="central" className="rotate-90 fill-foreground font-display text-[30px]" style={{ transformOrigin: "64px 64px" }}>
            {score}%
          </text>
        </svg>
        <div>
          <div className="font-display text-[26px] leading-tight">{label}</div>
          <p className="mt-1 text-[13.5px] text-muted-foreground">
            {issues
              ? `${issues} item${issues > 1 ? "s" : ""} the team couldn't solve alone`
              : o.running_tasks
                ? "Everything is running smoothly"
                : "No problems. The team is ready for work"}
          </p>
        </div>
      </div>
      <div className="mt-6 grid grid-cols-2 gap-3 text-[13px]">
        <div className="rounded-2xl bg-muted/70 px-4 py-3">
          <div className="text-muted-foreground">AI spend</div>
          <div className="mt-0.5 text-[18px] font-semibold tabular">{usd(o.spend_usd)}</div>
        </div>
        <div className="rounded-2xl bg-tint-mint/70 px-4 py-3">
          <div className="text-tint-mint-fg">Saved by smart model choice</div>
          <div className="mt-0.5 text-[18px] font-semibold text-tint-mint-fg tabular">{usd(saved)}</div>
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ team */

function Team() {
  const { data } = useAgents();
  return (
    <section className="soft-card p-5">
      <header className="mb-4 flex items-center justify-between">
        <h2 className="flex items-center gap-2 text-[15px] font-semibold">
          <Users className="size-4 text-tint-violet-fg" /> AI team
        </h2>
        <Link to="/live" className="flex items-center gap-1.5 rounded-full bg-running/10 px-3 py-1 text-[12.5px] font-medium text-running hover:bg-running/15">
          <span className="size-1.5 animate-pulse-dot rounded-full bg-running" /> Watch live
        </Link>
      </header>
      {!data ? (
        <LoadingRows rows={4} />
      ) : (
        <div className="grid grid-cols-3 gap-x-2 gap-y-4 sm:grid-cols-4">
          {data.map((a) => {
            const t = a.current_task;
            const state = t?.status === "in_progress" ? "working" : t?.status === "blocked" || t?.status === "waiting" ? "waiting" : t ? "queued" : "idle";
            return (
              <Link
                key={a.id}
                to={`/agents/${a.id}`}
                className="group flex flex-col items-center text-center"
                title={t ? `${a.name}: ${t.title}` : `${a.name} is free`}
              >
                <span className="relative">
                  <RoleAvatar id={a.id} size="xl" className="transition-transform group-hover:-translate-y-0.5" />
                  {state !== "idle" && (
                    <span
                      className={cn(
                        "absolute -right-0.5 -bottom-0.5 size-4 rounded-full border-[3px] border-card",
                        state === "working" && "animate-pulse-dot bg-running",
                        state === "waiting" && "bg-waiting",
                        state === "queued" && "bg-idle",
                      )}
                    />
                  )}
                </span>
                <span className="mt-2 text-[12.5px] leading-tight font-medium">{lookOf(a.id).short}</span>
                <span className={cn("text-[11.5px]", state === "working" ? "text-running" : "text-muted-foreground")}>
                  {state === "working" ? "Working" : state === "waiting" ? "Waiting" : lookOf(a.id).focus}
                </span>
              </Link>
            );
          })}
        </div>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ project flow */

function Flow({ current }: { current?: ProjectListItem }) {
  const q = useCurrentProject(current?.id);
  const p = q.data;
  return (
    <section className="soft-card p-5">
      <header className="mb-4 flex items-center justify-between">
        <h2 className="flex items-center gap-2 text-[15px] font-semibold">
          <ListChecks className="size-4 text-tint-blue-fg" /> Project flow
        </h2>
        {current && <span className="truncate text-[12.5px] text-muted-foreground">{current.name}</span>}
      </header>
      {!current ? (
        <EmptyState title="No project yet" />
      ) : !p ? (
        <LoadingRows rows={5} />
      ) : (
        <ol className="relative">
          {[
            { label: "Client request received", icon: Inbox, state: "done" as StepState, when: p.created_at },
            ...steps(p).map((s, i) => ({ ...s, label: STEP_GROUPS[i].flowLabel })),
            ...(p.status === "delivered" ? [{ label: "Delivered to the client", icon: CircleCheck, state: "done" as StepState, when: p.delivered_at }] : []),
          ].map((s, i, arr) => (
            <li key={s.label} className="relative flex items-start gap-3 pb-4 last:pb-0">
              {i < arr.length - 1 && (
                <span className={cn("absolute top-7 bottom-0 left-[13px] w-[2px]", s.state === "done" ? "bg-tint-mint-fg/35" : "bg-border")} />
              )}
              <StepCircle s={s} size="sm" />
              <div className="flex min-w-0 flex-1 items-baseline justify-between gap-2 pt-1">
                <span
                  className={cn(
                    "text-[13.5px]",
                    s.state === "active" && "font-semibold text-primary",
                    s.state === "waiting" && "font-semibold text-tint-amber-fg",
                    s.state === "blocked" && "font-semibold text-blocked",
                    s.state === "pending" && "text-muted-foreground",
                    s.state === "done" && "text-foreground/85",
                  )}
                >
                  {s.label}
                  {s.state === "waiting" && <span className="font-normal"> · waiting for you</span>}
                </span>
                {s.when && s.state !== "pending" && <span className="shrink-0 text-[12px] text-muted-foreground">{ago(s.when)}</span>}
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ activity */

const TONE_TINT: Record<NarrTone, Tint> = {
  work: "blue",
  docs: "violet",
  tests: "mint",
  deploy: "rose",
  approval: "amber",
  problem: "rose",
  people: "sky",
  quiet: "sand",
};

function RecentActivity() {
  const { data } = useActivity();
  const items = (data?.recent ?? [])
    .map((e) => ({ e, n: narrate(e) }))
    .filter((x): x is { e: (typeof x)["e"]; n: NonNullable<(typeof x)["n"]> } => !!x.n && x.n.tone !== "quiet")
    .slice(0, 6);
  return (
    <section className="soft-card p-5">
      <header className="mb-3 flex items-center justify-between">
        <h2 className="text-[15px] font-semibold">Recent activity</h2>
        <Link to="/monitoring" className="flex items-center gap-1 text-[13px] text-primary hover:underline">
          View all <ArrowRight className="size-3.5" />
        </Link>
      </header>
      {!data ? (
        <LoadingRows rows={4} />
      ) : !items.length ? (
        <EmptyState title="Nothing has happened yet" />
      ) : (
        <ul className="flex flex-col gap-3.5">
          {items.map(({ e, n }) => (
            <li key={e.id} className="flex items-start gap-3">
              <RoleAvatar id={e.actor} size="md" />
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="truncate text-[13px] font-semibold">{lookOf(e.actor).short || e.actor}</span>
                  <span className="shrink-0 text-[11.5px] text-muted-foreground">{ago(e.ts)}</span>
                </div>
                <div className={cn("text-[13px]", n.tone === "problem" ? "text-blocked" : "text-foreground/75")}>
                  <span className={cn("mr-1.5 inline-block size-1.5 rounded-full align-middle", TINT[TONE_TINT[n.tone]].split(" ")[0])} />
                  {n.text}
                  {n.detail && <span className="text-muted-foreground">: {n.detail}</span>}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function WorkingBanner({ current }: { current?: ProjectListItem }) {
  const { data } = useStatus();
  const n = data?.running_tasks.length ?? 0;
  return (
    <section className="soft-card relative overflow-hidden bg-gradient-to-br from-tint-mint via-card to-tint-blue/60 p-5">
      <div className="flex items-center gap-2 text-[15px] font-semibold">
        <RoleAvatar id="system" size="sm" className="bg-card" />
        {n ? "Your AI organisation is working" : "Your AI organisation is ready"}
      </div>
      <p className="mt-2 text-[13.5px] leading-relaxed text-foreground/70">
        {n
          ? `${n} agent${n > 1 ? "s are" : " is"} collaborating right now. Every action is logged, and anything important waits for your approval.`
          : "Agents pick up work as soon as it's ready. Anything important waits for your approval."}
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button size="sm" asChild>
          <Link to="/live">
            Watch them work live <ArrowRight />
          </Link>
        </Button>
        {current && (
          <Button variant="outline" size="sm" asChild>
            <Link to={`/projects/${current.id}`}>Project details</Link>
          </Button>
        )}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ page */

export default function Overview() {
  const projects = useProjects();
  const approvals = usePendingApprovals();
  const clar = useOpenClarifications();
  const current = projects.data ? pickCurrent(projects.data) : undefined;
  const attention =
    (approvals.data ?? []).filter((a) => a.approver === "human").length +
    new Set((clar.data ?? []).map((c) => c.project_id)).size;
  return (
    <div>
      <Welcome current={current} attention={attention} />
      <Stats />
      <div className="mt-6">
        <NeedsYou />
      </div>
      <div className="grid gap-6 xl:grid-cols-12">
        <div className="xl:col-span-8">{projects.isLoading ? <LoadingRows rows={6} /> : <CurrentProject current={current} />}</div>
        <div className="xl:col-span-4">
          <Health />
        </div>
        <div className="xl:col-span-5">
          <Team />
        </div>
        <div className="xl:col-span-4">
          <Flow current={current} />
        </div>
        <div className="flex flex-col gap-6 xl:col-span-3">
          <RecentActivity />
          <WorkingBanner current={current} />
        </div>
      </div>
    </div>
  );
}
