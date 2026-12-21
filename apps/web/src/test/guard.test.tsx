import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { vi } from 'vitest';
import '../i18n';
import { RequireRole } from '../components/RequireRole';
import type { User } from '../api/types';

let current: { user: User | null; loading: boolean } = { user: null, loading: false };
vi.mock('../auth', async () => {
  const actual = await vi.importActual<typeof import('../auth')>('../auth');
  return { ...actual, useAuth: () => ({ ...current, login: vi.fn(), logout: vi.fn() }) };
});

const user = (role: User['role']): User => ({ id: '1', email: 'x@y.z', name: 'X', role, locale: 'en' });

function renderAt(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/login" element={<p>login page</p>} />
        <Route path="/rfqs" element={<p>rfq list</p>} />
        <Route path="/invitations" element={<p>invitations</p>} />
        <Route path="/approvals" element={<p>approvals</p>} />
        <Route element={<RequireRole roles={['buyer', 'manager']} />}><Route path="/suppliers" element={<p>suppliers page</p>} /></Route>
      </Routes>
    </MemoryRouter>,
  );
}

describe('RequireRole guard', () => {
  it('sends anonymous users to /login', () => {
    current = { user: null, loading: false };
    renderAt('/suppliers');
    expect(screen.getByText('login page')).toBeInTheDocument();
  });
  it('sends a supplier away from buyer screens to its own home', () => {
    current = { user: user('supplier'), loading: false };
    renderAt('/suppliers');
    expect(screen.getByText('invitations')).toBeInTheDocument();
    expect(screen.queryByText('suppliers page')).not.toBeInTheDocument();
  });
  it('lets an allowed role through', () => {
    current = { user: user('manager'), loading: false };
    renderAt('/suppliers');
    expect(screen.getByText('suppliers page')).toBeInTheDocument();
  });
});
