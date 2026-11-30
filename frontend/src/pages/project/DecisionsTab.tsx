import { ApprovalCard } from "@/components/ApprovalCard";
import { EmptyState, Panel } from "@/components/common";
import { DecisionList } from "@/components/DecisionList";
import type { ProjectDetail } from "@/lib/api";

export function DecisionsTab({ p }: { p: ProjectDetail }) {
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Panel title="Decisions" count={p.decisions.length} description="Recorded by agents (autonomous) or as a result of approvals and your actions.">
        {p.decisions.length ? <DecisionList decisions={p.decisions} showProject={false} /> : <EmptyState title="No decisions recorded yet" />}
      </Panel>
      <Panel title="Approval requests" count={p.approvals.length}>
        {p.approvals.length ? (
          <div className="flex flex-col gap-3 p-3">
            {p.approvals.map((a) => (
              <ApprovalCard key={a.id} a={a} />
            ))}
          </div>
        ) : (
          <EmptyState title="No approval requests for this project" />
        )}
      </Panel>
    </div>
  );
}
