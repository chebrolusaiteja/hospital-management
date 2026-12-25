import { ArrowRight, CalendarCheck, ClipboardList, HeartPulse, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import type { User } from "@/types/hms";

interface LandingPageProps {
  user: User | null;
  onNavigate: (path: string) => void;
}

const ROLE_CARDS = [
  {
    role: "Patient",
    summary: "Book appointments, track live token position, view stored INR receipts, and browse hospital medicines.",
    action: "Open patient sign in",
    href: "/login?role=Patient",
  },
  {
    role: "Receptionist",
    summary: "Approve requests in FIFO order, issue tokens, route by specialist experience, and manage Emergency & OPD queues.",
    action: "Open receptionist sign in",
    href: "/login?role=Receptionist",
  },
  {
    role: "Doctor",
    summary: "Review vitals and allergy alerts, complete checkups, order labs or ICU shifts, and discharge beds in one click.",
    action: "Open doctor sign in",
    href: "/login?role=Doctor",
  },
  {
    role: "Admin",
    summary: "Approve staff and leave requests, manage wards, bulk-upload INR pharmacy catalogs, and audit daily treatment logs.",
    action: "Open admin sign in",
    href: "/login?role=Admin",
  },
];

export function LandingPage({ user, onNavigate }: LandingPageProps) {
  const portalPath = user ? `/${user.role.toLowerCase()}` : "/login";

  return (
    <div className="min-h-screen bg-bg-default text-text-primary">
      <header className="border-b border-border bg-bg-surface">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-md bg-accent text-on-accent">
              <HeartPulse className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
            </div>
            <div>
              <span className="font-mono text-base font-bold tracking-tight">MediCore HMS</span>
              <p className="text-xs text-text-muted">Clinical Operations &amp; Triage</p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => onNavigate("/queue-display")}>
              Waiting Hall Display
            </Button>
            {user ? (
              <Button type="button" size="sm" onClick={() => onNavigate(portalPath)}>
                Open {user.role} Portal
                <ArrowRight className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
              </Button>
            ) : (
              <>
                <Button type="button" variant="outline" size="sm" onClick={() => onNavigate("/login")}>
                  Sign in
                </Button>
                <Button type="button" size="sm" onClick={() => onNavigate("/register")}>
                  Create account
                </Button>
              </>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-12 px-4 py-8 sm:px-6 lg:py-12">
        <section className="grid grid-cols-1 gap-8 lg:grid-cols-12 lg:items-center">
          <div className="space-y-4 lg:col-span-7">
            <Badge variant="default">
              <ShieldCheck className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              Role-scoped hospital operations
            </Badge>
            <h1 className="text-3xl font-bold tracking-tight sm:text-4xl lg:text-5xl">
              Coordinated hospital intake, triage, and ward operations.
            </h1>
            <p className="max-w-prose text-base text-text-muted">
              MediCore HMS connects patient booking, receptionist token routing, doctor checkups, ICU transfers,
              and pharmacy catalogs on a single C-backed queue and PostgreSQL record.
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
              <CardTitle>Live Queue &amp; Clinical Flow</CardTitle>
              <CardDescription>Deterministic scheduling powered by C Min-Heap and Linked-List queues</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex items-center justify-between rounded-md border border-border bg-bg-muted p-3">
                <span className="flex items-center gap-2 text-sm font-medium">
                  <ClipboardList className="h-4 w-4 text-accent" strokeWidth={1.75} aria-hidden="true" />
                  Emergency Triage
                </span>
                <Badge variant="danger">Min-Heap Priority</Badge>
              </div>
              <div className="flex items-center justify-between rounded-md border border-border bg-bg-muted p-3">
                <span className="flex items-center gap-2 text-sm font-medium">
                  <CalendarCheck className="h-4 w-4 text-accent" strokeWidth={1.75} aria-hidden="true" />
                  OPD &amp; Token Routing
                </span>
                <Badge variant="success">FIFO Sequential</Badge>
              </div>
            </CardContent>
          </Card>
        </section>

        <section className="space-y-4">
          <h2 className="text-xl font-bold">Portals by Role</h2>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {ROLE_CARDS.map((item) => (
              <Card key={item.role}>
                <CardHeader>
                  <CardTitle>{item.role} Portal</CardTitle>
                  <CardDescription>{item.summary}</CardDescription>
                </CardHeader>
                <CardContent>
                  <Button type="button" variant="outline" size="sm" onClick={() => onNavigate(item.href)}>
                    {item.action}
                  </Button>
                </CardContent>
              </Card>
            ))}
          </div>
        </section>
      </main>

      <footer className="border-t border-border bg-bg-surface">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-4 py-6 text-sm text-text-muted sm:px-6">
          <span>MediCore HMS — Hospital Management System</span>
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
