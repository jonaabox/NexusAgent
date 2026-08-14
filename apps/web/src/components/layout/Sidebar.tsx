import { useAuthStore } from '../../store/useAuthStore'

export type Page = 'dashboard' | 'agents' | 'workflows' | 'chat' | 'hitl' | 'connectors' | 'logs' | 'settings'

interface SidebarProps {
  activePage: Page
  onNavigate: (page: Page) => void
}

const navItems: { id: Page; label: string; icon: string }[] = [
  { id: 'dashboard',  label: 'Dashboard',    icon: '⬡' },
  { id: 'agents',     label: 'Agentes',      icon: '◈' },
  { id: 'workflows',  label: 'Flujos',       icon: '⇢' },
  { id: 'chat',       label: 'Chat de prueba', icon: '◇' },
  { id: 'hitl',       label: 'Aprobaciones', icon: '◎' },
  { id: 'connectors', label: 'Conectores',   icon: '⊕' },
  { id: 'logs',       label: 'Logs',         icon: '≡' },
  { id: 'settings',   label: 'Config',       icon: '⚙' },
]

export function Sidebar({ activePage, onNavigate }: SidebarProps) {
  const user   = useAuthStore((s) => s.user)
  const logout = useAuthStore((s) => s.logout)

  const initials = user?.name
    ? user.name.split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase()
    : '?'

  return (
    <aside className="flex h-screen w-56 flex-col border-r border-surface-border bg-surface-card px-3 py-6">
      <div className="mb-8 px-3">
        <span className="text-lg font-bold tracking-tight text-white">
          Nexus<span className="text-brand-500">Agent</span>
        </span>
      </div>

      <nav className="flex flex-col gap-1">
        {navItems.map((item) => (
          <button
            key={item.id}
            onClick={() => onNavigate(item.id)}
            className={`flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors ${
              activePage === item.id
                ? 'bg-brand-500/10 text-brand-500'
                : 'text-slate-400 hover:bg-surface-hover hover:text-white'
            }`}
          >
            <span className="text-base">{item.icon}</span>
            {item.label}
          </button>
        ))}
      </nav>

      <div className="mt-auto space-y-2 px-1">
        {user && (
          <div className="flex items-center gap-2.5 rounded-lg p-2">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-brand-500/20 text-xs font-bold text-brand-400">
              {initials}
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-medium text-slate-300">{user.name}</p>
              <p className="truncate text-[10px] text-slate-600">{user.email}</p>
            </div>
          </div>
        )}
        <button
          onClick={logout}
          className="w-full rounded-lg px-3 py-2 text-left text-xs text-slate-500 hover:bg-surface-hover hover:text-slate-300"
        >
          Cerrar sesión
        </button>
      </div>
    </aside>
  )
}