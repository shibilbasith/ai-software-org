import { ArrowRight } from "lucide-react";
import { useState } from "react";
import { AgentName, Avatar, IdText, ProjectLink, TaskLink } from "@/components/common";
import { Markdown } from "@/components/Markdown";
import { Pill, type Tone } from "@/components/status";
import type { Message } from "@/lib/api";
import { ago, dateTime } from "@/lib/format";
import { cn } from "@/lib/utils";

const KIND_TONE: Record<string, Tone> = {
  escalation: "blocked",
  defect: "blocked",
  approval_request: "waiting",
  clarification: "waiting",
  request_info: "waiting",
  intervention: "accent",
  decision: "accent",
  review: "neutral",
  report: "done",
  notification: "idle",
  message: "neutral",
};

export function KindPill({ kind }: { kind: string }) {
  return <Pill tone={KIND_TONE[kind] ?? "neutral"}>{kind.replace(/_/g, " ")}</Pill>;
}

function MessageRow({ m, showProject }: { m: Message; showProject: boolean }) {
  const [open, setOpen] = useState(false);
  const long = m.body.length > 220 || m.body.includes("\n");
  const unreadForHuman = m.to_agent === "human" && !m.read;
  return (
    <li className={cn("flex gap-3 px-3 py-2.5", unreadForHuman && "bg-accent/40")}>
      <Avatar id={m.from_agent} className="mt-0.5" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px]">
          <AgentName id={m.from_agent} />
          <ArrowRight className="size-3 text-muted-foreground" />
          <AgentName id={m.to_agent} />
          <KindPill kind={m.kind} />
          {unreadForHuman && <span className="text-[11px] font-semibold text-primary">unread</span>}
          <span className="ml-auto flex items-center gap-2 text-[11.5px] text-muted-foreground">
            {showProject && m.project_id && <ProjectLink id={m.project_id} />}
            {m.task_id && <TaskLink id={m.task_id} projectId={m.project_id} />}
            <IdText>{m.id}</IdText>
            <span title={dateTime(m.ts)}>{ago(m.ts)}</span>
          </span>
        </div>
        <div className="mt-0.5 text-[13px] font-medium">{m.subject}</div>
        {m.body && (
          <div className="mt-0.5 text-[12.5px] text-foreground/80">
            {open || !long ? (
              <Markdown className="text-[12.5px]">{m.body}</Markdown>
            ) : (
              <p className="line-clamp-2 whitespace-pre-wrap">{m.body}</p>
            )}
            {long && (
              <button className="mt-0.5 text-[12px] text-primary hover:underline" onClick={() => setOpen((v) => !v)}>
                {open ? "Show less" : "Show full message"}
              </button>
            )}
          </div>
        )}
      </div>
    </li>
  );
}

export function MessageList({ messages, showProject = true }: { messages: Message[]; showProject?: boolean }) {
  return (
    <ul className="divide-y">
      {messages.map((m) => (
        <MessageRow key={m.id} m={m} showProject={showProject} />
      ))}
    </ul>
  );
}
