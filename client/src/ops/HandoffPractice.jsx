import { useState } from 'react';
import { Link } from 'react-router-dom';
import { DEMO_HANDOFF_SOURCES, HANDOFF_TOOLS, handoffRequest, handoffSourceHref, handoffSummary, handoffTargetHref } from './handoff';
import { humanError } from './ui';

export function HandoffSourceLink({ record, demo = false }) {
  const href = handoffSourceHref(record, demo);
  return href ? <Link className="club-source-link" to={href}>{record.sourceKind === 'speaker_schedule' ? '查看講師排程' : '查看合作案件'} ↗</Link> : null;
}

export function HandoffResult({ result, error, pending = false, demo = false }) {
  const href = handoffTargetHref(result, demo);
  if (!result && !error && !pending) return null;
  return <div className={'club-handoff-result ' + (error ? 'error' : '')} role={error ? 'alert' : 'status'} aria-live="polite">
    <p>{pending ? '正在帶入，請稍候…' : error || handoffSummary(result)}</p>
    {!pending && !error && result?.record?.title && <strong>{result.record.title}</strong>}
    {!pending && !error && result?.warnings?.map((warning, index) => <p key={index} className="ops-muted">{warning}</p>)}
    {!pending && !error && href && <Link className="ops-button quiet small" to={href}>查看{result.targetKind === 'event' ? '活動' : '任務'} →</Link>}
  </div>;
}

export default function HandoffPractice({ toolId, busy = false, onHandoff }) {
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const source = DEMO_HANDOFF_SOURCES[toolId];
  const tool = HANDOFF_TOOLS[toolId];
  if (!source || !tool) return null;
  const send = async () => {
    if (pending || busy) return;
    setPending(true); setError(''); setResult(null);
    try { setResult(await onHandoff(handoffRequest(toolId, source.id))); }
    catch (issue) { setError(humanError(issue)); }
    finally { setPending(false); }
  };
  return <div className="club-handoff-practice">
    <p className="ops-muted">用這筆虛構資料練習。加入後可以在工作台接著編輯；重按會沿用同一筆。</p>
    <article className="club-handoff-example"><span className="ops-kicker">虛構來源</span><h3>{source.title}</h3><p>{source.detail}</p><button type="button" className="ops-button primary" disabled={busy || pending || !onHandoff} onClick={send}>{pending ? '帶入中…' : `加入${tool.label}`}</button></article>
    <HandoffResult result={result} error={error} pending={pending} demo />
  </div>;
}
