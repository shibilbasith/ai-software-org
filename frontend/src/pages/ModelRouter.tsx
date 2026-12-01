import { useQuery } from "@tanstack/react-query";
import { Check, KeyRound, RefreshCw, X } from "lucide-react";
import { useState } from "react";
import { AgentName, Bar, EmptyState, Kpi, PageHeader, Panel, QueryView, RunLink, Spinner, TaskLink } from "@/components/common";
import { FilterSelect } from "@/components/FilterSelect";
import { OutcomeBadge, Pill } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { LIVE, SLOW, useStatus } from "@/hooks/queries";
import { useAction } from "@/hooks/useAction";
import { api, type ModelStatus, type ProviderKeys } from "@/lib/api";
import { ago, compact, dateTime, num, pct, usd } from "@/lib/format";
import { cn } from "@/lib/utils";

function HowItWorks() {
  return (
    <Panel title="How the router chooses" bodyClassName="grid gap-4 p-3 text-[12.5px] leading-relaxed md:grid-cols-3">
      <div>
        <div className="mb-1 font-medium">Lowest expected total cost, not lowest price</div>
        <p className="text-muted-foreground">
          For every agent turn each eligible model gets a score:
        </p>
        <code className="mt-1 block rounded bg-muted px-2 py-1 font-mono text-[11.5px]">score = call_cost + (1 − p_success) × failure_penalty + latency_cost</code>
        <p className="mt-1 text-muted-foreground">
          <b className="font-medium text-foreground">call_cost</b> is estimated tokens × price (cache-aware, so staying on one model keeps its prompt cache warm).{" "}
          <b className="font-medium text-foreground">p_success</b> starts from how far the model's capability clears the task's requirement and is updated with observed successes and
          failures. <b className="font-medium text-foreground">failure_penalty</b> scales with task importance, so architecture and planning land on stronger models.
        </p>
      </div>
      <div>
        <div className="mb-1 font-medium">Who is never a candidate</div>
        <ul className="list-disc pl-4 text-muted-foreground">
          <li>no reliable tool calling, or context window too small</li>
          <li>capability below the task kind's minimum</li>
          <li>no API key, every key out of rate-limit headroom, or cooling down after failures</li>
          <li>missing from the provider's live model list</li>
        </ul>
        <p className="mt-1 text-muted-foreground">Provider failures fall through to the next-ranked candidate immediately; with several keys (accounts) per provider, limits count per key, each call goes to the least-used key, and a key that hits its quota or runs out of credit is skipped while the others carry on.</p>
      </div>
      <div>
        <div className="mb-1 font-medium">Escalation raises the bar</div>
        <p className="text-muted-foreground">
          Within a run, malformed tool calls, truncated output, refusals or tool-ignoring turns bump the run's floor, so the next turn goes to a stronger model. Across attempts,
          failed validation, judge rejection, code-review rejection and QA defects bump the task's escalation level (+0.7 capability points each).
        </p>
      </div>
    </Panel>
  );
}

function Catalog() {
  const q = useQuery({ queryKey: ["router", "models"], queryFn: api.routerModels, refetchInterval: SLOW });
  return (
    <Panel title="Model catalogue" count={q.data?.length} description="Quality scores are 0-10 per capability dimension; prices are USD per million tokens.">
      <QueryView q={q} empty={<EmptyState title="The catalogue is empty" />}>
        {(ms) => (
          <div className="overflow-x-auto">
            <table className="w-full text-[12.5px]">
              <thead className="text-left text-[11px] text-muted-foreground">
                <tr className="border-b">
                  <th className="px-3 py-1.5 font-medium">Model</th>
                  <th className="px-3 py-1.5 font-medium">Availability</th>
                  <th className="px-3 py-1.5 text-center font-medium">Keys</th>
                  <th className="px-3 py-1.5 text-right font-medium">Reason.</th>
                  <th className="px-3 py-1.5 text-right font-medium">Coding</th>
                  <th className="px-3 py-1.5 text-right font-medium">Writing</th>
                  <th className="px-3 py-1.5 text-right font-medium">Tools</th>
                  <th className="px-3 py-1.5 text-right font-medium">$ in / out / cached</th>
                  <th className="px-3 py-1.5 text-right font-medium">Context</th>
                  <th className="px-3 py-1.5 text-right font-medium">Speed</th>
                  <th className="px-3 py-1.5 font-medium">Observed ✓ / ✗ (r · c · w)</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {ms.map((m) => (
                  <CatalogRow key={m.id} m={m} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </QueryView>
    </Panel>
  );
}

function CatalogRow({ m }: { m: ModelStatus }) {
  const qcell = (d: string) => <td className="px-3 py-1.5 text-right tabular">{m.quality[d]?.toFixed(1) ?? "—"}</td>;
  const obs = (d: string) => {
    const o = m.observed[d];
    if (!o) return "—";
    return (
      <span>
        <span className="text-done">{o.successes.toFixed(o.successes % 1 ? 1 : 0)}</span>/<span className={o.failures ? "text-blocked" : ""}>{o.failures.toFixed(o.failures % 1 ? 1 : 0)}</span>
      </span>
    );
  };
  return (
    <tr className={cn("align-top", !m.available && "bg-muted/30")}>
      <td className="px-3 py-1.5">
        <div className="font-mono font-medium">{m.id}</div>
        <div className="text-[11px] text-muted-foreground">
          {m.provider}
          {m.free_tier && " · free tier"}
          {m.rpm ? ` · ${m.rpm} rpm` : ""}
          {m.rpd ? ` · ${m.rpd}/day` : ""}
        </div>
        {m.notes && <div className="max-w-64 text-[11px] text-muted-foreground italic">{m.notes}</div>}
      </td>
      <td className="px-3 py-1.5">
        {m.available ? (
          <Pill tone="done">
            <Check className="size-3" /> available
          </Pill>
        ) : (
          <Pill tone={m.enabled ? "blocked" : "idle"} title={m.status} className="max-w-56 whitespace-normal">
            <X className="size-3 shrink-0" /> <span className="truncate">{m.status}</span>
          </Pill>
        )}
      </td>
      <td className="px-3 py-1.5 text-center tabular">
        {m.keys ? (
          <span className="inline-flex items-center gap-0.5">
            <KeyRound className="size-3 text-muted-foreground" />
            {m.keys > 1 ? `${m.keys_usable}/${m.keys}` : m.keys}
          </span>
        ) : (
          <span className="text-muted-foreground">0</span>
        )}
      </td>
      {qcell("reasoning")}
      {qcell("coding")}
      {qcell("writing")}
      {qcell("tool_use")}
      <td className="px-3 py-1.5 text-right whitespace-nowrap tabular">
        {m.input_per_mtok} / {m.output_per_mtok} / {m.cached_input_per_mtok ?? "—"}
      </td>
      <td className="px-3 py-1.5 text-right tabular">{compact(m.context_window)}</td>
      <td className="px-3 py-1.5 text-right whitespace-nowrap tabular">{m.speed_tps} t/s</td>
      <td className="px-3 py-1.5 font-mono text-[11.5px] whitespace-nowrap">
        {obs("reasoning")} · {obs("coding")} · {obs("writing")}
      </td>
    </tr>
  );
}

function Spend() {
  const q = useQuery({ queryKey: ["router", "summary"], queryFn: api.routerSummary, refetchInterval: SLOW });
  return (
    <Panel title="Spend by model" description={q.data ? `Baseline: every call priced as ${q.data.baseline_model}.` : undefined}>
      <QueryView q={q} isEmpty={(s) => s.by_model.length === 0} empty={<EmptyState title="No model calls yet" />}>
        {(s) => {
          const max = Math.max(...s.by_model.map((m) => m.baseline_usd), 0.0001);
          return (
            <div className="flex flex-col">
              <table className="w-full text-[12.5px]">
                <thead className="text-left text-[11px] text-muted-foreground">
                  <tr className="border-b">
                    <th className="px-3 py-1.5 font-medium">Model</th>
                    <th className="px-3 py-1.5 text-right font-medium">Calls</th>
                    <th className="px-3 py-1.5 text-right font-medium">OK / bad / failed</th>
                    <th className="w-44 px-3 py-1.5 font-medium">Cost vs baseline</th>
                    <th className="px-3 py-1.5 text-right font-medium">Tokens in / out</th>
                    <th className="px-3 py-1.5 text-right font-medium">Latency</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {s.by_model.map((m) => (
                    <tr key={m.model_id}>
                      <td className="px-3 py-1.5 font-mono">{m.model_id}</td>
                      <td className="px-3 py-1.5 text-right tabular">{m.calls}</td>
                      <td className="px-3 py-1.5 text-right tabular">
                        <span className="text-done">{m.ok}</span> / <span className={m.bad_output ? "text-waiting" : ""}>{m.bad_output}</span> /{" "}
                        <span className={m.failures ? "text-blocked" : ""}>{m.failures}</span>
                      </td>
                      <td className="px-3 py-1.5">
                        <div className="relative h-3.5 rounded-sm bg-muted">
                          <div className="absolute inset-y-0 left-0 rounded-sm bg-foreground/10" style={{ width: `${(m.baseline_usd / max) * 100}%` }} />
                          <div className="absolute inset-y-0 left-0 rounded-sm bg-primary" style={{ width: `${(m.cost_usd / max) * 100}%` }} />
                        </div>
                        <div className="mt-0.5 text-[11px] text-muted-foreground tabular">
                          {usd(m.cost_usd)} of {usd(m.baseline_usd)}
                        </div>
                      </td>
                      <td className="px-3 py-1.5 text-right tabular">
                        {compact(m.input_tokens)} / {compact(m.output_tokens)}
                      </td>
                      <td className="px-3 py-1.5 text-right tabular">{m.avg_latency_ms ? `${m.avg_latency_ms} ms` : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="border-t px-3 py-1.5 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">By task kind</div>
              <div className="grid grid-cols-1 gap-x-6 px-3 pb-3 sm:grid-cols-2">
                {[...new Set(s.by_kind.map((k) => k.kind))].map((kind) => {
                  const rows = s.by_kind.filter((k) => k.kind === kind);
                  const total = rows.reduce((a, r) => a + r.calls, 0);
                  return (
                    <div key={kind} className="flex items-center gap-2 border-b py-1 text-[12px] last:border-0">
                      <span className="w-28 shrink-0 truncate font-mono text-[11.5px]">{kind}</span>
                      <div className="flex h-2 flex-1 overflow-hidden rounded-full bg-muted">
                        {rows.map((r, i) => (
                          <div
                            key={r.model_id}
                            className={cn(i === 0 ? "bg-primary" : i === 1 ? "bg-primary/45" : "bg-foreground/25")}
                            style={{ width: `${(r.calls / total) * 100}%` }}
                            title={`${r.model_id}: ${r.calls} calls, ${usd(r.cost_usd)}`}
                          />
                        ))}
                      </div>
                      <span className="w-40 shrink-0 truncate text-right text-[11px] text-muted-foreground" title={rows.map((r) => `${r.model_id} ×${r.calls}`).join(", ")}>
                        {rows[0].model_id.split("/").pop()} ×{rows[0].calls}
                        {rows.length > 1 && ` +${rows.length - 1}`}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        }}
      </QueryView>
    </Panel>
  );
}

function Preview() {
  const reqs = useQuery({ queryKey: ["router", "requirements"], queryFn: api.routerRequirements, staleTime: 60_000 });
  const [kind, setKind] = useState("backend");
  const [esc, setEsc] = useState("0");
  const [tokens, setTokens] = useState("20000");
  const tok = Math.max(0, Number(tokens) || 0);
  const q = useQuery({
    queryKey: ["router", "preview", kind, esc, tok],
    queryFn: () => api.routerPreview(kind, Number(esc), tok),
    refetchInterval: SLOW,
  });
  const req = reqs.data?.[kind];
  const eligible = (q.data ?? []).filter((r) => r.eligible);
  const ineligible = (q.data ?? []).filter((r) => !r.eligible);

  return (
    <Panel title="Routing preview" description="Which model the router would pick right now for a kind of task.">
      <div className="flex flex-wrap items-end gap-3 border-b px-3 py-2.5">
        <label className="flex flex-col gap-1 text-[11.5px] text-muted-foreground">
          Task kind
          <Select value={kind} onValueChange={setKind}>
            <SelectTrigger size="sm" className="w-44 text-[12.5px] text-foreground">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" className="max-h-72">
              {Object.keys(reqs.data ?? { backend: 1 }).map((k) => (
                <SelectItem key={k} value={k}>
                  {k}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>
        <label className="flex flex-col gap-1 text-[11.5px] text-muted-foreground">
          Escalation level
          <Select value={esc} onValueChange={setEsc}>
            <SelectTrigger size="sm" className="w-28 text-[12.5px] text-foreground">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              {["0", "1", "2", "3", "4"].map((e) => (
                <SelectItem key={e} value={e}>
                  {e === "0" ? "0 (none)" : e}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>
        <label className="flex flex-col gap-1 text-[11.5px] text-muted-foreground">
          Est. input tokens
          <Input value={tokens} onChange={(e) => setTokens(e.target.value)} type="number" min="0" step="1000" className="h-7 w-28 text-[12.5px]" />
        </label>
        {req && (
          <div className="ml-auto text-right text-[12px] text-muted-foreground">
            needs <b className="font-medium text-foreground">{req.dimension}</b> ≥ {(req.min_quality + 0.7 * Number(esc)).toFixed(1)}
            {Number(esc) > 0 && <span> (base {req.min_quality})</span>}
            <br />
            importance ×{req.importance} · ~{num(req.est_output_tokens)} output tokens/turn
          </div>
        )}
      </div>
      <QueryView q={q} empty={<EmptyState title="No models in the catalogue" />}>
        {() => (
          <div>
            {eligible.length === 0 && (
              <div className="px-3 py-3 text-[12.5px] text-blocked">No eligible model — the turn would fail with “no model available”.</div>
            )}
            {eligible.length > 0 && (
              <table className="w-full text-[12.5px]">
                <thead className="text-left text-[11px] text-muted-foreground">
                  <tr className="border-b">
                    <th className="w-8 px-3 py-1.5 font-medium">#</th>
                    <th className="px-3 py-1.5 font-medium">Candidate</th>
                    <th className="px-3 py-1.5 text-right font-medium">Quality / need</th>
                    <th className="w-36 px-3 py-1.5 font-medium">p_success</th>
                    <th className="px-3 py-1.5 text-right font-medium">Est. cost</th>
                    <th className="px-3 py-1.5 text-right font-medium">Latency cost</th>
                    <th className="px-3 py-1.5 text-right font-medium">Score</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {eligible.map((r, i) => (
                    <tr key={r.model_id} className={cn(i === 0 && "bg-accent/50")}>
                      <td className="px-3 py-1.5 font-semibold tabular">{i + 1}</td>
                      <td className="px-3 py-1.5">
                        <span className="font-mono">{r.model_id}</span>
                        {i === 0 && <span className="ml-2 text-[11px] font-semibold text-primary">would be chosen</span>}
                        {r.relaxed && <span className="ml-2 text-[11px] text-waiting">relaxed requirement</span>}
                      </td>
                      <td className="px-3 py-1.5 text-right tabular">
                        {r.quality.toFixed(1)} / {r.need.toFixed(1)}
                      </td>
                      <td className="px-3 py-1.5">
                        <div className="flex items-center gap-2">
                          <Bar value={(r.p_success ?? 0) * 100} tone={(r.p_success ?? 0) > 0.9 ? "done" : (r.p_success ?? 0) > 0.75 ? "accent" : "waiting"} />
                          <span className="w-9 text-right tabular">{pct((r.p_success ?? 0) * 100)}</span>
                        </div>
                      </td>
                      <td className="px-3 py-1.5 text-right tabular">{usd(r.est_cost, 4)}</td>
                      <td className="px-3 py-1.5 text-right tabular">{usd(r.latency_cost, 4)}</td>
                      <td className="px-3 py-1.5 text-right font-medium tabular">{(r.score ?? 0).toFixed(4)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {ineligible.length > 0 && (
              <div className="border-t">
                <div className="px-3 py-1.5 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">Not eligible</div>
                <ul className="divide-y">
                  {ineligible.map((r) => (
                    <li key={r.model_id} className="flex items-center gap-3 px-3 py-1.5 text-[12.5px]">
                      <span className="font-mono text-muted-foreground">{r.model_id}</span>
                      <span className="text-muted-foreground tabular">
                        {r.quality?.toFixed?.(1)} / {r.need?.toFixed?.(1)}
                      </span>
                      <span className="ml-auto text-blocked">{r.why}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </QueryView>
    </Panel>
  );
}

function Calls() {
  const [outcome, setOutcome] = useState("");
  const q = useQuery({ queryKey: ["router", "calls", outcome], queryFn: () => api.routerCalls(outcome || undefined, 300), refetchInterval: LIVE });
  return (
    <Panel
      title="Model calls"
      count={q.data?.length}
      actions={
        <FilterSelect
          label="Outcome"
          value={outcome}
          onChange={setOutcome}
          options={["ok", "bad_output", "rate_limited", "unavailable", "rejected", "auth_failed", "error"].map((o) => ({ value: o, label: o }))}
        />
      }
    >
      <QueryView q={q} empty={<EmptyState title="No calls match" />}>
        {(cs) => (
          <div className="max-h-[520px] overflow-y-auto scrollbar-thin">
            <table className="w-full text-[12.5px]">
              <thead className="sticky top-0 bg-card text-left text-[11px] text-muted-foreground">
                <tr className="border-b">
                  <th className="px-3 py-1.5 font-medium">When</th>
                  <th className="px-3 py-1.5 font-medium">Agent / kind</th>
                  <th className="px-3 py-1.5 font-medium">Model</th>
                  <th className="px-3 py-1.5 font-medium">Outcome</th>
                  <th className="px-3 py-1.5 font-medium">Routing reason</th>
                  <th className="px-3 py-1.5 text-right font-medium">Tokens</th>
                  <th className="px-3 py-1.5 text-right font-medium">Latency</th>
                  <th className="px-3 py-1.5 text-right font-medium">Cost / baseline</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {cs.map((c) => (
                  <tr key={c.id} className="align-top">
                    <td className="px-3 py-1.5 whitespace-nowrap text-muted-foreground" title={dateTime(c.ts)}>
                      {ago(c.ts)}
                      <div className="text-[11px]">
                        {c.run_id && <RunLink id={c.run_id} />} {c.task_id && <TaskLink id={c.task_id} projectId={c.project_id} />}
                      </div>
                    </td>
                    <td className="px-3 py-1.5 whitespace-nowrap">
                      <AgentName id={c.agent} />
                      <div className="font-mono text-[11px] text-muted-foreground">{c.kind}</div>
                    </td>
                    <td className="px-3 py-1.5 font-mono whitespace-nowrap">{c.model_id}</td>
                    <td className="px-3 py-1.5">
                      <OutcomeBadge outcome={c.outcome} />
                    </td>
                    <td className="max-w-[420px] px-3 py-1.5">
                      <div className="font-mono text-[11.5px] break-words text-muted-foreground">{c.reason}</div>
                      {c.error && <div className="text-[11.5px] text-blocked">{c.error}</div>}
                    </td>
                    <td className="px-3 py-1.5 text-right whitespace-nowrap tabular">
                      {compact(c.input_tokens)} / {compact(c.output_tokens)}
                      {c.cached_tokens > 0 && <div className="text-[11px] text-muted-foreground">{compact(c.cached_tokens)} cached</div>}
                    </td>
                    <td className="px-3 py-1.5 text-right tabular">{c.latency_ms ? `${c.latency_ms} ms` : "—"}</td>
                    <td className="px-3 py-1.5 text-right whitespace-nowrap tabular">
                      {usd(c.cost_usd, 4)}
                      <div className="text-[11px] text-muted-foreground">{usd(c.baseline_usd, 4)}</div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </QueryView>
    </Panel>
  );
}

function keyTone(state: string) {
  return state === "ok" ? "done" : state === "rejected" ? "blocked" : "waiting";
}

function Keys() {
  const q = useQuery({ queryKey: ["router", "keys"], queryFn: api.routerKeys, refetchInterval: SLOW });
  return (
    <Panel
      title="API keys"
      count={q.data?.reduce((n, p) => n + p.keys.length, 0)}
      description="One key per account. Add more in backend/.env (comma-separated, or NAME_2, NAME_3 …) and press Refresh availability; limits are tracked per key."
    >
      <QueryView q={q} empty={<EmptyState title="No providers configured" />}>
        {(ps: ProviderKeys[]) => (
          <div className="overflow-x-auto">
            <table className="w-full text-[12.5px]">
              <thead className="text-left text-[11px] text-muted-foreground">
                <tr>
                  <th className="px-3 py-1.5 font-medium">Provider</th>
                  <th className="px-3 py-1.5 font-medium">Env variable</th>
                  <th className="px-3 py-1.5 text-right font-medium">Models on</th>
                  <th className="px-3 py-1.5 font-medium">Keys</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {ps.map((p) => (
                  <tr key={p.provider} className={cn("align-top", !p.keys.length && "bg-muted/30")}>
                    <td className="px-3 py-1.5 font-mono font-medium">{p.provider}</td>
                    <td className="px-3 py-1.5 font-mono text-[11.5px] text-muted-foreground">{p.key_env}</td>
                    <td className="px-3 py-1.5 text-right tabular">
                      {p.enabled_models}/{p.models}
                    </td>
                    <td className="px-3 py-1.5">
                      {p.keys.length ? (
                        <div className="flex flex-wrap gap-1">
                          {p.keys.map((k) => {
                            const limited = Object.entries(k.limited_models);
                            return (
                              <Pill
                                key={k.index}
                                tone={keyTone(k.state)}
                                title={limited.length ? limited.map(([m, why]) => `${m}: ${why}`).join("\n") : undefined}
                              >
                                <KeyRound className="size-3" /> #{k.index} <span className="font-mono">{k.masked}</span> · {k.state} · {k.calls_today} today
                                {k.state === "ok" && limited.length > 0 && ` · ${limited.length} limited`}
                              </Pill>
                            );
                          })}
                        </div>
                      ) : (
                        <span className="text-muted-foreground">no key</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </QueryView>
    </Panel>
  );
}

function Totals() {
  const s = useQuery({ queryKey: ["router", "summary"], queryFn: api.routerSummary, refetchInterval: SLOW });
  const st = useStatus();
  const d = s.data;
  const savedPct = d && d.baseline_cost_usd > 0 ? (d.savings_usd / d.baseline_cost_usd) * 100 : 0;
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
      <Kpi label="Total AI spend" value={d ? usd(d.total_cost_usd) : "—"} sub={d ? `${d.calls} calls` : undefined} />
      <Kpi label="All-premium baseline" value={d ? usd(d.baseline_cost_usd) : "—"} sub={d?.baseline_model} />
      <Kpi label="Saved by routing" value={d ? usd(d.savings_usd) : "—"} tone="done" sub={d ? `${pct(savedPct)} below baseline` : undefined} />
      <Kpi label="Models available" value={st.data ? `${st.data.models_available}/${st.data.models_total}` : "—"} tone={st.data && st.data.models_available === 0 ? "blocked" : undefined} />
      <Kpi label="Providers with keys" value={st.data?.providers_with_keys.length ?? "—"} sub={st.data?.providers_with_keys.join(", ") || "none"} />
      <Kpi label="LLM mode" value={<span className="text-[17px]">{st.data?.llm_mode ?? "—"}</span>} sub={st.data?.llm_mode === "scripted" ? "Scripted demo — no AI" : "Live providers"} />
    </div>
  );
}

export default function ModelRouter() {
  const refresh = useAction(api.routerRefresh, (r) => {
    const entries = Object.entries(r);
    return entries.length ? `Availability refreshed: ${entries.map(([k, v]) => `${k} ${v}`).join("; ")}` : "Availability refreshed (no OpenAI-compatible providers with keys to query)";
  });
  return (
    <>
      <PageHeader
        title="Model router"
        description="The cost-aware router picks a model for every agent turn. Catalogue, spend, the calls it made and why."
        actions={
          <Button size="sm" variant="outline" disabled={refresh.pending} onClick={() => void refresh.run().catch(() => {})}>
            {refresh.pending ? <Spinner /> : <RefreshCw />} Refresh availability
          </Button>
        }
      />
      <div className="flex flex-col gap-4">
        <Totals />
        <HowItWorks />
        <Keys />
        <Catalog />
        <div className="grid gap-4 2xl:grid-cols-2">
          <Preview />
          <Spend />
        </div>
        <Calls />
      </div>
    </>
  );
}
