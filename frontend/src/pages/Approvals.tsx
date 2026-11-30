import { useState } from "react";
import { ApprovalCard } from "@/components/ApprovalCard";
import { AgentName, EmptyState, IdText, PageHeader, Panel, ProjectLink, QueryView } from "@/components/common";
import { FilterSelect } from "@/components/FilterSelect";
import { ModeBadge, StatusBadge } from "@/components/status";
import { useApprovals, usePendingApprovals } from "@/hooks/queries";
import { ago, dateTime } from "@/lib/format";

export function PendingApprovals() {
  const q = usePendingApprovals();
  return (
    <QueryView
      q={q}
      empty={<EmptyState title="No pending approvals" hint="Actions that need your sign-off (such as production deploys) appear here." />}
    >
      {(list) => (
        <div className="flex flex-col gap-3 p-3">
          {[...list]
            .sort((a, b) => Number(b.approver === "human") - Number(a.approver === "human"))
            .map((a) => (
              <ApprovalCard key={a.id} a={a} />
            ))}
        </div>
      )}
    </QueryView>
  );
}

function History() {
  const q = useApprovals();
  const [status, setStatus] = useState("");
  return (
    <Panel
      title="Decision history"
      actions={
        <FilterSelect
          label="Status"
          value={status}
          onChange={setStatus}
          options={["approved", "rejected", "pending"].map((s) => ({ value: s, label: s }))}
        />
      }
    >
      <QueryView q={q} empty={<EmptyState title="No approval requests yet" />}>
        {(all) => {
          const rows = all.filter((a) => !status || a.status === status);
          if (!rows.length) return <EmptyState title="No approvals match" />;
          return (
            <div className="overflow-x-auto">
              <table className="w-full text-[12.5px]">
                <thead className="text-left text-[11px] text-muted-foreground">
                  <tr className="border-b">
                    <th className="px-3 py-1.5 font-medium">ID</th>
                    <th className="px-3 py-1.5 font-medium">Action</th>
                    <th className="px-3 py-1.5 font-medium">Requested by</th>
                    <th className="px-3 py-1.5 font-medium">Approver</th>
                    <th className="px-3 py-1.5 font-medium">Project</th>
                    <th className="px-3 py-1.5 font-medium">Status</th>
                    <th className="px-3 py-1.5 font-medium">Decided by / note</th>
                    <th className="px-3 py-1.5 font-medium">Requested</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {rows.map((a) => (
                    <tr key={a.id} className="align-top">
                      <td className="px-3 py-1.5">
                        <IdText>{a.id}</IdText>
                      </td>
                      <td className="px-3 py-1.5">
                        <div className="font-mono">{a.action}</div>
                        <div className="max-w-md truncate text-[11.5px] text-muted-foreground" title={a.details}>
                          {a.details}
                        </div>
                      </td>
                      <td className="px-3 py-1.5">
                        <AgentName id={a.requested_by} />
                      </td>
                      <td className="px-3 py-1.5">
                        <ModeBadge mode={`approval:${a.approver}`} />
                      </td>
                      <td className="px-3 py-1.5">
                        <ProjectLink id={a.project_id} />
                      </td>
                      <td className="px-3 py-1.5">
                        <StatusBadge status={a.status} />
                      </td>
                      <td className="px-3 py-1.5">
                        {a.decided_by ? <AgentName id={a.decided_by} /> : "—"}
                        {a.decision_note && <div className="text-[11.5px] text-muted-foreground">“{a.decision_note}”</div>}
                      </td>
                      <td className="px-3 py-1.5 whitespace-nowrap text-muted-foreground" title={dateTime(a.ts)}>
                        {ago(a.ts)}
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
  );
}

export default function Approvals() {
  const q = usePendingApprovals();
  return (
    <>
      <PageHeader
        title="Approvals"
        description="Actions whose permission mode is approval:human wait here. Approving executes the exact recorded tool call; rejecting returns your note to the agent."
      />
      <div className="flex flex-col gap-4">
        <Panel title="Pending" count={q.data?.length}>
          <PendingApprovals />
        </Panel>
        <History />
      </div>
    </>
  );
}
