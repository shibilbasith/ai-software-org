import type { Project, Task } from "@/lib/api";

/**
 * The eight workflow stages (see backend workflow.py): 1 intake → 2 estimate + evaluation →
 * 3 planning → 4-7 architecture, development (incl. code review), QA, deployment → 8 delivery.
 * The API reports project status and tasks, not stages, so stages are derived from task kinds.
 */
export const STAGES: { key: string; label: string; kinds: string[] }[] = [
  { key: "intake", label: "Intake", kinds: ["intake"] },
  { key: "evaluation", label: "Evaluation", kinds: ["estimate", "evaluation"] },
  { key: "planning", label: "Planning", kinds: ["planning"] },
  { key: "architecture", label: "Architecture", kinds: ["architecture", "data_model"] },
  { key: "development", label: "Build & review", kinds: ["backend", "frontend", "bugfix", "review"] },
  { key: "qa", label: "QA", kinds: ["qa"] },
  { key: "deployment", label: "Release", kinds: ["deployment", "marketing"] },
  { key: "delivery", label: "Delivery", kinds: ["final_qa", "final_arch_review", "delivery_verify", "final_approval"] },
];

/** Blocked only because a person (you or the client) has to act: shown as waiting, not as a fault. */
const WAITING_ON_PEOPLE = /awaiting (approval|client)/i;

export type StageState = "done" | "active" | "blocked" | "waiting" | "queued" | "pending" | "skipped";

export interface StageInfo {
  key: string;
  label: string;
  state: StageState;
  total: number;
  completed: number;
}

export function computeStages(project: Pick<Project, "status">, tasks: Pick<Task, "kind" | "status" | "blocked_reason">[]): StageInfo[] {
  const terminal = ["delivered"].includes(project.status);
  const out: StageInfo[] = STAGES.map((s) => {
    const ts = tasks.filter((t) => s.kinds.includes(t.kind) && t.status !== "cancelled");
    const completed = ts.filter((t) => t.status === "completed").length;
    let state: StageState = "pending";
    if (ts.length && completed === ts.length) state = "done";
    else if (ts.some((t) => t.status === "failed" || (t.status === "blocked" && !WAITING_ON_PEOPLE.test(t.blocked_reason ?? ""))))
      state = "blocked";
    else if (ts.some((t) => t.status === "blocked")) state = "waiting";
    else if (ts.some((t) => t.status === "in_progress" || t.status === "under_review" || t.status === "approved")) state = "active";
    else if (ts.length && completed > 0) state = "active";
    else if (ts.length) state = "queued";
    return { key: s.key, label: s.label, state, total: ts.length, completed };
  });
  if (project.status === "awaiting_client") out[0].state = "waiting";
  if (terminal) for (const s of out) if (s.state !== "done" && s.total === 0) s.state = "skipped";
  return out;
}

export function currentStage(stages: StageInfo[]): StageInfo | undefined {
  return stages.find((s) => s.state !== "done" && s.state !== "skipped") ?? stages[stages.length - 1];
}
