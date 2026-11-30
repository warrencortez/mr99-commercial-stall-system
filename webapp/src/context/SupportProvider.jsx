import { useCallback, useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { useNavigate } from 'react-router-dom';
import api, { isCanceledRequest } from '../api/axiosConfig';
import { chatError } from '../components/chat/chatError';
import { SupportContext } from './supportContext';

export default function SupportProvider({ children }) {
    const [conversations, setConversations] = useState([]);
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(true);
    const inFlight = useRef(null);
    const mounted = useRef(false);
    const seenRequests = useRef(new Set());
    const navigate = useNavigate();
    const refresh = useCallback(async () => {
        if (inFlight.current) return;
        const request = new AbortController();
        inFlight.current = request;
        try {
            const { data } = await api.get('/support/inbox', { signal: request.signal });
            if (request.signal.aborted) return;
            if (data?.success !== true || !Array.isArray(data.data)) throw new Error('Missing inbox');
            setConversations(data.data); setError('');
            for (const item of data.data) {
                const key = `${item.tenant_id}:${item.requested_at}`;
                if (item.status === 'waiting' && !seenRequests.current.has(key)) {
                    seenRequests.current.add(key);
                    toast(t => <button className="support-toast" onClick={() => { toast.dismiss(t.id); navigate(`/conversations?tenant=${encodeURIComponent(item.tenant_id)}`); }}><strong>{item.tenant_name} requested a live agent</strong><span>Open conversation →</span></button>, { id: `support-${key}`, duration: 8000, icon: '💬' });
                }
            }
        } catch (err) {
            if (!request.signal.aborted && !isCanceledRequest(err)) setError(chatError(err, 'The tenant inbox could not be refreshed. Please retry.'));
        } finally {
            if (inFlight.current === request) inFlight.current = null;
            if (!request.signal.aborted) setLoading(false);
        }
    }, [navigate]);
    useEffect(() => {
        mounted.current = true;
        const initial = setTimeout(refresh, 0);
        const poll = setInterval(() => { if (!document.hidden) refresh(); }, 60000);
        const wake = () => { if (!document.hidden) refresh(); };
        document.addEventListener('visibilitychange', wake);
        return () => {
            mounted.current = false;
            inFlight.current?.abort();
            inFlight.current = null;
            clearTimeout(initial);
            clearInterval(poll);
            document.removeEventListener('visibilitychange', wake);
        };
    }, [refresh]);
    const waitingCount = conversations.filter(c => c.status === 'waiting').length;
    const unreadCount = conversations.reduce((n, c) => n + c.unread, 0);
    return <SupportContext.Provider value={{ conversations, waitingCount, unreadCount, loading, error, refresh }}>{children}</SupportContext.Provider>;
}
