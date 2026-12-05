# ADR 0008 — Second AI review of proposed changes

**Status:** Accepted

## Context

The owner reviews every AI diff on a phone, often quickly. A second, independent read of the
diff can catch wrong logic, removed code or security mistakes before the owner taps "apply".

## Decision

- After the execute run stages its files, a **separate agent run** reviews the change set
  before it becomes visible: fresh context, its own system prompt, the task, the approved plan
  and the unified diff (clipped at 150k characters). Model: `AGENT_REVIEW_MODEL`, default
  `AI_DEFAULT_MODEL`; must be in `AI_MODELS`.
- **Read-only tools** (`list_files`, `read_file`, `search_files`) plus `submit_review`.
  `read_file` on a changed path returns the proposed version. It cannot write, run or reach
  secrets (same sandbox as the agent).
- **Advisory only.** Verdict `ok` / `concerns` / `do_not_apply` plus findings (severity, path,
  line, message in Tamil) are stored on the task's agent state and shown on the task page and
  the change page, labelled as AI advice that can be wrong. The review never applies, rejects
  or blocks anything; only the owner decides and only the owner's checks verify.
- **A failed review does not block the change** (provider error, limits, no submission): it is
  recorded as "not reviewed" and the UI says to read the diff carefully.
- Own budget (`AGENT_REVIEW_TOKEN_BUDGET`, default 400k; at most 15 turns), counted in the task's
  token usage; runs inside the execute job, so cancel and the job timeout stop it too.
- `AGENT_REVIEW=off` disables it. Audit event `agent.reviewed` (verdict, counts).

## Consequences

- Each attempt costs one more model run and takes longer before the diff appears.
- Using the same model family as the author limits independence; a different review model can
  be configured.
