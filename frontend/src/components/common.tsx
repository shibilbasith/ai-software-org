import { AlertTriangle, Inbox, Loader2, RotateCw, type LucideIcon } from "lucide-react";
import { IconTile, RoleAvatar, type Tint } from "@/lib/agentLook";
import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useAgentMap } from "@/hooks/queries";
import { cn } from "@/lib/utils";

export function PageHeader({
  title,
  description,
  actions,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-display text-[34px] leading-[1.1] text-foreground">{title}</h1>
          {description && <p className="mt-1.5 text-[14.5px] text-muted-foreground">{description}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children}
    </div>
  );
}

export function Panel({
  title,
  actions,
  children,
  className,
  bodyClassName,
  count,
  description,
}: {
  title?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  count?: number;
  description?: ReactNode;
}) {
  return (
    <section className={cn("soft-card flex min-w-0 flex-col overflow-hidden", className)}>
      {(title || actions) && (
        <header className="flex min-h-12 items-center justify-between gap-2 px-5 pt-4 pb-2">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-[15px] font-semibold tracking-tight">
              {title}
              {count !== undefined && (
                <span className="rounded-full bg-muted px-2 text-[11.5px] font-medium text-muted-foreground tabular">{count}</span>
              )}
            </h2>
            {description && <p className="mt-0.5 text-[12.5px] text-muted-foreground">{description}</p>}
          </div>
          {actions && <div className="flex shrink-0 items-center gap-1.5">{actions}</div>}
        </header>
      )}
      <div className={cn("min-w-0 flex-1", bodyClassName)}>{children}</div>
    </section>
  );
}

export function Kpi({
  label,
  value,
  sub,
  tone,
  to,
  icon,
  tint = "blue",
}: {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  tone?: "blocked" | "waiting" | "running" | "done";
  to?: string;
  icon?: LucideIcon;
  tint?: Tint;
}) {
  const body = (
    <div className={cn("soft-card flex h-full items-center gap-3.5 px-4 py-3.5", to && "soft-card-hover")}>
      {icon && <IconTile icon={icon} tint={tint} />}
      <div className="min-w-0">
      <div
        className={cn(
          "text-[24px] leading-none font-semibold tracking-tight tabular",
          tone === "blocked" && "text-blocked",
          tone === "waiting" && "text-waiting-fg",
          tone === "running" && "text-running",
          tone === "done" && "text-done",
        )}
      >
        {value}
      </div>
      <div className="mt-1 text-[13px] text-foreground/75">{label}</div>
      {sub && <div className="text-[11.5px] leading-snug text-muted-foreground">{sub}</div>}
      </div>
    </div>
  );
  return to ? (
    <Link to={to} className="block">
      {body}
    </Link>
  ) : (
    body
  );
}

export function EmptyState({ title, hint, icon, className }: { title: string; hint?: ReactNode; icon?: ReactNode; className?: string }) {
  return (
    <div className={cn("flex flex-col items-center justify-center gap-1.5 px-4 py-8 text-center", className)}>
      <div className="text-muted-foreground/60">{icon ?? <Inbox className="size-5" />}</div>
      <div className="text-[13px] font-medium text-muted-foreground">{title}</div>
      {hint && <div className="max-w-sm text-[12px] text-muted-foreground/80">{hint}</div>}
    </div>
  );
}

export function ErrorState({ error, onRetry, className }: { error: unknown; onRetry?: () => void; className?: string }) {
  const msg = error instanceof Error ? error.message : String(error);
  return (
    <div className={cn("flex flex-col items-center justify-center gap-2 px-4 py-8 text-center", className)}>
      <AlertTriangle className="size-5 text-blocked" />
      <div className="text-[13px] font-medium">Couldn't load this view</div>
      <div className="max-w-md font-mono text-[12px] text-muted-foreground">{msg}</div>
      {onRetry && (
        <Button size="sm" variant="outline" onClick={onRetry}>
          <RotateCw /> Retry
        </Button>
      )}
    </div>
  );
}

export function LoadingRows({ rows = 4, className }: { rows?: number; className?: string }) {
  return (
    <div className={cn("flex flex-col gap-2 p-3", className)}>
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-7 w-full" style={{ opacity: 1 - i * 0.15 }} />
      ))}
    </div>
  );
}

/** Renders loading / error / empty / content for a query in one place. */
export function QueryView<T>({
  q,
  empty,
  isEmpty,
  rows,
  children,
}: {
  q: { data: T | undefined; isLoading: boolean; error: unknown; refetch: () => unknown };
  empty?: ReactNode;
  isEmpty?: (d: T) => boolean;
  rows?: number;
  children: (d: T) => ReactNode;
}) {
  if (q.isLoading) return <LoadingRows rows={rows} />;
  if (q.error && q.data === undefined) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (q.data === undefined) return <LoadingRows rows={rows} />;
  const d = q.data;
  const emptyCheck = isEmpty ?? ((x: T) => Array.isArray(x) && x.length === 0);
  if (emptyCheck(d)) return <>{empty ?? <EmptyState title="Nothing here yet" />}</>;
  return <>{children(d)}</>;
}

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cn("size-3.5 animate-spin", className)} />;
}

const SPECIAL: Record<string, string> = { human: "You (administrator)", system: "System", router: "Router", judge: "Judge" };

export function initials(name: string) {
  return name.slice(0, 1).toUpperCase();
}

/** Agent name with role; links to the agent page. Handles 'human', 'system', 'dept:<x>'. */
export function AgentName({ id, showRole, link = true, className }: { id: string | null | undefined; showRole?: boolean; link?: boolean; className?: string }) {
  const agents = useAgentMap();
  if (!id) return <span className="text-muted-foreground">unassigned</span>;
  if (id.startsWith("dept:")) return <span className={className}>{id.slice(5)} dept.</span>;
  const a = agents.get(id);
  if (!a) return <span className={cn(id === "human" && "font-medium", className)}>{SPECIAL[id] ?? id}</span>;
  const inner = (
    <>
      <span className="font-medium">{a.name}</span>
      {showRole && <span className="text-muted-foreground"> · {a.role.replace(/^AI /, "")}</span>}
    </>
  );
  return link ? (
    <Link to={`/agents/${a.id}`} className={cn("hover:underline", className)}>
      {inner}
    </Link>
  ) : (
    <span className={className}>{inner}</span>
  );
}

export function Avatar({ id, className, size = "sm" }: { id: string; className?: string; size?: "sm" | "md" | "lg" | "xl" }) {
  const agents = useAgentMap();
  const a = agents.get(id);
  const label = a ? `${a.name} · ${a.role}` : SPECIAL[id] ?? id;
  return (
    <span title={label} className="inline-flex">
      <RoleAvatar id={id} size={size} className={className} />
    </span>
  );
}

export function IdText({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn("font-mono text-[11.5px] whitespace-nowrap text-muted-foreground", className)}>{children}</span>;
}

export function TaskLink({ id, projectId, className }: { id: string; projectId?: string | null; className?: string }) {
  if (!projectId) return <IdText className={className}>{id}</IdText>;
  return (
    <Link to={`/projects/${projectId}?tab=board&task=${id}`} className={cn("font-mono text-[11.5px] whitespace-nowrap text-primary hover:underline", className)}>
      {id}
    </Link>
  );
}

export function ProjectLink({ id, name, className }: { id: string | null | undefined; name?: string; className?: string }) {
  if (!id) return <span className="text-muted-foreground">org-wide</span>;
  return (
    <Link to={`/projects/${id}`} className={cn("hover:underline", className)}>
      {name ? (
        <>
          {name} <IdText>{id}</IdText>
        </>
      ) : (
        <IdText className="text-primary">{id}</IdText>
      )}
    </Link>
  );
}

export function RunLink({ id, className }: { id: string; className?: string }) {
  return (
    <Link to={`/runs/${id}`} className={cn("font-mono text-[11.5px] whitespace-nowrap text-primary hover:underline", className)}>
      {id}
    </Link>
  );
}

export function KindTag({ kind, className }: { kind: string; className?: string }) {
  return (
    <span className={cn("inline-flex h-5 items-center rounded-full bg-muted px-2 text-[11.5px] text-muted-foreground", className)}>
      {kind.replace(/_/g, " ")}
    </span>
  );
}

export function Bar({ value, max = 100, tone = "accent", className }: { value: number; max?: number; tone?: "accent" | "done" | "blocked" | "waiting" | "running" | "muted"; className?: string }) {
  const p = max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0;
  const c = {
    accent: "bg-primary",
    done: "bg-done",
    blocked: "bg-blocked",
    waiting: "bg-waiting",
    running: "bg-running",
    muted: "bg-foreground/30",
  }[tone];
  return (
    <div className={cn("h-2 w-full overflow-hidden rounded-full bg-muted", className)}>
      <div className={cn("h-full rounded-full transition-all", c)} style={{ width: `${p}%` }} />
    </div>
  );
}

export function SpendBar({ spent, budget }: { spent: number; budget: number }) {
  const ratio = budget > 0 ? spent / budget : 0;
  return <Bar value={spent} max={budget} tone={ratio > 0.9 ? "blocked" : ratio > 0.7 ? "waiting" : "accent"} />;
}

export function KeyVal({ k, children, className }: { k: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-0.5", className)}>
      <dt className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">{k}</dt>
      <dd className="min-w-0 text-[13px]">{children}</dd>
    </div>
  );
}

export function Pre({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <pre className={cn("overflow-x-auto rounded-md bg-muted px-3 py-2 font-mono text-[12px] leading-relaxed whitespace-pre-wrap break-words", className)}>
      {children}
    </pre>
  );
}

/** Button that asks for confirmation (and optionally a note) before running an action. */
export function ConfirmAction({
  trigger,
  title,
  description,
  confirmLabel = "Confirm",
  destructive,
  withNote,
  notePlaceholder,
  onConfirm,
}: {
  trigger: (open: () => void) => ReactNode;
  title: string;
  description?: ReactNode;
  confirmLabel?: string;
  destructive?: boolean;
  withNote?: boolean;
  notePlaceholder?: string;
  onConfirm: (note: string) => Promise<unknown> | void;
}) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <>
      {trigger(() => setOpen(true))}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            {description && <DialogDescription>{description}</DialogDescription>}
          </DialogHeader>
          {withNote && (
            <Textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder={notePlaceholder ?? "Note (optional)"} rows={3} />
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Back
            </Button>
            <Button
              variant={destructive ? "destructive" : "default"}
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await onConfirm(note);
                  setOpen(false);
                  setNote("");
                } catch {
                  /* toast shown by the mutation cache */
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy && <Spinner />} {confirmLabel}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function Muted({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn("text-muted-foreground", className)}>{children}</span>;
}
