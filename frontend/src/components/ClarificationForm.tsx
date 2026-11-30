import { Send, SkipForward } from "lucide-react";
import { useState } from "react";
import { ConfirmAction, IdText, Spinner } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useAction } from "@/hooks/useAction";
import { api, type Clarification } from "@/lib/api";
import { ago } from "@/lib/format";

/** The client's answers to the PM's questions, for one project. */
export function ClarificationForm({ projectId, questions }: { projectId: string; questions: Clarification[] }) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const submit = useAction(
    (proceed: boolean) =>
      api.answerClarifications(
        projectId,
        Object.fromEntries(Object.entries(answers).filter(([, v]) => v.trim())),
        proceed,
      ),
    "Sent to the Project Manager",
  );
  const open = questions.filter((q) => q.status === "open");
  const filled = open.filter((q) => answers[q.id]?.trim()).length;

  if (!open.length) return null;
  return (
    <div className="flex flex-col gap-3">
      {open.map((q, i) => (
        <div key={q.id} className="flex flex-col gap-1.5">
          <label htmlFor={`cq-${q.id}`} className="flex items-baseline gap-2 text-[13px] font-medium">
            <span className="text-muted-foreground tabular">{i + 1}.</span>
            <span className="flex-1">{q.question}</span>
            <IdText>{q.id}</IdText>
          </label>
          <Textarea
            id={`cq-${q.id}`}
            rows={2}
            value={answers[q.id] ?? ""}
            onChange={(e) => setAnswers((a) => ({ ...a, [q.id]: e.target.value }))}
            placeholder="Answer as the client…"
            className="text-[13px]"
          />
        </div>
      ))}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[12px] text-muted-foreground">
          {filled}/{open.length} answered · asked {ago(open[0].ts)}
        </span>
        <div className="flex gap-2">
          <ConfirmAction
            title="Proceed with assumptions?"
            description="Unanswered questions are closed and the PM writes the requirements using stated assumptions. Any answers you typed are sent too."
            confirmLabel="Proceed"
            onConfirm={() => submit.run(true)}
            trigger={(o) => (
              <Button size="sm" variant="outline" onClick={o} disabled={submit.pending}>
                <SkipForward /> Proceed with assumptions
              </Button>
            )}
          />
          <Button size="sm" disabled={submit.pending || filled === 0} onClick={() => void submit.run(false).catch(() => {})}>
            {submit.pending ? <Spinner /> : <Send />} Send {filled === open.length ? "answers" : `${filled} answer${filled === 1 ? "" : "s"}`}
          </Button>
        </div>
      </div>
    </div>
  );
}
