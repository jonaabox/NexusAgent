import axios from 'axios'

export const apiClient = axios.create({
  baseURL: import.meta.env.VITE_API_URL ?? 'http://localhost:3002/api/v1',
  headers: { 'Content-Type': 'application/json' },
})

// Attach JWT from localStorage on every request
apiClient.interceptors.request.use((config) => {
  const token = localStorage.getItem('nexus_access_token')
  if (token) config.headers.Authorization = `Bearer ${token}`
  return config
})

// Auto-redirect on 401 — clears ALL auth state to break rehydration loops
let redirecting = false

apiClient.interceptors.response.use(
  (res) => res,
  (err) => {
    if (err.response?.status === 401 && !redirecting) {
      redirecting = true
      localStorage.removeItem('nexus_access_token')
      localStorage.removeItem('nexus-auth')   // Zustand persist key
      window.location.replace('/')            // SPA: no /login route exists
    }
    return Promise.reject(err)
  },
)