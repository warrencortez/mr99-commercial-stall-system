import { useCallback, useState } from 'react';
import { authAPI } from '../api/endpoints';
import { isCanceledRequest, isRequestTimeout } from '../api/axiosConfig';
import useRefreshableRequest from '../hooks/useRefreshableRequest';
import { AuthContext, PORTAL_ACCESS_RESTRICTED } from './authSession';
import toast from 'react-hot-toast';

const restrictedMessage = 'Access Restricted: The Web Management Hub is reserved for Administrators only. Tenants must access the system via the Mobile App.';

function signInError(error, fallback) {
    if (isRequestTimeout(error)) return 'The request timed out. Please try again.';
    if (!error.response && (error.code === 'ERR_NETWORK' || error.request)) {
        return 'Cannot connect to the server. Please check your connection and try again.';
    }
    return error.response?.data?.message || fallback;
}

export const AuthProvider = ({ children }) => {
    const [user, setUser] = useState(null);
    const [token, setToken] = useState(() => localStorage.getItem('token'));
    const [checkedToken, setCheckedToken] = useState(null);
    const loading = Boolean(token && token !== checkedToken);

    const clearSession = useCallback(() => {
        localStorage.removeItem('token');
        localStorage.removeItem('user');
        setUser(null);
        setToken(null);
        setCheckedToken(null);
    }, []);

    const rejectPortalAccess = useCallback(() => {
        clearSession();
        toast.error(restrictedMessage, { id: 'portal-access-restricted' });
        return { success: false, code: PORTAL_ACCESS_RESTRICTED, message: restrictedMessage };
    }, [clearSession]);

    const startAdminSession = useCallback((account, sessionToken) => {
        if (account?.role !== 'admin') return rejectPortalAccess();
        localStorage.setItem('token', sessionToken);
        localStorage.setItem('user', JSON.stringify(account));
        setUser(account);
        setToken(sessionToken);
        return { success: true, user: account };
    }, [rejectPortalAccess]);

    useRefreshableRequest(useCallback(async signal => {
        if (!token) {
            if (!localStorage.getItem('token')) localStorage.removeItem('user');
            return;
        }
        // Restore the session using the database-backed API, not cached role/name data.
        try {
            const response = await authAPI.getMe(signal);
            if (signal.aborted || localStorage.getItem('token') !== token) return;
            const account = response.data?.data?.user;
            if (!account?.id) throw new Error('Invalid account');
            if (account.role !== 'admin') {
                rejectPortalAccess();
                return;
            }
            setUser(account);
            localStorage.setItem('user', JSON.stringify(account));
            setCheckedToken(token);
        } catch (error) {
            if (signal.aborted || isCanceledRequest(error)) return;
            const currentToken = localStorage.getItem('token');
            if (currentToken && currentToken !== token) return;
            clearSession();
        }
    }, [clearSession, rejectPortalAccess, token]));

    const login = async (email, password) => {
        try {
            const response = await authAPI.login({ email, password });
            const { user, token } = response.data.data;
            
            const result = startAdminSession(user, token);
            if (result.success) toast.success('Login successful. Welcome back.');
            return result;
        } catch (error) {
            if (error.response?.data?.code === PORTAL_ACCESS_RESTRICTED) return rejectPortalAccess();
            const message = signInError(error, 'Login failed. Please try again.');
            toast.error(message);
            return { success: false, message };
        }
    };

    const register = async (userData) => {
        try {
            const response = await authAPI.register(userData);
            const { user, token } = response.data.data;
            
            const result = startAdminSession(user, token);
            if (result.success) toast.success('Registration successful. Welcome to MR99 Commercial Stall Leasing.');
            return result;
        } catch (error) {
            const message = error.response?.data?.message || 'Registration failed. Please try again.';
            toast.error(message);
            return { success: false, message };
        }
    };

    const logout = () => {
        clearSession();
        toast.success('Logged out successfully.');
    };

    const updateUser = (updatedUser) => {
        setUser(updatedUser);
        localStorage.setItem('user', JSON.stringify(updatedUser));
    };

    const value = {
        user,
        token,
        loading,
        login,
        register,
        logout,
        updateUser,
        isAuthenticated: !!token && !!user,
        isAdmin: user?.role === 'admin',
        isStaff: user?.role === 'staff' || user?.role === 'admin',
        isTenant: user?.role === 'tenant',
    };

    return (
        <AuthContext.Provider value={value}>
            {children}
        </AuthContext.Provider>
    );
};
