import { useQuery } from "@tanstack/react-query";
import { CheckCheck } from "lucide-react";
import { useSearchParams } from "react-router";
import { EmptyState, PageHeader, Panel, QueryView, Spinner } from "@/components/common";
import { DecisionList } from "@/components/DecisionList";
import { FilterSelect } from "@/components/FilterSelect";
import { MessageList } from "@/components/MessageList";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { LIVE, SLOW, useAgents, useEscalations, useProjects } from "@/hooks/queries";
import { useAction } from "@/hooks/useAction";
import { api, MESSAGE_KINDS } from "@/lib/api";
import { humanize } from "@/lib/format";

function useFilters() {
  const [sp, setSp] = useSearchParams();
  const get = (k: string) => sp.get(k) ?? "";
  const set = (k: string) => (v: string) =>
    setSp(
      (p) => {
        const n = new URLSearchParams(p);
        if (v) n.set(k, v);
        else n.delete(k);
        return n;
      },
      { replace: true },
    );
  return { get, set };
}

function Messages() {
  const f = useFilters();
  const project_id = f.get("project");
  const agent = f.get("agent");
  const kind = f.get("kind");
  const toHuman = f.get("to") === "human";
  const q = useQuery({
    queryKey: ["messages", { project_id, agent, kind, toHuman }],
    queryFn: () => api.messages({ project_id, agent, kind, to: toHuman ? "human" : undefined, limit: 500 }),
    refetchInterval: LIVE,
  });
  const projects = useProjects();
  const agents = useAgents();

  return (
    <Panel
      title="Messages"
      count={q.data?.length}
      actions={
        <div className="flex flex-wrap items-center gap-3">
          <FilterSelect
            label="Project"
            value={project_id}
            onChange={f.set("project")}
            options={(projects.data ?? []).map((p) => ({ value: p.id, label: `${p.name} (${p.id})` }))}
          />
          <FilterSelect
            label="Agent"
            value={agent}
            onChange={f.set("agent")}
            options={[{ value: "human", label: "You (administrator)" }, ...(agents.data ?? []).map((a) => ({ value: a.id, label: `${a.name} · ${a.role.replace(/^AI /, "")}` }))]}
          />
          <FilterSelect label="Kind" value={kind} onChange={f.set("kind")} options={MESSAGE_KINDS.map((k) => ({ value: k, label: humanize(k) }))} />
          <label className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
            <Switch size="sm" checked={toHuman} onCheckedChange={(v) => f.set("to")(v ? "human" : "")} /> Only to me
          </label>
        </div>
      }
    >
      <QueryView q={q} empty={<EmptyState title="No messages match" hint="Agents message each other as they hand work over; your interventions appear here too." />}>
        {(ms) => <MessageList messages={ms} />}
      </QueryView>
    </Panel>
  );
}

function Escalations() {
  const q = useEscalations();
  return (
    <Panel title="Escalations to you" count={q.data?.length} description="Raised when agents cannot resolve something themselves: budget reached, conflicts the CEO escalated, repeated failures.">
      <QueryView q={q} empty={<EmptyState title="No escalations" hint="Nothing has been escalated to the administrator." />}>
        {(ms) => <MessageList messages={ms} />}
      </QueryView>
    </Panel>
  );
}

function Decisions() {
  const q = useQuery({ queryKey: ["decisions"], queryFn: () => api.decisions(), refetchInterval: SLOW });
  return (
    <Panel title="Decision history" count={q.data?.length}>
      <QueryView q={q} empty={<EmptyState title="No decisions recorded yet" />}>
        {(ds) => <DecisionList decisions={ds} />}
      </QueryView>
    </Panel>
  );
}

export default function Communication() {
  const [sp, setSp] = useSearchParams();
  const tab = sp.get("tab") ?? "messages";
  const esc = useEscalations();
  const unread = (esc.data ?? []).filter((m) => !m.read).length;
  const readAll = useAction(() => api.readAll(), "Marked all messages to you as read");

  return (
    <>
      <PageHeader
        title="Communication centre"
        description="Every message between agents and to you, the decision log and escalations."
        actions={
          <Button size="sm" variant="outline" disabled={readAll.pending} onClick={() => void readAll.run().catch(() => {})}>
            {readAll.pending ? <Spinner /> : <CheckCheck />} Mark all read
          </Button>
        }
      />
      <Tabs
        value={tab}
        onValueChange={(v) =>
          setSp(
            (p) => {
              const n = new URLSearchParams(p);
              n.set("tab", v);
              return n;
            },
            { replace: true },
          )
        }
      >
        <TabsList variant="line" className="mb-2 border-b pb-1">
          <TabsTrigger value="messages" className="flex-none px-2.5">
            Messages
          </TabsTrigger>
          <TabsTrigger value="escalations" className="flex-none px-2.5">
            Escalations
            {unread > 0 && <span className="rounded bg-blocked px-1 text-[10.5px] font-semibold text-white">{unread}</span>}
          </TabsTrigger>
          <TabsTrigger value="decisions" className="flex-none px-2.5">
            Decisions
          </TabsTrigger>
        </TabsList>
        <TabsContent value="messages">
          <Messages />
        </TabsContent>
        <TabsContent value="escalations">
          <Escalations />
        </TabsContent>
        <TabsContent value="decisions">
          <Decisions />
        </TabsContent>
      </Tabs>
    </>
  );
}
