import { useCallback, useEffect, useRef } from 'react';

export default function useRefreshableRequest(load, { intervalMs = 0, enabled = true, visibleOnly = false } = {}) {
    const refreshRef = useRef(null);

    useEffect(() => {
        if (!enabled) return;
        let active = true;
        let current;

        async function refresh(initial = true, replace = true) {
            if (!active || (current && !replace)) return;
            current?.abort();
            const controller = new AbortController();
            current = controller;
            try {
                await load(controller.signal, initial);
            } finally {
                if (current === controller) current = undefined;
            }
        }

        refreshRef.current = refresh;
        queueMicrotask(() => refresh(true, false));
        const timer = intervalMs && setInterval(() => {
            if (!visibleOnly || !document.hidden) refresh(false, false);
        }, intervalMs);
        return () => {
            active = false;
            if (timer) clearInterval(timer);
            current?.abort();
            refreshRef.current = null;
        };
    }, [load, intervalMs, enabled, visibleOnly]);

    return useCallback((initial = true) => refreshRef.current?.(initial), []);
}
