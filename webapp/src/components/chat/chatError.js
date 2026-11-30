import { isRequestTimeout } from '../../api/axiosConfig';

export function chatError(error, fallback) {
    if (isRequestTimeout(error)) return 'The chat request timed out. Please try again.';
    if (!error.response && (error.code === 'ERR_NETWORK' || error.request)) {
        return 'Could not connect to chat. Check your connection and try again.';
    }
    return error.response?.data?.message || fallback;
}
