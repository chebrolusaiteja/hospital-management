import { useEffect, useState } from "react";
import { ArrowLeft, RefreshCw } from "lucide-react";
import { BrandMark } from "@/components/BrandLogo";
import { SyncCountdownRing } from "@/components/MotionPrimitives";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState, ErrorRetryState, LoadingPanel } from "@/components/PortalShell";

interface QueueDisplayData {
  appointments: Array<{
    token_number: number;
    status: string;
    patient_name: string;
    doctor_name: string;
    specialization: string;
  }>;
  opd: Array<{ token: number; name: string }>;
}

export function QueueDisplayPage({ onNavigate }: { onNavigate: (path: string) => void }) {
  const [data, setData] = useState<QueueDisplayData | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [syncCycle, setSyncCycle] = useState(0);

  async function load() {
    try {
      const res = await api<QueueDisplayData>("/api/queue-display");
      setData(res);
      setError("");
      setSyncCycle((c) => c + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load waiting hall display.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    const es = new EventSource("/api/queue-stream");
    es.onmessage = () => {
      if (document.visibilityState === "visible") load();
    };
    const t = setInterval(() => {
      if (document.visibilityState === "visible") load();
    }, 30000);
    const onVis = () => {
      if (document.visibilityState === "visible") load();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      es.close();
      clearInterval(t);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);

  const serving = (data?.appointments || []).filter((a) => a.status === "In Checkup");
  const waiting = (data?.appointments || []).filter((a) => a.status === "Assigned");

  return (
    <div className="min-h-screen bg-bg-default px-4 py-6 sm:px-6">
      <div className="mx-auto max-w-6xl space-y-6">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center text-text-primary">
              <BrandMark className="h-9 w-9" />
            </div>
            <div>
              <h1 className="text-2xl font-bold tracking-tight">Live Waiting Hall Display</h1>
              <p className="flex items-center gap-1.5 text-xs text-text-muted">
                <SyncCountdownRing cycleKey={syncCycle} />
                <span>Live queue sync</span>
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={load}>
              <RefreshCw className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
              Refresh
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => onNavigate("/")}>
              <ArrowLeft className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
              Home
            </Button>
          </div>
        </header>

        <main className="space-y-6">

        {loading && <LoadingPanel />}
        {error && <ErrorRetryState message={error} onRetry={load} />}

        {data && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <Card className="lg:col-span-5">
              <CardHeader>
                <CardTitle>Now in Checkup</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {serving.length === 0 ? (
                  <EmptyState title="No active checkups" description="Patients called by doctors appear here immediately." />
                ) : (
                  serving.map((a) => (
                    <div key={a.token_number} className="motion-token-step flex items-center justify-between rounded-md border border-border bg-bg-muted p-4">
                      <div>
                        <p className="font-semibold">{a.patient_name}</p>
                        <p className="text-xs text-text-muted">
                          {a.doctor_name} · {a.specialization}
                        </p>
                      </div>
                      <Badge variant="success" className="tabular-num">Token #{a.token_number}</Badge>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>

            <Card className="lg:col-span-7">
              <CardHeader>
                <CardTitle>Next Waiting Tokens</CardTitle>
              </CardHeader>
              <CardContent>
                {waiting.length === 0 ? (
                  <EmptyState title="Queue is clear" description="Approved appointments waiting for a doctor appear here." />
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="text-end">Token</TableHead>
                        <TableHead>Patient</TableHead>
                        <TableHead>Doctor</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {waiting.map((a) => (
                        <TableRow key={a.token_number}>
                          <TableCell className="text-end font-mono font-semibold tabular-num">#{a.token_number}</TableCell>
                          <TableCell>{a.patient_name}</TableCell>
                          <TableCell>{a.doctor_name}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>

            <Card className="lg:col-span-12">
              <CardHeader>
                <CardTitle>Walk-In OPD</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-wrap gap-2">
                {data.opd.length === 0 ? (
                  <p className="text-sm text-text-muted">No walk-in OPD tokens waiting.</p>
                ) : (
                  data.opd.map((o, idx) => (
                    <Badge key={o.token} variant={idx === 0 ? "success" : "default"} className="tabular-num">
                      OPD #{o.token} · {o.name}
                    </Badge>
                  ))
                )}
              </CardContent>
            </Card>
          </div>
        )}
        </main>
      </div>
    </div>
  );
}
