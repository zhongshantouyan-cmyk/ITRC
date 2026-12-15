import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter, useLocation } from 'react-router-dom'
import App from './App.jsx'
import { AuthProvider } from './context/AuthContext.jsx'
import './index.css'

function Entry() {
    const { pathname, search } = useLocation()
    const params = new URLSearchParams(search)
    // Keep the public exercise outside live auth. All operational deep links
    // continue through the original protected route, including login returns.
    if (/^\/ops\/?$/.test(pathname) && !['tool', 'view', 'event', 'task', 'source', 'sourceId'].some(k => params.has(k))) {
        return <iframe title="ITRC 幹部工作台試用版" src="/itrc-v2.html"
            style={{ position: 'fixed', inset: 0, border: 0, width: '100%', height: '100%', background: '#f4f6f8' }} />
    }
    return <AuthProvider><App /></AuthProvider>
}

ReactDOM.createRoot(document.getElementById('root')).render(
    <React.StrictMode>
        <BrowserRouter>
            <Entry />
        </BrowserRouter>
    </React.StrictMode>,
)
