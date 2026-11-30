import axios from 'axios';
import toast from 'react-hot-toast';

export const isCanceledRequest = error => axios.isCancel(error) || error?.code === 'ERR_CANCELED';
export const isRequestTimeout = error => ['ECONNABORTED', 'ETIMEDOUT'].includes(error?.code);

const desktop = import.meta.env.VITE_DESKTOP_MODE === 'true' && window.location.protocol === 'mr99:' && window.location.host === 'app';
export const apiBaseURL = desktop ? '/api/v1' : import.meta.env.VITE_API_URL || (import.meta.env.DEV ? 'http://localhost:5000/api/v1' : '');
export function attachmentURL(value) {
    if (!value) return '';
    if (/^https:\/\//i.test(value)) return value;
    if (value.startsWith('/uploads/') && apiBaseURL) return new URL(value, desktop ? window.location.href : apiBaseURL).href;
    return '';
}
const api = axios.create({
    baseURL: apiBaseURL,
    headers: {
        'Content-Type': 'application/json',
    },
    timeout: 15000,
});

// ==========================================================
// 1. REQUEST INTERCEPTOR
// ==========================================================
api.interceptors.request.use(
    (config) => {
        if (!apiBaseURL || (!desktop && !import.meta.env.DEV && !apiBaseURL.startsWith('https://'))) throw new Error('The secure API address is not configured.');
        const token = localStorage.getItem('token');
        if (token) {
            config.headers.Authorization = `Bearer ${token}`;
        }

        config.metadata = { startTime: new Date() };

        console.groupCollapsed(
            `%c[API REQ] %c${config.method?.toUpperCase()} %c${config.baseURL}${config.url}`,
            'color: #3b82f6; font-weight: bold;',
            'color: #8b5cf6; font-weight: bold;',
            'color: #64748b;'
        );
        console.log('Endpoint:', `${config.baseURL}${config.url}`);
        console.groupEnd();

        return config;
    },
    (error) => {
        if (isCanceledRequest(error)) return Promise.reject(error);
        console.error('[API REQUEST SETUP ERROR]:', error);
        return Promise.reject(error);
    }
);

// ==========================================================
// 2. RESPONSE INTERCEPTOR
// ==========================================================
api.interceptors.response.use(
    (response) => {
        const duration = response.config?.metadata?.startTime
            ? `${new Date() - response.config.metadata.startTime}ms`
            : '';

        console.log(
            `%c[API RES ${response.status}] %c${response.config.method?.toUpperCase()} %c${response.config.url} %c(${duration})`,
            'color: #10b981; font-weight: bold;',
            'color: #8b5cf6; font-weight: bold;',
            'color: #1e293b;',
            'color: #94a3b8; font-style: italic;'
        );

        return response;
    },
    (error) => {
        if (isCanceledRequest(error)) return Promise.reject(error);

        const duration = error.config?.metadata?.startTime
            ? `${new Date() - error.config.metadata.startTime}ms`
            : '';

        const status = error.response?.status;
        const chatRequest = /^\/(assistant|support)(?:[/?]|$)/.test(error.config?.url || '');
        const timedOut = !error.response && isRequestTimeout(error);
        const networkFailure = !error.response && (error.code === 'ERR_NETWORK' || Boolean(error.request));
        const kind = status ?? (timedOut ? 'TIMEOUT' : networkFailure ? 'NETWORK' : 'REQUEST');
        const serverMessage = error.response?.data?.message || error.message;
        const errorDetails = error.response?.data?.details || error.response?.data?.error || null;
        const endpoint = `${error.config?.method?.toUpperCase()} ${error.config?.url}`;

        console.group(
            `%c[API ERROR ${kind}] %c${endpoint} %c(${duration})`,
            'color: #ef4444; font-weight: bold; background: #fee2e2; padding: 2px 6px; border-radius: 4px;',
            'color: #8b5cf6; font-weight: bold;',
            'color: #94a3b8; font-style: italic;'
        );
        console.error('Error Message:', serverMessage);
        if (!desktop && !chatRequest && errorDetails) console.error('Diagnostic Details:', errorDetails);
        if (!desktop && !chatRequest && error.response?.data) console.log('Server Response Body:', error.response.data);
        console.groupEnd();

        // The sign-in screens own error feedback for these requests.
        if (error.config?.url === '/auth/login') return Promise.reject(error);
        // Chat displays its own request errors and still uses shared session expiry handling.
        if (chatRequest && status !== 401) return Promise.reject(error);

        if (timedOut) {
            toast.error('The request timed out. Please try again.', { id: 'request-timeout', duration: 6000 });
        } else if (networkFailure) {
            toast.error('Cannot connect to the server. Please check your connection and try again.', {
                id: 'net-err',
                duration: 6000
            });
        } else if (!error.response) {
            toast.error(serverMessage || 'Unable to send the request.');
        } else if (status === 401) {
            if (error.config?.url !== '/auth/change-password') {
                toast.error('Session Expired: Please log in again to continue.', { id: 'session-err' });
                localStorage.removeItem('token');
                localStorage.removeItem('user');
                setTimeout(() => {
                    window.location.href = '/login';
                }, 1000);
            }
        } else if (status === 403) {
            toast.error(`Access Denied: ${serverMessage || 'You do not have permission to perform this action.'}`);
        } else if (status === 404) {
            toast.error(`Not Found (404): ${serverMessage || 'Requested resource could not be found.'}`);
        } else if (status === 422 || status === 400) {
            toast.error(`Validation Error: ${serverMessage}`);
        } else if (status >= 500) {
            toast.error(`Server Error (${status}): ${serverMessage || 'Internal system error. Check backend console.'}`);
        }

        return Promise.reject(error);
    }
);

export default api;
