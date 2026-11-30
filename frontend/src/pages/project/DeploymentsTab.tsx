import { Rocket } from "lucide-react";
import { AgentName, EmptyState, IdText, Panel } from "@/components/common";
import { StatusBadge } from "@/components/status";
import type { ProjectDetail } from "@/lib/api";
import { ago, dateTime } from "@/lib/format";

export function DeploymentsTab({ p }: { p: ProjectDetail }) {
  const envs = ["staging", "production"].map((env) => ({ env, d: p.deployments.find((x) => x.environment === env) }));
  const pendingProd = p.approvals.find((a) => a.status === "pending" && a.action === "deploy.production");
  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-3 sm:grid-cols-2">
        {envs.map(({ env, d }) => (
          <div key={env} className="rounded-lg border bg-card px-4 py-3">
            <div className="flex items-center gap-2">
              <Rocket className="size-4 text-muted-foreground" />
              <span className="text-[13px] font-semibold capitalize">{env}</span>
              {d ? <StatusBadge status={d.status} /> : env === "production" && pendingProd ? <StatusBadge status="pending" label="Awaiting approval" /> : null}
            </div>
            {d ? (
              <div className="mt-1.5 text-[12.5px] text-muted-foreground">
                v{d.version} · {d.health || "no health data"} · <AgentName id={d.deployed_by} /> · {ago(d.ts)}
              </div>
            ) : (
              <div className="mt-1.5 text-[12.5px] text-muted-foreground">
                {env === "production" && pendingProd ? `Approval ${pendingProd.id} is waiting for you.` : "Not deployed yet."}
              </div>
            )}
          </div>
        ))}
      </div>
      <Panel title="Deployment history" count={p.deployments.length}>
        {p.deployments.length === 0 ? (
          <EmptyState icon={<Rocket className="size-5" />} title="No deployments yet" hint="DevOps deploys to staging after QA; production needs your approval." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-[12.5px]">
              <thead className="text-left text-[11px] text-muted-foreground">
                <tr className="border-b">
                  <th className="px-3 py-1.5 font-medium">ID</th>
                  <th className="px-3 py-1.5 font-medium">Environment</th>
                  <th className="px-3 py-1.5 font-medium">Version</th>
                  <th className="px-3 py-1.5 font-medium">Status</th>
                  <th className="px-3 py-1.5 font-medium">Health</th>
                  <th className="px-3 py-1.5 font-medium">By</th>
                  <th className="px-3 py-1.5 font-medium">When</th>
                  <th className="px-3 py-1.5 font-medium">Path</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {p.deployments.map((d) => (
                  <tr key={d.id}>
                    <td className="px-3 py-1.5">
                      <IdText>{d.id}</IdText>
                    </td>
                    <td className="px-3 py-1.5 capitalize">{d.environment}</td>
                    <td className="px-3 py-1.5 font-mono">{d.version}</td>
                    <td className="px-3 py-1.5">
                      <StatusBadge status={d.status} />
                    </td>
                    <td className="px-3 py-1.5 font-mono text-[11.5px]">{d.health}</td>
                    <td className="px-3 py-1.5">
                      <AgentName id={d.deployed_by} />
                    </td>
                    <td className="px-3 py-1.5 whitespace-nowrap text-muted-foreground" title={dateTime(d.ts)}>
                      {ago(d.ts)}
                    </td>
                    <td className="max-w-xs truncate px-3 py-1.5 font-mono text-[11px] text-muted-foreground" title={d.path}>
                      {d.path}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}
