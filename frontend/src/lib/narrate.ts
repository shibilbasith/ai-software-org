import type { AuditEntry } from "@/lib/api";

/**
 * Turns raw audit entries into short plain-language sentences for people
 * ("wrote the requirements", "ran the tests"). The raw entry stays available
 * in Monitoring for anyone who wants the detail.
 */
export type NarrTone = "work" | "docs" | "tests" | "deploy" | "approval" | "problem" | "people" | "quiet";

export interface Narration {
  text: string;
  detail?: string;
  tone: NarrTone;
}

export const DOC_NAMES: Record<string, string> = {
  requirements: "the requirements",
  architecture: "the architecture",
  data_model: "the data model",
  plan: "the project plan",
  estimate: "the cost estimate",
  test_plan: "the test plan",
  test_report: "a test report",
  deployment_plan: "the deployment plan",
  marketing: "the marketing plan",
  delivery: "the delivery report",
  lessons: "lessons learned",
  architecture_review: "the architecture review",
  deployment_record: "a deployment record",
  defect: "a defect report",
};

function payload(details: string): Record<string, unknown> {
  const i = details.indexOf("{");
  if (i < 0) return {};
  try {
    return JSON.parse(details.slice(i));
  } catch {
    // Truncated JSON: pull out simple "key": "value" pairs.
    const out: Record<string, string> = {};
    for (const m of details.slice(i).matchAll(/"(\w+)":\s*"([^"]{0,200})/g)) out[m[1]] = m[2];
    return out;
  }
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const clip = (s: string, n = 90) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function narrate(e: AuditEntry): Narration | null {
  const p = payload(e.details);
  const pending = e.outcome === "pending";
  const failed = e.outcome === "error" || e.outcome === "denied";
  switch (e.action) {
    case "run.start": {
      const title = e.details.replace(/^R-\d+:\s*/, "");
      return { text: title.endsWith("(resumed)") ? "picked the task back up" : "started working", detail: clip(title.replace(" (resumed)", "")), tone: "work" };
    }
    case "task.submit":
      return { text: "finished a task", detail: clip(e.details), tone: "work" };
    case "document.write": {
      const kind = str(p.kind);
      return { text: `wrote ${DOC_NAMES[kind] ?? `a ${kind.replace(/_/g, " ")} document`}`, detail: str(p.title), tone: "docs" };
    }
    case "requirements.change":
    case "architecture.change":
      return {
        text: failed ? `was not allowed to change the ${e.action.split(".")[0]}` : `proposed a change to the ${e.action.split(".")[0]}`,
        tone: failed ? "problem" : "approval",
      };
    case "file.write":
      return { text: e.details.startsWith("delete_file") ? "deleted a file" : "wrote code", detail: str(p.path), tone: "work" };
    case "command.run": {
      const cmd = str(p.command);
      const isTest = /pytest|unittest|--test|npm test/.test(cmd);
      return { text: isTest ? "ran the tests" : "ran a command", detail: isTest ? undefined : clip(cmd, 60), tone: failed ? "problem" : "tests" };
    }
    case "task.create":
      return { text: "planned a task", detail: str(p.title), tone: "people" };
    case "task.update":
      return { text: "updated a task", detail: str(p.note) ? clip(str(p.note)) : undefined, tone: "people" };
    case "message.send":
      return { text: `messaged ${str(p.to) || "a colleague"}`, detail: str(p.subject), tone: "people" };
    case "decision.record":
      return { text: "made a decision", detail: str(p.title), tone: "people" };
    case "task.block":
      return { text: "is blocked and asked for help", detail: clip(str(p.reason)), tone: "problem" };
    case "conflict.raise":
      return { text: "raised a disagreement for the CEO", detail: str(p.title), tone: "problem" };
    case "approval.request":
      return { text: "asked for approval", detail: str(p.title), tone: "approval" };
    case "client.ask":
      return { text: "has questions for the client", tone: "approval" };
    case "project.decide":
      return { text: str(p.decision) === "reject" ? "declined the project" : "approved the project", detail: clip(str(p.rationale)), tone: "people" };
    case "approval.decide":
      return { text: / approved/.test(e.details) ? "approved a request" : "rejected a request", detail: clip(e.details.replace(/^A-\d+ (approved|rejected):?\s*/, "")), tone: "approval" };
    case "delivery.approve":
      return { text: str(p.decision) === "reject" ? "sent the delivery back" : "signed off the delivery", tone: "people" };
    case "review.verdict":
      return {
        text: str(p.verdict) === "approve" ? "approved the code" : "asked for changes to the code",
        detail: clip(str(p.summary)),
        tone: str(p.verdict) === "approve" ? "tests" : "problem",
      };
    case "defect.report":
      return { text: "found a bug", detail: str(p.title), tone: "problem" };
    case "deploy.staging":
    case "deploy.production": {
      const env = e.action.split(".")[1];
      if (pending) return { text: `is waiting for your OK to deploy to ${env}`, tone: "approval" };
      return { text: failed ? `could not deploy to ${env}` : `deployed to ${env}`, detail: str(p.version) ? `version ${str(p.version)}` : undefined, tone: failed ? "problem" : "deploy" };
    }
    case "health.check":
      return { text: "checked the live app is healthy", tone: "deploy" };
    case "defect.fix":
      return { text: "fixed a bug", tone: "work" };
    case "model.escalate":
      return { text: "moved the work to a stronger AI model", detail: "the previous answer wasn't good enough", tone: "quiet" };
    case "quality.check":
      return { text: e.outcome === "ok" ? "quality check passed" : "quality check asked for improvements", tone: e.outcome === "ok" ? "tests" : "problem" };
    case "project.status":
      return { text: "project moved forward", detail: e.details.replace(/_/g, " "), tone: "quiet" };
    case "project.create":
      return { text: "started a new project", tone: "people" };
    case "run.fail":
      return { text: "hit a problem and will retry", detail: clip(e.details), tone: "problem" };
    case "escalate.human":
      return { text: "needs your help", detail: clip(e.details), tone: "problem" };
    case "agent.update":
    case "agent.paused":
    case "agent.active":
    case "agent.terminated":
      return { text: e.action === "agent.update" ? "updated an agent's settings" : `set an agent to ${e.action.split(".")[1]}`, detail: e.details, tone: "people" };
    case "run.complete":
    case "task.complete":
    case "recovery":
      return null; // covered by other, clearer entries
    default:
      return null;
  }
}

/** What an approval request asks for, as a sentence ("release version 1.0.0 to production"). */
export function describeApproval(a: { action: string; title: string; payload: unknown; details: string }): string {
  const input = ((a.payload as { input?: Record<string, unknown> } | null)?.input ?? {}) as Record<string, unknown>;
  switch (a.action) {
    case "deploy.production":
    case "deploy.staging": {
      const env = a.action.split(".")[1];
      return `release ${str(input.version) ? `version ${str(input.version)}` : "the app"} to ${env}`;
    }
    case "architecture.change":
      return "change the architecture that was already agreed";
    case "requirements.change":
      return "change the client's requirements";
    case "approval.request":
      return a.title.replace(/^.*?: /, "").replace(/^AI [^:]+:\s*/, "") || "do something outside their authority";
    default:
      return a.title.replace(/^AI [^:]+:\s*/, "");
  }
}
