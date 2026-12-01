import {
  Bot,
  CircleHelp,
  FolderKanban,
  LayoutDashboard,
  MessagesSquare,
  Moon,
  Activity,
  Sparkles,
  ShieldCheck,
  Sun,
  SunMoon,
  Radio,
  Zap,
} from "lucide-react";
import { Outlet, NavLink, useLocation } from "react-router";
import { Suspense } from "react";
import { LoadingRows } from "@/components/common";
import { Dot } from "@/components/status";
import { useEscalations, useStatus } from "@/hooks/queries";
import { useTheme } from "@/hooks/useTheme";
import { ago } from "@/lib/format";
import { cn } from "@/lib/utils";

type Badge = { n: number; tone: "attention" | "alert" | "muted" | "live" };

function NavItem({ to, icon: Icon, label, badge, end }: { to: string; icon: typeof Bot; label: string; badge?: Badge; end?: boolean }) {
  return (
    <NavLink
      to={to}
      end={end}
      className={({ isActive }) =>
        cn(
          "group flex h-11 items-center gap-3 rounded-2xl px-3.5 text-[14.5px] font-medium text-sidebar-foreground/75 transition-all",
          "hover:bg-background/70 hover:text-foreground",
          isActive && "bg-sidebar-accent text-sidebar-accent-foreground shadow-[0_6px_18px_-12px_var(--sidebar-primary)]",
        )
      }
    >
      <Icon className="size-[18px] shrink-0" strokeWidth={1.8} />
      <span className="flex-1 truncate">{label}</span>
      {badge && badge.n > 0 && (
        <span
          className={cn(
            "min-w-6 rounded-full px-1.5 text-center text-[11.5px] leading-[22px] font-semibold tabular",
            badge.tone === "alert" && "bg-blocked/12 text-blocked",
            badge.tone === "attention" && "bg-tint-amber text-tint-amber-fg",
            badge.tone === "muted" && "bg-muted text-muted-foreground",
            badge.tone === "live" && "animate-pulse-dot bg-running/12 text-running",
          )}
        >
          {badge.n}
        </span>
      )}
    </NavLink>
  );
}

function ThemeToggle() {
  const { theme, setTheme } = useTheme();
  const next = theme === "light" ? "dark" : theme === "dark" ? "system" : "light";
  const Icon = theme === "light" ? Sun : theme === "dark" ? Moon : SunMoon;
  return (
    <button
      onClick={() => setTheme(next)}
      className="flex size-9 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
      title={`Theme: ${theme} (click for ${next})`}
      aria-label={`Theme: ${theme}`}
    >
      <Icon className="size-[18px]" strokeWidth={1.8} />
    </button>
  );
}

function ModeChip() {
  const { data, error } = useStatus();
  if (error && !data)
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-blocked/10 px-3 py-1 text-[12.5px] font-medium text-blocked">
        <Dot tone="blocked" /> Backend unreachable
      </span>
    );
  if (!data) return null;
  const scripted = data.llm_mode === "scripted";
  return (
    <span
      className={cn(
        "inline-flex items-center gap-2 rounded-full px-3 py-1 text-[12.5px] font-medium",
        scripted ? "bg-tint-amber text-tint-amber-fg" : "bg-tint-mint text-tint-mint-fg",
      )}
      title={`LLM mode: ${data.llm_mode}`}
    >
      <Dot tone={scripted ? "waiting" : "done"} />
      {scripted ? "Demo mode · scripted, no AI" : "Live AI"}
    </span>
  );
}

function WorkingChip() {
  const { data } = useStatus();
  if (!data) return null;
  const n = data.running_tasks.length;
  return (
    <span className="hidden items-center gap-2 rounded-full bg-background/80 px-3 py-1 text-[12.5px] text-foreground/75 shadow-soft md:inline-flex">
      <Dot tone={n ? "running" : "idle"} pulse={n > 0} />
      {n ? `${n} agent${n > 1 ? "s" : ""} working now` : "Team is idle"}
    </span>
  );
}

function OnlineCard() {
  const { data, dataUpdatedAt, error } = useStatus();
  const online = !!data && !error;
  return (
    <div className="soft-card mx-1 px-4 py-3.5">
      <div className={cn("flex items-center gap-2 text-[13.5px] font-medium", online ? "text-done" : "text-blocked")}>
        <Dot tone={online ? "done" : "blocked"} pulse={online} />
        {online ? "Organisation online" : "Backend unreachable"}
      </div>
      <div className="mt-1 text-[12px] text-muted-foreground">
        {dataUpdatedAt ? `Updated ${ago(new Date(dataUpdatedAt).toISOString())}` : "Connecting…"}
        {data?.command_sandbox && <span> · commands run {data.command_sandbox === "docker" ? "in Docker" : "locally"}</span>}
      </div>
    </div>
  );
}

function Logo() {
  return (
    <div className="flex items-center gap-2.5 px-3">
      <svg viewBox="0 0 32 32" className="size-8" aria-hidden>
        <rect x="3" y="3" width="15" height="15" rx="5" className="fill-tint-blue-fg" opacity="0.9" />
        <rect x="14" y="14" width="15" height="15" rx="5" className="fill-tint-amber-fg" opacity="0.85" />
        <circle cx="24" cy="8" r="4.5" className="fill-tint-mint-fg" />
      </svg>
      <div className="leading-tight">
        <div className="text-[17px] font-semibold tracking-tight">AI Org</div>
        <div className="text-[11.5px] text-muted-foreground">Your autonomous team</div>
      </div>
    </div>
  );
}

export default function Shell() {
  const { data } = useStatus();
  const esc = useEscalations();
  const unreadEsc = (esc.data ?? []).filter((m) => !m.read).length;
  const o = data?.overview;
  const loc = useLocation();

  return (
    <div className="flex h-full">
      <aside className="flex w-64 shrink-0 flex-col gap-4 bg-sidebar px-3 py-5 backdrop-blur-sm">
        <Logo />
        <nav className="mt-2 flex flex-1 flex-col gap-1 overflow-y-auto scrollbar-thin">
          <NavItem to="/" end icon={LayoutDashboard} label="Dashboard" />
          <NavItem to="/live" icon={Radio} label="Live team" badge={{ n: data?.running_tasks.length ?? 0, tone: "live" }} />
          <NavItem to="/quick" icon={Zap} label="Quick build" />
          <NavItem to="/projects" icon={FolderKanban} label="Projects" badge={{ n: o?.ongoing_projects ?? 0, tone: "muted" }} />
          <NavItem to="/agents" icon={Bot} label="AI team" />
          <div className="mt-5 mb-1 px-3.5 text-[11.5px] font-medium tracking-wide text-muted-foreground/80">Needs you</div>
          <NavItem to="/approvals" icon={ShieldCheck} label="Approvals" badge={{ n: o?.pending_approvals ?? 0, tone: "attention" }} />
          <NavItem
            to="/clarifications"
            icon={CircleHelp}
            label="Client questions"
            badge={{ n: o?.open_clarifications ?? 0, tone: "attention" }}
          />
          <NavItem to="/comms" icon={MessagesSquare} label="Messages" badge={{ n: unreadEsc, tone: "alert" }} />
          <div className="mt-5 mb-1 px-3.5 text-[11.5px] font-medium tracking-wide text-muted-foreground/80">Insights</div>
          <NavItem to="/monitoring" icon={Activity} label="Activity log" badge={{ n: o?.failed_tasks ?? 0, tone: "alert" }} />
          <NavItem to="/router" icon={Sparkles} label="AI models & cost" />
        </nav>
        <OnlineCard />
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-16 shrink-0 items-center justify-end gap-3 px-8">
          <WorkingChip />
          <ModeChip />
          <ThemeToggle />
          <span className="flex size-9 items-center justify-center rounded-full bg-tint-sand text-tint-sand-fg" title="You (administrator)">
            <span className="text-[13px] font-semibold">You</span>
          </span>
        </header>
        <main className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
          <div className="mx-auto max-w-[1440px] px-8 pt-1 pb-10" key={loc.pathname.split("/")[1]}>
            <Suspense fallback={<LoadingRows rows={6} />}>
              <Outlet />
            </Suspense>
          </div>
        </main>
      </div>
    </div>
  );
}
