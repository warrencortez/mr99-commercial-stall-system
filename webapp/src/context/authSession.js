import { createContext, useContext } from 'react';

export const AuthContext = createContext();
export const useAuth = () => useContext(AuthContext);
export const PORTAL_ACCESS_RESTRICTED = 'PORTAL_ACCESS_RESTRICTED';
