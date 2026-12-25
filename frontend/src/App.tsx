import { Component, Suspense, lazy, useEffect, useState, type ReactNode } from "react";
import { api, refreshCsrf } from "@/lib/api";
import { LoadingPanel, PermissionDeniedState } from "@/components/PortalShell";
import { PreLandingIntro, shouldShowPreLandingIntro } from "@/components/BrandLogo";
import { Button } from "@/components/ui/button";
import { LandingPage } from "@/pages/LandingPage";
import { DoctorInvitePage, LegalPage, LoginPage, RegisterPage, ResetPasswordPage } from "@/pages/AuthPages";
import type { Role, User } from "@/types/hms";

function lazyWithRetry<T extends Record<string, unknown>>(
  importer: () => Promise<T>,
  pick: (m: T) => React.ComponentType<any>,
) {
  return lazy(async () => {
    try {
      const mod = await importer();
      sessionStorage.removeItem("anshinkan_chunk_retry");
      return { default: pick(mod) };
    } catch (err) {
      if (!sessionStorage.getItem("anshinkan_chunk_retry")) {
        sessionStorage.setItem("anshinkan_chunk_retry", "1");
        window.location.reload();
        return new Promise<never>(() => {});
      }
      throw err;
    }
  });
}

class PortalErrorBoundary extends Component<{ children: ReactNode }, { hasError: boolean }> {
  state = { hasError: false };
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-bg-default p-6 flex items-center justify-center">
          <div className="max-w-md space-y-3 text-center">
            <p className="text-base font-semibold text-text-primary">A new version was deployed.</p>
            <p className="text-sm text-text-muted">Please reload to load the latest portal.</p>
            <Button type="button" onClick={() => { sessionStorage.removeItem("anshinkan_chunk_retry"); window.location.reload(); }}>
              Reload Page
            </Button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const QueueDisplayPage = lazyWithRetry(() => import("@/pages/QueueDisplayPage"), (m) => m.QueueDisplayPage);
const PatientPortal = lazyWithRetry(() => import("@/pages/PatientPortal"), (m) => m.PatientPortal);
const DoctorPortal = lazyWithRetry(() => import("@/pages/DoctorPortal"), (m) => m.DoctorPortal);
const ReceptionistPortal = lazyWithRetry(() => import("@/pages/ReceptionistPortal"), (m) => m.ReceptionistPortal);
const AdminPortal = lazyWithRetry(() => import("@/pages/AdminPortal"), (m) => m.AdminPortal);

export function App() {
  const [path, setPath] = useState(window.location.pathname + window.location.search);
  const [user, setUser] = useState<User | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [showIntro, setShowIntro] = useState(() => shouldShowPreLandingIntro());

  useEffect(() => {
    const onPop = () => setPath(window.location.pathname + window.location.search);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    api<{ user: User }>("/api/me")
      .then((res) => setUser(res.user))
      .catch(() => setUser(null))
      .finally(() => setCheckingAuth(false));
  }, []);

  function navigate(nextPath: string) {
    if (nextPath !== path) {
      window.history.pushState({}, "", nextPath);
      setPath(nextPath);
    }
  }

  async function handleLogout() {
    try {
      await api("/api/logout", { method: "POST" });
    } finally {
      setUser(null);
      await refreshCsrf("/login");
      navigate("/login");
    }
  }

  const [pathname, searchStr] = path.split("?");
  const params = new URLSearchParams(searchStr || "");

  if (checkingAuth && ["/patient", "/doctor", "/receptionist", "/admin"].includes(pathname)) {
    return (
      <div className="min-h-screen bg-bg-default p-6">
        <div className="mx-auto max-w-4xl">
          <LoadingPanel />
        </div>
      </div>
    );
  }

  if (pathname === "/") {
    return (
      <>
        {showIntro && <PreLandingIntro onComplete={() => setShowIntro(false)} />}
        <LandingPage user={user} onNavigate={navigate} />
      </>
    );
  }
  if (pathname === "/login") {
    return (
      <LoginPage
        initialRole={params.get("role") || undefined}
        onSuccess={(u, redir) => {
          setUser(u);
          navigate(redir);
        }}
        onNavigate={navigate}
      />
    );
  }
  if (pathname === "/register") return <RegisterPage onNavigate={navigate} />;
  if (pathname === "/reset-password") {
    return <ResetPasswordPage token={params.get("token") || ""} onNavigate={navigate} />;
  }
  if (pathname === "/doctor-invite") {
    return (
      <DoctorInvitePage
        token={params.get("token") || ""}
        initialAction={params.get("action") || "accept"}
        onNavigate={navigate}
      />
    );
  }
  if (pathname === "/privacy") return <LegalPage kind="privacy" onNavigate={navigate} />;
  if (pathname === "/terms") return <LegalPage kind="terms" onNavigate={navigate} />;
  if (pathname === "/queue-display") {
    return (
      <Suspense fallback={<div className="min-h-screen bg-bg-default p-6"><div className="mx-auto max-w-4xl"><LoadingPanel /></div></div>}>
        <QueueDisplayPage onNavigate={navigate} />
      </Suspense>
    );
  }

  const roleRouteMap: Record<string, Role> = {
    "/patient": "Patient",
    "/doctor": "Doctor",
    "/receptionist": "Receptionist",
    "/admin": "Admin",
  };

  const requiredRole = roleRouteMap[pathname];
  if (requiredRole) {
    if (!user) {
      return (
        <LoginPage
          initialRole={requiredRole}
          onSuccess={(u, redir) => {
            setUser(u);
            navigate(redir);
          }}
          onNavigate={navigate}
        />
      );
    }
    if (user.role !== requiredRole) {
      return (
        <div className="min-h-screen bg-bg-default p-6">
          <div className="mx-auto max-w-lg space-y-4">
            <PermissionDeniedState role={requiredRole} />
            <Button type="button" onClick={() => navigate(`/${user.role.toLowerCase()}`)}>
              Go to {user.role} Portal
            </Button>
          </div>
        </div>
      );
    }
    return (
      <PortalErrorBoundary>
        <Suspense fallback={<div className="min-h-screen bg-bg-default p-6"><div className="mx-auto max-w-4xl"><LoadingPanel /></div></div>}>
          {requiredRole === "Patient" && <PatientPortal user={user} onLogout={handleLogout} />}
          {requiredRole === "Doctor" && <DoctorPortal user={user} onLogout={handleLogout} />}
          {requiredRole === "Receptionist" && (
            <ReceptionistPortal user={user} onLogout={handleLogout} onNavigate={navigate} />
          )}
          {requiredRole === "Admin" && <AdminPortal user={user} onLogout={handleLogout} />}
        </Suspense>
      </PortalErrorBoundary>
    );
  }

  return <LandingPage user={user} onNavigate={navigate} />;
}

export default App;
