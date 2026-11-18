import { Suspense, lazy, type ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './hooks/useAuth';
import { AppShell } from './components/AppShell';
import { PageLoading } from './components/ui/PageState';
import Landing from './pages/Landing';
import AuthPage from './pages/AuthPage';
import Bookshelf from './pages/Bookshelf';
import Settings from './pages/Settings';
import CompliancePage from './pages/CompliancePage';
import ForgotPassword from './pages/ForgotPassword';
import ResetPassword from './pages/ResetPassword';
import VerifyEmail from './pages/VerifyEmail';
import NotFound from './pages/NotFound';
import { LegalPage } from './pages/LegalPage';

// 重页面按路由懒加载：书架首屏不必再下载建书向导 / 工作台 / 图表库的代码
const NewBook = lazy(() => import('./pages/NewBook'));
const BookDetailPage = lazy(() => import('./pages/BookDetailPage'));
const Workbench = lazy(() => import('./pages/Workbench'));
const MetricsPage = lazy(() => import('./pages/MetricsPage'));
const MemoryPage = lazy(() => import('./pages/MemoryPage'));
const StoryGraphPage = lazy(() => import('./pages/StoryGraphPage'));

function Protected({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) {
    return (
      <div className="flex h-screen items-center justify-center">
        <div className="flex items-center gap-3 text-sm text-ink-soft">
          <span className="h-2 w-2 animate-pulse rounded-full bg-teal-500" />
          正在打开工作台
        </div>
      </div>
    );
  }
  if (!user) {
    return (
      <Navigate
        to="/login"
        replace
        state={{ from: `${location.pathname}${location.search}` }}
      />
    );
  }
  return <>{children}</>;
}

export default function App() {
  return (
    <AuthProvider>
      <Suspense fallback={<div className="mx-auto max-w-6xl px-6 py-10"><PageLoading label="正在打开页面" /></div>}>
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/login" element={<AuthPage mode="login" />} />
        <Route path="/register" element={<AuthPage mode="register" />} />
        <Route path="/forgot-password" element={<ForgotPassword />} />
        <Route path="/reset-password" element={<ResetPassword />} />
        <Route path="/verify-email" element={<VerifyEmail />} />
        <Route path="/terms" element={<LegalPage kind="terms" />} />
        <Route path="/privacy" element={<LegalPage kind="privacy" />} />
        <Route path="/content-policy" element={<LegalPage kind="content" />} />
        <Route
          path="/app"
          element={(
            <Protected>
              <AppShell />
            </Protected>
          )}
        >
          <Route index element={<Bookshelf />} />
          <Route path="books/new" element={<NewBook />} />
          <Route path="books/:id" element={<BookDetailPage />} />
          <Route path="books/:id/metrics" element={<MetricsPage />} />
          <Route path="books/:id/memory" element={<MemoryPage />} />
          <Route path="books/:id/story" element={<StoryGraphPage />} />
          <Route path="chapters/:id" element={<Workbench />} />
          <Route path="settings" element={<Settings />} />
          <Route path="compliance" element={<CompliancePage />} />
          <Route path="*" element={<NotFound />} />
        </Route>
        <Route path="*" element={<NotFound />} />
      </Routes>
      </Suspense>
    </AuthProvider>
  );
}
