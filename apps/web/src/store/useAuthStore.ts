import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { apiClient } from '../api/client'

interface AuthUser {
  id:       string
  name:     string
  email:    string
  role:     string
  tenantId: string
}

interface AuthState {
  user:        AuthUser | null
  accessToken: string | null
  login:       (email: string, password: string) => Promise<void>
  logout:      () => void
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      user:        null,
      accessToken: null,

      login: async (email, password) => {
        const { data } = await apiClient.post('/auth/login', { email, password })
        localStorage.setItem('nexus_access_token', data.accessToken)
        set({ user: data.user, accessToken: data.accessToken })
      },

      logout: () => {
        localStorage.removeItem('nexus_access_token')
        set({ user: null, accessToken: null })
      },
    }),
    { name: 'nexus-auth', partialize: (s) => ({ user: s.user, accessToken: s.accessToken }) },
  ),
)