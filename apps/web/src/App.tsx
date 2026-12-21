import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { homeFor, useAuth } from './auth';
import { Layout } from './components/Layout';
import { RequireRole } from './components/RequireRole';
const Login = lazy(() => import('./pages/Login'));
const RfqList = lazy(() => import('./pages/RfqList'));
const RfqDetail = lazy(() => import('./pages/RfqDetail'));
const Approvals = lazy(() => import('./pages/Approvals'));
const Suppliers = lazy(() => import('./pages/Suppliers'));
const Audit = lazy(() => import('./pages/Audit'));
const Invitations = lazy(() => import('./pages/Invitations'));
const InvitationDetail = lazy(() => import('./pages/InvitationDetail'));

function Home() {
  const { user } = useAuth();
  return <Navigate to={user ? homeFor(user.role) : '/login'} replace />;
}

export default function App() {
  return (
    <Suspense fallback={<p role="status" className="center muted">…</p>}>
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route element={<RequireRole />}>
        <Route path="/" element={<Home />} />
        <Route element={<Layout />}>
          <Route element={<RequireRole roles={['buyer', 'manager']} />}>
            <Route path="/rfqs" element={<RfqList />} />
            <Route path="/rfqs/:id" element={<RfqDetail tab="quotes" />} />
            <Route path="/rfqs/:id/compare" element={<RfqDetail tab="compare" />} />
            <Route path="/rfqs/:id/viewer" element={<RfqDetail tab="viewer" />} />
            <Route path="/rfqs/:id/activity" element={<RfqDetail tab="activity" />} />
            <Route path="/approvals" element={<Approvals />} />
            <Route path="/suppliers" element={<Suppliers />} />
          </Route>
          <Route element={<RequireRole roles={['manager']} />}>
            <Route path="/audit" element={<Audit />} />
          </Route>
          <Route element={<RequireRole roles={['supplier']} />}>
            <Route path="/invitations" element={<Invitations />} />
            <Route path="/invitations/:rfqId" element={<InvitationDetail />} />
          </Route>
        </Route>
      </Route>
      <Route path="*" element={<Home />} />
    </Routes>
    </Suspense>
  );
}
