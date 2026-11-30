import { AlertTriangle, ArrowDownLeft, Bot, ChevronDown, ChevronRight, User, Wrench } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Markdown } from "@/components/Markdown";
import type { ContentBlock, ConversationMessage } from "@/lib/api";
import { cn } from "@/lib/utils";

function Collapsible({ text, limit = 1200, mono = true }: { text: string; limit?: number; mono?: boolean }) {
  const [open, setOpen] = useState(false);
  const long = text.length > limit;
  const shown = open || !long ? text : text.slice(0, limit);
  return (
    <div>
      <pre
        className={cn(
          "overflow-x-auto rounded-md bg-muted/70 px-2.5 py-2 text-[12px] leading-relaxed whitespace-pre-wrap break-words",
          mono ? "font-mono" : "font-sans",
        )}
      >
        {shown}
        {long && !open && <span className="text-muted-foreground">…</span>}
      </pre>
      {long && (
        <button className="mt-1 text-[11.5px] text-primary hover:underline" onClick={() => setOpen((v) => !v)}>
          {open ? "Collapse" : `Show all (${text.length.toLocaleString()} chars)`}
        </button>
      )}
    </div>
  );
}

function prettyMaybeJson(s: string) {
  const t = s.trim();
  if ((t.startsWith("{") && t.endsWith("}")) || (t.startsWith("[") && t.endsWith("]"))) {
    try {
      return JSON.stringify(JSON.parse(t), null, 2);
    } catch {
      return s;
    }
  }
  return s;
}

function ToolInput({ input }: { input: unknown }) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return <Collapsible text={JSON.stringify(input, null, 2)} />;
  const entries = Object.entries(input as Record<string, unknown>);
  if (!entries.length) return <span className="text-[12px] text-muted-foreground">no arguments</span>;
  return (
    <dl className="flex flex-col gap-1.5">
      {entries.map(([k, v]) => {
        const isText = typeof v === "string";
        const multiline = isText && ((v as string).includes("\n") || (v as string).length > 100);
        return (
          <div key={k} className={cn(multiline ? "flex flex-col gap-1" : "flex items-baseline gap-2")}>
            <dt className="shrink-0 font-mono text-[11.5px] text-muted-foreground">{k}</dt>
            <dd className="min-w-0 flex-1">
              {multiline ? (
                <Collapsible text={v as string} limit={1500} />
              ) : isText ? (
                <span className="font-mono text-[12px] break-all">{v as string}</span>
              ) : (
                <span className="font-mono text-[12px] break-all">{JSON.stringify(v)}</span>
              )}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content))
    return content
      .map((c) => (c && typeof c === "object" && "text" in c ? String((c as { text: unknown }).text) : JSON.stringify(c)))
      .join("\n");
  return JSON.stringify(content, null, 2);
}

function BlockFrame({ icon, label, tone, children, right }: { icon: ReactNode; label: ReactNode; tone?: "tool" | "result" | "error"; children: ReactNode; right?: ReactNode }) {
  return (
    <div
      className={cn(
        "rounded-md border",
        tone === "tool" && "border-primary/25 bg-accent/30",
        tone === "result" && "bg-background",
        tone === "error" && "border-blocked/35 bg-blocked/5",
      )}
    >
      <div className="flex items-center gap-1.5 border-b border-inherit px-2.5 py-1 text-[12px]">
        {icon}
        <span className="font-medium">{label}</span>
        {right && <span className="ml-auto text-[11px] text-muted-foreground">{right}</span>}
      </div>
      <div className="p-2.5">{children}</div>
    </div>
  );
}

function Block({ b, toolNames }: { b: ContentBlock; toolNames: Map<string, string> }) {
  if (b.type === "text") {
    const text = (b as { text: string }).text;
    return text.length > 2500 ? <Collapsible text={text} limit={2500} mono={false} /> : <Markdown className="text-[13px]">{text}</Markdown>;
  }
  if (b.type === "tool_use") {
    const t = b as { id: string; name: string; input: unknown };
    return (
      <BlockFrame tone="tool" icon={<Wrench className="size-3.5 text-primary" />} label={<span className="font-mono">{t.name}</span>} right={t.id}>
        <ToolInput input={t.input} />
      </BlockFrame>
    );
  }
  if (b.type === "tool_result") {
    const r = b as { tool_use_id: string; content: unknown; is_error?: boolean };
    const name = toolNames.get(r.tool_use_id);
    return (
      <BlockFrame
        tone={r.is_error ? "error" : "result"}
        icon={r.is_error ? <AlertTriangle className="size-3.5 text-blocked" /> : <ArrowDownLeft className="size-3.5 text-muted-foreground" />}
        label={
          <>
            {r.is_error ? "Error from " : "Result of "}
            <span className="font-mono">{name ?? "tool"}</span>
          </>
        }
        right={r.tool_use_id}
      >
        <Collapsible text={prettyMaybeJson(resultText(r.content))} limit={1500} />
      </BlockFrame>
    );
  }
  if (b.type === "thinking") {
    return <Collapsible text={String((b as { thinking?: unknown }).thinking ?? "")} limit={600} mono={false} />;
  }
  return <Collapsible text={JSON.stringify(b, null, 2)} />;
}

function Turn({ m, index, toolNames }: { m: ConversationMessage; index: number; toolNames: Map<string, string> }) {
  const blocks: ContentBlock[] = typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content;
  const isAssistant = m.role === "assistant";
  const onlyResults = !isAssistant && blocks.every((b) => b.type === "tool_result");
  const isPrompt = index === 0;
  const [open, setOpen] = useState(!isPrompt);

  return (
    <li className="flex gap-3">
      <div
        className={cn(
          "mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md ring-1",
          isAssistant ? "bg-primary/10 text-primary ring-primary/25" : "bg-muted text-muted-foreground ring-border",
        )}
      >
        {isAssistant ? <Bot className="size-3.5" /> : onlyResults ? <Wrench className="size-3.5" /> : <User className="size-3.5" />}
      </div>
      <div className="min-w-0 flex-1">
        <button
          className="mb-1 flex items-center gap-1 text-[12px] font-medium text-muted-foreground hover:text-foreground"
          onClick={() => setOpen((v) => !v)}
        >
          {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
          {isAssistant ? "Agent" : onlyResults ? "Tool results" : isPrompt ? "Task briefing (system-assembled prompt)" : "User / runtime"}
          <span className="font-normal opacity-70">· #{index + 1}</span>
        </button>
        {open && (
          <div className="flex flex-col gap-2">
            {blocks.map((b, i) => (
              <Block key={i} b={b} toolNames={toolNames} />
            ))}
          </div>
        )}
      </div>
    </li>
  );
}

export function Conversation({ messages }: { messages: ConversationMessage[] }) {
  const toolNames = new Map<string, string>();
  for (const m of messages)
    if (Array.isArray(m.content))
      for (const b of m.content) if (b.type === "tool_use") toolNames.set((b as { id: string }).id, (b as { name: string }).name);
  return (
    <ol className="flex flex-col gap-4">
      {messages.map((m, i) => (
        <Turn key={i} m={m} index={i} toolNames={toolNames} />
      ))}
    </ol>
  );
}
