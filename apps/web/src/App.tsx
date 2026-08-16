import { useState } from 'react'
import { Sidebar, type Page } from './components/layout/Sidebar'
import { DashboardPage }  from './pages/DashboardPage'
import { HitlPage }       from './pages/HitlPage'
import { useAuthStore }   from './store/useAuthStore'

// Lazy-loaded pages (adapted from DashboardAuto)
// AgentsPage, WorkflowsPage, ConnectorsPage, LogsPage are imported below
import { AgentsPage }     from './pages/AgentsPage'
import { WorkflowsPage }  from './pages/WorkflowsPage'
import { ChatPage }       from './pages/ChatPage'
import { ConnectorsPage } from './pages/ConnectorsPage'
import { LogsPage }       from './pages/LogsPage'
import { LoginPage }      from './pages/LoginPage'

export default function App() {
  const [activePage, setActivePage] = useState<Page>('dashboard')
  const user = useAuthStore((s) => s.user)

  if (!user) return <LoginPage />

  return (
    <div className="flex h-screen overflow-hidden bg-surface text-slate-100">
      <Sidebar activePage={activePage} onNavigate={setActivePage} />
      <main className="flex-1 overflow-y-auto">
        {activePage === 'dashboard'  && <DashboardPage />}
        {activePage === 'agents'     && <AgentsPage />}
        {activePage === 'workflows'  && <WorkflowsPage onNavigate={setActivePage} />}
        {activePage === 'chat'       && <ChatPage onNavigate={setActivePage} />}
        {activePage === 'hitl'       && <HitlPage />}
        {activePage === 'connectors' && <ConnectorsPage />}
        {activePage === 'logs'       && <LogsPage />}
      </main>
    </div>
  )
}