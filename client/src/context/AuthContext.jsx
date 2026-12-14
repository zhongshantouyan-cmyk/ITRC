import { createContext, useContext, useState, useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { isOpsDemoPath, loadLiveAuth, observeAuthSession } from './live-auth';

const AuthContext = createContext(null);

const localOnly = async () => null;
const DEMO_AUTH = Object.freeze({ user: null, role: '', loading: false, isAdmin: false, login: localOnly, logout: localOnly });

function LiveAuthProvider({ children }) {
    const [{ user, loading }, setSession] = useState({ user: null, loading: true });
    useEffect(() => observeAuthSession({ onState: setSession }), []);
    const login = async () => {
        if (isOpsDemoPath(window.location.pathname)) return null;
        const client = await loadLiveAuth();
        return isOpsDemoPath(window.location.pathname) ? null : client.googleLogin();
    };
    const logout = async () => {
        if (isOpsDemoPath(window.location.pathname)) return null;
        const client = await loadLiveAuth();
        return isOpsDemoPath(window.location.pathname) ? null : client.logout();
    };
    const role = user?.role || '';

    return (
        <AuthContext.Provider value={{ user, role, loading, login, logout, isAdmin: !!role }}>
            {children}
        </AuthContext.Provider>
    );
}

export function AuthProvider({ children }) {
    const { pathname } = useLocation();
    // Unmount the live observer on entry. Returning to a live route starts a
    // fresh role check, without signing out or exposing the prior role meanwhile.
    if (isOpsDemoPath(pathname)) return <AuthContext.Provider value={DEMO_AUTH}>{children}</AuthContext.Provider>;
    return <LiveAuthProvider>{children}</LiveAuthProvider>;
}

export function useAuth() {
    return useContext(AuthContext);
}
