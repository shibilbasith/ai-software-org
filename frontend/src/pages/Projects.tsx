import { requestText } from "@/lib/format";
import { Plus } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { Bar, EmptyState, IdText, PageHeader, Panel, QueryView, SpendBar, Spinner } from "@/components/common";
import { FilterSelect } from "@/components/FilterSelect";
import { StatusBadge } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useProjects, useStatus } from "@/hooks/queries";
import { useAction } from "@/hooks/useAction";
import { api } from "@/lib/api";
import { ago, dateTime, humanize, pct, usd } from "@/lib/format";

function slug(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "project-name";
}

function NewProject({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const nav = useNavigate();
  const status = useStatus();
  const [f, setF] = useState({ name: "", client_name: "", client_contact: "", request: "", budget: "", directory: "" });
  const create = useAction(
    () =>
      api.createProject({
        name: f.name.trim(),
        client_name: f.client_name.trim(),
        client_contact: f.client_contact.trim(),
        request: f.request.trim(),
        budget_usd: f.budget ? Number(f.budget) : null,
        directory: f.directory.trim(),
      }),
    (p) => `Project ${p.id} created in ${p.workspace_dir} — the PM is starting intake`,
  );
  const valid = f.name.trim() && f.client_name.trim() && f.request.trim().length >= 10 && (!f.budget || Number(f.budget) > 0);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF((x) => ({ ...x, [k]: e.target.value }));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>New client project</DialogTitle>
          <DialogDescription>
            The request goes to the Project Manager for intake, then Finance estimates it and the CEO decides whether to take it on.
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-3"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!valid) return;
            try {
              const p = await create.run();
              onOpenChange(false);
              setF({ name: "", client_name: "", client_contact: "", request: "", budget: "", directory: "" });
              nav(`/projects/${p.id}`);
            } catch {
              /* toasted */
            }
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="np-name">Project name</Label>
              <Input id="np-name" value={f.name} onChange={set("name")} placeholder="ShopNow" autoFocus />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="np-client">Client</Label>
              <Input id="np-client" value={f.client_name} onChange={set("client_name")} placeholder="Acme Retail" />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="np-contact">Client contact (optional)</Label>
              <Input id="np-contact" value={f.client_contact} onChange={set("client_contact")} placeholder="name@client.com" />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="np-budget">AI budget, USD (optional)</Label>
              <Input id="np-budget" type="number" min="0" step="1" value={f.budget} onChange={set("budget")} placeholder="Default from config" />
            </div>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="np-dir">Code folder (optional)</Label>
            <Input
              id="np-dir"
              className="font-mono text-[12.5px]"
              value={f.directory}
              onChange={set("directory")}
              placeholder={`${status.data?.projects_dir ?? "~/AI-Projects"}/${slug(f.name)}`}
            />
            <span className="text-[11.5px] text-muted-foreground">
              Where the team writes the code on this machine. Leave empty for the folder shown; an existing folder is worked on in place.
            </span>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="np-request">Client request</Label>
            <Textarea
              id="np-request"
              rows={6}
              value={f.request}
              onChange={set("request")}
              placeholder="Describe what the client wants built: users, features, constraints…"
            />
            <span className="text-[11.5px] text-muted-foreground">
              At least 10 characters. In the scripted demo, include <code className="font-mono">[no-questions]</code> to skip the clarification step.
            </span>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!valid || create.pending}>
              {create.pending && <Spinner />} Create project
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default function Projects() {
  const q = useProjects();
  const [params] = useSearchParams();
  const [open, setOpen] = useState(params.get("new") === "1");
  const [status, setStatus] = useState("");
  const statuses = [...new Set((q.data ?? []).map((p) => p.status))];

  return (
    <>
      <PageHeader
        title="Projects"
        description="Every client engagement, from intake to delivery."
        actions={
          <Button size="sm" onClick={() => setOpen(true)}>
            <Plus /> New project
          </Button>
        }
      />
      <NewProject open={open} onOpenChange={setOpen} />
      <Panel
        title="All projects"
        count={q.data?.length}
        actions={<FilterSelect label="Status" value={status} onChange={setStatus} options={statuses.map((s) => ({ value: s, label: humanize(s) }))} />}
      >
        <QueryView
          q={q}
          empty={
            <EmptyState
              title="No projects yet"
              hint={
                <Button size="sm" className="mt-2" onClick={() => setOpen(true)}>
                  <Plus /> Create the first project
                </Button>
              }
            />
          }
        >
          {(ps) => {
            const rows = ps.filter((p) => !status || p.status === status);
            if (!rows.length) return <EmptyState title="No projects with this status" />;
            return (
              <div className="overflow-x-auto">
                <table className="w-full text-[13px]">
                  <thead className="text-left text-[11px] text-muted-foreground">
                    <tr className="border-b">
                      <th className="px-3 py-1.5 font-medium">Project</th>
                      <th className="px-3 py-1.5 font-medium">Client</th>
                      <th className="px-3 py-1.5 font-medium">Status</th>
                      <th className="w-44 px-3 py-1.5 font-medium">Completion</th>
                      <th className="w-52 px-3 py-1.5 font-medium">Spend / budget</th>
                      <th className="px-3 py-1.5 text-right font-medium">Tasks</th>
                      <th className="px-3 py-1.5 text-right font-medium">Running</th>
                      <th className="px-3 py-1.5 text-right font-medium">Blocked / failed</th>
                      <th className="px-3 py-1.5 font-medium">Updated</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {rows.map((p) => (
                      <tr key={p.id} className="hover:bg-muted/40">
                        <td className="px-3 py-2">
                          <Link to={`/projects/${p.id}`} className="font-medium hover:underline">
                            {p.name}
                          </Link>{" "}
                          <IdText>{p.id}</IdText>
                          <div className="max-w-sm truncate text-[12px] text-muted-foreground" title={p.request}>
                            {requestText(p.request)}
                          </div>
                        </td>
                        <td className="px-3 py-2">{p.client_name}</td>
                        <td className="px-3 py-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <StatusBadge status={p.status} />
                            {!!p.paused && <StatusBadge status="paused" />}
                          </div>
                        </td>
                        <td className="px-3 py-2">
                          <div className="flex items-center gap-2">
                            <Bar value={p.completion} tone={p.status === "delivered" ? "done" : "accent"} />
                            <span className="w-11 text-right text-[12px] tabular">{pct(p.completion)}</span>
                          </div>
                        </td>
                        <td className="px-3 py-2">
                          <div className="flex items-center gap-2">
                            <SpendBar spent={p.spent_usd} budget={p.budget_usd} />
                            <span className="text-[12px] whitespace-nowrap tabular">
                              {usd(p.spent_usd)} <span className="text-muted-foreground">/ {usd(p.budget_usd, 0)}</span>
                            </span>
                          </div>
                        </td>
                        <td className="px-3 py-2 text-right tabular">{p.tasks}</td>
                        <td className="px-3 py-2 text-right tabular">{p.running}</td>
                        <td className="px-3 py-2 text-right tabular">
                          {p.blocked ? <span className="font-medium text-blocked">{p.blocked}</span> : <span className="text-muted-foreground">0</span>}
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap text-muted-foreground" title={dateTime(p.updated_at)}>
                          {ago(p.updated_at)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          }}
        </QueryView>
      </Panel>
    </>
  );
}
