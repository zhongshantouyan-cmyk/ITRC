import { useEffect, useRef, useState } from 'react';
import { CLUB_TOOLS, findClubTool } from './club-tools-catalog';
import { HANDOFF_TOOLS, readHandoffMessage, validHandoffId } from './handoff';
import HandoffPractice, { HandoffResult } from './HandoffPractice';
import { humanError } from './ui';
import './club-tools.css';

export { CLUB_TOOLS } from './club-tools-catalog';

const isPreviewBuild = import.meta.env.VITE_CLUB_TOOLS_MODE === 'preview';

function PreviewNotice({ title, demo }) {
  return <div className="club-tools-notice" role="status">
    <strong>{demo ? '練習模式' : '預覽模式'}：{title}不連接正式資料</strong>
    <p>{demo ? '講師與公關可用虛構資料練習帶入活動、任務。財務與名單等工具請在正式工作台使用。' : '財務、名單與共用工具請在正式工作台使用。這裡不會載入可修改正式資料的工具。'}</p>
  </div>;
}

export function ToolDirectory({ onOpen, demo = false }) {
  return <section className="ops-panel club-tools-directory">
    <div className="ops-panel-heading"><div><h2>社團工具</h2><p className="ops-muted">選擇工具，直接在工作台中使用。</p></div></div>
    {(demo || isPreviewBuild) && <PreviewNotice title="社團工具" demo={demo} />}
    <div className="club-tools-grid">
      {CLUB_TOOLS.filter(tool => !tool.hidden).map(tool => <button key={tool.id} className="club-tool-card" type="button" disabled={(demo || isPreviewBuild) && !(demo && HANDOFF_TOOLS[tool.id])} onClick={() => {
        if ((demo || isPreviewBuild) && !(demo && HANDOFF_TOOLS[tool.id])) return;
        if (onOpen) onOpen(tool.id);
        else window.location.assign(demo ? `/ops-demo?tool=${tool.id}` : tool.workspacePath);
      }}>
        <span className="club-tool-group">{tool.group}</span>
        <strong>{tool.title}</strong><p>{tool.description}</p><span className="club-tool-open">{demo && HANDOFF_TOOLS[tool.id] ? '練習帶入 →' : '開啟工具 →'}</span>
      </button>)}
    </div>
  </section>;
}

export default function ToolFrame({ toolId, demo = false, onOpen, onHandoff, busy = false, sourceId = '' }) {
  const tool = findClubTool(toolId);
  const frame = useRef(null);
  const [generation, setGeneration] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [handoffState, setHandoffState] = useState(null);
  const onHandoffRef = useRef(onHandoff);
  onHandoffRef.current = onHandoff;
  const blocked = demo || isPreviewBuild;

  useEffect(() => { setLoaded(false); setHandoffState(null); }, [toolId, generation, sourceId]);
  useEffect(() => {
    if (blocked) return undefined;
    const navigate = event => {
      if (event.origin !== window.location.origin || event.source !== frame.current?.contentWindow || event.data?.type !== 'itrc-workspace:navigate') return;
      const next = findClubTool(event.data.toolId);
      if (next && !next.hidden) {
        if (onOpen) onOpen(next.id);
        else window.location.assign(next.workspacePath);
      } else if (event.data.view === 'tasks') window.location.assign(`/ops?view=tasks${event.data.source === 'legacy' ? '&source=legacy' : ''}`);
      else if (event.data.view === 'overview') window.location.assign('/ops');
    };
    window.addEventListener('message', navigate);
    return () => window.removeEventListener('message', navigate);
  }, [blocked, onOpen]);
  useEffect(() => {
    if (blocked || !HANDOFF_TOOLS[toolId]) return undefined;
    let active = true;
    const pending = new Set();
    const receive = async event => {
      const message = readHandoffMessage(event, { origin: window.location.origin, source: frame.current?.contentWindow, toolId });
      if (!message || pending.has(message.requestId)) return;
      pending.add(message.requestId);
      setHandoffState({ pending: true });
      let reply;
      try {
        if (!onHandoffRef.current) throw new Error('工作台尚未準備完成，請重新整理。');
        const response = await onHandoffRef.current(message.payload);
        const result = { record: { id: response.record.id, title: response.record.title, status: response.record.status }, targetKind: response.targetKind, created: response.created, alreadyLinked: response.alreadyLinked, warnings: response.warnings || [] };
        reply = { ok: true, result };
        if (active) setHandoffState({ result });
      } catch (issue) {
        const error = humanError(issue);
        reply = { ok: false, error };
        if (active) setHandoffState({ error });
      } finally { pending.delete(message.requestId); }
      if (active && event.source === frame.current?.contentWindow) event.source.postMessage({ type: 'itrc-workspace:handoff-result', requestId: message.requestId, ...reply }, window.location.origin);
    };
    window.addEventListener('message', receive);
    return () => { active = false; window.removeEventListener('message', receive); };
  }, [toolId, blocked, generation, sourceId]);

  if (!tool) return <ToolDirectory onOpen={onOpen} demo={demo} />;
  return <section className="ops-panel club-tool-panel" aria-label={tool.title}>
    <div className="club-tool-heading"><div><span className="ops-kicker">{tool.group}</span><h2>{tool.title}</h2><p>{tool.description}</p></div>
      {!blocked && <button type="button" className="ops-button quiet small" onClick={() => setGeneration(value => value + 1)}>重新載入</button>}
    </div>
    {blocked ? <><PreviewNotice title={tool.title} demo={demo} />{demo && HANDOFF_TOOLS[tool.id] && <HandoffPractice key={tool.id} toolId={tool.id} busy={busy} onHandoff={onHandoff} />}</> : <><HandoffResult {...handoffState} /><div className="club-tool-frame-shell">
      {!loaded && <p className="club-tool-loading" role="status">正在載入{tool.title}…</p>}
      <iframe key={`${tool.id}:${generation}:${sourceId}`} ref={frame} title={`${tool.title}操作區`} src={`${tool.path}?embedded=1${validHandoffId(sourceId) ? `&sourceId=${encodeURIComponent(sourceId)}` : ''}`} className="club-tool-frame" allow="clipboard-write" referrerPolicy="same-origin" onLoad={() => setLoaded(true)} />
    </div></>}
  </section>;
}
