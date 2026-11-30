import { useQuery } from "@tanstack/react-query";
import { FileText } from "lucide-react";
import { useState } from "react";
import { AgentName, EmptyState, ErrorState, IdText, LoadingRows, Panel, TaskLink } from "@/components/common";
import { Markdown } from "@/components/Markdown";
import { StatusBadge } from "@/components/status";
import { api, type DocumentMeta, type ProjectDetail } from "@/lib/api";
import { ago, dateTime, humanize } from "@/lib/format";
import { cn } from "@/lib/utils";

export function DocViewer({ docId, onSelect }: { docId: string; onSelect: (id: string) => void }) {
  const q = useQuery({ queryKey: ["document", docId], queryFn: () => api.document(docId) });
  const [raw, setRaw] = useState(false);
  if (q.isLoading) return <LoadingRows rows={8} />;
  if (!q.data) return <ErrorState error={q.error ?? "Not found"} onRetry={() => q.refetch()} />;
  const d = q.data;
  return (
    <div className="flex min-w-0 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2.5">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3 className="truncate text-[14px] font-semibold">{d.title}</h3>
            <IdText>{d.id}</IdText>
            <StatusBadge status={d.status === "current" ? "completed" : d.status} label={d.status} />
          </div>
          <div className="text-[12px] text-muted-foreground">
            {humanize(d.kind)} · v{d.version} by <AgentName id={d.author} /> · <span title={dateTime(d.ts)}>{ago(d.ts)}</span>
            {d.task_id && (
              <>
                {" "}
                · from <TaskLink id={d.task_id} projectId={d.project_id} />
              </>
            )}
          </div>
        </div>
        {d.versions.length > 1 && (
          <div className="flex items-center gap-1 rounded-md border p-0.5">
            {d.versions.map((v) => (
              <button
                key={v.id}
                onClick={() => onSelect(v.id)}
                title={`${v.status} · ${v.author} · ${dateTime(v.ts)}`}
                className={cn(
                  "rounded px-1.5 py-0.5 text-[11.5px] font-medium tabular",
                  v.id === d.id ? "bg-secondary text-foreground" : "text-muted-foreground hover:text-foreground",
                )}
              >
                v{v.version}
              </button>
            ))}
          </div>
        )}
        <button className="text-[12px] text-muted-foreground hover:text-foreground" onClick={() => setRaw((v) => !v)}>
          {raw ? "Rendered" : "Source"}
        </button>
      </div>
      <div className="max-h-[70vh] overflow-y-auto px-5 py-4 scrollbar-thin">
        {raw ? (
          <pre className="font-mono text-[12px] whitespace-pre-wrap">{d.content}</pre>
        ) : (
          <Markdown>{d.content || "_Empty document_"}</Markdown>
        )}
      </div>
    </div>
  );
}

export function DocumentsTab({ p }: { p: ProjectDetail }) {
  const [sel, setSel] = useState<string | null>(p.documents[0]?.id ?? null);
  if (!p.documents.length)
    return <EmptyState icon={<FileText className="size-5" />} title="No documents yet" hint="Requirements, architecture, plans and reports appear here as agents write them." />;

  const groups = new Map<string, DocumentMeta[]>();
  for (const d of p.documents) groups.set(d.kind, [...(groups.get(d.kind) ?? []), d]);

  return (
    <div className="grid gap-3 lg:grid-cols-[280px_minmax(0,1fr)]">
      <Panel title="Documents" count={p.documents.length}>
        <div className="max-h-[75vh] overflow-y-auto py-1 scrollbar-thin">
          {[...groups.entries()].map(([kind, docs]) => (
            <div key={kind} className="py-1">
              <div className="px-3 py-0.5 text-[10.5px] font-semibold tracking-wider text-muted-foreground uppercase">{humanize(kind)}</div>
              {docs.map((d) => (
                <button
                  key={d.id}
                  onClick={() => setSel(d.id)}
                  className={cn(
                    "flex w-full items-center gap-2 px-3 py-1 text-left text-[12.5px] hover:bg-muted/60",
                    sel === d.id && "bg-accent text-accent-foreground",
                  )}
                >
                  <FileText className="size-3.5 shrink-0 opacity-60" />
                  <span className="min-w-0 flex-1 truncate">{d.title}</span>
                  <span className="text-[11px] text-muted-foreground tabular">v{d.version}</span>
                </button>
              ))}
            </div>
          ))}
        </div>
      </Panel>
      <Panel>{sel ? <DocViewer docId={sel} onSelect={setSel} /> : <EmptyState title="Select a document" />}</Panel>
    </div>
  );
}
