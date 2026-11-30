import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Pause, Play, Plus, Save, Send, Skull, Trash2, Undo2 } from "lucide-react";
import { useState } from "react";
import { Link, useParams } from "react-router";
import {
  Avatar,
  ConfirmAction,
  EmptyState,
  ErrorState,
  IdText,
  KindTag,
  LoadingRows,
  Panel,
  ProjectLink,
  RunLink,
  Spinner,
  TaskLink,
} from "@/components/common";
import { MessageList } from "@/components/MessageList";
import { ModeBadge, StatusBadge } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { SLOW, useAgent, useProjects } from "@/hooks/queries";
import { useAction } from "@/hooks/useAction";
import { api, EFFORTS, PERMISSION_MODES, type AgentDetail as AD, type Effort } from "@/lib/api";
import { ago, dateTime, duration, pct, usd } from "@/lib/format";

const COMMON_TOOLS = new Set([
  "search_memory", "read_document", "list_documents", "write_document", "send_message", "read_inbox", "list_tasks",
  "get_task", "list_files", "read_file", "record_decision", "raise_blocker", "raise_conflict", "request_approval", "complete_task",
]);

function Responsibilities({ a }: { a: AD }) {
  const [draft, setDraft] = useState<string[] | null>(null);
  const items = draft ?? a.responsibilities;
  const dirty = draft !== null && JSON.stringify(draft) !== JSON.stringify(a.responsibilities);
  const save = useAction(() => api.patchAgent(a.id, { responsibilities: items.filter((r) => r.trim()) }), "Responsibilities saved");
  const edit = (fn: (xs: string[]) => string[]) => setDraft(fn([...items]));

  return (
    <Panel
      title="Responsibilities"
      count={a.responsibilities.length}
      description="Shown to the agent and to every other agent in the organisation roster."
      actions={
        dirty && (
          <>
            <Button size="xs" variant="ghost" onClick={() => setDraft(null)}>
              <Undo2 /> Reset
            </Button>
            <Button
              size="xs"
              disabled={save.pending}
              onClick={async () => {
                try {
                  await save.run();
                  setDraft(null);
                } catch {
                  /* toasted */
                }
              }}
            >
              {save.pending ? <Spinner /> : <Save />} Save
            </Button>
          </>
        )
      }
      bodyClassName="flex flex-col gap-1.5 p-3"
    >
      {items.map((r, i) => (
        <div key={i} className="flex items-center gap-1.5">
          <span className="w-5 text-right text-[11.5px] text-muted-foreground tabular">{i + 1}.</span>
          <Input
            value={r}
            onChange={(e) => edit((xs) => ((xs[i] = e.target.value), xs))}
            className="h-7 flex-1 text-[13px]"
            aria-label={`Responsibility ${i + 1}`}
          />
          <Button size="icon-xs" variant="ghost" onClick={() => edit((xs) => xs.filter((_, j) => j !== i))} title="Remove">
            <Trash2 />
          </Button>
        </div>
      ))}
      <Button size="xs" variant="outline" className="mt-1 self-start" onClick={() => edit((xs) => [...xs, ""])}>
        <Plus /> Add responsibility
      </Button>
    </Panel>
  );
}

function Permissions({ a }: { a: AD }) {
  const update = useAction((perms: Record<string, string>) => api.patchAgent(a.id, { permissions: perms }), "Permission updated");
  const [newAction, setNewAction] = useState("");
  const [newMode, setNewMode] = useState("approval:human");
  const entries = Object.entries(a.permissions).sort(([x], [y]) => x.localeCompare(y));

  return (
    <Panel
      title="Permissions"
      count={entries.length}
      description="What happens when the agent attempts each action. Changes apply from the agent's next tool call."
    >
      <table className="w-full text-[13px]">
        <thead className="text-left text-[11px] text-muted-foreground">
          <tr className="border-b">
            <th className="px-3 py-1.5 font-medium">Action</th>
            <th className="px-3 py-1.5 font-medium">Current</th>
            <th className="w-48 px-3 py-1.5 font-medium">Mode</th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {entries.map(([action, mode]) => (
            <tr key={action}>
              <td className="px-3 py-1.5 font-mono text-[12.5px]">{action}</td>
              <td className="px-3 py-1.5">
                <ModeBadge mode={mode} />
              </td>
              <td className="px-3 py-1">
                <Select
                  value={mode}
                  onValueChange={(v) => void update.run({ ...a.permissions, [action]: v }).catch(() => {})}
                  disabled={update.pending}
                >
                  <SelectTrigger size="sm" className="w-full text-[12.5px]" aria-label={`Mode for ${action}`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    {PERMISSION_MODES.map((m) => (
                      <SelectItem key={m} value={m}>
                        {m}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <form
        className="flex items-center gap-1.5 border-t px-3 py-2"
        onSubmit={async (e) => {
          e.preventDefault();
          const k = newAction.trim();
          if (!k) return;
          try {
            await update.run({ ...a.permissions, [k]: newMode });
            setNewAction("");
          } catch {
            /* toasted */
          }
        }}
      >
        <Input value={newAction} onChange={(e) => setNewAction(e.target.value)} placeholder="Add action, e.g. deploy.production" className="h-7 flex-1 font-mono text-[12.5px]" />
        <Select value={newMode} onValueChange={setNewMode}>
          <SelectTrigger size="sm" className="w-40 text-[12.5px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            {PERMISSION_MODES.map((m) => (
              <SelectItem key={m} value={m}>
                {m}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button size="sm" variant="outline" type="submit" disabled={!newAction.trim() || update.pending}>
          <Plus /> Add
        </Button>
      </form>
    </Panel>
  );
}

function Tools({ a }: { a: AD }) {
  const role = a.all_tools.filter((t) => !COMMON_TOOLS.has(t));
  const common = a.all_tools.filter((t) => COMMON_TOOLS.has(t));
  return (
    <Panel title="Tools" count={a.all_tools.length} bodyClassName="flex flex-col gap-2.5 p-3">
      <div>
        <div className="mb-1 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">Role tools</div>
        <div className="flex flex-wrap gap-1">
          {role.length ? (
            role.map((t) => (
              <span key={t} className="rounded bg-accent px-1.5 py-0.5 font-mono text-[11.5px] text-accent-foreground">
                {t}
              </span>
            ))
          ) : (
            <span className="text-[12.5px] text-muted-foreground">Only the common tools</span>
          )}
        </div>
      </div>
      <div>
        <div className="mb-1 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">Common to every agent</div>
        <div className="flex flex-wrap gap-1">
          {common.map((t) => (
            <span key={t} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11.5px] text-muted-foreground">
              {t}
            </span>
          ))}
        </div>
      </div>
    </Panel>
  );
}

function MessageAgent({ a }: { a: AD }) {
  const projects = useProjects();
  const [pid, setPid] = useState("");
  const [body, setBody] = useState("");
  const send = useAction((project: string, text: string) => api.messageAgent(a.id, project, text), `Message delivered to ${a.name}`);
  const recent = useQuery({
    queryKey: ["messages", { agent: a.id }],
    queryFn: () => api.messages({ agent: a.id, limit: 15 }),
    refetchInterval: SLOW,
  });
  const options = projects.data ?? [];
  const project = pid || options[0]?.id || "";

  return (
    <Panel title={`Message ${a.name}`} description="Delivered as an intervention: the agent sees it on its next turn, and it is added as feedback to its open tasks in that project.">
      <form
        className="flex flex-col gap-2 p-3"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!project || !body.trim()) return;
          try {
            await send.run(project, body.trim());
            setBody("");
          } catch {
            /* toasted */
          }
        }}
      >
        <Select value={project} onValueChange={setPid}>
          <SelectTrigger size="sm" className="w-full text-[12.5px]" aria-label="Project">
            <SelectValue placeholder={projects.isLoading ? "Loading projects…" : "No projects"} />
          </SelectTrigger>
          <SelectContent position="popper">
            {options.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.name} ({p.id})
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Textarea rows={3} value={body} onChange={(e) => setBody(e.target.value)} placeholder="e.g. Use PostgreSQL rather than SQLite for this project." className="text-[13px]" />
        <Button size="sm" type="submit" className="self-end" disabled={!project || !body.trim() || send.pending}>
          {send.pending ? <Spinner /> : <Send />} Send
        </Button>
      </form>
      <div className="border-t">
        <div className="px-3 py-1.5 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">Recent messages</div>
        {recent.data?.length ? (
          <MessageList messages={recent.data.slice(0, 8)} />
        ) : (
          <div className="px-3 pb-3 text-[12.5px] text-muted-foreground">{recent.isLoading ? "Loading…" : "No messages yet"}</div>
        )}
      </div>
    </Panel>
  );
}

function Header({ a }: { a: AD }) {
  const setStatus = useAction((s: "active" | "paused" | "terminated") => api.setAgentStatus(a.id, s), "Agent status updated");
  const patch = useAction((b: { effort?: Effort; capacity?: number }) => api.patchAgent(a.id, b), "Agent updated");
  const w = a.workload;
  return (
    <div className="mb-4 rounded-lg border bg-card">
      <div className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
        <div className="flex min-w-0 items-start gap-3">
          <Avatar id={a.id} className="size-10 text-[16px]" />
          <div className="min-w-0">
            <Link to="/agents" className="mb-0.5 inline-flex items-center gap-1 text-[12px] text-muted-foreground hover:text-foreground">
              <ArrowLeft className="size-3" /> Agents
            </Link>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-[17px] font-semibold tracking-tight">{a.name}</h1>
              <IdText>{a.id}</IdText>
              <StatusBadge status={a.status} />
            </div>
            <div className="text-[12.5px] text-muted-foreground">
              {a.role} · {a.department} · updated {ago(a.updated_at)}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
            Effort
            <Select value={a.effort} onValueChange={(v) => void patch.run({ effort: v as Effort }).catch(() => {})}>
              <SelectTrigger size="sm" className="w-24 text-[12.5px] text-foreground">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                {EFFORTS.map((e) => (
                  <SelectItem key={e} value={e}>
                    {e}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
          <label className="flex items-center gap-1.5 text-[12px] text-muted-foreground" title="How many tasks the agent may run at once">
            Capacity
            <Select value={String(a.capacity)} onValueChange={(v) => void patch.run({ capacity: Number(v) }).catch(() => {})}>
              <SelectTrigger size="sm" className="w-16 text-[12.5px] text-foreground">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                {[1, 2, 3, 4].map((n) => (
                  <SelectItem key={n} value={String(n)}>
                    {n}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
          {a.status === "active" ? (
            <ConfirmAction
              title={`Pause ${a.name}?`}
              description="The agent finishes its current turn and takes no new work until resumed."
              confirmLabel="Pause agent"
              onConfirm={() => setStatus.run("paused")}
              trigger={(o) => (
                <Button size="sm" variant="outline" onClick={o}>
                  <Pause /> Pause
                </Button>
              )}
            />
          ) : (
            <Button size="sm" variant="outline" disabled={setStatus.pending} onClick={() => void setStatus.run("active").catch(() => {})}>
              {setStatus.pending ? <Spinner /> : <Play />} {a.status === "terminated" ? "Reactivate" : "Resume"}
            </Button>
          )}
          {a.status !== "terminated" && (
            <ConfirmAction
              title={`Terminate ${a.name}?`}
              description="The agent's running work is stopped and its tasks are blocked until it is reactivated or the tasks are reassigned."
              confirmLabel="Terminate"
              destructive
              onConfirm={() => setStatus.run("terminated")}
              trigger={(o) => (
                <Button size="sm" variant="outline" className="text-blocked" onClick={o}>
                  <Skull /> Terminate
                </Button>
              )}
            />
          )}
        </div>
      </div>
      {w && (
        <div className="grid grid-cols-4 gap-x-4 gap-y-2 border-t px-4 py-2.5 text-[12.5px] sm:grid-cols-8">
          {(
            [
              ["Queued", w.queued],
              ["Running", w.running],
              ["Waiting", w.waiting],
              ["Blocked", w.blocked],
              ["Completed", w.completed],
              ["Failed", w.failed],
              ["Success rate", w.success_rate === null ? "—" : pct(w.success_rate * 100)],
              ["Cost", usd(w.cost_usd)],
            ] as const
          ).map(([k, v]) => (
            <div key={k}>
              <div className="text-[11px] text-muted-foreground">{k}</div>
              <div className="font-semibold tabular">{v}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function AgentDetail() {
  const { id = "" } = useParams();
  const q = useAgent(id);
  if (q.isLoading) return <LoadingRows rows={8} />;
  if (!q.data) return <ErrorState error={q.error ?? "Agent not found"} onRetry={() => q.refetch()} />;
  const a = q.data;
  return (
    <>
      <Header a={a} />
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_420px]">
        <div className="flex min-w-0 flex-col gap-4">
          <Permissions a={a} />
          <Responsibilities a={a} />
          <Panel title="Recent tasks" count={a.tasks.length}>
            {a.tasks.length === 0 ? (
              <EmptyState title="No tasks assigned yet" />
            ) : (
              <div className="max-h-96 overflow-y-auto scrollbar-thin">
                <table className="w-full text-[12.5px]">
                  <thead className="sticky top-0 bg-card text-left text-[11px] text-muted-foreground">
                    <tr className="border-b">
                      <th className="px-3 py-1.5 font-medium">Task</th>
                      <th className="px-3 py-1.5 font-medium">Project</th>
                      <th className="px-3 py-1.5 font-medium">Status</th>
                      <th className="px-3 py-1.5 font-medium">Updated</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {a.tasks.map((t) => (
                      <tr key={t.id}>
                        <td className="px-3 py-1.5">
                          <div className="flex items-center gap-1.5">
                            <TaskLink id={t.id} projectId={t.project_id} />
                            <KindTag kind={t.kind} />
                            <span className="truncate">{t.title}</span>
                          </div>
                        </td>
                        <td className="px-3 py-1.5">
                          <ProjectLink id={t.project_id} />
                        </td>
                        <td className="px-3 py-1.5">
                          <StatusBadge status={t.status} />
                        </td>
                        <td className="px-3 py-1.5 whitespace-nowrap text-muted-foreground" title={dateTime(t.updated_at)}>
                          {ago(t.updated_at)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
          <Panel title="Recent runs" count={a.runs.length}>
            {a.runs.length === 0 ? (
              <EmptyState title="No runs yet" />
            ) : (
              <div className="max-h-96 overflow-y-auto scrollbar-thin">
                <table className="w-full text-[12.5px]">
                  <thead className="sticky top-0 bg-card text-left text-[11px] text-muted-foreground">
                    <tr className="border-b">
                      <th className="px-3 py-1.5 font-medium">Run</th>
                      <th className="px-3 py-1.5 font-medium">Task</th>
                      <th className="px-3 py-1.5 font-medium">Status</th>
                      <th className="px-3 py-1.5 text-right font-medium">Turns</th>
                      <th className="px-3 py-1.5 text-right font-medium">Cost</th>
                      <th className="px-3 py-1.5 font-medium">Last activity</th>
                      <th className="px-3 py-1.5 font-medium">Started</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {a.runs.map((r) => (
                      <tr key={r.id} className="align-top">
                        <td className="px-3 py-1.5">
                          <RunLink id={r.id} />
                        </td>
                        <td className="px-3 py-1.5">
                          <TaskLink id={r.task_id} projectId={r.project_id} />
                        </td>
                        <td className="px-3 py-1.5">
                          <StatusBadge status={r.status} />
                          {r.error && <div className="mt-0.5 text-[11px] text-blocked">{r.error}</div>}
                        </td>
                        <td className="px-3 py-1.5 text-right tabular">{r.turns}</td>
                        <td className="px-3 py-1.5 text-right tabular">{usd(r.cost_usd)}</td>
                        <td className="max-w-64 truncate px-3 py-1.5 font-mono text-[11.5px] text-muted-foreground" title={r.last_activity}>
                          {r.last_activity}
                        </td>
                        <td className="px-3 py-1.5 whitespace-nowrap text-muted-foreground" title={dateTime(r.started_at)}>
                          {ago(r.started_at)} · {duration(r.started_at, r.ended_at)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          <MessageAgent a={a} />
          <Panel title="Models used" count={a.models.length}>
            {a.models.length === 0 ? (
              <EmptyState title="No successful model calls yet" />
            ) : (
              <table className="w-full text-[12.5px]">
                <tbody className="divide-y">
                  {a.models.map((m) => (
                    <tr key={m.model_id}>
                      <td className="px-3 py-1.5 font-mono">{m.model_id}</td>
                      <td className="px-3 py-1.5 text-right tabular">{m.calls} calls</td>
                      <td className="px-3 py-1.5 text-right tabular">{usd(m.usd)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Panel>
          <Tools a={a} />
        </div>
      </div>
    </>
  );
}
