import { ArrowLeft, Ban, Download, Pause, Pencil, Play } from "lucide-react";
import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { Bar, ConfirmAction, ErrorState, IdText, KeyVal, LoadingRows, SpendBar, Spinner } from "@/components/common";
import { ProjectStepper, steps } from "@/components/ProjectSteps";
import { StatusBadge } from "@/components/status";
import { TaskDrawer } from "@/components/TaskDrawer";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useProject } from "@/hooks/queries";
import { useAction } from "@/hooks/useAction";
import { api, type ProjectDetail as PD } from "@/lib/api";
import { ago, dateTime, pct, usd } from "@/lib/format";
import { BoardTab } from "./BoardTab";
import { DecisionsTab } from "./DecisionsTab";
import { DependenciesTab } from "./DependenciesTab";
import { DeploymentsTab } from "./DeploymentsTab";
import { DocumentsTab } from "./DocumentsTab";
import { FilesTab } from "./FilesTab";
import { OverviewTab } from "./OverviewTab";
import { TimelineTab } from "./TimelineTab";

const FINISHED = ["delivered", "rejected", "failed", "cancelled"];

function BudgetDialog({ p }: { p: PD }) {
  const [open, setOpen] = useState(false);
  const [v, setV] = useState(String(p.budget_usd));
  const save = useAction(() => api.patchProject(p.id, Number(v)), "Budget updated");
  return (
    <>
      <Button
        size="icon-xs"
        variant="ghost"
        onClick={() => {
          setV(String(p.budget_usd));
          setOpen(true);
        }}
        title="Edit budget"
      >
        <Pencil />
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>AI budget for {p.name}</DialogTitle>
            <DialogDescription>Spent so far: {usd(p.spent_usd)}. Work pauses when spend reaches the budget.</DialogDescription>
          </DialogHeader>
          <Input type="number" min="0" step="1" value={v} onChange={(e) => setV(e.target.value)} autoFocus />
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={!(Number(v) > 0) || save.pending}
              onClick={async () => {
                try {
                  await save.run();
                  setOpen(false);
                } catch {
                  /* toasted */
                }
              }}
            >
              {save.pending && <Spinner />} Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function Header({ p }: { p: PD }) {
  const pause = useAction((reason: string) => api.pauseProject(p.id, reason), "Project paused — no new tasks will start");
  const resume = useAction(() => api.resumeProject(p.id), "Project resumed");
  const cancel = useAction(() => api.cancelProject(p.id), "Project cancelled");
  const finished = FINISHED.includes(p.status);
  const blocked = p.tasks.filter((t) => t.status === "blocked" || t.status === "failed").length;
  const running = p.tasks.filter((t) => t.status === "in_progress").length;

  return (
    <div className="soft-card mb-6">
      <div className="flex flex-wrap items-start justify-between gap-3 px-6 pt-5">
        <div className="min-w-0">
          <Link to="/projects" className="mb-1 inline-flex items-center gap-1 text-[12px] text-muted-foreground hover:text-foreground">
            <ArrowLeft className="size-3" /> Projects
          </Link>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-display text-[32px] leading-tight">{p.name}</h1>
            <IdText>{p.id}</IdText>
            <StatusBadge status={p.status} />
            {!!p.paused && <StatusBadge status="paused" label={`Paused${p.pause_reason ? `: ${p.pause_reason}` : ""}`} />}
          </div>
          <div className="mt-0.5 text-[12.5px] text-muted-foreground">
            {p.client_name}
            {p.client_contact && ` · ${p.client_contact}`} · created {ago(p.created_at)}
            {p.delivered_at && ` · delivered ${dateTime(p.delivered_at)}`}
          </div>
          {p.workspace_dir && (
            <div className="mt-0.5 font-mono text-[11.5px] text-muted-foreground" title="The project's code folder on this machine">
              {p.workspace_dir}
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {p.paused ? (
            <Button size="sm" variant="outline" disabled={resume.pending || finished} onClick={() => void resume.run().catch(() => {})}>
              {resume.pending ? <Spinner /> : <Play />} Resume
            </Button>
          ) : (
            <ConfirmAction
              title={`Pause ${p.name}?`}
              description="Running agent turns finish; no new tasks start until you resume."
              confirmLabel="Pause project"
              withNote
              notePlaceholder="Reason (shown on the project)"
              onConfirm={(r) => pause.run(r)}
              trigger={(o) => (
                <Button size="sm" variant="outline" onClick={o} disabled={finished}>
                  <Pause /> Pause
                </Button>
              )}
            />
          )}
          <ConfirmAction
            title={`Cancel ${p.name}?`}
            description="All open tasks that are not running are cancelled and the project is closed. This cannot be undone from the dashboard."
            confirmLabel="Cancel project"
            destructive
            onConfirm={() => cancel.run()}
            trigger={(o) => (
              <Button size="sm" variant="outline" className="text-blocked" onClick={o} disabled={finished}>
                <Ban /> Cancel
              </Button>
            )}
          />
          <Button size="sm" variant="outline" asChild>
            <a href={api.packageUrl(p.id)} download>
              <Download /> Deliverable (.zip)
            </a>
          </Button>
        </div>
      </div>
      <div className="px-6 pt-6 pb-5">
        <ProjectStepper steps={steps(p)} />
      </div>
      <dl className="mx-4 mb-4 grid grid-cols-2 gap-x-6 gap-y-3 rounded-2xl bg-muted/60 px-5 py-4 sm:grid-cols-5">
        <KeyVal k="Completion">
          <div className="flex items-center gap-2">
            <Bar value={p.completion} tone={p.status === "delivered" ? "done" : "accent"} className="max-w-40" />
            <span className="tabular">{pct(p.completion, 1)}</span>
          </div>
        </KeyVal>
        <KeyVal k="Spend / budget">
          <div className="flex items-center gap-2">
            <SpendBar spent={p.spent_usd} budget={p.budget_usd} />
            <span className="whitespace-nowrap tabular">
              {usd(p.spent_usd)} / {usd(p.budget_usd, 2)}
            </span>
            <BudgetDialog p={p} />
          </div>
        </KeyVal>
        <KeyVal k="Tasks">
          <span className="tabular">
            {p.tasks.filter((t) => t.status === "completed").length} done / {p.tasks.length}
          </span>
        </KeyVal>
        <KeyVal k="Running">
          <span className={running ? "text-running tabular" : "tabular"}>{running}</span>
        </KeyVal>
        <KeyVal k="Blocked / failed">
          <span className={blocked ? "font-medium text-blocked tabular" : "tabular"}>{blocked}</span>
        </KeyVal>
      </dl>
    </div>
  );
}

const TABS = [
  ["overview", "Overview"],
  ["board", "Task board"],
  ["deps", "Dependencies"],
  ["timeline", "Timeline"],
  ["documents", "Documents"],
  ["files", "Files"],
  ["decisions", "Decisions & approvals"],
  ["deployments", "Deployments"],
] as const;

export default function ProjectDetail() {
  const { id = "" } = useParams();
  const q = useProject(id);
  const [sp, setSp] = useSearchParams();
  const tab = sp.get("tab") ?? "overview";
  const taskId = sp.get("task");

  const setParam = (k: string, v: string | null) =>
    setSp(
      (prev) => {
        const n = new URLSearchParams(prev);
        if (v === null) n.delete(k);
        else n.set(k, v);
        return n;
      },
      { replace: k === "task" ? false : true },
    );
  const openTask = (t: string) => setParam("task", t);

  if (q.isLoading) return <LoadingRows rows={8} />;
  if (!q.data) return <ErrorState error={q.error ?? "Project not found"} onRetry={() => q.refetch()} />;
  const p = q.data;
  const openQs = p.clarifications.filter((c) => c.status === "open").length;
  const pendingApprovals = p.approvals.filter((a) => a.status === "pending").length;

  return (
    <>
      <Header p={p} />
      <Tabs value={tab} onValueChange={(v) => setParam("tab", v)}>
        <TabsList variant="line" className="mb-2 w-full justify-start overflow-x-auto border-b pb-1">
          {TABS.map(([k, label]) => (
            <TabsTrigger key={k} value={k} className="flex-none px-2.5 text-[13px]">
              {label}
              {k === "overview" && openQs > 0 && <span className="rounded bg-waiting px-1 text-[10.5px] font-semibold text-black/80">{openQs}</span>}
              {k === "decisions" && pendingApprovals > 0 && (
                <span className="rounded bg-waiting px-1 text-[10.5px] font-semibold text-black/80">{pendingApprovals}</span>
              )}
              {k === "board" && <span className="text-[11px] text-muted-foreground tabular">{p.tasks.length}</span>}
              {k === "documents" && <span className="text-[11px] text-muted-foreground tabular">{p.documents.length}</span>}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="overview">
          <OverviewTab p={p} onOpenTask={openTask} />
        </TabsContent>
        <TabsContent value="board">
          <BoardTab p={p} onOpenTask={openTask} />
        </TabsContent>
        <TabsContent value="deps">
          <DependenciesTab p={p} onOpenTask={openTask} />
        </TabsContent>
        <TabsContent value="timeline">
          <TimelineTab p={p} onOpenTask={openTask} />
        </TabsContent>
        <TabsContent value="documents">
          <DocumentsTab p={p} />
        </TabsContent>
        <TabsContent value="files">
          <FilesTab p={p} />
        </TabsContent>
        <TabsContent value="decisions">
          <DecisionsTab p={p} />
        </TabsContent>
        <TabsContent value="deployments">
          <DeploymentsTab p={p} />
        </TabsContent>
      </Tabs>
      <TaskDrawer taskId={taskId} onClose={() => setParam("task", null)} onOpen={openTask} />
    </>
  );
}
