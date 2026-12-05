import {
  REVIEW_SEVERITY_LABEL_TA,
  REVIEW_VERDICT_LABEL_TA,
  type AgentReview,
  type ReviewVerdict,
} from '@thiran/shared';
import { api } from '../api';
import { useResource } from '../useResource';

const TONE: Record<ReviewVerdict, string> = {
  ok: 'done',
  concerns: 'waiting',
  do_not_apply: 'failed',
};

/** Second-AI review of a proposed change. Advice for the owner, never a decision. */
export function ReviewCard({ review }: { review: AgentReview }) {
  return (
    <section className="card" aria-label="AI review">
      <h3>இரண்டாவது AI-இன் review</h3>
      {review.status === 'done' && review.verdict ? (
        <>
          <p className={`badge tone-${TONE[review.verdict]}`}>
            {REVIEW_VERDICT_LABEL_TA[review.verdict]}
          </p>
          {review.summary && <p className="pre">{review.summary}</p>}
          {review.findings.length > 0 && (
            <ol className="findings">
              {review.findings.map((f, i) => (
                <li key={i} className={`finding finding-${f.severity}`}>
                  <strong>{REVIEW_SEVERITY_LABEL_TA[f.severity]}</strong> ·{' '}
                  <code className="mono">
                    {f.path}
                    {f.line !== null && `:${f.line}`}
                  </code>
                  <div className="pre">{f.message}</div>
                </li>
              ))}
            </ol>
          )}
        </>
      ) : (
        <p className="muted">
          Review நடக்கவில்லை{review.reason ? ` (${review.reason})` : ''}. Diff-ஐ நீங்களே கவனமாகப்
          பாருங்கள்.
        </p>
      )}
      <small className="muted">
        இது இன்னொரு AI-இன் ஆலோசனை மட்டுமே; அதுவும் தவறலாம். அனுமதிக்கும் முடிவு உங்களுடையது, உண்மையான
        சரிபார்ப்பு உங்கள் tests மட்டுமே.
        {review.model && ` (${review.model})`}
      </small>
    </section>
  );
}

/** The review for one change set of a task, if there is one. */
export function TaskChangeReview({
  projectId,
  taskId,
  changeId,
}: {
  projectId: string;
  taskId: string;
  changeId: string;
}) {
  const [res] = useResource(`task-review:${taskId}:${changeId}`, () => api.listTasks(projectId));
  if (res.state !== 'ready') return null;
  const review = res.data.find((t) => t.id === taskId)?.agent?.review;
  return review && review.changeSetId === changeId ? <ReviewCard review={review} /> : null;
}
