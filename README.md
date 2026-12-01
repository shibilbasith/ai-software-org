# AI Software Organisation

A software company staffed by twelve AI agents. You give it a client request and it takes it
through intake, executive approval, planning, architecture, development, code review, QA,
deployment and delivery. A human administrator supervises everything from a dashboard.

Each agent turn runs on the model that is **most cost-effective for that piece of work**. That
can be Claude, Gemini, DeepSeek, Groq, OpenRouter (including free models) or Cerebras. Agents
escalate to stronger models when the output fails review, and fall through to other providers
when an API fails.

## Quick start

```bash
cd backend
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
cp .env.example .env          # add at least one provider key
cd .. && ./dev.sh             # API + built dashboard on :8010 (dev server with hot reload on :5180)
```

Without a key, `./dev.sh scripted` runs a keyless demo. It uses a rule-based stand-in instead
of a model, and the dashboard shows "Scripted demo — no AI" while it's on. It still runs the
whole organisation (routing, approvals, reviews, QA loops, real test runs, a real deployment),
but the "work" is canned.

**Where projects go.** Each project's code is written to an ordinary folder on this machine:
`~/AI-Projects/<project-name>/` by default (`PROJECTS_DIR` in `backend/.env` changes the parent),
or any folder typed into the New Project form (an existing folder is worked on in place).

**Where commands run.** By default agents' commands (`pytest`, `node`, `npm test` ...) run
directly on this machine, in the project folder (`COMMAND_SANDBOX=local`). An allowlist
restricts which programs can start, but not what a script written by a model does once it
runs. For isolation set `COMMAND_SANDBOX=docker` after `./sandbox/build.sh`: no network, 1 GB
memory, 1 CPU, read-only root, only the project folder mounted. The dashboard header shows which
is active.

Tests: `cd backend && .venv/bin/python -m pytest -q`. They include a full 8-stage project
lifecycle against the scripted provider, and the provider adapters tested against a mocked
HTTP transport.

## Watching the team

Open **Live team** (`/live`) for a full-screen view of all twelve agents. It refreshes every 1.5 seconds and
shows, for each agent:

- what they are doing right now ("Writing code · shop/store.py", "Running the tests");
- their current task and project;
- how long they have been on it, which AI model is doing the work, and what it has cost;
- what they are waiting for, and on whom;
- their queue and their recent steps.

Click an agent for full details, or link straight to one with `/live?agent=qa`.

## How a project runs

| Stage | Who | What is checked before it's accepted |
|---|---|---|
| 1 Intake | PM | asks the client (you) any blocking questions; requirements doc with FR/NFR/AC |
| 2 Evaluation | Finance → CEO | cost estimate; CEO approves or rejects with rationale |
| 3 Planning | PM | the task graph is validated: every department covered, assignees fit their roles, deliverables and criteria on every task, acyclic, build depends on architecture, QA on all build tasks, deploy on QA |
| 4 Architecture | Architect | architecture doc with API contract; later changes need CEO approval |
| 5 Development | DBA, Backend, Frontend | declared files must exist; every build task goes to the Code Reviewer, who can send it back |
| 6 QA | QA Engineer | runs real tests; each defect becomes a bug-fix task for the responsible developer, then QA re-runs for verification and regression |
| 7 Deployment | DevOps | staging, then production (needs **your** approval); smoke check with automatic rollback |
| 8 Delivery | PM, QA, Architect, CEO | delivery report, lessons learned, final QA report, architecture review, CEO sign-off; deliverable zip on the project page |

Task lifecycle: `created → assigned → in_progress → under_review → approved → completed`. A task
can also be `waiting`, `blocked`, `failed` or `cancelled`. Every transition is recorded.

Failure handling:

- A failed run is retried on a stronger model, resuming from its last saved turn.
- After 3 attempts the task is escalated to the PM, and to you.
- A task that is still blocked after 2 PM resolutions goes to you.
- Review and QA loops are capped at 3 cycles.
- A project that reaches its budget pauses until you raise the budget.
- After a restart, interrupted runs resume where they stopped.

## Permissions

Every tool call maps to an action, for example `deploy.production` or `requirements.change`. The
action is looked up in the calling agent's permissions, which you can edit on the Agents page:

- `autonomous`: runs and is logged.
- `approval:ceo` or `approval:human`: the exact call is held. It executes only if approved, and
  the task resumes with the result.
- `prohibited`: refused and logged.

Defaults include:

- Developers can't change requirements.
- Changing a published architecture needs the CEO.
- Production deploys need you.

## Model routing ([backend/app/router.py](backend/app/router.py))

For each turn the router picks the model with the lowest expected cost of getting the turn right:

```
score = call_cost + (1 − p_success) × importance × cost_of_redoing_it_on_a_stronger_model + latency_cost
```

- **Which models are candidates.** Each task kind needs a capability level in one area
  (reasoning, coding or writing). Architecture needs reasoning ≥ 8.5; marketing needs writing ≥ 6.
  A model is ruled out if it falls below that, lacks reliable tool calling, has too small a
  context window, is out of rate-limit headroom, is cooling down, or is missing from the
  provider's live `/models` list.
- **Where `p_success` comes from.** A prior based on how far the model clears the bar, updated
  from observed outcomes. Review rejections, QA defects and quality-check failures count against
  the models that did the work.
- **What `importance` does.** It makes unreliability expensive on work that matters. Planning and
  architecture land on strong models, routine work on cheap or free ones.
- **Escalation.** Malformed tool calls, truncated output or refusals raise the bar for the rest of
  that run. A failed review, QA cycle or attempt raises it for that task.
- **Independent quality check.** Documents written by a less-than-top-tier model are graded by a
  *different* model against the task's criteria. The check is skipped when the author was already
  top tier.
- **Stickiness.** A run stays on its model while that model still qualifies, which keeps the
  provider's prompt cache warm.
- **Fallback.** On a 429, an outage or a rejected request, the next candidate runs immediately.
  Rate limits cool down that model on that key, with exponential backoff. A rejected key is
  disabled. Multiple keys per provider are rotated.

The catalogue is [backend/models.json](backend/models.json). Prices were checked against each
provider's pricing page on 2026-11-30. The capability scores are starting estimates that the
router corrects from outcomes; edit them freely. The Model Router page shows availability, spend
versus an all-premium baseline, every call with the reason its model was chosen, and a preview of
how a task kind would be routed right now.

Provider notes:

- DeepSeek runs with thinking disabled. In thinking mode it requires its own reasoning text back
  on every earlier turn, which turns written by other models can't supply.
- Gemini thought signatures are kept and returned to Gemini.
- Set `"free_tier_key": true` on the gemini or groq provider if your key is on a free tier.

## Layout

```
backend/app/
  roles.py      the org chart: responsibilities, tools, default permissions, prompts
  workflow.py   stage transitions, completion validation, review/QA/defect loops, escalation
  runtime.py    the agent loop (resumable, controllable between turns)
  tools.py      agent tools and the permission gate
  router.py     model selection, escalation, fallback, learning
  llm.py        provider adapters (Anthropic SDK; OpenAI-compatible APIs)
  judge.py      independent quality check for documents
  memory.py     versioned documents with full-text search (org-wide lessons learned)
  workspace.py  per-project files, sandboxed commands, deployments, deliverable package
  scheduler.py  dispatches ready tasks by priority within agent capacity
  control.py    human supervision operations
  main.py       HTTP API
frontend/       supervision dashboard (React)
sandbox/        Docker image for agents' commands
```

Data (SQLite database, releases, deployments) lives in `backend/data/`; project code lives in each project's folder.
