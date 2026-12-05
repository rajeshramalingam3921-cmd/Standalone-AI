import { z } from 'zod';
import { COMMAND_NAMES } from './commands.js';

/** Where the agent is in the plan → approve → execute → review diff → verify → report flow. */
export const AGENT_PHASES = [
  'planning',
  'awaiting_plan_approval',
  'executing',
  'awaiting_diff',
  'verifying',
  'done',
  'stopped',
] as const;
export type AgentPhase = (typeof AGENT_PHASES)[number];

export const AgentPlanSchema = z.object({
  summary: z.string().min(1).max(4000),
  steps: z.array(z.string().min(1).max(1000)).min(1).max(30),
  files: z.array(z.string().min(1).max(400)).max(50),
  checks: z.array(z.enum(COMMAND_NAMES)).max(3),
});
export type AgentPlan = z.output<typeof AgentPlanSchema>;

export const AgentActivitySchema = z.object({
  at: z.iso.datetime(),
  kind: z.enum(['info', 'tool', 'error']),
  text: z.string().max(2000),
});
export type AgentActivity = z.output<typeof AgentActivitySchema>;

export const AgentCheckResultSchema = z.object({
  name: z.enum(COMMAND_NAMES),
  status: z.enum(['running', 'passed', 'failed', 'timeout', 'error']),
  exitCode: z.number().int().nullable(),
  runId: z.string(),
});
export type AgentCheckResult = z.output<typeof AgentCheckResultSchema>;

/** The task's git branch (only when the project uses a branch per task). */
export const TaskGitStateSchema = z.object({
  /** e.g. thiran/task-1a2b3c4d */
  branch: z.string().min(1).max(200),
  /** Branch that was checked out when the task branch was created. */
  baseBranch: z.string().min(1).max(200),
  baseCommit: z.string().regex(/^[0-9a-f]{40,64}$/),
  /** Commits Thiran made on the branch, oldest first. */
  commits: z
    .array(
      z.object({
        sha: z.string().regex(/^[0-9a-f]{40,64}$/),
        message: z.string().max(400),
        changeSetId: z.string(),
        kind: z.enum(['apply', 'revert']),
      }),
    )
    .max(100),
  /** Set when the owner merged the branch into its base. */
  merged: z
    .object({
      into: z.string(),
      commit: z.string().regex(/^[0-9a-f]{40,64}$/),
      at: z.iso.datetime(),
    })
    .nullable(),
});
export type TaskGitState = z.output<typeof TaskGitStateSchema>;

export const REVIEW_VERDICTS = ['ok', 'concerns', 'do_not_apply'] as const;
export type ReviewVerdict = (typeof REVIEW_VERDICTS)[number];

export const ReviewFindingSchema = z.object({
  severity: z.enum(['high', 'medium', 'low']),
  path: z.string().max(400),
  line: z.number().int().min(1).nullable(),
  message: z.string().min(1).max(2000),
});
export type ReviewFinding = z.output<typeof ReviewFindingSchema>;

/**
 * A second, independent AI run that reads the proposed diff before the owner sees it.
 * Advisory only: it never applies, rejects or changes anything.
 */
export const AgentReviewSchema = z.object({
  changeSetId: z.string(),
  status: z.enum(['done', 'failed', 'skipped']),
  model: z.string().nullable(),
  verdict: z.enum(REVIEW_VERDICTS).nullable(),
  summary: z.string().max(4000).nullable(),
  findings: z.array(ReviewFindingSchema).max(30),
  /** Why the review did not finish (status failed/skipped). */
  reason: z.string().max(500).nullable(),
});
export type AgentReview = z.output<typeof AgentReviewSchema>;

export const REVIEW_VERDICT_LABEL_TA: Readonly<Record<ReviewVerdict, string>> = {
  ok: '✅ பெரிய பிரச்சனை எதுவும் கண்டறியப்படவில்லை',
  concerns: '⚠️ கவனிக்க வேண்டியவை உள்ளன',
  do_not_apply: '⛔ இப்படியே பயன்படுத்த வேண்டாம் என்று பரிந்துரைக்கிறது',
};

export const REVIEW_SEVERITY_LABEL_TA: Readonly<Record<ReviewFinding['severity'], string>> = {
  high: 'கடுமையானது',
  medium: 'நடுத்தரம்',
  low: 'சிறியது',
};

export const PreCheckItemSchema = z.object({
  name: z.enum(COMMAND_NAMES),
  status: z.enum(['passed', 'failed', 'timeout', 'error']),
  exitCode: z.number().int().nullable(),
  /** Tail snippet of combined output so the owner can diagnose failures before applying. */
  outputSnippet: z.string().max(4000),
});
export type PreCheckItem = z.output<typeof PreCheckItemSchema>;

/**
 * Advisory pre-approval check run inside an isolated temporary git worktree.
 * Never mutates the owner's working folder before approval.
 */
export const AgentPreChecksSchema = z.object({
  changeSetId: z.string(),
  status: z.enum(['passed', 'failed', 'skipped', 'error']),
  results: z.array(PreCheckItemSchema).max(10),
  reason: z.string().max(500).nullable(),
});
export type AgentPreChecks = z.output<typeof AgentPreChecksSchema>;

export const TaskAgentStateSchema = z.object({
  /** Execution attempts used (each approve → execute counts one). */
  attempts: z.number().int().min(0),
  /** Plans produced (re-plans after feedback or failure count too). */
  plans: z.number().int().min(0),
  phase: z.enum(AGENT_PHASES),
  plan: AgentPlanSchema.nullable(),
  /** Owner feedback for the next plan (request changes). */
  feedback: z.string().max(4000).nullable(),
  changeSetId: z.string().nullable(),
  checks: z.array(AgentCheckResultSchema),
  /** Agent's own short summary (Tamil) of what it changed. */
  summary: z.string().max(4000).nullable(),
  /** Final Tamil report, built by the server from facts (not by the model). */
  report: z.string().max(20000).nullable(),
  error: z.string().max(2000).nullable(),
  activity: z.array(AgentActivitySchema).max(300),
  usage: z.object({ inputTokens: z.number(), outputTokens: z.number() }),
  git: TaskGitStateSchema.nullable().default(null),
  /** Independent AI review of the latest proposed change set. */
  review: AgentReviewSchema.nullable().default(null),
  /** Opt-in pre-approval checks run in an isolated git worktree. */
  preChecks: AgentPreChecksSchema.nullable().default(null),
});
export type TaskAgentState = z.output<typeof TaskAgentStateSchema>;

export const AGENT_PHASE_LABEL_TA: Readonly<Record<AgentPhase, string>> = {
  planning: 'AI திட்டமிடுகிறது',
  awaiting_plan_approval: 'திட்டம் உங்கள் அனுமதிக்காகக் காத்திருக்கிறது',
  executing: 'AI மாற்றங்களைத் தயாரிக்கிறது',
  awaiting_diff: 'மாற்றங்கள் (diff) உங்கள் அனுமதிக்காகக் காத்திருக்கின்றன',
  verifying: 'சோதனைகள் ஓடுகின்றன',
  done: 'முடிந்தது',
  stopped: 'நிறுத்தப்பட்டது',
};
