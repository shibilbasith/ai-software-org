import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { ClarificationForm } from "@/components/ClarificationForm";
import { EmptyState, IdText, PageHeader, Panel, QueryView } from "@/components/common";
import { SLOW, useOpenClarifications } from "@/hooks/queries";
import { api, type Clarification } from "@/lib/api";
import { ago } from "@/lib/format";

function Answered() {
  const q = useQuery({ queryKey: ["clarifications", "answered"], queryFn: () => api.clarifications("answered"), refetchInterval: SLOW });
  return (
    <Panel title="Answered" count={q.data?.length}>
      <QueryView q={q} empty={<EmptyState title="No answered questions yet" />}>
        {(rows) => (
          <ul className="divide-y">
            {[...rows].reverse().map((c) => (
              <li key={c.id} className="px-3 py-2 text-[13px]">
                <div className="flex items-center gap-2">
                  <span className="font-medium">{c.question}</span>
                  <span className="ml-auto flex shrink-0 items-center gap-2 text-[11.5px] text-muted-foreground">
                    <Link to={`/projects/${c.project_id}`} className="hover:underline">
                      {c.project_name}
                    </Link>
                    <IdText>{c.id}</IdText>
                    {ago(c.answered_at)}
                  </span>
                </div>
                <div className="mt-0.5 text-muted-foreground">{c.answer || <em>closed — proceed with assumptions</em>}</div>
              </li>
            ))}
          </ul>
        )}
      </QueryView>
    </Panel>
  );
}

export default function Clarifications() {
  const q = useOpenClarifications();
  const byProject = new Map<string, Clarification[]>();
  for (const c of q.data ?? []) byProject.set(c.project_id, [...(byProject.get(c.project_id) ?? []), c]);
  return (
    <>
      <PageHeader
        title="Client clarifications"
        description="Questions the Project Manager asked the client during intake. You answer as the client's representative; the project stays in “awaiting client” until you do."
      />
      <div className="flex flex-col gap-4">
        <QueryView
          q={q}
          empty={
            <Panel title="Open questions">
              <EmptyState title="No open questions" hint="When the PM needs information from the client, the questions appear here." />
            </Panel>
          }
        >
          {() => (
            <>
              {[...byProject.entries()].map(([pid, qs]) => (
                <Panel
                  key={pid}
                  title={
                    <span>
                      <Link to={`/projects/${pid}`} className="hover:underline">
                        {qs[0].project_name}
                      </Link>{" "}
                      <IdText>{pid}</IdText>
                    </span>
                  }
                  count={qs.length}
                  bodyClassName="p-3"
                >
                  <ClarificationForm projectId={pid} questions={qs} />
                </Panel>
              ))}
            </>
          )}
        </QueryView>
        <Answered />
      </div>
    </>
  );
}
