import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, FileCode2, FolderOpen, RotateCw, Send, Square, Trash2, Zap } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { EmptyState, IdText, PageHeader, Panel, Pre, QueryView, Spinner } from "@/components/common";
import { Pill, StatusBadge } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useStatus } from "@/hooks/queries";
import { useAction } from "@/hooks/useAction";
import { api, type BuildDetail, type BuildEvent, type BuildSummary } from "@/lib/api";
import { ago, bytes, duration, time, usd } from "@/lib/format";
import { cn } from "@/lib/utils";

const ACTIVE = new Set(["queued", "planning", "building", "integrating"]);
const MODES = [
  { value: "auto", label: "Auto", hint: "A planner decides: one builder for tiny requests, parallel builders otherwise." },
  { value: "parallel", label: "Parallel builders", hint: "Always split into 2–4 builders working at the same time, then one integration check." },
  { value: "single", label: "Single builder", hint: "One builder, no planning step. Simplest and often fastest for small things." },
];
const EXAMPLES = [
  "A landing page for a specialty coffee roastery: hero, origins, subscription plans, testimonials, newsletter signup",
  "A todo app with projects, due dates, filters and dark mode, saved in localStorage",
  "A personal finance tracker: add income/expenses with categories, monthly chart, CSV export",
];

function slug(name: string) {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "project"
  );
}

function NewBuild() {
  const nav = useNavigate();
  const qc = useQueryClient();
  const status = useStatus();
  const [prompt, setPrompt] = useState("");
  const [name, setName] = useState("");
  const [directory, setDirectory] = useState("");
  const [mode, setMode] = useState("auto");
  const start = useAction(
    () => api.startBuild({ prompt: prompt.trim(), name: name.trim(), directory: directory.trim(), mode }),
    (b) => `Building in ${b.folder}`,
  );
  const defaultName = name.trim() || prompt.trim().split(/\s+/).slice(0, 5).join(" ");
  const valid = prompt.trim().length >= 5;

  return (
    <Panel title="New build" description="Describe it; it is written straight into a folder on this machine." bodyClassName="px-5 pb-5">
      <form
        className="flex flex-col gap-3"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!valid) return;
          try {
            const b = await start.run();
            setPrompt("");
            setName("");
            setDirectory("");
            void qc.invalidateQueries({ queryKey: ["builds"] });
            nav(`/quick/${b.id}`);
          } catch {
            /* toasted */
          }
        }}
      >
        <Textarea
          rows={6}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="What should be built? Pages, features, style, who it is for…"
          autoFocus
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) e.currentTarget.form?.requestSubmit();
          }}
        />
        {!prompt && (
          <div className="flex flex-col gap-1">
            {EXAMPLES.map((x) => (
              <button
                key={x}
                type="button"
                onClick={() => setPrompt(x)}
                className="truncate rounded-md px-2 py-1 text-left text-[12px] text-muted-foreground hover:bg-muted hover:text-foreground"
                title={x}
              >
                {x}
              </button>
            ))}
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="qb-name">Name (optional)</Label>
            <Input id="qb-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Coffee site" />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label>Builders</Label>
            <Select value={mode} onValueChange={setMode}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                {MODES.map((m) => (
                  <SelectItem key={m.value} value={m.value}>
                    {m.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <span className="-mt-1.5 text-[11.5px] text-muted-foreground">{MODES.find((m) => m.value === mode)?.hint}</span>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="qb-dir">Folder (optional)</Label>
          <Input
            id="qb-dir"
            className="font-mono text-[12.5px]"
            value={directory}
            onChange={(e) => setDirectory(e.target.value)}
            placeholder={`${status.data?.projects_dir ?? "~/AI-Projects"}/${slug(defaultName)}`}
          />
        </div>
        <Button type="submit" disabled={!valid || start.pending}>
          {start.pending ? <Spinner /> : <Zap />} Build it
        </Button>
        <span className="text-center text-[11px] text-muted-foreground">Ctrl/⌘ + Enter to start · free models are used first</span>
      </form>
    </Panel>
  );
}

function BuildList({ selected }: { selected?: string }) {
  const q = useQuery({ queryKey: ["builds"], queryFn: api.builds, refetchInterval: 3000 });
  return (
    <Panel title="Builds" count={q.data?.length}>
      <QueryView q={q} empty={<EmptyState title="Nothing built yet" hint="Describe an app above to start." />}>
        {(bs: BuildSummary[]) => (
          <ul className="flex flex-col pb-2">
            {bs.map((b) => (
              <li key={b.id}>
                <Link
                  to={`/quick/${b.id}`}
                  className={cn("flex flex-col gap-0.5 px-5 py-2.5 hover:bg-muted/60", selected === b.id && "bg-muted")}
                >
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{b.name === "untitled" ? b.prompt : b.name}</span>
                    <StatusBadge status={b.status} />
                  </div>
                  <div className="truncate font-mono text-[11px] text-muted-foreground">{b.folder}</div>
                  <div className="text-[11px] text-muted-foreground">
                    {ago(b.created_at)}
                    {b.rounds > 1 && ` · ${b.rounds} requests`}
                    {b.cost_usd > 0 && ` · ${usd(b.cost_usd, 4)}`}
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </QueryView>
    </Panel>
  );
}

const KIND_STYLE: Record<BuildEvent["kind"], string> = {
  request: "text-foreground font-medium",
  plan: "text-foreground",
  model: "text-muted-foreground",
  file: "text-foreground/85",
  command: "font-mono text-[11.5px] text-muted-foreground",
  note: "text-muted-foreground italic",
  done: "text-done",
  error: "text-blocked",
};

function Log({ events, active }: { events: BuildEvent[]; active: boolean }) {
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (active) end.current?.scrollIntoView({ block: "nearest" });
  }, [events.length, active]);
  return (
    <div className="max-h-[560px] overflow-y-auto scrollbar-thin px-5 py-2">
      <ol className="flex flex-col gap-1">
        {events.map((e) => (
          <li key={e.id} className={cn("flex gap-3 text-[12.5px] leading-snug", e.kind === "request" && "mt-3 first:mt-0")}>
            <span className="w-16 shrink-0 text-[11px] text-muted-foreground tabular">{time(e.ts)}</span>
            <span className="w-24 shrink-0 truncate text-[11.5px] text-muted-foreground" title={e.worker}>
              {e.worker === "you" ? "You" : e.worker}
            </span>
            <span className={cn("min-w-0 flex-1 whitespace-pre-wrap break-words", KIND_STYLE[e.kind])}>{e.text}</span>
          </li>
        ))}
      </ol>
      {active && (
        <div className="mt-2 flex items-center gap-2 text-[12px] text-muted-foreground">
          <Spinner /> working…
        </div>
      )}
      <div ref={end} />
    </div>
  );
}

function Files({ b }: { b: BuildDetail }) {
  const [path, setPath] = useState<string | null>(null);
  const shown = path ?? b.files[0]?.path ?? null;
  const f = useQuery({
    queryKey: ["build-file", b.id, shown, b.updated_at],
    queryFn: () => api.buildFile(b.id, shown!),
    enabled: !!shown,
  });
  if (!b.files.length) return <EmptyState title="No files yet" className="py-10" />;
  return (
    <div className="grid min-h-[420px] gap-0 md:grid-cols-[220px_1fr]">
      <ul className="max-h-[560px] overflow-y-auto scrollbar-thin border-r py-2">
        {b.files.map((x) => (
          <li key={x.path}>
            <button
              type="button"
              onClick={() => setPath(x.path)}
              className={cn(
                "flex w-full items-center gap-2 px-4 py-1 text-left text-[12px] hover:bg-muted/60",
                shown === x.path && "bg-muted font-medium",
              )}
            >
              <FileCode2 className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate font-mono">{x.path}</span>
              <span className="text-[10.5px] text-muted-foreground tabular">{bytes(x.bytes)}</span>
            </button>
          </li>
        ))}
      </ul>
      <div className="min-w-0 p-3">
        {f.isLoading ? <Spinner /> : f.data ? <Pre className="max-h-[540px] overflow-auto text-[11.5px]">{f.data.content}</Pre> : null}
      </div>
    </div>
  );
}

function Preview({ b }: { b: BuildDetail }) {
  const [nonce, setNonce] = useState(0);
  if (!b.preview_entry)
    return <EmptyState title="Nothing to preview yet" hint="The preview shows the first HTML page once a builder writes it." className="py-10" />;
  // Reload when files change (count or timestamps) so the frame follows the build.
  const version = `${b.files.length}-${b.files.reduce((n, f) => n + f.bytes, 0)}-${nonce}`;
  const src = `/api/builds/${encodeURIComponent(b.id)}/preview/${b.preview_entry}?v=${version}`;
  return (
    <div className="flex flex-col gap-2 p-3">
      <div className="flex items-center gap-2 text-[12px] text-muted-foreground">
        <span className="font-mono">{b.preview_entry}</span>
        <span className="flex-1" />
        <Button size="sm" variant="ghost" onClick={() => setNonce((n) => n + 1)}>
          <RotateCw /> Reload
        </Button>
        <Button size="sm" variant="ghost" asChild>
          <a href={src} target="_blank" rel="noreferrer">
            <ExternalLink /> Open in a new tab
          </a>
        </Button>
      </div>
      <iframe
        key={version}
        title="Preview"
        src={src}
        sandbox="allow-scripts allow-forms allow-modals allow-popups allow-same-origin"
        className="h-[620px] w-full rounded-lg border bg-white"
      />
      <span className="text-[11px] text-muted-foreground">
        Static preview of the folder. Apps with their own server: run it as the README says, then open it at its own address.
      </span>
    </div>
  );
}

function FollowUp({ b }: { b: BuildDetail }) {
  const qc = useQueryClient();
  const [text, setText] = useState("");
  const send = useAction(() => api.buildMessage(b.id, text.trim()), "Change requested");
  const busy = ACTIVE.has(b.status);
  return (
    <form
      className="flex items-end gap-2 border-t px-5 py-3"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!text.trim() || busy) return;
        try {
          await send.run();
          setText("");
          void qc.invalidateQueries({ queryKey: ["build", b.id] });
        } catch {
          /* toasted */
        }
      }}
    >
      <Textarea
        rows={2}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={busy ? "Wait for this round to finish, then ask for changes…" : "Ask for a change: \"make the header sticky\", \"add a pricing page\"…"}
        disabled={busy}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) e.currentTarget.form?.requestSubmit();
        }}
        className="min-h-0 flex-1 resize-none"
      />
      <Button type="submit" disabled={busy || !text.trim() || send.pending}>
        {send.pending ? <Spinner /> : <Send />} Send
      </Button>
    </form>
  );
}

function BuildView({ id }: { id: string }) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["build", id],
    queryFn: () => api.build(id),
    refetchInterval: (query) => (query.state.data && ACTIVE.has(query.state.data.status) ? 1200 : 6000),
  });
  const [tab, setTab] = useState("preview");
  const cancel = useAction(() => api.cancelBuild(id), "Cancelling");
  const remove = useAction(() => api.deleteBuild(id), "Removed from the list (files kept)");
  const b = q.data;
  const active = !!b && ACTIVE.has(b.status);
  const workers = useMemo(() => {
    if (!b) return [];
    const last = new Map<string, BuildEvent>();
    for (const e of b.events) if (!["you", "system"].includes(e.worker)) last.set(e.worker, e);
    return [...last.entries()];
  }, [b]);

  if (!b) return <QueryView q={q}>{() => null}</QueryView>;
  return (
    <Panel
      title={
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate">{b.name === "untitled" ? "Untitled build" : b.name}</span>
          <IdText>{b.id}</IdText>
          <StatusBadge status={b.status} />
        </span>
      }
      description={
        <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
          <span className="inline-flex items-center gap-1 font-mono text-[11.5px]">
            <FolderOpen className="size-3" />
            {b.folder}
          </span>
          <span>{MODES.find((m) => m.value === b.mode)?.label}</span>
          <span>{b.cost_usd > 0 ? usd(b.cost_usd, 4) : "$0 (free models)"}</span>
          <span>{duration(b.created_at, b.finished_at ?? undefined)}</span>
        </span>
      }
      actions={
        active ? (
          <Button size="sm" variant="outline" disabled={cancel.pending} onClick={() => void cancel.run().catch(() => {})}>
            <Square /> Stop
          </Button>
        ) : (
          <Button
            size="sm"
            variant="ghost"
            disabled={remove.pending}
            title="Remove from this list. The folder and its files stay on disk."
            onClick={async () => {
              try {
                await remove.run();
                void qc.invalidateQueries({ queryKey: ["builds"] });
                nav("/quick");
              } catch {
                /* toasted */
              }
            }}
          >
            <Trash2 /> Remove
          </Button>
        )
      }
    >
      {(active || workers.length > 0) && (
        <div className="flex flex-wrap gap-1.5 px-5 pb-2">
          {b.build_plan && <Pill tone="neutral">{b.build_plan.stack}</Pill>}
          {workers.map(([w, e]) => (
            <Pill key={w} tone={e.kind === "error" ? "blocked" : active ? "running" : "idle"} title={e.text} className="max-w-72">
              <span className="font-medium">{w}</span> <span className="truncate opacity-80">· {e.text}</span>
            </Pill>
          ))}
          {b.models.map((m) => (
            <Pill key={m.model_id} tone="idle">
              {m.model_id} ×{m.calls}
            </Pill>
          ))}
        </div>
      )}
      {b.status === "done" && b.summary && <div className="mx-5 mb-2 rounded-lg bg-done/10 px-3 py-2 text-[12.5px]">{b.summary}</div>}
      {b.error && <div className="mx-5 mb-2 rounded-lg bg-blocked/10 px-3 py-2 text-[12.5px] text-blocked">{b.error}</div>}
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList variant="line" className="mx-5 w-[calc(100%-2.5rem)] justify-start border-b pb-1">
          <TabsTrigger value="preview" className="flex-none px-2.5 text-[13px]">
            Preview
          </TabsTrigger>
          <TabsTrigger value="log" className="flex-none px-2.5 text-[13px]">
            Progress
          </TabsTrigger>
          <TabsTrigger value="files" className="flex-none px-2.5 text-[13px]">
            Files ({b.files.length})
          </TabsTrigger>
          {b.build_plan && (
            <TabsTrigger value="plan" className="flex-none px-2.5 text-[13px]">
              Plan
            </TabsTrigger>
          )}
        </TabsList>
        <TabsContent value="preview">
          <Preview b={b} />
        </TabsContent>
        <TabsContent value="log">
          <Log events={b.events} active={active} />
        </TabsContent>
        <TabsContent value="files">
          <Files b={b} />
        </TabsContent>
        {b.build_plan && (
          <TabsContent value="plan" className="px-5 py-3">
            <div className="mb-2 flex flex-wrap gap-1.5">
              {b.build_plan.parts.map((p) => (
                <Pill key={p.title} tone="neutral" title={p.instructions}>
                  {p.title}: {p.files.join(", ")}
                </Pill>
              ))}
            </div>
            <Pre className="max-h-[480px] overflow-auto text-[11.5px] whitespace-pre-wrap">{b.build_plan.shared_spec}</Pre>
          </TabsContent>
        )}
      </Tabs>
      <FollowUp b={b} />
    </Panel>
  );
}

export default function QuickBuild() {
  const { id } = useParams();
  return (
    <>
      <PageHeader
        title="Quick build"
        description="Landing pages, todo apps and other small-to-mid web apps, built straight into a folder. No planning meetings or review stages: parallel builders, automatic model fallbacks, live preview."
      />
      <div className="grid items-start gap-4 xl:grid-cols-[380px_1fr]">
        <div className="flex flex-col gap-4">
          <NewBuild />
          <BuildList selected={id} />
        </div>
        {id ? (
          <BuildView key={id} id={id} />
        ) : (
          <Panel>
            <EmptyState
              icon={<Zap className="size-5" />}
              title="Describe an app to build"
              hint="Pick a build on the left to see its live preview, progress and files, and to ask for changes."
              className="py-24"
            />
          </Panel>
        )}
      </div>
    </>
  );
}
