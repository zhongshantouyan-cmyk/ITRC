import axios from 'axios';
import { attachRequestAuth } from './context/live-auth';

const api = axios.create({
    baseURL: import.meta.env.VITE_API_URL || '/api',
});

// 工作台可單獨使用同來源代理；官網 CMS 仍沿用原本的 API 設定。
export const opsApi = axios.create({
    baseURL: import.meta.env.VITE_OPS_API_URL || import.meta.env.VITE_API_URL || '/api',
});

// 帶上 Firebase ID token；過渡期若尚未以 Firebase 登入，退回舊的 localStorage token。
api.interceptors.request.use(config => attachRequestAuth(config));
opsApi.interceptors.request.use(config => attachRequestAuth(config));

export default api;
