import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { FaArrowLeft, FaExpandAlt, FaHeadset, FaPaperPlane } from 'react-icons/fa';
import { Link } from 'react-router-dom';
import api, { isCanceledRequest } from '../../api/axiosConfig';
import { useAuth } from '../../context/authSession';
import { useSupport } from '../../context/supportContext';
import './SupportInbox.css';
import { chatError } from './chatError';

const statusName = { bot: 'Assistant', waiting: 'Waiting for an admin', live: 'Live conversation' };
function readThread(data, tenantId) {
    if (data?.success !== true || data.data?.tenant_id !== tenantId || !Array.isArray(data.data.messages)) {
        throw new Error('Missing conversation');
    }
    return data.data;
}

export default function SupportInbox({ compact = false }) {
    const { user } = useAuth();
    const { conversations, waitingCount, loading, error: inboxError, refresh } = useSupport();
    const [params, setParams] = useSearchParams();
    const [compactSelection, setCompactSelection] = useState('');
    const selected = compact ? compactSelection : params.get('tenant') || '';
    const [search, setSearch] = useState('');
    const [filter, setFilter] = useState('all');
    const [thread, setThread] = useState(null);
    const [draftEntry, setDraftEntry] = useState(null);
    const draft = draftEntry?.tenantId === selected ? draftEntry.text : '';
    const setDraft = text => setDraftEntry({ tenantId: selected, text });
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(null);
    const [loadError, setLoadError] = useState(null);
    const end = useRef(null);
    const current = useRef(selected);
    const mutation = useRef(null);
    const retry = useRef(null);
    useEffect(() => { current.current = selected; }, [selected]);
    useEffect(() => () => mutation.current?.abort(), []);
    const choose = id => { current.current = id; setThread(null); setDraftEntry(null); setError(null); if (compact) setCompactSelection(id); else setParams(id ? { tenant: id } : {}); };
    useEffect(() => {
        if (!selected) return;
        let active = true; let polling = false;
        const controller = new AbortController();
        async function load() {
            if (polling || document.hidden) return;
            polling = true;
            try {
                const { data } = await api.get(`/support/threads/${encodeURIComponent(selected)}?read=true`, { signal: controller.signal });
                const next = readThread(data, selected);
                if (active) { setThread(old => old?.tenant_id === selected && old.version > next.version ? old : next); setLoadError(null); }
            } catch (err) {
                if (active && !isCanceledRequest(err)) setLoadError({ tenantId: selected, message: chatError(err, 'Could not load this conversation. Retrying shortly…') });
            }
            finally { polling = false; }
        }
        load(); const interval = setInterval(load, 3000);
        document.addEventListener('visibilitychange', load);
        return () => { active = false; clearInterval(interval); controller.abort(); document.removeEventListener('visibilitychange', load); };
    }, [selected]);
    useEffect(() => { end.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, [thread?.messages.length, selected]);
    const activeThread = thread?.tenant_id === selected ? thread : null;
    const threadLoadError = loadError?.tenantId === selected ? loadError.message : '';
    const owned = activeThread?.status === 'live' && activeThread.assigned_to === user.id;
    async function update(kind, text) {
        if (!selected || mutation.current) return;
        const tenantId = selected;
        const controller = new AbortController();
        mutation.current = controller;
        setBusy(true); setError(null);
        try {
            let body;
            if (kind === 'messages') {
                const id = retry.current?.tenantId === tenantId && retry.current.text === text ? retry.current.id :
                    Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
                retry.current = { tenantId, text, id };
                body = { message: text, client_id: id };
            }
            const { data } = await api.post(`/support/threads/${encodeURIComponent(tenantId)}/${kind}`, body, { signal: controller.signal });
            if (controller.signal.aborted) return;
            const next = readThread(data, tenantId);
            if (body && !next.messages.some(message => message.client_id === body.client_id && message.sender_id === user.id)) {
                throw new Error('Missing message confirmation');
            }
            if (current.current === tenantId) {
                setThread(old => old?.tenant_id === tenantId && old.version > next.version ? old : next);
                if (kind === 'messages') { setDraft(''); retry.current = null; }
            }
            refresh();
        } catch (err) {
            if (!controller.signal.aborted && !isCanceledRequest(err) && current.current === tenantId) {
                setError({ tenantId, message: chatError(err, kind === 'messages' ? 'Message not confirmed. Your draft is ready to retry.' : 'The action failed. Please retry.') });
            }
        } finally {
            mutation.current = null;
            if (!controller.signal.aborted) setBusy(false);
        }
    }
    function send(event) {
        event.preventDefault();
        if (draft.trim() && owned) update('messages', draft.trim());
    }
    const items = conversations.filter(c => c.tenant_name.toLowerCase().includes(search.toLowerCase()) && (filter !== 'waiting' || c.status === 'waiting'));
    return <div className={`support-workspace ${compact ? 'support-compact' : ''}`}>
        {!compact && <div className="support-page-heading"><div><h3>Tenant conversations</h3><p>Read assistant history, respond to requests, and message a tenant.</p></div><span className="support-queue-count"><FaHeadset /> {waitingCount} waiting</span></div>}
        {inboxError && <div className="support-error" role="alert">{inboxError} <button onClick={refresh}>Retry</button></div>}
        <div className={`support-layout ${selected ? 'support-has-selection' : ''}`}>
            <aside className="support-contacts" aria-label="Tenant conversations">
                <div className="support-search"><input aria-label="Search tenant conversations" placeholder="Search tenants…" value={search} onChange={e => setSearch(e.target.value)} /><div className="support-filters"><button className={filter === 'all' ? 'active' : ''} onClick={() => setFilter('all')}>All tenants</button><button className={filter === 'waiting' ? 'active' : ''} onClick={() => setFilter('waiting')}>Waiting ({waitingCount})</button></div></div>
                <div className="support-contact-list">
                    {loading && <p className="support-empty">Loading conversations…</p>}
                    {!loading && !items.length && <p className="support-empty">No matching tenant accounts.</p>}
                    {items.map(c => <button key={c.tenant_id} className={`support-contact ${selected === c.tenant_id ? 'selected' : ''}`} onClick={() => choose(c.tenant_id)}>
                        <span className="support-contact-top"><strong>{c.tenant_name}</strong>{c.unread > 0 && <span className="support-unread">{c.unread}</span>}</span>
                        <span className={`support-status support-status-${c.status}`}>{statusName[c.status]}</span>
                        <span className="support-preview">{c.last_message}</span>
                    </button>)}
                </div>
            </aside>
            <section className="support-thread" aria-label="Selected tenant conversation">
                {!selected ? <div className="support-empty support-start"><FaHeadset size={36} /><h4>Your tenant inbox</h4><p>Select a tenant to see their conversation or start a live chat.</p></div> : <>
                    <header className="support-thread-header"><button className="support-back" onClick={() => choose('')} aria-label="Back to tenant list"><FaArrowLeft /></button><div><strong>{activeThread?.tenant_name || conversations.find(c => c.tenant_id === selected)?.tenant_name || (threadLoadError ? 'Conversation unavailable' : 'Loading…')}</strong><small>{activeThread ? statusName[activeThread.status] : threadLoadError ? 'Could not load conversation' : 'Loading conversation…'}{activeThread?.assigned_name ? ` · ${activeThread.assigned_name}` : ''}</small></div>{compact && <Link to={`/conversations?tenant=${encodeURIComponent(selected)}`} aria-label="Open full inbox"><FaExpandAlt /></Link>}</header>
                    {activeThread && <div className="support-actions">{owned ? <><span>You are replying as {user.name}</span><button disabled={busy} onClick={() => update('resume')}>Return to assistant</button></> : activeThread.status === 'live' ? <span>{activeThread.assigned_name} is handling this chat.</span> : <><span>{activeThread.status === 'waiting' ? 'This tenant is waiting for an administrator.' : 'Take over to send a personal message.'}</span><button disabled={busy} onClick={() => update('claim')}>{activeThread.status === 'waiting' ? 'Accept request' : 'Take over chat'}</button></>}</div>}
                    <div className="support-messages" role="log" aria-label="Conversation messages" aria-live="polite" aria-relevant="additions">
                        {!activeThread && !threadLoadError && <p className="support-empty">Loading conversation…</p>}
                        {activeThread?.messages.length === 0 && <p className="support-empty">No messages yet. Take over the chat to contact this tenant.</p>}
                        {activeThread?.messages.map(m => <div key={m.id} className={`support-message support-message-${m.sender_role}`}><span className="support-sender">{m.sender_role === 'assistant' ? 'Assistant' : m.sender_name}</span><div>{m.text}</div><time dateTime={m.created_at}>{new Date(m.created_at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</time></div>)}<div ref={end} />
                    </div>
                    {(error?.tenantId === selected || threadLoadError) && <div className="support-error" role="alert">{error?.tenantId === selected ? error.message : threadLoadError}</div>}
                    <form className="support-compose" onSubmit={send}><label className="visually-hidden" htmlFor={compact ? 'support-compact-message' : 'support-message'}>Message this tenant</label><textarea id={compact ? 'support-compact-message' : 'support-message'} value={draft} onChange={e => setDraft(e.target.value)} maxLength={1000} rows={2} disabled={!owned || busy} placeholder={owned ? 'Write a message to this tenant…' : 'Take over the chat to reply'} /><button type="submit" disabled={!owned || busy || !draft.trim()} aria-label="Send message to tenant"><FaPaperPlane /></button></form>
                </>}
            </section>
        </div>
    </div>;
}
