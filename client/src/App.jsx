import { BrowserRouter, Routes, Route, NavLink } from 'react-router-dom';
import Dashboard from './pages/Dashboard.jsx';
import NewClient from './pages/NewClient.jsx';
import ClientDetail from './pages/ClientDetail.jsx';
import TemplateRepository from './pages/TemplateRepository.jsx';
import AuditLog from './pages/AuditLog.jsx';

const navLinkClass = ({ isActive }) =>
  `px-3 py-2 rounded-md text-sm font-medium ${
    isActive ? 'bg-blue-900 text-white' : 'text-blue-100 hover:bg-blue-800 hover:text-white'
  }`;

export default function App() {
  return (
    <BrowserRouter>
      <div className="min-h-screen bg-slate-50">
        <header className="bg-blue-950 shadow">
          <div className="mx-auto max-w-6xl px-4 py-3 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <span className="text-white font-bold tracking-tight text-lg">DCO&#8209;DVP</span>
              <span className="hidden sm:inline text-blue-300 text-xs">
                Digital Client Onboarding &amp; Document Verification Platform
              </span>
            </div>
            <nav className="flex gap-1">
              <NavLink to="/" end className={navLinkClass}>
                Clients
              </NavLink>
              <NavLink to="/templates" className={navLinkClass}>
                Template Repository
              </NavLink>
              <NavLink to="/audit-log" className={navLinkClass}>
                Audit Log
              </NavLink>
            </nav>
          </div>
        </header>

        <main className="mx-auto max-w-6xl px-4 py-6">
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/clients/new" element={<NewClient />} />
            <Route path="/clients/:clientId" element={<ClientDetail />} />
            <Route path="/templates" element={<TemplateRepository />} />
            <Route path="/audit-log" element={<AuditLog />} />
          </Routes>
        </main>
      </div>
    </BrowserRouter>
  );
}
