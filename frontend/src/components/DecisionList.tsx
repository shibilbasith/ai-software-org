import { AgentName, IdText, ProjectLink, TaskLink } from "@/components/common";
import { ModeBadge } from "@/components/status";
import type { Decision } from "@/lib/api";
import { ago, dateTime } from "@/lib/format";

export function DecisionList({ decisions, showProject = true }: { decisions: Decision[]; showProject?: boolean }) {
  return (
    <ul className="divide-y">
      {decisions.map((d) => (
        <li key={d.id} className="px-3 py-2.5">
          <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
            <span className="text-[13px] font-medium">{d.title}</span>
            <ModeBadge mode={d.mode} />
            <span className="ml-auto flex items-center gap-2 text-[11.5px] text-muted-foreground">
              <AgentName id={d.agent} />
              {showProject && <ProjectLink id={d.project_id} />}
              {d.task_id && <TaskLink id={d.task_id} projectId={d.project_id} />}
              <IdText>{d.id}</IdText>
              <span title={dateTime(d.ts)}>{ago(d.ts)}</span>
            </span>
          </div>
          <div className="mt-1 text-[13px]">{d.decision}</div>
          {d.rationale && <div className="mt-0.5 text-[12.5px] text-muted-foreground">Why: {d.rationale}</div>}
        </li>
      ))}
    </ul>
  );
}
