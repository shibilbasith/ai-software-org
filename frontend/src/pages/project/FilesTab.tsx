import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, File, Folder } from "lucide-react";
import { useMemo, useState } from "react";
import { EmptyState, ErrorState, LoadingRows, Panel, QueryView } from "@/components/common";
import { Markdown } from "@/components/Markdown";
import { SLOW } from "@/hooks/queries";
import { api, type FileEntry, type ProjectDetail } from "@/lib/api";
import { bytes } from "@/lib/format";
import { cn } from "@/lib/utils";

interface Node {
  name: string;
  path: string;
  children: Map<string, Node>;
  file?: FileEntry;
}

function buildTree(files: FileEntry[]): Node {
  const root: Node = { name: "", path: "", children: new Map() };
  for (const f of files) {
    const parts = f.path.split("/");
    let n = root;
    parts.forEach((part, i) => {
      const path = parts.slice(0, i + 1).join("/");
      if (!n.children.has(part)) n.children.set(part, { name: part, path, children: new Map() });
      n = n.children.get(part)!;
      if (i === parts.length - 1) n.file = f;
    });
  }
  return root;
}

function sorted(n: Node) {
  return [...n.children.values()].sort((a, b) => Number(!!a.file) - Number(!!b.file) || a.name.localeCompare(b.name));
}

function TreeNode({ n, depth, sel, onSel }: { n: Node; depth: number; sel: string | null; onSel: (p: string) => void }) {
  const [open, setOpen] = useState(true);
  if (n.file)
    return (
      <button
        onClick={() => onSel(n.path)}
        className={cn("flex w-full items-center gap-1.5 py-0.5 pr-2 text-left text-[12.5px] hover:bg-muted/60", sel === n.path && "bg-accent text-accent-foreground")}
        style={{ paddingLeft: 10 + depth * 14 }}
      >
        <File className="size-3.5 shrink-0 opacity-55" />
        <span className="min-w-0 flex-1 truncate font-mono text-[12px]">{n.name}</span>
        <span className="text-[10.5px] text-muted-foreground tabular">{bytes(n.file.bytes)}</span>
      </button>
    );
  return (
    <div>
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-1 py-0.5 text-left text-[12.5px] hover:bg-muted/60"
        style={{ paddingLeft: 6 + depth * 14 }}
      >
        {open ? <ChevronDown className="size-3.5 opacity-60" /> : <ChevronRight className="size-3.5 opacity-60" />}
        <Folder className="size-3.5 opacity-60" />
        <span className="font-mono text-[12px] font-medium">{n.name}</span>
      </button>
      {open && sorted(n).map((c) => <TreeNode key={c.path} n={c} depth={depth + 1} sel={sel} onSel={onSel} />)}
    </div>
  );
}

function FileViewer({ pid, path }: { pid: string; path: string }) {
  const q = useQuery({ queryKey: ["file", pid, path], queryFn: () => api.fileContent(pid, path) });
  const [rendered, setRendered] = useState(true);
  const isMd = /\.(md|markdown)$/i.test(path);
  if (q.isLoading) return <LoadingRows rows={10} />;
  if (!q.data) return <ErrorState error={q.error ?? "Not found"} onRetry={() => q.refetch()} />;
  const lines = q.data.content.split("\n");
  return (
    <div className="flex min-w-0 flex-col">
      <div className="flex items-center gap-2 border-b px-3 py-2">
        <span className="flex-1 truncate font-mono text-[12.5px] font-medium">{path}</span>
        <span className="text-[11.5px] text-muted-foreground">{lines.length} lines</span>
        {isMd && (
          <button className="text-[12px] text-muted-foreground hover:text-foreground" onClick={() => setRendered((v) => !v)}>
            {rendered ? "Source" : "Rendered"}
          </button>
        )}
      </div>
      <div className="max-h-[72vh] overflow-auto scrollbar-thin">
        {isMd && rendered ? (
          <div className="px-5 py-4">
            <Markdown>{q.data.content}</Markdown>
          </div>
        ) : (
          <table className="w-full font-mono text-[12px] leading-[1.55]">
            <tbody>
              {lines.map((l, i) => (
                <tr key={i} className="hover:bg-muted/40">
                  <td className="w-10 pr-3 pl-3 text-right align-top text-muted-foreground/60 select-none tabular">{i + 1}</td>
                  <td className="pr-4 whitespace-pre">{l || " "}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

export function FilesTab({ p }: { p: ProjectDetail }) {
  const q = useQuery({ queryKey: ["files", p.id], queryFn: () => api.files(p.id), refetchInterval: SLOW });
  const [sel, setSel] = useState<string | null>(null);
  const tree = useMemo(() => buildTree(q.data ?? []), [q.data]);
  const current = sel ?? q.data?.[0]?.path ?? null;

  return (
    <QueryView q={q} empty={<EmptyState icon={<Folder className="size-5" />} title="The workspace is empty" hint="Files appear when developers, QA and DevOps write them." />}>
      {(files) => (
        <div className="grid gap-3 lg:grid-cols-[300px_minmax(0,1fr)]">
          <Panel title="Workspace" count={files.length}>
            <div className="max-h-[75vh] overflow-y-auto py-1 scrollbar-thin">
              {sorted(tree).map((n) => (
                <TreeNode key={n.path} n={n} depth={0} sel={current} onSel={setSel} />
              ))}
            </div>
          </Panel>
          <Panel>{current ? <FileViewer key={current} pid={p.id} path={current} /> : <EmptyState title="Select a file" />}</Panel>
        </div>
      )}
    </QueryView>
  );
}
