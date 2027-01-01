import { ArrowRight, BedDouble, CalendarCheck, ShieldCheck, Stethoscope, Tv, UserCheck, Users } from "lucide-react";
import { BrandLogo } from "@/components/BrandLogo";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { User } from "@/types/hms";

interface LandingPageProps {
  user: User | null;
  onNavigate: (path: string) => void;
}

const ROLE_CARDS = [
  {
    role: "Patient",
    icon: Users,
    summary: "Book appointments, track your live waiting token, view INR receipts, and upload past hospital records.",
    action: "Patient sign in",
    href: "/login?role=Patient",
  },
  {
    role: "Receptionist",
    icon: UserCheck,
    summary: "Approve bookings, issue OPD tokens, route patients to specialists, and manage Emergency & OPD intake.",
    action: "Receptionist sign in",
    href: "/login?role=Receptionist",
  },
  {
    role: "Doctor",
    icon: Stethoscope,
    summary: "Review vitals and allergy alerts, complete checkups, order labs or ICU shifts, and discharge beds.",
    action: "Doctor sign in",
    href: "/login?role=Doctor",
  },
  {
    role: "Admin",
    icon: ShieldCheck,
    summary: "Monitor patient checkups, approve staff and leave requests, manage wards, and maintain pharmacy stock.",
    action: "Admin sign in",
    href: "/login?role=Admin",
  },
];

export function LandingPage({ user, onNavigate }: LandingPageProps) {
  const portalPath = user ? `/${user.role.toLowerCase()}` : "/login";

  return (
    <div className="flex min-h-screen flex-col bg-bg-default text-text-primary">
      <header className="border-b border-border bg-bg-surface">
        <div className="flex w-full flex-wrap items-center justify-between gap-2 px-3 py-3 sm:px-6 sm:py-4 lg:px-8">
          <BrandLogo />

          <div className="flex items-center gap-1.5 sm:gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label="Waiting Hall Display"
              className="px-2.5 sm:px-3"
              onClick={() => onNavigate("/queue-display")}
            >
              <Tv className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
              <span className="hidden sm:inline">Waiting Hall Display</span>
            </Button>
            {user ? (
              <Button type="button" size="sm" className="px-2.5 sm:px-3" onClick={() => onNavigate(portalPath)}>
                Open {user.role} Portal
                <ArrowRight className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
              </Button>
            ) : (
              <>
                <Button type="button" variant="outline" size="sm" className="px-2.5 sm:px-3" onClick={() => onNavigate("/login")}>
                  Sign in
                </Button>
                <Button type="button" size="sm" className="px-2.5 sm:px-3" onClick={() => onNavigate("/register")}>
                  Create account
                </Button>
              </>
            )}
          </div>
        </div>
      </header>

      <main className="w-full flex-1 space-y-12 px-4 py-8 sm:px-6 lg:px-8 lg:py-12">
        <section className="grid grid-cols-1 gap-8 lg:grid-cols-12 lg:items-center">
          <div className="space-y-4 lg:col-span-7">
            <p className="text-xs font-semibold uppercase tracking-wider text-text-muted">
              Clinical Hospital Operations
            </p>
            <h1 className="text-3xl font-bold tracking-tight sm:text-4xl lg:text-5xl">
              Coordinated patient intake, checkups, and ward care.
            </h1>
            <p className="max-w-2xl text-base text-text-muted">
              Anshinkan connects appointment booking, front-desk token routing, doctor checkups, ICU transfers,
              and pharmacy catalogs in one unified hospital system.
            </p>
            <div className="flex flex-wrap gap-3 pt-2">
              <Button type="button" size="lg" onClick={() => onNavigate(user ? portalPath : "/login")}>
                {user ? `Continue as ${user.role}` : "Sign in to portal"}
                <ArrowRight className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
              </Button>
              <Button type="button" variant="outline" size="lg" onClick={() => onNavigate("/register")}>
                Register as patient or staff
              </Button>
            </div>
          </div>

          <Card className="lg:col-span-5">
            <CardHeader>
              <CardTitle>Care Coordination Flow</CardTitle>
              <CardDescription>Real-time handoffs from arrival to discharge</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex items-start gap-3 rounded-md border border-border bg-bg-muted p-3">
                <CalendarCheck className="mt-0.5 h-4 w-4 shrink-0 text-text-primary" strokeWidth={1.75} aria-hidden="true" />
                <div>
                  <p className="text-sm font-medium">1. Intake &amp; Token Routing</p>
                  <p className="text-xs text-text-muted">Front-desk approves requests, assigns OPD tokens, and notifies patients.</p>
                </div>
              </div>
              <div className="flex items-start gap-3 rounded-md border border-border bg-bg-muted p-3">
                <Stethoscope className="mt-0.5 h-4 w-4 shrink-0 text-text-primary" strokeWidth={1.75} aria-hidden="true" />
                <div>
                  <p className="text-sm font-medium">2. Clinical Checkup &amp; Labs</p>
                  <p className="text-xs text-text-muted">Doctors review allergies, record prescriptions, and complete visits.</p>
                </div>
              </div>
              <div className="flex items-start gap-3 rounded-md border border-border bg-bg-muted p-3">
                <BedDouble className="mt-0.5 h-4 w-4 shrink-0 text-text-primary" strokeWidth={1.75} aria-hidden="true" />
                <div>
                  <p className="text-sm font-medium">3. ICU Transfers &amp; Discharge</p>
                  <p className="text-xs text-text-muted">Live ward bed tracking across ICU, General, and Emergency.</p>
                </div>
              </div>
            </CardContent>
          </Card>
        </section>

        <section className="space-y-4">
          <div className="flex items-baseline justify-between">
            <h2 className="text-xl font-bold">Portals by Role</h2>
            <span className="text-xs text-text-muted">Select your workspace to sign in</span>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {ROLE_CARDS.map((item) => {
              const Icon = item.icon;
              return (
                <Card key={item.role} className="flex flex-col justify-between">
                  <CardHeader>
                    <div className="mb-2 flex h-9 w-9 items-center justify-center rounded-md border border-border bg-bg-muted">
                      <Icon className="h-4 w-4 text-text-primary" strokeWidth={1.75} aria-hidden="true" />
                    </div>
                    <CardTitle>{item.role} Portal</CardTitle>
                    <CardDescription>{item.summary}</CardDescription>
                  </CardHeader>
                  <CardContent>
                    <Button type="button" variant="outline" size="sm" className="w-full justify-between" onClick={() => onNavigate(item.href)}>
                      <span>{item.action}</span>
                      <ArrowRight className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                    </Button>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </section>
      </main>

      <footer className="border-t border-border bg-bg-surface">
        <div className="flex w-full flex-wrap items-center justify-between gap-4 px-4 py-6 text-sm text-text-muted sm:px-6 lg:px-8">
          <span>Anshinkan — Clinical Hospital Operations</span>
          <div className="flex items-center gap-4">
            <Button type="button" variant="link" onClick={() => onNavigate("/privacy")}>
              Privacy Policy
            </Button>
            <Button type="button" variant="link" onClick={() => onNavigate("/terms")}>
              Terms of Service
            </Button>
          </div>
        </div>
      </footer>
    </div>
  );
}
