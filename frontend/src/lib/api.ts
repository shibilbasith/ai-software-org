// Typed client for the AI Software Organisation FastAPI backend (all routes under /api).

export type PermissionMode = "autonomous" | "approval:ceo" | "approval:human" | "prohibited";
export const PERMISSION_MODES: PermissionMode[] = ["autonomous", "approval:ceo", "approval:human", "prohibited"];

export type AgentStatus = "active" | "paused" | "terminated";
export type Effort = "low" | "medium" | "high" | "xhigh" | "max";
export const EFFORTS: Effort[] = ["low", "medium", "high", "xhigh", "max"];

export type ProjectStatus =
  | "intake" | "awaiting_client" | "evaluation" | "planning" | "executing"
  | "delivering" | "delivered" | "rejected" | "failed" | "cancelled";

export type TaskStatus =
  | "created" | "assigned" | "in_progress" | "under_review" | "approved"
  | "completed" | "waiting" | "blocked" | "failed" | "cancelled";

export type RunStatus = "running" | "completed" | "waiting" | "paused" | "failed" | "terminated";

export const MESSAGE_KINDS = [
  "message", "request_info", "report", "review", "defect", "escalation", "decision",
  "approval_request", "clarification", "intervention", "notification",
] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number] | string;

export interface Overview {
  agents: number;
  active_agents: number;
  departments: number;
  ongoing_projects: number;
  completed_projects: number;
  pending_approvals: number;
  open_clarifications: number;
  active_tasks: number;
  running_tasks: number;
  blocked_tasks: number;
  failed_tasks: number;
  completed_tasks: number;
  spend_usd: number;
  baseline_usd: number;
  llm_calls: number;
  unread_for_human: number;
}

export interface Status {
  llm_mode: string;
  command_sandbox?: string;
  projects_dir?: string;
  overview: Overview;
  models_available: number;
  models_total: number;
  providers_with_keys: string[];
  running_tasks: string[];
}

export interface Workload {
  id: string;
  name: string;
  role: string;
  department: string;
  status: AgentStatus;
  capacity: number;
  queued: number;
  running: number;
  waiting: number;
  blocked: number;
  completed: number;
  failed: number;
  review_rejections: number;
  cost_usd: number;
  success_rate: number | null;
  at_capacity: boolean;
}

export interface Agent {
  id: string;
  name: string;
  department: string;
  role: string;
  responsibilities: string[];
  tools: string[];
  permissions: Record<string, string>;
  status: AgentStatus;
  capacity: number;
  effort: Effort;
  created_at: string;
  updated_at: string;
  workload: Workload | null;
  /** The agent's most relevant open task (running > blocked > waiting > queued), from /api/agents. */
  current_task?: { id: string; project_id: string; title: string; kind: string; status: string } | null;
}

export interface AgentTaskRow {
  id: string;
  project_id: string;
  title: string;
  kind: string;
  status: TaskStatus;
  priority: string;
  updated_at: string;
}

export interface RunRow {
  id: string;
  task_id: string;
  agent: string;
  project_id: string | null;
  status: RunStatus;
  turns: number;
  cost_usd: number;
  last_activity: string;
  error: string;
  started_at: string;
  ended_at: string | null;
  task_title?: string;
}

export interface AgentDetail extends Agent {
  all_tools: string[];
  tasks: AgentTaskRow[];
  runs: Omit<RunRow, "agent">[];
  models: { model_id: string; calls: number; usd: number }[];
}

export interface Project {
  id: string;
  name: string;
  client_name: string;
  client_contact: string;
  request: string;
  status: ProjectStatus;
  paused: number;
  pause_reason: string;
  budget_usd: number;
  summary: string;
  workspace_dir: string;
  created_at: string;
  updated_at: string;
  delivered_at: string | null;
  completion: number;
  spent_usd: number;
}

export interface ProjectListItem extends Project {
  tasks: number;
  blocked: number;
  running: number;
}

export interface Task {
  id: string;
  project_id: string;
  title: string;
  description: string;
  kind: string;
  assignee: string | null;
  priority: string;
  status: TaskStatus;
  depends_on: string[];
  deliverables: string[];
  completion_criteria: string[];
  milestone: string;
  parent_id: string | null;
  attempts: number;
  review_cycles: number;
  qa_cycles: number;
  escalation: number;
  judge_failures: number;
  result_summary: string;
  outputs: unknown[];
  blocked_reason: string;
  resume_run_id: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  started_at: string | null;
  completed_at: string | null;
  feedback_count?: number;
}

export interface FeedbackItem {
  ts?: string;
  by?: string;
  author?: string;
  note?: string;
  text?: string;
  [k: string]: unknown;
}

export interface TaskEvent {
  id: number;
  task_id: string;
  ts: string;
  actor: string;
  from_status: string | null;
  to_status: string | null;
  note: string;
}

export interface LlmCallBrief {
  ts: string;
  model_id: string;
  outcome: string;
  cost_usd: number;
  latency_ms: number;
  reason: string;
  error: string;
}

export interface TaskDetail extends Task {
  feedback: (FeedbackItem | string)[];
  events: TaskEvent[];
  runs: (Omit<RunRow, "task_id" | "project_id"> & {
    input_tokens: number;
    output_tokens: number;
    cache_read_tokens: number;
    routing: Routing;
  })[];
  children: { id: string; kind: string; title: string; status: TaskStatus; assignee: string | null }[];
  llm_calls: LlmCallBrief[];
}

export interface Routing {
  sticky?: string;
  models_used?: string[];
  floor?: number;
  [k: string]: unknown;
}

export interface Milestone { name: string; tasks: number; completed: number }

export interface DocumentMeta {
  id: string;
  project_id: string | null;
  kind: string;
  title: string;
  author: string;
  version: number;
  status: string;
  task_id: string | null;
  ts: string;
  chars?: number;
}

export interface DocumentFull extends DocumentMeta {
  content: string;
  versions: { id: string; version: number; status: string; author: string; ts: string }[];
}

export interface Clarification {
  id: string;
  project_id: string;
  task_id: string | null;
  question: string;
  answer: string | null;
  status: "open" | "answered";
  ts: string;
  answered_at: string | null;
  project_name?: string;
}

export interface Deployment {
  id: string;
  project_id: string;
  environment: string;
  version: string;
  status: string;
  path: string;
  health: string;
  deployed_by: string;
  ts: string;
}

export interface Approval {
  id: string;
  project_id: string | null;
  task_id: string | null;
  run_id: string | null;
  requested_by: string;
  approver: string;
  action: string;
  title: string;
  details: string;
  payload: unknown;
  status: "pending" | "approved" | "rejected" | string;
  decided_by: string | null;
  decision_note: string;
  result: string;
  ts: string;
  decided_at: string | null;
}

export interface Decision {
  id: string;
  project_id: string | null;
  task_id: string | null;
  agent: string;
  title: string;
  decision: string;
  rationale: string;
  mode: string;
  ts: string;
}

export interface ProjectDetail extends Project {
  tasks: Task[];
  milestones: Milestone[];
  documents: DocumentMeta[];
  clarifications: Clarification[];
  deployments: Deployment[];
  approvals: Approval[];
  decisions: Decision[];
}

export interface TimelineItem {
  ts: string;
  actor: string;
  type: "task" | "message" | "decision";
  ref: string;
  title: string;
  detail: string | null;
}

export interface FileEntry { path: string; bytes: number }

export interface Message {
  id: string;
  project_id: string | null;
  task_id: string | null;
  from_agent: string;
  to_agent: string;
  kind: MessageKind;
  subject: string;
  body: string;
  read: number;
  ts: string;
}

export interface AuditEntry {
  id: number;
  ts: string;
  project_id: string | null;
  task_id: string | null;
  actor: string;
  action: string;
  mode: string;
  outcome: string;
  details: string;
}

export interface Activity {
  running: {
    id: string; agent: string; task_id: string; project_id: string | null; turns: number; cost_usd: number;
    last_activity: string; started_at: string; task_title: string; kind: string;
  }[];
  recent: AuditEntry[];
  errors: { id: string; agent: string; task_id: string; project_id: string | null; error: string; ended_at: string | null }[];
}

export type ContentBlock =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; tool_use_id: string; content: unknown; is_error?: boolean }
  | { type: string; [k: string]: unknown };

export interface ConversationMessage {
  role: "user" | "assistant" | string;
  content: string | ContentBlock[];
}

export interface RunDetail {
  id: string;
  task_id: string;
  agent: string;
  project_id: string | null;
  status: RunStatus;
  turns: number;
  messages: ConversationMessage[];
  routing: Routing;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  cost_usd: number;
  last_activity: string;
  error: string;
  started_at: string;
  ended_at: string | null;
}

export interface ModelStatus {
  id: string;
  provider: string;
  model: string;
  input_per_mtok: number;
  output_per_mtok: number;
  cached_input_per_mtok: number | null;
  context_window: number;
  max_output_tokens: number;
  free_tier: boolean;
  rpm: number | null;
  rpd: number | null;
  supports_tools: boolean;
  speed_tps: number;
  quality: Record<string, number>;
  enabled: boolean;
  notes: string;
  available: boolean;
  status: string;
  keys: number;
  keys_usable: number;
  observed: Record<string, { successes: number; failures: number }>;
}

export interface ProviderKeys {
  provider: string;
  key_env: string | null;
  models: number;
  enabled_models: number;
  keys: { index: number; masked: string; state: string; calls_today: number; limited_models: Record<string, string> }[];
}

export interface RouterSummary {
  by_model: {
    model_id: string; provider: string; calls: number; ok: number; bad_output: number; failures: number;
    cost_usd: number; baseline_usd: number; input_tokens: number; output_tokens: number; cached_tokens: number;
    avg_latency_ms: number | null;
  }[];
  by_kind: { kind: string; model_id: string; calls: number; cost_usd: number }[];
  total_cost_usd: number;
  baseline_cost_usd: number;
  calls: number;
  baseline_model: string;
  savings_usd: number;
}

export interface LlmCall {
  id: number;
  ts: string;
  run_id: string | null;
  task_id: string | null;
  project_id: string | null;
  agent: string;
  kind: string;
  model_id: string;
  provider: string;
  input_tokens: number;
  output_tokens: number;
  cached_tokens: number;
  cost_usd: number;
  baseline_usd: number;
  latency_ms: number;
  outcome: string;
  reason: string;
  error: string;
}

export interface PreviewRow {
  model_id: string;
  quality: number;
  need: number;
  dimension: string;
  eligible: boolean;
  why: string;
  p_success?: number;
  est_cost?: number;
  latency_cost?: number;
  score?: number;
  relaxed?: boolean;
}

export type Requirements = Record<string, { dimension: string; min_quality: number; importance: number; est_output_tokens: number }>;


// ------------------------------------------------------------------ live team view

export type LiveState = "working" | "needs_you" | "blocked" | "waiting" | "queued" | "in_review" | "idle" | "paused" | "terminated";

export interface LiveTask {
  id: string;
  title: string;
  kind: string;
  status: TaskStatus;
  priority: string;
  project_id: string;
  project_name: string;
  description: string;
  deliverables: string[];
  completion_criteria: string[];
  blocked_reason: string;
  milestone: string;
  started_at: string | null;
  updated_at: string;
  review_cycles: number;
  attempts: number;
}

export interface LiveAgent {
  id: string;
  name: string;
  role: string;
  department: string;
  status: AgentStatus;
  responsibilities: string[];
  effort: string;
  capacity: number;
  state: LiveState;
  state_reason: string;
  /** Unfinished tasks this agent's next task depends on. */
  waiting_on: { id: string; title: string; assignee: string | null; status: string }[];
  current: LiveTask | null;
  queue: LiveTask[];
  in_review: { id: string; title: string; project_id: string; project_name: string }[];
  run: { id: string; task_id: string; status: string; turns: number; started_at: string; last_activity: string; cost_usd: number; model: string | null } | null;
  done: { id: string; title: string; kind: string; completed_at: string | null; project_name: string }[];
  recent: AuditEntry[];
  completed_count: number;
  cost_usd: number;
}

export interface Live {
  ts: string;
  llm_mode: string;
  agents: LiveAgent[];
}

// ------------------------------------------------------------------ transport

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`;
    try {
      const j = await res.json();
      if (typeof j.detail === "string") msg = j.detail;
      else if (Array.isArray(j.detail))
        msg = j.detail.map((d: { loc?: string[]; msg?: string }) => `${(d.loc ?? []).slice(1).join(".")}: ${d.msg}`).join("; ");
    } catch {
      /* not JSON */
    }
    throw new ApiError(res.status, msg);
  }
  const ct = res.headers.get("content-type") ?? "";
  if (!ct.includes("application/json")) {
    throw new ApiError(res.status, "Unexpected non-JSON response (is the backend running?)");
  }
  return res.json() as Promise<T>;
}

const get = <T>(p: string) => request<T>("GET", p);
const post = <T>(p: string, b: unknown = {}) => request<T>("POST", p, b);
const patch = <T>(p: string, b: unknown) => request<T>("PATCH", p, b);
const del = <T>(p: string) => request<T>("DELETE", p);

function qs(params: Record<string, string | number | undefined | null>) {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") s.set(k, String(v));
  const out = s.toString();
  return out ? `?${out}` : "";
}

export interface BuildSummary {
  id: string;
  name: string;
  folder: string;
  mode: "auto" | "single" | "parallel";
  status: "queued" | "planning" | "building" | "integrating" | "done" | "failed" | "cancelled";
  prompt: string;
  summary: string;
  error: string;
  cost_usd: number;
  rounds: number;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
}

export interface BuildEvent {
  id: number;
  ts: string;
  worker: string;
  kind: "request" | "plan" | "model" | "file" | "command" | "note" | "done" | "error";
  text: string;
}

export interface BuildDetail extends BuildSummary {
  build_plan: { app_name: string; stack: string; shared_spec: string; parts: { title: string; files: string[]; instructions: string }[] } | null;
  files: { path: string; bytes: number }[];
  preview_entry: string | null;
  events: BuildEvent[];
  models: { model_id: string; calls: number }[];
}

export const api = {
  builds: () => get<BuildSummary[]>("/builds"),
  build: (id: string) => get<BuildDetail>(`/builds/${encodeURIComponent(id)}`),
  buildFile: (id: string, path: string) => get<{ path: string; content: string }>(`/builds/${encodeURIComponent(id)}/file${qs({ path })}`),
  startBuild: (b: { prompt: string; name?: string; directory?: string; mode: string }) => post<BuildDetail>("/builds", b),
  buildMessage: (id: string, prompt: string) => post<BuildDetail>(`/builds/${encodeURIComponent(id)}/messages`, { prompt }),
  cancelBuild: (id: string) => post<{ ok: boolean }>(`/builds/${encodeURIComponent(id)}/cancel`),
  deleteBuild: (id: string) => del<{ ok: boolean }>(`/builds/${encodeURIComponent(id)}`),
  status: () => get<Status>("/status"),
  live: () => get<Live>("/live"),
  agents: () => get<Agent[]>("/agents"),
  agent: (id: string) => get<AgentDetail>(`/agents/${id}`),
  patchAgent: (id: string, body: Partial<Pick<Agent, "responsibilities" | "permissions" | "tools" | "effort" | "capacity">>) =>
    patch<Agent>(`/agents/${id}`, body),
  setAgentStatus: (id: string, status: AgentStatus) => post<{ ok: boolean }>(`/agents/${id}/status`, { status }),
  messageAgent: (id: string, project_id: string, body: string) =>
    post<{ ok: boolean }>(`/agents/${id}/message`, { project_id, body }),

  projects: () => get<ProjectListItem[]>("/projects"),
  project: (id: string) => get<ProjectDetail>(`/projects/${id}`),
  createProject: (b: { name: string; client_name: string; request: string; budget_usd?: number | null; client_contact?: string; directory?: string }) =>
    post<Project>("/projects", b),
  patchProject: (id: string, budget_usd: number) => patch<Project>(`/projects/${id}`, { budget_usd }),
  pauseProject: (id: string, reason: string) => post(`/projects/${id}/pause`, { reason }),
  resumeProject: (id: string) => post(`/projects/${id}/resume`),
  cancelProject: (id: string) => post(`/projects/${id}/cancel`),
  answerClarifications: (id: string, answers: Record<string, string>, proceed_with_assumptions: boolean) =>
    post(`/projects/${id}/clarifications`, { answers, proceed_with_assumptions }),
  timeline: (id: string) => get<TimelineItem[]>(`/projects/${id}/timeline?limit=400`),
  files: (id: string) => get<FileEntry[]>(`/projects/${id}/files`),
  fileContent: (id: string, path: string) => get<{ path: string; content: string }>(`/projects/${id}/files/content${qs({ path })}`),
  packageUrl: (id: string) => `/api/projects/${id}/package`,

  task: (id: string) => get<TaskDetail>(`/tasks/${id}`),
  retryTask: (id: string, reason: string) => post(`/tasks/${id}/retry`, { reason }),
  cancelTask: (id: string) => post(`/tasks/${id}/cancel`),
  reassignTask: (id: string, assignee: string) => post(`/tasks/${id}/reassign`, { assignee }),

  runs: (status?: string, limit = 100) => get<RunRow[]>(`/runs${qs({ status, limit })}`),
  run: (id: string) => get<RunDetail>(`/runs/${id}`),
  terminateRun: (id: string) => post(`/runs/${id}/terminate`),

  documents: (project_id?: string) => get<DocumentMeta[]>(`/documents${qs({ project_id })}`),
  document: (id: string) => get<DocumentFull>(`/documents/${id}`),

  messages: (f: { project_id?: string; agent?: string; kind?: string; to?: string; limit?: number }) =>
    get<Message[]>(`/messages${qs({ limit: 500, ...f })}`),
  readAll: () => post("/messages/read-all"),
  decisions: (project_id?: string) => get<Decision[]>(`/decisions${qs({ project_id })}`),
  approvals: (status?: string) => get<Approval[]>(`/approvals${qs({ status })}`),
  decide: (id: string, approve: boolean, note: string) => post<{ result: string }>(`/approvals/${id}/decide`, { approve, note }),
  clarifications: (status = "open") => get<Clarification[]>(`/clarifications${qs({ status })}`),
  audit: (f: { project_id?: string; actor?: string; outcome?: string; mode?: string; limit?: number }) =>
    get<AuditEntry[]>(`/audit${qs({ limit: 400, ...f })}`),
  activity: () => get<Activity>("/activity"),
  performance: () => get<{ agents: Workload[] }>("/performance"),

  routerModels: () => get<ModelStatus[]>("/router/models"),
  routerKeys: () => get<ProviderKeys[]>("/router/keys"),
  routerSummary: () => get<RouterSummary>("/router/summary"),
  routerCalls: (outcome?: string, limit = 200) => get<LlmCall[]>(`/router/calls${qs({ outcome, limit })}`),
  routerPreview: (kind: string, escalation: number, est_input_tokens: number) =>
    get<PreviewRow[]>(`/router/preview${qs({ kind, escalation, est_input_tokens })}`),
  routerRequirements: () => get<Requirements>("/router/requirements"),
  routerRefresh: () => post<Record<string, string>>("/router/refresh"),
};
