import {
  BookOpen,
  Brain,
  Bug,
  CheckCheck,
  ClipboardList,
  Code2,
  FileText,
  FolderSearch,
  Gavel,
  HandHelping,
  HeartPulse,
  ListTodo,
  Mail,
  MessageCircleQuestion,
  Rocket,
  ScanSearch,
  ShieldQuestion,
  TestTube2,
  Trash2,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import { DOC_NAMES } from "@/lib/narrate";

/**
 * What an agent is doing right now, in plain words, from its run's live
 * activity marker ("thinking" or "tool:<name>:<detail>").
 */
export interface LiveAction {
  verb: string;
  detail?: string;
  icon: LucideIcon;
}

const TOOL_VERBS: Record<string, { verb: string; icon: LucideIcon }> = {
  write_file: { verb: "Writing code", icon: Code2 },
  delete_file: { verb: "Removing a file", icon: Trash2 },
  read_file: { verb: "Reading code", icon: BookOpen },
  list_files: { verb: "Looking through the project files", icon: FolderSearch },
  write_document: { verb: "Writing", icon: FileText },
  read_document: { verb: "Reading the team's notes", icon: BookOpen },
  list_documents: { verb: "Checking the team's notes", icon: BookOpen },
  search_memory: { verb: "Searching what the team already knows", icon: FolderSearch },
  send_message: { verb: "Messaging a colleague", icon: Mail },
  read_inbox: { verb: "Reading messages", icon: Mail },
  list_tasks: { verb: "Checking the task board", icon: ListTodo },
  get_task: { verb: "Reading a task", icon: ListTodo },
  create_task: { verb: "Planning a task", icon: ClipboardList },
  update_task: { verb: "Updating a task", icon: ClipboardList },
  record_decision: { verb: "Recording a decision", icon: Gavel },
  raise_blocker: { verb: "Asking for help", icon: HandHelping },
  raise_conflict: { verb: "Raising a disagreement", icon: HandHelping },
  request_approval: { verb: "Asking for approval", icon: ShieldQuestion },
  complete_task: { verb: "Wrapping up the task", icon: CheckCheck },
  ask_client: { verb: "Writing questions for the client", icon: MessageCircleQuestion },
  decide_project: { verb: "Deciding whether to take on the project", icon: Gavel },
  decide_approval: { verb: "Deciding on a request", icon: Gavel },
  approve_delivery: { verb: "Reviewing the final delivery", icon: Gavel },
  review_work: { verb: "Giving code review feedback", icon: ScanSearch },
  report_defect: { verb: "Reporting a bug", icon: Bug },
  deploy: { verb: "Deploying", icon: Rocket },
  check_health: { verb: "Checking the live app is healthy", icon: HeartPulse },
  cost_report: { verb: "Checking the budget", icon: Wallet },
  workload_report: { verb: "Checking the team's workload", icon: ClipboardList },
};

export function liveAction(marker: string | null | undefined): LiveAction {
  const m = marker ?? "";
  if (!m || m === "thinking") return { verb: "Thinking about the next step", icon: Brain };
  let name = "";
  let detail = "";
  if (m.startsWith("tool:")) {
    const rest = m.slice(5);
    const i = rest.indexOf(":");
    name = i < 0 ? rest : rest.slice(0, i);
    detail = i < 0 ? "" : rest.slice(i + 1);
  } else {
    // "turn 3 on <model>: write_file, run_command" (after a turn finished)
    const names = m.split(":").pop()?.split(",").map((x) => x.trim()) ?? [];
    name = names[names.length - 1] ?? "";
  }
  if (name === "run_command") {
    const isTest = /pytest|unittest|--test|npm test/.test(detail);
    return { verb: isTest ? "Running the tests" : "Running a command", detail: isTest ? undefined : detail, icon: TestTube2 };
  }
  if (name === "write_document") {
    const [kind, title] = detail.includes("|") ? detail.split("|") : ["", detail];
    return { verb: `Writing ${DOC_NAMES[kind] ?? "a document"}`, detail: title, icon: FileText };
  }
  if (name === "deploy") return { verb: `Deploying to ${detail || "an environment"}`, icon: Rocket };
  const v = TOOL_VERBS[name];
  if (!v) return { verb: "Working", detail: name.replace(/_/g, " "), icon: Brain };
  return { ...v, detail: detail || undefined };
}

/** "anthropic/claude-sonnet-5-5" → "Claude Sonnet 5.5", "groq/gpt-oss-120b" → "Gpt Oss 120b". */
export function modelName(id: string | null | undefined) {
  if (!id) return "";
  const raw = id.split("/").slice(1).join("/").split("/").pop()!.replace(/:free$/, " (free)");
  return raw
    .replace(/(\d)-(\d)/g, "$1.$2")
    .split(/[-_]/)
    .map((w) => (/^(gpt|oss|glm|qwen\d)/i.test(w) ? w.toUpperCase().replace("QWEN", "Qwen") : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(" ");
}

/** What kind of work a task is, in plain words. */
export const KIND_LABEL: Record<string, string> = {
  intake: "Requirements",
  estimate: "Cost estimate",
  evaluation: "Project decision",
  planning: "Planning",
  architecture: "Design",
  data_model: "Data model",
  backend: "Development",
  frontend: "Development",
  bugfix: "Bug fix",
  review: "Code review",
  qa: "Testing",
  deployment: "Launch",
  marketing: "Marketing",
  final_qa: "Final testing",
  final_arch_review: "Final review",
  delivery_verify: "Delivery check",
  final_approval: "Sign-off",
  conflict: "Resolving a disagreement",
  blocker_resolution: "Unblocking a colleague",
  approval_review: "Approval decision",
  info_request: "Answering a question",
  capacity_review: "Workload review",
};

export function duration(fromIso: string | null | undefined, now: number) {
  if (!fromIso) return "";
  const s = Math.max(0, Math.floor((now - new Date(fromIso).getTime()) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

/** Why an agent is waiting, in plain words. */
export function waitingReason(reason: string) {
  const r = reason.toLowerCase();
  const approval = reason.match(/A-\d+/)?.[0];
  if (r.includes("awaiting approval")) return r.includes("(ceo)") ? `Waiting for the CEO to decide (${approval})` : `Waiting for your approval${approval ? ` (${approval})` : ""}`;
  if (r.includes("awaiting client")) return "Waiting for the client's answers";
  if (r.includes("waiting for answer")) return "Waiting for a colleague's answer";
  if (r.includes("defect")) return "Waiting for bugs to be fixed";
  if (r.startsWith("waiting for t-")) return "Waiting for another task to finish";
  if (/^waiting for \d+ earlier task/.test(r)) return reason.charAt(0).toUpperCase() + reason.slice(1);
  if (r.includes("needs human intervention")) return "Needs your help";
  if (r.includes("terminated")) return "Stopped by you";
  return reason.replace(/^blocked:\s*/i, "");
}
