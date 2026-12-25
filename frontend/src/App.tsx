import { Suspense, lazy, useEffect, useState } from "react";
import { api, refreshCsrf } from "@/lib/api";
import { LoadingPanel, PermissionDeniedState } from "@/components/PortalShell";
import { PreLandingIntro, shouldShowPreLandingIntro } from "@/components/BrandLogo";
import { Button } from "@/components/ui/button";
import { LandingPage } from "@/pages/LandingPage";
import { DoctorInvitePage, LegalPage, LoginPage, RegisterPage, ResetPasswordPage } from "@/pages/AuthPages";
import type { Role, User } from "@/types/hms";

const QueueDisplayPage = lazy(() => import("@/pages/QueueDisplayPage").then((m) => ({ default: m.QueueDisplayPage })));
const PatientPortal = lazy(() => import("@/pages/PatientPortal").then((m) => ({ default: m.PatientPortal })));
const DoctorPortal = lazy(() => import("@/pages/DoctorPortal").then((m) => ({ default: m.DoctorPortal })));
const ReceptionistPortal = lazy(() => import("@/pages/ReceptionistPortal").then((m) => ({ default: m.ReceptionistPortal })));
const AdminPortal = lazy(() => import("@/pages/AdminPortal").then((m) => ({ default: m.AdminPortal })));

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
      <Suspense fallback={<div className="min-h-screen bg-bg-default p-6"><div className="mx-auto max-w-4xl"><LoadingPanel /></div></div>}>
        {requiredRole === "Patient" && <PatientPortal user={user} onLogout={handleLogout} />}
        {requiredRole === "Doctor" && <DoctorPortal user={user} onLogout={handleLogout} />}
        {requiredRole === "Receptionist" && (
          <ReceptionistPortal user={user} onLogout={handleLogout} onNavigate={navigate} />
        )}
        {requiredRole === "Admin" && <AdminPortal user={user} onLogout={handleLogout} />}
      </Suspense>
    );
  }

  return <LandingPage user={user} onNavigate={navigate} />;
}

export default App;
