import React, { useEffect, useState } from "react";
import { Activity, Building2, CalendarOff, ClipboardList, Tv, UserPlus, Users } from "lucide-react";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Label, Select } from "@/components/ui/input";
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
  countLeaveDays,
  formatDateWithDay,
  type ToastMessage,
} from "@/components/PortalShell";
import { CapacityBar } from "@/components/MotionPrimitives";
import type { Appointment, Bed, Doctor, IcuStatus, LeaveRequest, Patient, QueueResult, User } from "@/types/hms";

export function ReceptionistPortal({
  user,
  onLogout,
  onNavigate,
}: {
  user: User;
  onLogout: () => void;
  onNavigate: (path: string) => void;
}) {
  const [tab, setTab] = useState("queues");
  const [heap, setHeap] = useState<QueueResult | null>(null);
  const [opd, setOpd] = useState<QueueResult | null>(null);
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [appts, setAppts] = useState<Appointment[]>([]);
  const [patients, setPatients] = useState<Patient[]>([]);
  const [icu, setIcu] = useState<IcuStatus | null>(null);
  const [beds, setBeds] = useState<Bed[]>([]);
  const [leaves, setLeaves] = useState<LeaveRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<ToastMessage | null>(null);

  // Queue inputs
  const [heapPrio, setHeapPrio] = useState("2");
  const [heapName, setHeapName] = useState("");
  const [opdName, setOpdName] = useState("");

  // Walk-in form
  const [wkName, setWkName] = useState("");
  const [wkAge, setWkAge] = useState("");
  const [wkGender, setWkGender] = useState("Male");
  const [wkDisease, setWkDisease] = useState("");
  const [wkPhone, setWkPhone] = useState("");
  const [wkEmail, setWkEmail] = useState("");
  const [wkDoctor, setWkDoctor] = useState("");
  const [wkPriority, setWkPriority] = useState("Normal");

  // Routing & Billing
  const [filter, setFilter] = useState<"all" | "pending" | "assigned" | "unpaid" | "today">("all");
  const [search, setSearch] = useState("");
  const [routeChoices, setRouteChoices] = useState<Record<number, string>>({});
  const [icuBedChoices, setIcuBedChoices] = useState<Record<number, string>>({});

  // Book form
  const [bkPat, setBkPat] = useState("");
  const [bkDoc, setBkDoc] = useState("");
  const [bkPriority, setBkPriority] = useState("Normal");
  const [bkDate, setBkDate] = useState(new Date().toISOString().slice(0, 10));
  const [bkNotes, setBkNotes] = useState("");

  // Patient search & edit
  const [patSearch, setPatSearch] = useState("");
  const [editPat, setEditPat] = useState<Patient | null>(null);
  const [epName, setEpName] = useState("");
  const [epAge, setEpAge] = useState("");
  const [epGender, setEpGender] = useState("Male");
  const [epDisease, setEpDisease] = useState("");
  const [epPhone, setEpPhone] = useState("");

  // Modals: Pay & Vitals
  const [payAppt, setPayAppt] = useState<Appointment | null>(null);
  const [cFee, setCFee] = useState("50");
  const [lFee, setLFee] = useState("0");
  const [vitalsAppt, setVitalsAppt] = useState<Appointment | null>(null);
  const [vitalsVal, setVitalsVal] = useState("");

  // Leave form
  const [lvStart, setLvStart] = useState("");
  const [lvEnd, setLvEnd] = useState("");
  const [lvReason, setLvReason] = useState("");

  function notify(text: string, variant: "success" | "error" = "success") {
    setToast({ id: Date.now(), text, variant });
  }

  async function loadAll() {
    try {
      const [hRes, oRes, dRes, aRes, pRes, iRes, bRes, lRes] = await Promise.all([
        api<QueueResult>("/api/queues/emergency"),
        api<QueueResult>("/api/queues/opd"),
        api<Doctor[]>("/api/doctors"),
        api<Appointment[]>("/api/appointments"),
        api<Patient[]>(`/api/patients?q=${encodeURIComponent(patSearch)}`),
        api<IcuStatus>("/api/icu/status"),
        api<Bed[]>("/api/admin/beds"),
        api<LeaveRequest[]>("/api/leaves"),
      ]);
      setHeap(hRes);
      setOpd(oRes);
      setDoctors(dRes);
      setAppts(aRes);
      setPatients(pRes);
      setIcu(iRes);
      setBeds(bRes);
      setLeaves(lRes);
      if (pRes.length && !bkPat) setBkPat(String(pRes[0].id));
      const firstAvail = dRes.find((d) => d.available && !d.on_leave && (d.today_booked || 0) < (d.daily_capacity || 25));
      if (firstAvail && !bkDoc) setBkDoc(String(firstAvail.id));
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load receptionist portal.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  async function handleHeap(action: "push" | "pop") {
    try {
      await api("/api/queues/emergency", {
        method: "POST",
        body: JSON.stringify({ action, priority: heapPrio, name: heapName || "Patient" }),
      });
      setHeapName("");
      notify(action === "push" ? "Patient admitted to Emergency Queue." : "Highest-priority patient called.");
      loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Queue action failed.", "error");
    }
  }

  async function handleOpd(action: "enqueue" | "dequeue") {
    try {
      await api("/api/queues/opd", {
        method: "POST",
        body: JSON.stringify({ action, name: opdName || "Patient" }),
      });
      setOpdName("");
      notify(action === "enqueue" ? "OPD token issued." : "Next OPD token called.");
      loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : "OPD action failed.", "error");
    }
  }

  async function handleWalkin(e: React.FormEvent) {
    e.preventDefault();
    try {
      const res = await api<{ token: number; appointment: Appointment | null }>("/api/receptionist/walkin", {
        method: "POST",
        body: JSON.stringify({
          name: wkName,
          age: wkAge,
          gender: wkGender,
          disease: wkDisease,
          phone: wkPhone,
          email: wkEmail,
          doctor_id: wkDoctor || null,
          priority: wkPriority,
        }),
      });
      setWkName("");
      setWkAge("");
      setWkDisease("");
      setWkPhone("");
      setWkEmail("");
      notify(
        res.appointment
          ? `Checked in: OPD #${res.token} and Doctor Token #${res.appointment.token_number}.`
          : `Checked in: OPD Token #${res.token} issued.`
      );
      loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not check in walk-in.", "error");
    }
  }

  async function handleRoute(aid: number) {
    const firstAvail = doctors.find((d) => d.available && !d.on_leave);
    const docId = routeChoices[aid] || (firstAvail ? String(firstAvail.id) : "");
    if (!docId) return;
    try {
      const res = await api<{ token_number: number }>(`/api/appointments/${aid}/route`, {
        method: "PATCH",
        body: JSON.stringify({ doctor_id: docId }),
      });
      notify(`Approved and routed to doctor (Token #${res.token_number}).`);
      loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not route appointment.", "error");
    }
  }

  async function handleBook(e: React.FormEvent) {
    e.preventDefault();
    try {
      const res = await api<{ token_number?: number; email_sent?: boolean }>("/api/appointments", {
        method: "POST",
        body: JSON.stringify({
          patient_id: bkPat,
          doctor_id: bkDoc,
          priority: bkPriority,
          appointment_date: bkDate,
          notes: bkNotes,
        }),
      });
      setBkNotes("");
      notify(
        `Appointment booked${res.token_number ? ` (Token #${res.token_number})` : ""}.${
          res.email_sent ? " Confirmation sent to patient email." : ""
        }`,
      );
      loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not book appointment.", "error");
    }
  }

  async function handlePay(e: React.FormEvent) {
    e.preventDefault();
    if (!payAppt) return;
    try {
      const res = await api<{ receipt_no: string }>(`/api/appointments/${payAppt.id}/pay`, {
        method: "PATCH",
        body: JSON.stringify({ consultation_fee: cFee, lab_fee: lFee }),
      });
      setPayAppt(null);
      notify(`Payment recorded. Receipt ${res.receipt_no || ""} generated.`);
      loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Payment failed.", "error");
    }
  }

  async function handleSaveVitals(e: React.FormEvent) {
    e.preventDefault();
    if (!vitalsAppt) return;
    try {
      await api(`/api/appointments/${vitalsAppt.id}/vitals`, {
        method: "PATCH",
        body: JSON.stringify({ vitals: vitalsVal }),
      });
      setVitalsAppt(null);
      notify("Pre-checkup vitals saved.");
      loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not save vitals.", "error");
    }
  }

  async function handleMarkBedReady(bid: number) {
    try {
      const res = await api<{ bed_number: string }>(`/api/admin/beds/${bid}/ready`, { method: "PATCH" });
      notify(`Bed ${res.bed_number} is now Available.`);
      loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not mark bed ready.", "error");
    }
  }

  async function handleAssignIcu(aid: number) {
    const bid = icuBedChoices[aid] || (icu?.available_icu_beds[0] ? String(icu.available_icu_beds[0].id) : "");
    if (!bid) return;
    try {
      const res = await api<{ bed_number: string }>("/api/icu/assign", {
        method: "POST",
        body: JSON.stringify({ appointment_id: aid, bed_id: bid }),
      });
      notify(`Patient shifted to ICU bed ${res.bed_number}.`);
      loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not assign ICU bed.", "error");
    }
  }

  async function handleSavePatient(e: React.FormEvent) {
    e.preventDefault();
    if (!editPat) return;
    try {
      await api(`/api/patients/${editPat.id}`, {
        method: "PUT",
        body: JSON.stringify({ name: epName, age: epAge, gender: epGender, disease: epDisease, phone: epPhone }),
      });
      setEditPat(null);
      notify("Patient details updated.");
      loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not update patient.", "error");
    }
  }

  async function handleSubmitLeave(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api("/api/leaves", {
        method: "POST",
        body: JSON.stringify({ start_date: lvStart, end_date: lvEnd, reason: lvReason }),
      });
      setLvStart("");
      setLvEnd("");
      setLvReason("");
      notify("Leave request sent to Admin.");
      loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not submit leave request.", "error");
    }
  }

  const groupedDoctors = doctors.reduce<Record<string, Doctor[]>>((acc, d) => {
    const spec = d.specialization || "General Medicine";
    if (!acc[spec]) acc[spec] = [];
    acc[spec].push(d);
    return acc;
  }, {});

  const todayStr = new Date().toISOString().slice(0, 10);
  const filteredAppts = appts.filter((a) => {
    if (filter === "pending" && a.status !== "Pending Routing") return false;
    if (filter === "assigned" && a.status !== "Assigned" && a.status !== "In Checkup") return false;
    if (filter === "unpaid" && a.paid) return false;
    if (filter === "today" && a.appointment_date !== todayStr) return false;
    if (search.trim() && !`${a.patient_name} ${a.doctor_name} ${a.disease || ""}`.toLowerCase().includes(search.trim().toLowerCase())) {
      return false;
    }
    return true;
  });

  const cleaningBeds = beds.filter((b) => b.status === "Cleaning");
  const filteredPatients = patients.filter((p) =>
    !patSearch.trim() || `${p.name} ${p.disease}`.toLowerCase().includes(patSearch.trim().toLowerCase())
  );

  function renderDoctorOptions(onlyAvailable = false) {
    return Object.entries(groupedDoctors).map(([spec, list]) => {
      const items = onlyAvailable
        ? list.filter((d) => d.available && !d.on_leave && (d.today_booked || 0) < (d.daily_capacity || 25))
        : list;
      if (!items.length) return null;
      return (
        <optgroup key={spec} label={spec}>
          {items.map((d) => {
            const full = (d.today_booked || 0) >= (d.daily_capacity || 25);
            const disabled = !d.available || d.on_leave || full;
            const cap = `${d.today_booked || 0}/${d.daily_capacity || 25}`;
            const tag = d.on_leave ? " [On Leave]" : full ? ` [Full ${cap}]` : d.available ? "" : " [Unavailable]";
            return (
              <option key={d.id} value={d.id} disabled={disabled}>
                {d.name} — {spec} ({d.experience_years || 0} yrs, {d.shift_slot || "Morning"}, {cap}){tag}
              </option>
            );
          })}
        </optgroup>
      );
    });
  }

  return (
    <PortalShell
      title="Receptionist Portal"
      user={user}
      activeTab={tab}
      onTabChange={setTab}
      onLogout={onLogout}
      toast={toast}
      navItems={[
        { id: "queues", label: "Emergency & OPD", icon: <Activity className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" /> },
        { id: "walkin", label: "Quick Walk-In", icon: <UserPlus className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" /> },
        { id: "routing", label: "Routing & Billing", badge: appts.filter((a) => a.status === "Pending Routing").length, icon: <ClipboardList className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" /> },
        { id: "patients", label: "Patients", icon: <Users className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" /> },
        { id: "doctors", label: "Doctors by Dept", icon: <Building2 className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" /> },
        { id: "leave", label: "Request Leave", icon: <CalendarOff className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" /> },
      ]}
    >
      {icu && icu.requests.length > 0 && (
        <Alert variant="error" title={`Urgent ICU Transfer Requested (${icu.requests.length})`}>
          {icu.requests.map((r) => `${r.patient_name} (${r.doctor_name}: ${r.icu_reason})`).join(" · ")}
        </Alert>
      )}

      <div className="flex justify-end">
        <Button type="button" variant="outline" size="sm" onClick={() => onNavigate("/queue-display")}>
          <Tv className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
          Open Waiting Hall Display
        </Button>
      </div>

      {loading && <LoadingPanel />}
      {error && <ErrorRetryState message={error} onRetry={loadAll} />}

      {!loading && tab === "queues" && (
        <div className="space-y-6 enter-panel">
          <Card>
            <CardHeader>
              <CardTitle>Emergency</CardTitle>
              <CardDescription>Severity 1 = highest priority.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="space-y-1">
                  <Label htmlFor="heap-prio">Severity (1-10)</Label>
                  <Input id="heap-prio" type="number" min={1} max={10} value={heapPrio} onChange={(e) => setHeapPrio(e.target.value)} />
                </div>
                <div className="space-y-1 sm:col-span-2">
                  <Label htmlFor="heap-name">Patient name</Label>
                  <Input id="heap-name" value={heapName} onChange={(e) => setHeapName(e.target.value)} />
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button type="button" onClick={() => handleHeap("push")}>Admit emergency</Button>
                <Button type="button" variant="destructive" onClick={() => handleHeap("pop")}>Treat next</Button>
              </div>
              <div className="space-y-2">
                {(heap?.result || []).length === 0 ? (
                  <EmptyState title="No emergency cases" description="Admit an emergency patient above." />
                ) : (
                  heap?.result.map((item, idx) => (
                    <div key={`${item.name}-${idx}`} className="flex items-center justify-between rounded-md border border-border bg-bg-muted p-3">
                      <span className="font-medium">{item.name}</span>
                      <div className="relative inline-flex items-center">
                        {idx === 0 && (
                          <span className="motion-triage-ripple pointer-events-none absolute inset-0 rounded-full border border-danger" aria-hidden="true" />
                        )}
                        <Badge variant="danger" className="tabular-num">Severity {item.priority}</Badge>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Walk-In OPD</CardTitle>
              <CardDescription>Walk-in patients in arrival order.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-1">
                <Label htmlFor="opd-name">Patient name</Label>
                <Input id="opd-name" value={opdName} onChange={(e) => setOpdName(e.target.value)} />
              </div>
              <div className="flex flex-wrap gap-2">
                <Button type="button" onClick={() => handleOpd("enqueue")}>Issue OPD token</Button>
                <Button type="button" variant="destructive" onClick={() => handleOpd("dequeue")}>Call next</Button>
              </div>
              <div className="space-y-2">
                {(opd?.result || []).length === 0 ? (
                  <EmptyState title="OPD queue empty" description="Issue a token to add a patient to the front desk queue." />
                ) : (
                  opd?.result.map((item, idx) => (
                    <div key={`${item.token}-${idx}`} className="flex items-center justify-between rounded-md border border-border bg-bg-muted p-3">
                      <span className="font-medium">{item.name}</span>
                      <Badge variant={idx === 0 ? "success" : "default"} className="tabular-num">Token #{item.token}</Badge>
                    </div>
                  ))
                )}
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {!loading && tab === "walkin" && (
        <Card className="enter-panel">
          <CardHeader>
            <CardTitle>One-click walk-in check-in</CardTitle>
            <CardDescription>Registers the patient, issues an OPD token, and optionally assigns a doctor token.</CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleWalkin} className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <div className="space-y-1">
                <Label htmlFor="wk-name">Patient name</Label>
                <Input id="wk-name" value={wkName} onChange={(e) => setWkName(e.target.value)} required />
              </div>
              <div className="space-y-1">
                <Label htmlFor="wk-age">Age</Label>
                <Input id="wk-age" type="number" value={wkAge} onChange={(e) => setWkAge(e.target.value)} required />
              </div>
              <div className="space-y-1">
                <Label htmlFor="wk-gender">Gender</Label>
                <Select id="wk-gender" value={wkGender} onChange={(e) => setWkGender(e.target.value)}>
                  <option value="Male">Male</option>
                  <option value="Female">Female</option>
                  <option value="Other">Other</option>
                </Select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="wk-disease">Symptoms / disease</Label>
                <Input id="wk-disease" value={wkDisease} onChange={(e) => setWkDisease(e.target.value)} required />
              </div>
              <div className="space-y-1">
                <Label htmlFor="wk-phone">Phone</Label>
                <Input id="wk-phone" value={wkPhone} onChange={(e) => setWkPhone(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="wk-email">Email (optional)</Label>
                <Input id="wk-email" type="email" value={wkEmail} onChange={(e) => setWkEmail(e.target.value)} />
              </div>
              <div className="space-y-1 sm:col-span-2">
                <Label htmlFor="wk-doc">Optional specialist assignment</Label>
                <Select id="wk-doc" value={wkDoctor} onChange={(e) => setWkDoctor(e.target.value)}>
                  <option value="">OPD queue only (assign later)</option>
                  {renderDoctorOptions(true)}
                </Select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="wk-prio">Case priority</Label>
                <Select id="wk-prio" value={wkPriority} onChange={(e) => setWkPriority(e.target.value)}>
                  <option value="Normal">Normal</option>
                  <option value="Serious">Serious</option>
                </Select>
              </div>
              <div className="sm:col-span-2 lg:col-span-3">
                <Button type="submit">Check in &amp; issue token</Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      {!loading && tab === "routing" && (
        <div className="space-y-6 enter-panel">
          {((icu && icu.requests.length > 0) || cleaningBeds.length > 0) && (
            <Alert variant="warning" title={`ICU & Bed Turnover Alerts (ICU Free: ${icu?.icu_free ?? 0}/${icu?.icu_total ?? 0})`}>
              <div className="space-y-3 pt-1">
                {icu?.requests.map((r) => (
                  <div key={r.appointment_id} className="flex flex-wrap items-center justify-between gap-2">
                    <span>
                      <strong>{r.patient_name}</strong> ({r.age} yrs) · {r.doctor_name} — {r.icu_reason}
                    </span>
                    {icu.icu_free > 0 ? (
                      <div className="flex items-center gap-2">
                        <Select
                          aria-label={`Select ICU bed for ${r.patient_name}`}
                          value={icuBedChoices[r.appointment_id] || String(icu.available_icu_beds[0]?.id || "")}
                          onChange={(e) => setIcuBedChoices((p) => ({ ...p, [r.appointment_id]: e.target.value }))}
                        >
                          {icu.available_icu_beds.map((b) => (
                            <option key={b.id} value={b.id}>{b.bed_number}</option>
                          ))}
                        </Select>
                        <Button type="button" size="sm" variant="destructive" onClick={() => handleAssignIcu(r.appointment_id)}>
                          Shift to ICU
                        </Button>
                      </div>
                    ) : (
                      <Badge variant="danger">ICU Full</Badge>
                    )}
                  </div>
                ))}
                {cleaningBeds.map((b) => (
                  <div key={b.id} className="flex flex-wrap items-center justify-between gap-2">
                    <span>Bed <strong>{b.bed_number}</strong> ({b.ward}) is marked Cleaning after discharge.</span>
                    <Button type="button" size="sm" variant="success" onClick={() => handleMarkBedReady(b.id)}>
                      Mark bed ready
                    </Button>
                  </div>
                ))}
              </div>
            </Alert>
          )}

          <Card>
            <CardHeader>
              <CardTitle>Book appointment</CardTitle>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleBook} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
                <div className="space-y-1">
                  <Label htmlFor="bk-pat">Patient</Label>
                  <Select id="bk-pat" value={bkPat} onChange={(e) => setBkPat(e.target.value)} required>
                    {patients.map((p) => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="bk-doc">Doctor</Label>
                  <Select id="bk-doc" value={bkDoc} onChange={(e) => setBkDoc(e.target.value)} required>
                    {renderDoctorOptions(true)}
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="bk-prio">Priority</Label>
                  <Select id="bk-prio" value={bkPriority} onChange={(e) => setBkPriority(e.target.value)}>
                    <option value="Normal">Normal</option>
                    <option value="Serious">Serious</option>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="bk-date">Date</Label>
                  <Input id="bk-date" type="date" value={bkDate} onChange={(e) => setBkDate(e.target.value)} required />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="bk-notes">Notes</Label>
                  <Input id="bk-notes" value={bkNotes} onChange={(e) => setBkNotes(e.target.value)} />
                </div>
                <div className="lg:col-span-5">
                  <Button type="submit">Book appointment</Button>
                </div>
              </form>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <CardTitle>Approve, assign token &amp; route appointments</CardTitle>
                <div className="w-full sm:w-64">
                  <Label htmlFor="ra-search" className="sr-only">Search appointments</Label>
                  <Input id="ra-search" type="search" value={search} onChange={(e) => setSearch(e.target.value)} />
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                {(
                  [
                    ["all", "All"],
                    ["pending", "Pending Approval"],
                    ["assigned", "Assigned"],
                    ["unpaid", "Unpaid"],
                    ["today", "Today"],
                  ] as const
                ).map(([k, lbl]) => (
                  <Button key={k} type="button" size="sm" variant={filter === k ? "default" : "outline"} onClick={() => setFilter(k)}>
                    {lbl}
                  </Button>
                ))}
              </div>
            </CardHeader>
            <CardContent>
              {filteredAppts.length === 0 ? (
                <EmptyState title="No matching appointments" description="Adjust filters or book a new appointment above." />
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Token</TableHead>
                      <TableHead>Patient</TableHead>
                      <TableHead>Doctor</TableHead>
                      <TableHead>Date</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="text-end">Billing</TableHead>
                      <TableHead>Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredAppts.map((a) => (
                      <TableRow key={a.id}>
                        <TableCell className="tabular-num">
                          {a.token_number ? <Badge variant="success">#{a.token_number}</Badge> : <Badge variant="warning">Pending</Badge>}
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-2">
                            <span className="font-semibold">{a.patient_name}</span>
                            {a.priority === "Serious" && <Badge variant="danger">Serious</Badge>}
                          </div>
                          <p className="text-xs text-text-muted">{a.disease}{a.vitals ? ` · Vitals: ${a.vitals}` : ""}</p>
                        </TableCell>
                        <TableCell>
                          {a.doctor_name}
                          {a.doctor_on_leave && <p className="text-xs text-danger">On Leave</p>}
                        </TableCell>
                        <TableCell className="tabular-num">{a.appointment_date}</TableCell>
                        <TableCell><StatusBadge status={a.status} /></TableCell>
                        <TableCell className="text-end tabular-num">
                          <p>₹{Number(a.fee || 50).toFixed(2)}</p>
                          <StatusBadge status={a.paid ? "Paid" : "Pending"} />
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-wrap items-center gap-2">
                            <Select
                              aria-label={`Select doctor for ${a.patient_name}`}
                              value={routeChoices[a.id] || ""}
                              onChange={(e) => setRouteChoices((p) => ({ ...p, [a.id]: e.target.value }))}
                            >
                              <option value="">Choose specialist...</option>
                              {renderDoctorOptions(false)}
                            </Select>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                const text = `${a.disease || ""} ${a.notes || ""}`.toLowerCase();
                                const specHints: Array<[RegExp, string]> = [
                                  [/heart|chest|bp|hypertension|cardiac|palpit|angio|dyspnea/, "cardio"],
                                  [/skin|rash|itch|dermat|allergic/, "dermat"],
                                  [/tooth|teeth|dental|caries|canal|gum/, "dent"],
                                  [/head|migraine|vertigo|numb|nerve|seizure|neuro/, "neuro"],
                                ];
                                const matchedHint = specHints.find(([re]) => re.test(text))?.[1];
                                const pool = doctors.filter(
                                  (d) => d.available && !d.on_leave && (d.today_booked || 0) < (d.daily_capacity || 25)
                                );
                                const specPool = matchedHint
                                  ? pool.filter((d) => (d.specialization || "").toLowerCase().includes(matchedHint))
                                  : pool.filter((d) => (d.specialization || "").toLowerCase().includes("general"));
                                const candidates = specPool.length > 0 ? specPool : pool;
                                const best = candidates.sort((x, y) => (y.experience_years || 0) - (x.experience_years || 0))[0];
                                if (best) {
                                  setRouteChoices((p) => ({ ...p, [a.id]: String(best.id) }));
                                } else {
                                  notify("No available doctors under capacity right now.", "error");
                                }
                              }}
                            >
                              Auto-Pick
                            </Button>
                            <Button type="button" size="sm" onClick={() => handleRoute(a.id)}>
                              {a.token_number ? "Reassign" : "Approve & route"}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                setVitalsAppt(a);
                                setVitalsVal(a.vitals || "");
                              }}
                            >
                              Vitals
                            </Button>
                            {!a.paid && (
                              <Button
                                type="button"
                                size="sm"
                                variant="success"
                                onClick={() => {
                                  setPayAppt(a);
                                  setCFee("50");
                                  setLFee("0");
                                }}
                              >
                                Pay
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

      {!loading && tab === "patients" && (
        <Card className="enter-panel">
          <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <CardTitle>Search &amp; edit patients</CardTitle>
            <div className="w-full sm:w-64 space-y-1">
              <Label htmlFor="rp-search">Search name or disease</Label>
              <Input id="rp-search" type="search" value={patSearch} onChange={(e) => setPatSearch(e.target.value)} />
            </div>
          </CardHeader>
          <CardContent>
            {filteredPatients.length === 0 ? (
              <EmptyState title="No patients found" description="Try another search query." />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-end">ID</TableHead>
                    <TableHead>Name</TableHead>
                    <TableHead className="text-end">Age</TableHead>
                    <TableHead>Gender</TableHead>
                    <TableHead>Concern</TableHead>
                    <TableHead>Action</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredPatients.map((p) => (
                    <TableRow key={p.id}>
                      <TableCell className="text-end tabular-num">{p.id}</TableCell>
                      <TableCell className="font-medium">{p.name}</TableCell>
                      <TableCell className="text-end tabular-num">{p.age}</TableCell>
                      <TableCell>{p.gender}</TableCell>
                      <TableCell>{p.disease}</TableCell>
                      <TableCell>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setEditPat(p);
                            setEpName(p.name);
                            setEpAge(String(p.age));
                            setEpGender(p.gender);
                            setEpDisease(p.disease);
                            setEpPhone(p.phone || "");
                          }}
                        >
                          Edit
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      )}

      {!loading && tab === "doctors" && (
        <Card className="enter-panel">
          <CardHeader>
            <CardTitle>Doctors separated by department / post</CardTitle>
            <CardDescription>Sorted by years of experience so serious cases reach senior specialists first.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            {Object.entries(groupedDoctors).map(([spec, list]) => (
              <div key={spec} className="space-y-2">
                <h3 className="text-base font-semibold">{spec} ({list.length})</h3>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Doctor</TableHead>
                      <TableHead>Shift</TableHead>
                      <TableHead className="text-end">Experience</TableHead>
                      <TableHead className="text-end">Booked today</TableHead>
                      <TableHead>Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {list.map((d) => (
                      <TableRow key={d.id}>
                        <TableCell className="font-medium">{d.name}</TableCell>
                        <TableCell>{d.shift_slot || "Morning"} ({d.shift_days || "Mon-Sat"})</TableCell>
                        <TableCell className="text-end tabular-num">
                          {d.experience_years || 0} yrs {(d.experience_years || 0) >= 10 && <Badge variant="success">Senior</Badge>}
                        </TableCell>
                        <TableCell className="text-end tabular-num min-w-28">
                          <CapacityBar value={d.today_booked || 0} max={d.daily_capacity || 25} label="Today" />
                        </TableCell>
                        <TableCell>
                          {d.on_leave ? (
                            <Badge variant="warning">On Leave ({d.leave_start} to {d.leave_end})</Badge>
                          ) : (
                            <StatusBadge status={d.available ? "Available" : "Occupied"} />
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {!loading && tab === "leave" && (
        <div className="space-y-6 enter-panel">
          <Card>
            <CardHeader>
              <CardTitle>Request leave</CardTitle>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleSubmitLeave} className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div className="space-y-1">
                  <Label htmlFor="rlv-start">From (Date / Day / Year)</Label>
                  <Input id="rlv-start" type="date" value={lvStart} onChange={(e) => setLvStart(e.target.value)} required />
                  {lvStart && <p className="text-xs text-text-muted">{formatDateWithDay(lvStart)}</p>}
                </div>
                <div className="space-y-1">
                  <Label htmlFor="rlv-end">To (Date / Day / Year)</Label>
                  <Input id="rlv-end" type="date" value={lvEnd} onChange={(e) => setLvEnd(e.target.value)} required />
                  {lvEnd && (
                    <p className="text-xs text-text-muted">
                      {formatDateWithDay(lvEnd)}
                      {(() => {
                        const days = countLeaveDays(lvStart, lvEnd);
                        return days ? ` · ${days} day${days > 1 ? "s" : ""}` : "";
                      })()}
                    </p>
                  )}
                </div>
                <div className="space-y-1 sm:col-span-3">
                  <Label htmlFor="rlv-reason">Reason</Label>
                  <Input id="rlv-reason" value={lvReason} onChange={(e) => setLvReason(e.target.value)} required />
                </div>
                <div className="sm:col-span-3">
                  <Button type="submit">Send to Admin for Approval</Button>
                </div>
              </form>
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>My leave requests</CardTitle></CardHeader>
            <CardContent>
              {leaves.length === 0 ? (
                <EmptyState title="No leave requests" description="Your submitted requests appear here." />
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow><TableHead>From (Day, Date, Year)</TableHead><TableHead>To (Day, Date, Year)</TableHead><TableHead>Reason</TableHead><TableHead>Admin Approval</TableHead></TableRow>
                  </TableHeader>
                  <TableBody>
                    {leaves.map((l) => (
                      <TableRow key={l.id}>
                        <TableCell className="tabular-num">{formatDateWithDay(l.start_date)}</TableCell>
                        <TableCell className="tabular-num">{formatDateWithDay(l.end_date)}</TableCell>
                        <TableCell>{l.reason}</TableCell>
                        <TableCell><StatusBadge status={l.status} /></TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      <Dialog open={Boolean(payAppt)} onOpenChange={(o) => !o && setPayAppt(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Collect payment — {payAppt?.patient_name}</DialogTitle>
            <DialogDescription>Enter itemized consultation and lab fees.</DialogDescription>
          </DialogHeader>
          <form onSubmit={handlePay} className="space-y-4">
            <div className="space-y-1">
              <Label htmlFor="pay-c">Consultation fee (₹)</Label>
              <Input id="pay-c" type="number" step="0.01" value={cFee} onChange={(e) => setCFee(e.target.value)} required />
            </div>
            <div className="space-y-1">
              <Label htmlFor="pay-l">Lab / procedure fee (₹)</Label>
              <Input id="pay-l" type="number" step="0.01" value={lFee} onChange={(e) => setLFee(e.target.value)} required />
            </div>
            <Button type="submit" variant="success">Mark paid &amp; generate receipt</Button>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(vitalsAppt)} onOpenChange={(o) => !o && setVitalsAppt(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Pre-checkup vitals — {vitalsAppt?.patient_name}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSaveVitals} className="space-y-4">
            <div className="space-y-1">
              <Label htmlFor="vit-val">Vitals (BP, Temp, Pulse, Weight)</Label>
              <Input id="vit-val" value={vitalsVal} onChange={(e) => setVitalsVal(e.target.value)} required />
            </div>
            <Button type="submit">Save vitals</Button>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(editPat)} onOpenChange={(o) => !o && setEditPat(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Edit patient #{editPat?.id}</DialogTitle></DialogHeader>
          <form onSubmit={handleSavePatient} className="space-y-3">
            <div className="space-y-1"><Label htmlFor="ep-n">Name</Label><Input id="ep-n" value={epName} onChange={(e) => setEpName(e.target.value)} required /></div>
            <div className="space-y-1"><Label htmlFor="ep-a">Age</Label><Input id="ep-a" type="number" value={epAge} onChange={(e) => setEpAge(e.target.value)} required /></div>
            <div className="space-y-1">
              <Label htmlFor="ep-g">Gender</Label>
              <Select id="ep-g" value={epGender} onChange={(e) => setEpGender(e.target.value)}>
                <option value="Male">Male</option><option value="Female">Female</option><option value="Other">Other</option>
              </Select>
            </div>
            <div className="space-y-1"><Label htmlFor="ep-d">Concern</Label><Input id="ep-d" value={epDisease} onChange={(e) => setEpDisease(e.target.value)} required /></div>
            <div className="space-y-1"><Label htmlFor="ep-p">Phone</Label><Input id="ep-p" value={epPhone} onChange={(e) => setEpPhone(e.target.value)} /></div>
            <Button type="submit">Save changes</Button>
          </form>
        </DialogContent>
      </Dialog>
    </PortalShell>
  );
}
