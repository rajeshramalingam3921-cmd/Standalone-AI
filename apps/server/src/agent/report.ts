import {
  REVIEW_VERDICT_LABEL_TA,
  RUN_STATUS_LABEL_TA,
  type TaskGitState,
  type ChangeSetView,
  type Task,
  type TaskAgentState,
} from '@thiran/shared';

/**
 * Final report in Tamil, assembled from recorded facts only (plan, diff stats,
 * check results). The model's own summary is quoted and labelled as such.
 */
export function buildReport(
  task: Task,
  agent: TaskAgentState,
  outcome: 'completed' | 'needs_attention' | 'failed',
  reason: string,
  change: ChangeSetView | null,
  maxAttempts: number,
): string {
  const lines: string[] = [];
  const head = { completed: '✅ முடிந்தது', needs_attention: '⚠️ கவனம் தேவை', failed: '❌ தோல்வி' }[
    outcome
  ];
  lines.push(`# அறிக்கை: ${task.title}`, '', `**முடிவு:** ${head} — ${reason}`, '');
  lines.push(`**முயற்சி:** ${agent.attempts} / ${maxAttempts}`, '');
  if (agent.plan) {
    lines.push('## அனுமதிக்கப்பட்ட திட்டம்', agent.plan.summary, '');
    agent.plan.steps.forEach((s, i) => lines.push(`${i + 1}. ${s}`));
    lines.push('');
  }
  if (change) {
    lines.push('## மாற்றப்பட்ட files');
    for (const f of change.files) {
      lines.push(
        `- \`${f.path}\` ${f.action === 'create' ? '(புதியது) ' : ''}+${f.additions} −${f.deletions}`,
      );
    }
    lines.push('');
  }
  if (agent.review) {
    const r = agent.review;
    lines.push('## AI review (ஆலோசனை மட்டும், சரிபார்ப்பு அல்ல)');
    if (r.status === 'done' && r.verdict) {
      lines.push(`- ${REVIEW_VERDICT_LABEL_TA[r.verdict]}`);
      const high = r.findings.filter((f) => f.severity === 'high').length;
      if (r.findings.length) lines.push(`- ${r.findings.length} குறிப்புகள் (${high} கடுமையானவை)`);
    } else {
      lines.push(`- Review நடக்கவில்லை${r.reason ? `: ${r.reason}` : ''}`);
    }
    lines.push('');
  }
  if (agent.git) lines.push(...gitSection(agent.git, outcome === 'completed'), '');
  lines.push('## சோதனைகள்');
  if (agent.checks.length === 0) lines.push('- எந்தச் சோதனையும் ஓடவில்லை.');
  for (const c of agent.checks) {
    lines.push(
      `- ${c.name}: ${RUN_STATUS_LABEL_TA[c.status]}${c.exitCode !== null ? ` (exit ${c.exitCode})` : ''}`,
    );
  }
  lines.push('');
  if (agent.summary) lines.push('## AI-இன் சொந்தக் குறிப்பு (சரிபார்க்கப்படாதது)', agent.summary, '');
  lines.push(
    `_Tokens: ${agent.usage.inputTokens.toLocaleString('en')} input, ${agent.usage.outputTokens.toLocaleString('en')} output._`,
  );
  return lines.join('\n');
}

/** The report's Git block. Rebuilt in place when the branch is merged later. */
export function gitSection(g: TaskGitState, completed: boolean): string[] {
  const lines = ['## Git', `- Branch: \`${g.branch}\` (\`${g.baseBranch}\`-இலிருந்து)`];
  for (const c of g.commits.slice(-5)) {
    lines.push(`- Commit \`${c.sha.slice(0, 10)}\`${c.kind === 'revert' ? ' (திரும்பப் பெறல்)' : ''}`);
  }
  lines.push(
    g.merged
      ? `- \`${g.merged.into}\`-இல் merge செய்யப்பட்டது (\`${g.merged.commit.slice(0, 10)}\`)`
      : completed
        ? `- இன்னும் merge செய்யப்படவில்லை. Task பக்கத்தில் \`${g.baseBranch}\`-இல் merge செய்யலாம்.`
        : '- Merge செய்யப்படவில்லை (சோதனைகள் வெற்றி பெற்றால் மட்டுமே merge அனுமதி).',
  );
  return lines;
}
