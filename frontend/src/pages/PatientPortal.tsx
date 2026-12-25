import React, { useEffect, useState } from "react";
import { Calendar, FileText, FileUp, Pill, Printer, RefreshCw, Star, Tv, User as UserIcon } from "lucide-react";
import { SyncCountdownRing } from "@/components/MotionPrimitives";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Label, Select, Textarea } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  EmptyState,
  ErrorRetryState,
  LoadingPanel,
  PortalShell,
  StatusBadge,
  TruncatedText,
  type ToastMessage,
} from "@/components/PortalShell";
import type { Appointment, ExternalRecord, FamilyMember, InventoryItem, Patient, User } from "@/types/hms";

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

interface PatientMeResponse {
  patient: Patient;
  family: FamilyMember[];
  appointments: Appointment[];
  opd_status: { token: number; ahead: number } | null;
  assigned_bed: { bed_number: string; ward: string } | null;
}

export function PatientPortal({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [tab, setTab] = useState("appointments");
  const [data, setData] = useState<PatientMeResponse | null>(null);
  const [queueData, setQueueData] = useState<QueueDisplayData | null>(null);
  const [syncCycle, setSyncCycle] = useState(0);
  const [catalog, setCatalog] = useState<InventoryItem[]>([]);
  const [extRecords, setExtRecords] = useState<ExternalRecord[]>([]);
  const [extHosp, setExtHosp] = useState("");
  const [extDate, setExtDate] = useState(new Date().toISOString().slice(0, 10));
  const [extDoc, setExtDoc] = useState("");
  const [extType, setExtType] = useState("Receipt");
  const [extAmount, setExtAmount] = useState("");
  const [extNotes, setExtNotes] = useState("");
  const [extFileName, setExtFileName] = useState("");
  const [extFileData, setExtFileData] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<ToastMessage | null>(null);

  const [filter, setFilter] = useState<"all" | "upcoming" | "completed" | "unpaid" | "labs" | "paid">("all");
  const [pharmQuery, setPharmQuery] = useState("");

  // Booking form
  const [familyId, setFamilyId] = useState("");
  const [name, setName] = useState("");
  const [age, setAge] = useState("");
  const [gender, setGender] = useState("Male");
  const [phone, setPhone] = useState("");
  const [bloodGroup, setBloodGroup] = useState("");
  const [allergies, setAllergies] = useState("");
  const [apptDate, setApptDate] = useState(new Date().toISOString().slice(0, 10));
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // Profile form
  const [profAge, setProfAge] = useState("");
  const [profPhone, setProfPhone] = useState("");
  const [profDisease, setProfDisease] = useState("");

  // Family form
  const [fmName, setFmName] = useState("");
  const [fmRel, setFmRel] = useState("Parent");
  const [fmAge, setFmAge] = useState("");
  const [fmGender, setFmGender] = useState("Male");
  const [fmPhone, setFmPhone] = useState("");

  // Modals
  const [reschedAppt, setReschedAppt] = useState<Appointment | null>(null);
  const [reschedDate, setReschedDate] = useState("");
  const [receiptAppt, setReceiptAppt] = useState<Appointment | null>(null);
  const [feedbackAppt, setFeedbackAppt] = useState<Appointment | null>(null);
  const [confirmDelExt, setConfirmDelExt] = useState<ExternalRecord | null>(null);
  const [fbRating, setFbRating] = useState("5");
  const [fbComment, setFbComment] = useState("");

  function notify(text: string, variant: "success" | "error" = "success") {
    setToast({ id: Date.now(), text, variant });
  }

  async function loadAll() {
    try {
      const [meRes, catRes, qRes, extRes] = await Promise.all([
        api<PatientMeResponse>("/api/patient/me"),
        api<InventoryItem[]>("/api/patient/pharmacy"),
        api<QueueDisplayData>("/api/queue-display"),
        api<ExternalRecord[]>("/api/patient/external-records"),
      ]);
      setData(meRes);
      setCatalog(catRes);
      setQueueData(qRes);
      setExtRecords(extRes);
      setSyncCycle((c) => c + 1);
      if (meRes.patient) {
        setName(meRes.patient.name || "");
        setAge(String(meRes.patient.age ?? ""));
        setGender(meRes.patient.gender || "Male");
        setPhone(meRes.patient.phone || "");
        setBloodGroup(meRes.patient.blood_group || "");
        setAllergies(meRes.patient.allergies || "");
        setProfAge(String(meRes.patient.age ?? ""));
        setProfPhone(meRes.patient.phone || "");
        setProfDisease(meRes.patient.disease || "");
      }
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load patient portal.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
    const es = new EventSource("/api/queue-stream");
    es.onmessage = () => {
      if (document.visibilityState === "visible") loadAll();
    };
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") loadAll();
    }, 30000);
    const onVis = () => {
      if (document.visibilityState === "visible") loadAll();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      es.close();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);

  async function handleBook(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      await api("/api/patient/me", {
        method: "POST",
        body: JSON.stringify({
          family_member_id: familyId || null,
          name,
          age,
          gender,
          phone,
          blood_group: bloodGroup,
          allergies,
          disease: notes,
          appointment_date: apptDate,
          notes,
        }),
      });
      setNotes("");
      notify("Appointment requested. Receptionist will approve and issue your token.");
      loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not request appointment.", "error");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCancel(aid: number) {
    try {
      await api(`/api/patient/appointments/${aid}/cancel`, { method: "PATCH" });
      notify("Appointment cancelled.");
      loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not cancel appointment.", "error");
    }
  }

  async function handleReschedule(e: React.FormEvent) {
    e.preventDefault();
    if (!reschedAppt) return;
    try {
      await api(`/api/patient/appointments/${reschedAppt.id}/reschedule`, {
        method: "PATCH",
        body: JSON.stringify({ appointment_date: reschedDate }),
      });
      setReschedAppt(null);
      notify("Appointment rescheduled.");
      loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not reschedule appointment.", "error");
    }
  }

  async function handleFeedback(e: React.FormEvent) {
    e.preventDefault();
    if (!feedbackAppt) return;
    try {
      await api(`/api/patient/appointments/${feedbackAppt.id}/feedback`, {
        method: "POST",
        body: JSON.stringify({ rating: fbRating, comment: fbComment }),
      });
      setFeedbackAppt(null);
      setFbComment("");
      notify("Thank you for sharing your visit feedback.");
      loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not save feedback.", "error");
    }
  }

  async function handleAddFamily(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api("/api/patient/family", {
        method: "POST",
        body: JSON.stringify({ name: fmName, relation: fmRel, age: fmAge, gender: fmGender, phone: fmPhone }),
      });
      setFmName("");
      setFmAge("");
      setFmPhone("");
      notify("Family member profile saved.");
      loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not add family member.", "error");
    }
  }

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api("/api/patient/profile", {
        method: "PUT",
        body: JSON.stringify({ age: profAge, phone: profPhone, disease: profDisease }),
      });
      notify("Profile changes saved.");
      loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not save profile.", "error");
    }
  }

  const appts = data?.appointments || [];
  const filteredAppts = appts.filter((a) => {
    if (filter === "upcoming") return ["Pending Routing", "Assigned", "In Checkup"].includes(a.status);
    if (filter === "completed") return a.status === "Completed";
    if (filter === "unpaid") return !a.paid && a.status !== "Cancelled";
    if (filter === "labs") return Boolean(a.lab_test || a.lab_result);
    if (filter === "paid") return Boolean(a.paid);
    return true;
  });

  const activeTok = appts.find((a) => a.token_number && (a.status === "Assigned" || a.status === "In Checkup"));
  const orders = appts.filter((a) => a.lab_test || a.prescription);

  const groupedCatalog = catalog.reduce<Record<string, InventoryItem[]>>((acc, item) => {
    const key = item.category || "Other";
    if (!acc[key]) acc[key] = [];
    acc[key].push(item);
    return acc;
  }, {});
  const catOrder = ["Tablet", "Injection", "Syrup", "Powder", "Lab Test", "ICU Consumable", "Other"];
  const sortedCategories = Object.keys(groupedCatalog).sort((a, b) => {
    const ia = catOrder.indexOf(a);
    const ib = catOrder.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });
  const catLabels: Record<string, string> = {
    Tablet: "Tablets",
    Injection: "Injections",
    Syrup: "Syrups",
    Powder: "Powders",
    "Lab Test": "Lab Tests",
  };
  const assistantMatches = pharmQuery.trim()
    ? catalog.filter((m) => `${m.name} ${m.category} ${m.purpose}`.toLowerCase().includes(pharmQuery.trim().toLowerCase()))
    : [];

  return (
    <PortalShell
      title="Patient Portal"
      user={user}
      activeTab={tab}
      onTabChange={setTab}
      onLogout={onLogout}
      toast={toast}
      navItems={[
        { id: "appointments", label: "My Appointments", icon: <Calendar className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" /> },
        { id: "tv", label: "Waiting Hall TV", icon: <Tv className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" /> },
        { id: "records", label: "External Records", icon: <FileUp className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" /> },
        { id: "pharmacy", label: "Lab & Pharmacy", icon: <Pill className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" /> },
        { id: "profile", label: "Profile & Family", icon: <UserIcon className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" /> },
      ]}
    >
      {loading && <LoadingPanel />}
      {error && <ErrorRetryState message={error} onRetry={loadAll} />}

      {!loading && data && tab === "appointments" && (
        <div className="space-y-6 enter-panel">
          {data.assigned_bed && (
            <Alert variant="success" title="Admitted Ward & Bed">
              {data.assigned_bed.ward} · Bed <strong>{data.assigned_bed.bed_number}</strong>
            </Alert>
          )}
          {activeTok && (
            <Alert
              variant={activeTok.status === "In Checkup" || (activeTok.ahead_count ?? 99) <= 2 ? "success" : "default"}
              title={`Appointment Token #${activeTok.token_number}`}
            >
              {activeTok.appointment_date} · {activeTok.doctor_name} ·{" "}
              {activeTok.doctor_on_leave
                ? "Doctor on approved leave — Receptionist is reassigning (Token preserved)"
                : activeTok.status === "In Checkup"
                ? "Currently in checkup with the doctor"
                : activeTok.ahead_count === 0
                ? "Almost your turn — You are next in line"
                : `${activeTok.ahead_count} patient(s) ahead of you`}
            </Alert>
          )}
          {data.opd_status && (
            <Alert variant="default" title="Walk-In OPD Queue">
              Your OPD Token is <strong>#{data.opd_status.token}</strong> ({data.opd_status.ahead} ahead of you).
            </Alert>
          )}

          <Card>
            <CardHeader>
              <CardTitle>Request an appointment</CardTitle>
              <CardDescription>
                Enter your details and symptoms. Receptionist approves requests in order and issues your token.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleBook} className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                <div className="space-y-1.5 sm:col-span-2 lg:col-span-3">
                  <Label htmlFor="pa-date">Preferred date</Label>
                  <Input id="pa-date" type="date" value={apptDate} onChange={(e) => setApptDate(e.target.value)} required />
                </div>
                <div className="space-y-1.5 sm:col-span-2 lg:col-span-3">
                  <Label htmlFor="pa-notes">Health problem / symptoms</Label>
                  <Input id="pa-notes" value={notes} onChange={(e) => setNotes(e.target.value)} required />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="pa-family">Booking for</Label>
                  <Select id="pa-family" value={familyId} onChange={(e) => setFamilyId(e.target.value)}>
                    <option value="">Myself ({data.patient?.name})</option>
                    {data.family.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name} ({f.relation}, {f.age} yrs)
                      </option>
                    ))}
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="pa-name">Full name</Label>
                  <Input id="pa-name" value={name} onChange={(e) => setName(e.target.value)} required />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="pa-age">Age</Label>
                  <Input id="pa-age" type="number" min={0} max={150} value={age} onChange={(e) => setAge(e.target.value)} required />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="pa-gender">Gender</Label>
                  <Select id="pa-gender" value={gender} onChange={(e) => setGender(e.target.value)}>
                    <option value="Male">Male</option>
                    <option value="Female">Female</option>
                    <option value="Other">Other</option>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="pa-phone">Phone number</Label>
                  <Input id="pa-phone" value={phone} onChange={(e) => setPhone(e.target.value)} required />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="pa-blood">Blood group (optional)</Label>
                  <Select id="pa-blood" value={bloodGroup} onChange={(e) => setBloodGroup(e.target.value)}>
                    <option value="">Not specified</option>
                    {["A+", "A-", "B+", "B-", "O+", "O-", "AB+", "AB-"].map((bg) => (
                      <option key={bg} value={bg}>{bg}</option>
                    ))}
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="pa-allergies">Known allergies (optional)</Label>
                  <Input id="pa-allergies" value={allergies} onChange={(e) => setAllergies(e.target.value)} />
                </div>
                <div className="sm:col-span-2 lg:col-span-3">
                  <Button type="submit" disabled={submitting}>
                    {submitting ? "Requesting..." : "Request appointment"}
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <CardTitle>My appointments &amp; receipts</CardTitle>
                <CardDescription>Filter by visit status, lab reports, or stored paid receipts.</CardDescription>
              </div>
              <div className="flex flex-wrap gap-2">
                {(
                  [
                    ["all", "All"],
                    ["upcoming", "Upcoming"],
                    ["completed", "Completed"],
                    ["unpaid", "Unpaid"],
                    ["labs", "Lab Results Ready"],
                    ["paid", "Paid Receipts"],
                  ] as const
                ).map(([key, label]) => (
                  <Button
                    key={key}
                    type="button"
                    size="sm"
                    variant={filter === key ? "default" : "outline"}
                    onClick={() => setFilter(key)}
                  >
                    {label}
                  </Button>
                ))}
              </div>
            </CardHeader>
            <CardContent>
              {filteredAppts.length === 0 ? (
                <EmptyState
                  title="No matching appointments"
                  description="Submit an appointment request above or switch your filter."
                  actionLabel={filter !== "all" ? "Show all appointments" : undefined}
                  onAction={filter !== "all" ? () => setFilter("all") : undefined}
                />
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Token</TableHead>
                      <TableHead>Date</TableHead>
                      <TableHead>Doctor</TableHead>
                      <TableHead>Notes / Rx</TableHead>
                      <TableHead className="text-end">Billing</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredAppts.map((a) => (
                      <TableRow key={a.id}>
                        <TableCell className="tabular-num">
                          {a.token_number ? <Badge variant="success">Token #{a.token_number}</Badge> : <Badge variant="warning">Pending</Badge>}
                          {a.family_member_name && (
                            <p className="mt-1 text-xs text-text-muted">For: {a.family_member_name}</p>
                          )}
                        </TableCell>
                        <TableCell className="tabular-num">
                          {a.appointment_date}
                          {a.follow_up_date && <p className="mt-1 text-xs text-accent">Follow-up: {a.follow_up_date}</p>}
                        </TableCell>
                        <TableCell>
                          <p className="font-medium">{a.doctor_name}</p>
                          <p className="text-xs text-text-muted">{a.specialization}</p>
                        </TableCell>
                        <TableCell>
                          <TruncatedText text={a.diagnosis || a.notes || "—"} />
                          {a.prescription && <p className="mt-1 text-xs text-text-muted">Rx: {a.prescription}</p>}
                        </TableCell>
                        <TableCell className="text-end tabular-num">
                          <p className="font-semibold">₹{Number(a.fee || 50).toFixed(2)}</p>
                          <div className="mt-1 flex justify-end">
                            <StatusBadge status={a.paid ? "Paid" : "Pending"} />
                          </div>
                          {a.receipt_no && <p className="mt-1 font-mono text-xs text-text-muted">{a.receipt_no}</p>}
                        </TableCell>
                        <TableCell>
                          <StatusBadge status={a.status} />
                          {a.lab_status && a.lab_status !== "None" && (
                            <p className="mt-1 text-xs text-text-muted">Lab: {a.lab_status}</p>
                          )}
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-wrap gap-2">
                            {(a.status === "Pending Routing" || a.status === "Assigned") && (
                              <>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={() => {
                                    setReschedAppt(a);
                                    setReschedDate(a.appointment_date);
                                  }}
                                >
                                  Reschedule
                                </Button>
                                <Button type="button" size="sm" variant="destructive" onClick={() => handleCancel(a.id)}>
                                  Cancel
                                </Button>
                              </>
                            )}
                            {(a.paid || a.status === "Completed" || a.diagnosis || a.prescription) && (
                              <Button type="button" size="sm" variant="outline" onClick={() => setReceiptAppt(a)}>
                                <FileText className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                                {a.paid ? "Receipt" : "Print Rx"}
                              </Button>
                            )}
                            {a.status === "Completed" && !a.feedback_rating && (
                              <Button type="button" size="sm" onClick={() => setFeedbackAppt(a)}>
                                <Star className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                                Rate visit
                              </Button>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {!loading && data && tab === "tv" && (
        <div className="space-y-6 enter-panel">
          <Card>
            <CardHeader className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <CardTitle>Your Live Queue Status</CardTitle>
                <CardDescription>Auto-refreshes every 10 seconds as checkups complete.</CardDescription>
              </div>
              <Button type="button" variant="outline" size="sm" onClick={loadAll}>
                <SyncCountdownRing cycleKey={syncCycle} />
                <RefreshCw className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                Refresh
              </Button>
            </CardHeader>
            <CardContent className="space-y-3">
              {activeTok ? (
                <div className="relative flex flex-wrap items-center justify-between gap-4 rounded-md border border-border bg-bg-muted p-4">
                  {(activeTok.status === "In Checkup" || (activeTok.ahead_count ?? 99) === 0) && (
                    <span className="motion-triage-ripple pointer-events-none absolute inset-0 rounded-md border-2 border-success" aria-hidden="true" />
                  )}
                  <div>
                    <p className="font-mono text-lg font-bold tabular-num">
                      Token #{activeTok.token_number}
                    </p>
                    <p className="text-sm text-text-muted">
                      {activeTok.appointment_date} · {activeTok.doctor_name}
                    </p>
                  </div>
                  <div className="text-end">
                    {activeTok.status === "In Checkup" ? (
                      <Badge variant="success">Now in Checkup</Badge>
                    ) : (activeTok.ahead_count ?? 0) === 0 ? (
                      <Badge variant="success">You are next</Badge>
                    ) : (
                      <Badge variant="warning" className="tabular-num">
                        {activeTok.ahead_count} ahead · ~{(activeTok.ahead_count || 1) * 10} min wait
                      </Badge>
                    )}
                  </div>
                </div>
              ) : data.opd_status ? (
                <div className="flex flex-wrap items-center justify-between gap-4 rounded-md border border-border bg-bg-muted p-4">
                  <div>
                    <p className="font-mono text-lg font-bold tabular-num">
                      Walk-In OPD #{data.opd_status.token}
                    </p>
                    <p className="text-sm text-text-muted">Front-desk sequential queue</p>
                  </div>
                  <Badge variant={data.opd_status.ahead === 0 ? "success" : "warning"} className="tabular-num">
                    {data.opd_status.ahead === 0 ? "You are next" : `${data.opd_status.ahead} ahead of you`}
                  </Badge>
                </div>
              ) : (
                <EmptyState
                  title="No active token right now"
                  description="Book an appointment or wait for Receptionist approval to track your live queue position."
                />
              )}
            </CardContent>
          </Card>

          {queueData && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              <Card className="lg:col-span-5">
                <CardHeader>
                  <CardTitle>Now in Checkup</CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                  {queueData.appointments.filter((a) => a.status === "In Checkup").length === 0 ? (
                    <EmptyState title="No active checkups" description="Patients currently with a doctor appear here." />
                  ) : (
                    queueData.appointments
                      .filter((a) => a.status === "In Checkup")
                      .map((a) => {
                        const isMine = activeTok?.token_number === a.token_number;
                        return (
                          <div key={a.token_number} className="motion-token-step flex items-center justify-between rounded-md border border-border bg-bg-muted p-3">
                            <div>
                              <p className="font-semibold">
                                {isMine ? `${a.patient_name} (You)` : `Token #${a.token_number}`}
                              </p>
                              <p className="text-xs text-text-muted">
                                {a.doctor_name} · {a.specialization}
                              </p>
                            </div>
                            <Badge variant="success" className="tabular-num">Token #{a.token_number}</Badge>
                          </div>
                        );
                      })
                  )}
                </CardContent>
              </Card>

              <Card className="lg:col-span-7">
                <CardHeader>
                  <CardTitle>Waiting List</CardTitle>
                </CardHeader>
                <CardContent>
                  {queueData.appointments.filter((a) => a.status === "Assigned").length === 0 ? (
                    <EmptyState title="Waiting list is clear" description="Approved tokens waiting for checkup appear here." />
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
                        {queueData.appointments
                          .filter((a) => a.status === "Assigned")
                          .map((a) => {
                            const isMine = activeTok?.token_number === a.token_number;
                            return (
                              <TableRow key={a.token_number} className={isMine ? "bg-bg-muted font-semibold" : undefined}>
                                <TableCell className="text-end font-mono tabular-num">#{a.token_number}</TableCell>
                                <TableCell>
                                  {isMine ? (
                                    <span className="inline-flex items-center gap-2">
                                      <span>{a.patient_name}</span>
                                      <Badge variant="success">You</Badge>
                                    </span>
                                  ) : (
                                    <span className="text-text-muted">Waiting patient</span>
                                  )}
                                </TableCell>
                                <TableCell>{a.doctor_name}</TableCell>
                              </TableRow>
                            );
                          })}
                      </TableBody>
                    </Table>
                  )}
                </CardContent>
              </Card>
            </div>
          )}
        </div>
      )}

      {!loading && data && tab === "pharmacy" && (
        <div className="space-y-6 enter-panel">
          <Card>
            <CardHeader>
              <CardTitle>My lab &amp; pharmacy orders</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {orders.length === 0 ? (
                <EmptyState title="No lab or pharmacy orders" description="Orders prescribed by your doctor appear here." />
              ) : (
                orders.map((a) => (
                  <div key={a.id} className="rounded-md border border-border bg-bg-muted p-4 space-y-1">
                    <p className="text-sm font-semibold">{a.appointment_date} · {a.doctor_name}</p>
                    {a.lab_test && (
                      <p className="text-sm">
                        Lab Test: <strong>{a.lab_test}</strong> <Badge>{a.lab_status || "Ordered"}</Badge>
                        {a.lab_result && <span className="text-text-muted"> — {a.lab_result}</span>}
                      </p>
                    )}
                    {a.prescription && (
                      <p className="text-sm">
                        Prescription: <strong>{a.prescription}</strong> <Badge>{a.pharmacy_status || "Prescribed"}</Badge>
                      </p>
                    )}
                  </div>
                ))
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Medicine purpose assistant</CardTitle>
              <CardDescription>
                Search by medicine name or symptom to see its form, purpose, and INR price. Always follow your doctor's prescription.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="pharm-search">Search medicine or symptom</Label>
                <Input
                  id="pharm-search"
                  type="search"
                  value={pharmQuery}
                  onChange={(e) => setPharmQuery(e.target.value)}
                />
              </div>
              <div className="flex flex-wrap gap-2">
                {["Fever", "Cough", "Allergy", "Acidity", "Infection", "Pain"].map((term) => (
                  <Button key={term} type="button" size="sm" variant="outline" onClick={() => setPharmQuery(term)}>
                    {term}
                  </Button>
                ))}
              </div>
              {pharmQuery.trim() && (
                assistantMatches.length === 0 ? (
                  <EmptyState title="No matching medicine" description={`No hospital item matched "${pharmQuery}".`} />
                ) : (
                  <div className="space-y-2">
                    {assistantMatches.map((m) => (
                      <div key={m.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-bg-muted p-3">
                        <div>
                          <p className="font-semibold">
                            {m.name} <Badge>{m.category}</Badge>
                          </p>
                          <p className="text-sm text-text-muted">Used for: {m.purpose}</p>
                        </div>
                        <div className="text-end tabular-num">
                          <p className="font-mono font-semibold">₹{Number(m.price_inr).toFixed(2)}</p>
                          <StatusBadge status={m.in_stock ? "Available" : "Out of Stock"} />
                        </div>
                      </div>
                    ))}
                  </div>
                )
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Hospital medicines &amp; lab catalog (INR)</CardTitle>
            </CardHeader>
            <CardContent className="space-y-6">
              {sortedCategories.map((cat) => (
                <div key={cat} className="space-y-2">
                  <h3 className="text-base font-semibold">{catLabels[cat] || cat} ({groupedCatalog[cat].length})</h3>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Name</TableHead>
                        <TableHead>Purpose</TableHead>
                        <TableHead className="text-end">Price (INR)</TableHead>
                        <TableHead>Unit</TableHead>
                        <TableHead>Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {groupedCatalog[cat].map((m) => (
                        <TableRow key={m.id}>
                          <TableCell className="font-medium">{m.name}</TableCell>
                          <TableCell>{m.purpose || "—"}</TableCell>
                          <TableCell className="text-end font-mono tabular-num">₹{Number(m.price_inr).toFixed(2)}</TableCell>
                          <TableCell>{m.unit}</TableCell>
                          <TableCell><StatusBadge status={m.in_stock ? "Available" : "Out of Stock"} /></TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              ))}
            </CardContent>
          </Card>
        </div>
      )}

      {!loading && data && tab === "records" && (
        <div className="space-y-6 enter-panel">
          <Card>
            <CardHeader>
              <CardTitle>Add past hospital receipt or medical record</CardTitle>
              <CardDescription>
                Store receipts, prescriptions, lab reports, or discharge summaries from recently visited hospitals.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  try {
                    await api("/api/patient/external-records", {
                      method: "POST",
                      body: JSON.stringify({
                        hospital_name: extHosp,
                        visit_date: extDate,
                        doctor_name: extDoc,
                        record_type: extType,
                        amount_paid: extAmount || 0,
                        notes: extNotes,
                        file_name: extFileName,
                        file_data: extFileData,
                      }),
                    });
                    setExtHosp("");
                    setExtDoc("");
                    setExtAmount("");
                    setExtNotes("");
                    setExtFileName("");
                    setExtFileData("");
                    notify("External hospital record saved.");
                    loadAll();
                  } catch (err) {
                    notify(err instanceof Error ? err.message : "Could not save record.", "error");
                  }
                }}
                className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3"
              >
                <div className="space-y-1.5">
                  <Label htmlFor="ext-hosp">Hospital name</Label>
                  <Input id="ext-hosp" value={extHosp} onChange={(e) => setExtHosp(e.target.value)} required />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ext-date">Visit date</Label>
                  <Input id="ext-date" type="date" value={extDate} onChange={(e) => setExtDate(e.target.value)} required />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ext-type">Record type</Label>
                  <Select id="ext-type" value={extType} onChange={(e) => setExtType(e.target.value)}>
                    <option value="Receipt">Receipt</option>
                    <option value="Prescription">Prescription</option>
                    <option value="Lab Report">Lab Report</option>
                    <option value="Discharge Summary">Discharge Summary</option>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ext-doc">Doctor name (optional)</Label>
                  <Input id="ext-doc" value={extDoc} onChange={(e) => setExtDoc(e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ext-amt">Amount paid (INR, optional)</Label>
                  <Input id="ext-amt" type="number" step="0.01" min={0} value={extAmount} onChange={(e) => setExtAmount(e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ext-file">Attach PDF / Image (optional, max 2 MB)</Label>
                  <Input
                    id="ext-file"
                    type="file"
                    accept=".pdf,image/*"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (!f) return;
                      if (f.size > 2 * 1024 * 1024) {
                        notify("File must be under 2 MB.", "error");
                        return;
                      }
                      const reader = new FileReader();
                      reader.onload = () => {
                        setExtFileName(f.name);
                        setExtFileData(String(reader.result || ""));
                      };
                      reader.readAsDataURL(f);
                    }}
                  />
                </div>
                <div className="space-y-1.5 sm:col-span-2 lg:col-span-3">
                  <Label htmlFor="ext-notes">Diagnosis / details</Label>
                  <Input id="ext-notes" value={extNotes} onChange={(e) => setExtNotes(e.target.value)} />
                </div>
                <div className="sm:col-span-2 lg:col-span-3">
                  <Button type="submit">Save hospital record</Button>
                </div>
              </form>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Saved external hospital records</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {extRecords.length === 0 ? (
                <EmptyState title="No external records saved" description="Add receipts or reports from other hospitals above." />
              ) : (
                extRecords.map((r) => (
                  <div key={r.id} className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-bg-muted p-4">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold">{r.hospital_name}</span>
                        <Badge>{r.record_type}</Badge>
                        <span className="text-xs text-text-muted tabular-num">{r.visit_date}</span>
                      </div>
                      <p className="text-sm text-text-muted">
                        {r.doctor_name ? `Dr. ${r.doctor_name} · ` : ""}
                        {r.notes || "No notes"}
                        {r.amount_paid > 0 ? ` · Paid ₹${Number(r.amount_paid).toFixed(2)}` : ""}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {r.has_file && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={async () => {
                            try {
                              const f = await api<{ file_name: string; file_data: string }>(`/api/patient/external-records/${r.id}/file`);
                              const a = document.createElement("a");
                              a.href = f.file_data;
                              a.download = f.file_name || "record";
                              a.click();
                            } catch (err) {
                              notify(err instanceof Error ? err.message : "Could not open file.", "error");
                            }
                          }}
                        >
                          Download ({r.file_name || "File"})
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        variant="destructive"
                        onClick={() => setConfirmDelExt(r)}
                      >
                        Delete
                      </Button>
                    </div>
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {!loading && data && tab === "profile" && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2 enter-panel">
          <Card>
            <CardHeader>
              <CardTitle>Edit my profile</CardTitle>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleSaveProfile} className="space-y-4">
                <div className="space-y-1.5">
                  <Label htmlFor="pp-age">Age</Label>
                  <Input id="pp-age" type="number" value={profAge} onChange={(e) => setProfAge(e.target.value)} required />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="pp-phone">Phone</Label>
                  <Input id="pp-phone" value={profPhone} onChange={(e) => setProfPhone(e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="pp-disease">Primary health concern</Label>
                  <Input id="pp-disease" value={profDisease} onChange={(e) => setProfDisease(e.target.value)} required />
                </div>
                <Button type="submit">Save changes</Button>
              </form>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Family member profiles</CardTitle>
              <CardDescription>Book appointments for parents, children, or spouse under your account.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <form onSubmit={handleAddFamily} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="fm-name">Member name</Label>
                  <Input id="fm-name" value={fmName} onChange={(e) => setFmName(e.target.value)} required />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="fm-rel">Relation</Label>
                  <Select id="fm-rel" value={fmRel} onChange={(e) => setFmRel(e.target.value)}>
                    <option value="Parent">Parent</option>
                    <option value="Child">Child</option>
                    <option value="Spouse">Spouse</option>
                    <option value="Sibling">Sibling</option>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="fm-age">Age</Label>
                  <Input id="fm-age" type="number" min={0} max={120} value={fmAge} onChange={(e) => setFmAge(e.target.value)} required />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="fm-gender">Gender</Label>
                  <Select id="fm-gender" value={fmGender} onChange={(e) => setFmGender(e.target.value)}>
                    <option value="Male">Male</option>
                    <option value="Female">Female</option>
                    <option value="Other">Other</option>
                  </Select>
                </div>
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="fm-phone">Phone (optional)</Label>
                  <Input id="fm-phone" value={fmPhone} onChange={(e) => setFmPhone(e.target.value)} />
                </div>
                <div className="sm:col-span-2">
                  <Button type="submit">Add family member</Button>
                </div>
              </form>
              <div className="flex flex-wrap gap-2">
                {data.family.map((f) => (
                  <Badge key={f.id}>
                    {f.name} · {f.relation} ({f.age} yrs)
                  </Badge>
                ))}
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      <Dialog open={Boolean(reschedAppt)} onOpenChange={(o) => !o && setReschedAppt(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reschedule appointment #{reschedAppt?.id}</DialogTitle>
            <DialogDescription>Select a new preferred date for your visit.</DialogDescription>
          </DialogHeader>
          <form onSubmit={handleReschedule} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="rs-date">New date</Label>
              <Input id="rs-date" type="date" value={reschedDate} onChange={(e) => setReschedDate(e.target.value)} required />
            </div>
            <Button type="submit">Save new date</Button>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(receiptAppt)} onOpenChange={(o) => !o && setReceiptAppt(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Official Visit &amp; Payment Receipt</DialogTitle>
            <DialogDescription>
              {receiptAppt?.receipt_no || `Appointment #${receiptAppt?.id}`}
            </DialogDescription>
          </DialogHeader>
          {receiptAppt && (
            <div className="space-y-3 text-sm">
              <p><strong>Patient:</strong> {data?.patient.name} ({data?.patient.age} yrs, {data?.patient.gender})</p>
              <p><strong>Date:</strong> {receiptAppt.appointment_date} · <strong>Token:</strong> #{receiptAppt.token_number || receiptAppt.id}</p>
              <p><strong>Doctor:</strong> {receiptAppt.doctor_name} ({receiptAppt.specialization})</p>
              {receiptAppt.follow_up_date && <p><strong>Follow-up:</strong> {receiptAppt.follow_up_date}</p>}
              <p><strong>Diagnosis:</strong> {receiptAppt.diagnosis || "—"}</p>
              <p><strong>Prescription:</strong> {receiptAppt.prescription || "—"}</p>
              <p className="tabular-num">
                <strong>Total:</strong> ₹{Number(receiptAppt.fee || 50).toFixed(2)} ({receiptAppt.paid ? "Paid" : "Unpaid"})
              </p>
              <Button type="button" className="no-print" onClick={() => window.print()}>
                <Printer className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                Print receipt
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(feedbackAppt)} onOpenChange={(o) => !o && setFeedbackAppt(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Rate your visit</DialogTitle>
            <DialogDescription>Share feedback about your appointment with {feedbackAppt?.doctor_name}.</DialogDescription>
          </DialogHeader>
          <form onSubmit={handleFeedback} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="fb-rating">Rating</Label>
              <Select id="fb-rating" value={fbRating} onChange={(e) => setFbRating(e.target.value)}>
                <option value="5">5 — Excellent</option>
                <option value="4">4 — Good</option>
                <option value="3">3 — Average</option>
                <option value="2">2 — Poor</option>
                <option value="1">1 — Very Poor</option>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="fb-comment">Comment (optional)</Label>
              <Textarea id="fb-comment" value={fbComment} onChange={(e) => setFbComment(e.target.value)} />
            </div>
            <Button type="submit">Save feedback</Button>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(confirmDelExt)} onOpenChange={(o) => !o && setConfirmDelExt(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete record from {confirmDelExt?.hospital_name}?</DialogTitle>
            <DialogDescription>This permanently removes the saved receipt/record and any attached file.</DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setConfirmDelExt(null)}>Cancel</Button>
            <Button
              type="button"
              variant="destructive"
              onClick={async () => {
                if (!confirmDelExt) return;
                await api(`/api/patient/external-records/${confirmDelExt.id}`, { method: "DELETE" });
                setConfirmDelExt(null);
                notify("External record removed.");
                loadAll();
              }}
            >
              Delete record
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </PortalShell>
  );
}
