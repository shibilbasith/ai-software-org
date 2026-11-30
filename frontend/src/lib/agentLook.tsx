import {
  ClipboardList,
  Code2,
  Compass,
  Crown,
  Database,
  FlaskConical,
  HeartHandshake,
  Megaphone,
  Monitor,
  Rocket,
  ScanSearch,
  Server,
  ShieldCheck,
  Sparkles,
  UserRound,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";

export type Tint = "violet" | "blue" | "mint" | "amber" | "rose" | "sky" | "sand" | "lime";

export const TINT: Record<Tint, string> = {
  violet: "bg-tint-violet text-tint-violet-fg",
  blue: "bg-tint-blue text-tint-blue-fg",
  mint: "bg-tint-mint text-tint-mint-fg",
  amber: "bg-tint-amber text-tint-amber-fg",
  rose: "bg-tint-rose text-tint-rose-fg",
  sky: "bg-tint-sky text-tint-sky-fg",
  sand: "bg-tint-sand text-tint-sand-fg",
  lime: "bg-tint-lime text-tint-lime-fg",
};

/** How each role looks in the UI: an icon, a pastel tint and a one-word focus. */
export const AGENT_LOOK: Record<string, { icon: LucideIcon; tint: Tint; focus: string; short: string }> = {
  ceo: { icon: Crown, tint: "amber", focus: "Leadership", short: "CEO" },
  pm: { icon: ClipboardList, tint: "violet", focus: "Planning", short: "Project Manager" },
  architect: { icon: Compass, tint: "sky", focus: "Design", short: "Architect" },
  frontend: { icon: Monitor, tint: "blue", focus: "Interfaces", short: "Frontend Dev" },
  backend: { icon: Server, tint: "blue", focus: "Services", short: "Backend Dev" },
  dba: { icon: Database, tint: "sky", focus: "Data", short: "Database" },
  qa: { icon: FlaskConical, tint: "mint", focus: "Testing", short: "QA Engineer" },
  reviewer: { icon: ScanSearch, tint: "mint", focus: "Code review", short: "Code Reviewer" },
  devops: { icon: Rocket, tint: "rose", focus: "Deploy", short: "DevOps" },
  finance: { icon: Wallet, tint: "lime", focus: "Budget", short: "Finance" },
  hr: { icon: HeartHandshake, tint: "rose", focus: "People", short: "HR" },
  marketing: { icon: Megaphone, tint: "amber", focus: "Growth", short: "Marketing" },
  human: { icon: UserRound, tint: "sand", focus: "Supervisor", short: "You" },
  system: { icon: Sparkles, tint: "sand", focus: "Automation", short: "System" },
  router: { icon: Code2, tint: "sand", focus: "Model routing", short: "Router" },
  judge: { icon: ShieldCheck, tint: "sand", focus: "Quality check", short: "Judge" },
};

export function lookOf(id: string | null | undefined) {
  return AGENT_LOOK[id ?? ""] ?? { icon: Sparkles, tint: "sand" as Tint, focus: "", short: id ?? "" };
}

/** Soft pastel avatar with the role's icon. */
export function RoleAvatar({ id, size = "md", className }: { id: string; size?: "sm" | "md" | "lg" | "xl"; className?: string }) {
  const l = lookOf(id);
  const Icon = l.icon;
  const box = { sm: "size-7 rounded-lg", md: "size-9 rounded-xl", lg: "size-12 rounded-2xl", xl: "size-16 rounded-[1.4rem]" }[size];
  const ic = { sm: "size-3.5", md: "size-4.5", lg: "size-6", xl: "size-7" }[size];
  return (
    <span className={cn("inline-flex shrink-0 items-center justify-center", box, TINT[l.tint], className)}>
      <Icon className={ic} strokeWidth={1.8} />
    </span>
  );
}

/** Pastel icon tile used for stats and section headers. */
export function IconTile({ icon: Icon, tint, size = "md", className }: { icon: LucideIcon; tint: Tint; size?: "sm" | "md" | "lg"; className?: string }) {
  const box = { sm: "size-8 rounded-xl", md: "size-11 rounded-2xl", lg: "size-14 rounded-[1.25rem]" }[size];
  const ic = { sm: "size-4", md: "size-5", lg: "size-6" }[size];
  return (
    <span className={cn("inline-flex shrink-0 items-center justify-center", box, TINT[tint], className)}>
      <Icon className={ic} strokeWidth={1.8} />
    </span>
  );
}
