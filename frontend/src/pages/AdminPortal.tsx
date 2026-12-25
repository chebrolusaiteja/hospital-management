import React, { useEffect, useState } from "react";
import {
  BedDouble,
  CalendarOff,
  Download,
  Pill,
  Stethoscope,
  UserCheck,
  Users,
} from "lucide-react";
import { api, getCsrfToken } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Label, Select } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  EmptyState,
  ErrorRetryState,
  LoadingPanel,
  PortalShell,
  StatusBadge,
  TruncatedText,
  formatDateWithDay,
  type ToastMessage,
} from "@/components/PortalShell";
import { RadialGauge } from "@/components/MotionPrimitives";
import type {
  Appointment,
  AuditLog,
  Bed,
  DailyLog,
  Doctor,
  InventoryItem,
  LeaveRequest,
  Patient,
  User,
} from "@/types/hms";

interface StaffApp {
  id: number;
  full_name: string;
  role: string;
  specialization?: string;
  license_no?: string;
  experience_years?: number;
  phone?: string;
  username: string;
}

interface ReceptionistUser {
  id: number;
  username: string;
  full_name: string;
  phone: string;
  status: string;
  is_active: boolean;
}

interface PendingInvite {
  id: number;
  user_id: number;
  doctor_id?: number | null;
  role: "Doctor" | "Receptionist";
  full_name: string;
  email: string;
  specialization?: string | null;
  phone?: string | null;
  expires_at: string;
}

export function AdminPortal({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [tab, setTab] = useState("patients");
  const [dailyLogs, setDailyLogs] = useState<DailyLog[]>([]);
  const [appts, setAppts] = useState<Appointment[]>([]);
  const [apps, setApps] = useState<StaffApp[]>([]);
  const [leaves, setLeaves] = useState<LeaveRequest[]>([]);
  const [beds, setBeds] = useState<Bed[]>([]);
  const [catalog, setCatalog] = useState<InventoryItem[]>([]);
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [patients, setPatients] = useState<Patient[]>([]);
  const [receptionists, setReceptionists] = useState<ReceptionistUser[]>([]);
  const [invites, setInvites] = useState<PendingInvite[]>([]);
  const [audit, setAudit] = useState<AuditLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<ToastMessage | null>(null);

  // Daily logs filters
  const [dlDate, setDlDate] = useState(new Date().toISOString().slice(0, 10));
  const [dlFrom, setDlFrom] = useState("");
  const [dlTo, setDlTo] = useState("");
  const [dlDoc, setDlDoc] = useState("");
  const [dlPat, setDlPat] = useState("");
  const [patSearch, setPatSearch] = useState("");

  // Beds
  const [nbWard, setNbWard] = useState("ICU");
  const [nbNum, setNbNum] = useState("");
  const [bedPatMap, setBedPatMap] = useState<Record<number, string>>({});

  // Inventory CSV & manual
  const [ivReplace, setIvReplace] = useState(false);
  const [ivFile, setIvFile] = useState<File | null>(null);
  const [ivName, setIvName] = useState("");
  const [ivCat, setIvCat] = useState("Tablet");
  const [ivPrice, setIvPrice] = useState("");
  const [ivQty, setIvQty] = useState("");
  const [ivUnit, setIvUnit] = useState("strip of 10");
  const [ivPurpose, setIvPurpose] = useState("");

  // Add Doctor
  const [dnName, setDnName] = useState("");
  const [dnSpec, setDnSpec] = useState("");
  const [dnExp, setDnExp] = useState("5");
  const [dnPhone, setDnPhone] = useState("");
  const [dnEmail, setDnEmail] = useState("");
  const [dnSlot, setDnSlot] = useState("Morning (09:00-14:00)");
  const [dnDays, setDnDays] = useState("Mon-Sat");
  const [dnCap, setDnCap] = useState("25");

  // Add Receptionist
  const [rnName, setRnName] = useState("");
  const [rnPhone, setRnPhone] = useState("");
  const [rnEmail, setRnEmail] = useState("");

  // Audit filters
  const [auActor, setAuActor] = useState("");
  const [auFrom, setAuFrom] = useState("");
  const [auTo, setAuTo] = useState("");

  // Modals
  const [schDoc, setSchDoc] = useState<Doctor | null>(null);
  const [schSlot, setSchSlot] = useState("Morning (09:00-14:00)");
  const [schDays, setSchDays] = useState("Mon-Sat");
  const [schCap, setSchCap] = useState("25");
  const [confirmDelPat, setConfirmDelPat] = useState<Patient | null>(null);
  const [confirmDelMed, setConfirmDelMed] = useState<InventoryItem | null>(null);
  const [confirmCancelInv, setConfirmCancelInv] = useState<PendingInvite | null>(null);
  const [n8nStatus, setN8nStatus] = useState<{ webhook_configured: boolean; secret_configured: boolean; api_key_configured: boolean; endpoints: string[] } | null>(null);

  function notify(text: string, variant: "success" | "error" = "success") {
    setToast({ id: Date.now(), text, variant });
  }

  async function loadAll() {
    try {
      const qsLogs = new URLSearchParams();
      if (dlFrom && dlTo) {
        qsLogs.set("from_date", dlFrom);
        qsLogs.set("to_date", dlTo);
      } else {
        qsLogs.set("date", dlDate);
      }
      if (dlDoc.trim()) qsLogs.set("doctor", dlDoc.trim());
      if (dlPat.trim()) qsLogs.set("patient", dlPat.trim());

      const qsAudit = new URLSearchParams();
      if (auActor.trim()) qsAudit.set("actor", auActor.trim());
      if (auFrom) qsAudit.set("from_date", auFrom);
      if (auTo) qsAudit.set("to_date", auTo);

      const [lRes, apRes, aRes, lvRes, bRes, cRes, docRes, pRes, rRes, invRes, auRes, n8nRes] = await Promise.all([
        api<DailyLog[]>(`/api/admin/daily-logs?${qsLogs.toString()}`),
        api<Appointment[]>("/api/appointments?limit=300"),
        api<StaffApp[]>("/api/admin/applications"),
        api<LeaveRequest[]>("/api/admin/leaves"),
        api<Bed[]>("/api/admin/beds"),
        api<InventoryItem[]>("/api/admin/inventory"),
        api<Doctor[]>("/api/doctors"),
        api<Patient[]>("/api/patients"),
        api<ReceptionistUser[]>("/api/admin/receptionists"),
        api<PendingInvite[]>("/api/admin/invites"),
        api<AuditLog[]>(`/api/admin/audit?${qsAudit.toString()}`),
        api<{ webhook_configured: boolean; secret_configured: boolean; api_key_configured: boolean; endpoints: string[] }>("/api/admin/n8n/status"),
      ]);
      setDailyLogs(lRes);
      setAppts(apRes);
      setApps(aRes);
      setLeaves(lvRes);
      setBeds(bRes);
      setCatalog(cRes);
      setDoctors(docRes);
      setPatients(pRes);
      setReceptionists(rRes);
      setInvites(invRes);
      setAudit(auRes);
      setN8nStatus(n8nRes);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load admin dashboard.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, [dlDate, dlFrom, dlTo, dlDoc, dlPat, auActor, auFrom, auTo]);

  async function handleSendReminders() {
    try {
      const res = await api<{ checked: number; sent: number }>("/api/admin/send-reminders", { method: "POST" });
      notify(`Checked ${res.checked} follow-up(s); emailed ${res.sent}.`);
      loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not send reminders.", "error");
    }
  }

  async function handleSeedDemo() {
    try {
      const res = await api<{ message: string }>("/api/admin/seed-demo", { method: "POST" });
      notify(res.message);
      loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not load sample data.", "error");
    }
  }

  async function handleEmailDailySummary() {
    try {
      const res = await api<{ sent: number; completed: number; collected: number }>("/api/admin/daily-summary-email", { method: "POST" });
      notify(`Daily summary emailed to ${res.sent} Admin(s): ${res.completed} checkups, ₹${res.collected.toFixed(2)} collected.`);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not send daily summary.", "error");
    }
  }

  async function handleTestN8n() {
    try {
      const res = await api<{ ok: boolean; message: string }>("/api/admin/n8n/test", { method: "POST" });
      notify(res.message);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not trigger n8n test webhook.", "error");
    }
  }

  async function handleResendInvite(iid: number) {
    try {
      const res = await api<{ email_sent?: boolean }>(`/api/admin/invites/${iid}/resend`, { method: "POST" });
      notify(res.email_sent ? "Invitation reminder sent via Resend." : "Invitation refreshed.");
      loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not resend invitation.", "error");
    }
  }

  async function handleCancelInvite(iid: number) {
    try {
      await api(`/api/admin/invites/${iid}`, { method: "DELETE" });
      notify("Pending invitation cancelled.");
      loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not cancel invitation.", "error");
    }
  }

  async function handleDecideApp(uid: number, decision: "Approved" | "Rejected") {
    try {
      const res = await api<{ email_sent?: boolean }>(`/api/admin/applications/${uid}/decision`, {
        method: "POST",
        body: JSON.stringify({ decision }),
      });
      notify(res.email_sent ? `Application ${decision}. Email sent via Resend.` : `Application ${decision}.`);
      loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Decision failed.", "error");
    }
  }

  async function handleDecideLeave(lid: number, decision: "Approved" | "Rejected") {
    try {
      const res = await api<{ emails_sent?: number }>(`/api/admin/leaves/${lid}/decision`, {
        method: "POST",
        body: JSON.stringify({ decision }),
      });
      notify(
        res.emails_sent
          ? `Leave ${decision}. ${res.emails_sent} Resend notification(s) sent.`
          : `Leave ${decision}.`
      );
      loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Leave decision failed.", "error");
    }
  }

  async function handleAddBed(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api("/api/admin/beds", { method: "POST", body: JSON.stringify({ ward: nbWard, bed_number: nbNum }) });
      setNbNum("");
      notify("Bed added.");
      loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not add bed.", "error");
    }
  }

  async function handleAssignBed(bid: number) {
    try {
      await api(`/api/admin/beds/${bid}`, {
        method: "PATCH",
        body: JSON.stringify({ patient_id: bedPatMap[bid] || null }),
      });
      notify("Bed updated.");
      loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not update bed.", "error");
    }
  }

  async function handleUploadCsv(e: React.FormEvent) {
    e.preventDefault();
    if (!ivFile) return;
    const fd = new FormData();
    fd.append("file", ivFile);
    fd.append("replace_all", ivReplace ? "true" : "false");
    try {
      const res = await fetch("/api/admin/inventory/upload", {
        method: "POST",
        headers: { "X-CSRFToken": getCsrfToken() },
        credentials: "include",
        body: fd,
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Upload failed");
      setIvFile(null);
      notify(`Catalog synced: ${json.inserted} added, ${json.updated} updated, ${json.deleted} removed.`);
      loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : "CSV upload failed.", "error");
    }
  }

  async function handleAddCatalog(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api("/api/admin/inventory", {
        method: "POST",
        body: JSON.stringify({
          name: ivName,
          category: ivCat,
          price_inr: ivPrice,
          quantity: ivQty,
          unit: ivUnit,
          purpose: ivPurpose,
        }),
      });
      setIvName("");
      setIvPrice("");
      setIvQty("");
      setIvPurpose("");
      notify("Catalog item added.");
      loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not add catalog item.", "error");
    }
  }

  async function handleAddDoctor(e: React.FormEvent) {
    e.preventDefault();
    try {
      const res = await api<{ email_sent?: boolean }>("/api/admin/doctors", {
        method: "POST",
        body: JSON.stringify({
          name: dnName,
          specialization: dnSpec,
          experience_years: dnExp,
          phone: dnPhone,
          email: dnEmail,
          shift_slot: dnSlot,
          shift_days: dnDays,
          daily_capacity: dnCap,
        }),
      });
      setDnName("");
      setDnSpec("");
      setDnPhone("");
      setDnEmail("");
      setDnSlot("Morning (09:00-14:00)");
      setDnDays("Mon-Sat");
      setDnCap("25");
      notify(
        res.email_sent
          ? "Doctor added and full onboarding details emailed via Resend."
          : "Doctor added. They can set their password on Sign In."
      );
      loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not add doctor.", "error");
    }
  }

  async function handleAddRec(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api("/api/admin/receptionists", {
        method: "POST",
        body: JSON.stringify({ name: rnName, phone: rnPhone, email: rnEmail }),
      });
      setRnName("");
      setRnPhone("");
      setRnEmail("");
      notify("Receptionist added and password setup link sent.");
      loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not add receptionist.", "error");
    }
  }

  async function handleSaveSchedule(e: React.FormEvent) {
    e.preventDefault();
    if (!schDoc) return;
    try {
      await api(`/api/admin/doctors/${schDoc.id}/schedule`, {
        method: "PATCH",
        body: JSON.stringify({ shift_slot: schSlot, shift_days: schDays, daily_capacity: schCap }),
      });
      setSchDoc(null);
      notify("Doctor schedule updated.");
      loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not update schedule.", "error");
    }
  }

  async function handleToggleUser(uid: number) {
    try {
      const res = await api<{ is_active: boolean }>(`/api/admin/users/${uid}/toggle-active`, { method: "POST" });
      notify(res.is_active ? "Account activated." : "Account deactivated.");
      loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not toggle user.", "error");
    }
  }

  async function handleDeletePatient() {
    if (!confirmDelPat) return;
    try {
      await api(`/api/patients/${confirmDelPat.id}`, { method: "DELETE" });
      setConfirmDelPat(null);
      notify("Patient deleted.");
      loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not delete patient.", "error");
    }
  }

  return (
    <PortalShell
      title="Admin Command Center"
      user={user}
      activeTab={tab}
      onTabChange={setTab}
      onLogout={onLogout}
      toast={toast}
      navItems={[
        { id: "patients", label: "Patients", icon: <Users className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" /> },
        { id: "approvals", label: "Staff Approvals", badge: apps.length, icon: <UserCheck className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" /> },
        { id: "leaves", label: "Leave Requests", badge: leaves.filter((l) => l.status === "Pending").length, icon: <CalendarOff className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" /> },
        { id: "beds", label: "Beds & Wards", icon: <BedDouble className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" /> },
        { id: "inventory", label: "Pharmacy Catalog", icon: <Pill className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" /> },
        { id: "doctors", label: "Doctors", icon: <Stethoscope className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" /> },
        { id: "receptionists", label: "Receptionists", icon: <UserCheck className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" /> },
      ]}
    >
      {loading && <LoadingPanel />}
      {error && <ErrorRetryState message={error} onRetry={loadAll} />}

      {!loading && tab === "daily-logs" && (
        <Card className="enter-panel">
          <CardHeader className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <CardTitle>Daily completed treatment log</CardTitle>
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" variant="outline" size="sm" asChild>
                  <a href="/api/admin/export/appointments">
                    <Download className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                    Appointments CSV
                  </a>
                </Button>
                <Button type="button" variant="outline" size="sm" onClick={handleEmailDailySummary}>Email Daily Summary</Button>
              </div>
              {dailyLogs.length > 0 && (
                <RadialGauge
                  value={dailyLogs.filter((r) => r.paid).length}
                  max={dailyLogs.length}
                  label="Settled bills"
                />
              )}
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <div className="space-y-1">
                <Label htmlFor="dl-date">Single date</Label>
                <Input id="dl-date" type="date" value={dlDate} onChange={(e) => { setDlFrom(""); setDlTo(""); setDlDate(e.target.value); }} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="dl-from">From date</Label>
                <Input id="dl-from" type="date" value={dlFrom} onChange={(e) => setDlFrom(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="dl-to">To date</Label>
                <Input id="dl-to" type="date" value={dlTo} onChange={(e) => setDlTo(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="dl-doc">Filter doctor</Label>
                <Input id="dl-doc" type="search" value={dlDoc} onChange={(e) => setDlDoc(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="dl-pat">Filter patient</Label>
                <Input id="dl-pat" type="search" value={dlPat} onChange={(e) => setDlPat(e.target.value)} />
              </div>
            </div>
          </CardHeader>
          <CardContent>
            {dailyLogs.length === 0 ? (
              <EmptyState title="No completed treatments" description="Completed checkups appear here automatically." />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Time</TableHead>
                    <TableHead>Patient</TableHead>
                    <TableHead>Doctor</TableHead>
                    <TableHead>Clinical / Feedback</TableHead>
                    <TableHead className="text-end">Billing</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {dailyLogs.map((r) => (
                    <TableRow key={r.id}>
                      <TableCell className="tabular-num">{r.visit_date} {r.completed_time}</TableCell>
                      <TableCell>
                        <p className="font-medium">{r.patient_name}</p>
                        <p className="text-xs text-text-muted">{r.patient_age} yrs, {r.patient_gender}</p>
                      </TableCell>
                      <TableCell>{r.doctor_name}</TableCell>
                      <TableCell>
                        <TruncatedText text={r.diagnosis || r.prescription || "Completed"} />
                        {r.discharged && <Badge variant="success">Discharged {r.discharged_time || ""}</Badge>}
                        {r.feedback_rating && <Badge>Rating {r.feedback_rating}/5</Badge>}
                      </TableCell>
                      <TableCell className="text-end tabular-num">
                        <p>₹{Number(r.fee || 50).toFixed(2)}</p>
                        <StatusBadge status={r.paid ? "Paid" : "Pending"} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      )}

      {!loading && tab === "approvals" && (
        <Card className="enter-panel">
          <CardHeader><CardTitle>Pending staff applications</CardTitle></CardHeader>
          <CardContent>
            {apps.length === 0 ? (
              <EmptyState title="No pending applications" description="New Doctor and Receptionist signups appear here." />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow><TableHead>Name</TableHead><TableHead>Role</TableHead><TableHead>Specialization</TableHead><TableHead>Decision</TableHead></TableRow>
                </TableHeader>
                <TableBody>
                  {apps.map((u) => (
                    <TableRow key={u.id}>
                      <TableCell className="font-medium">{u.full_name}</TableCell>
                      <TableCell><Badge>{u.role}</Badge></TableCell>
                      <TableCell>{u.specialization || "—"}</TableCell>
                      <TableCell>
                        <div className="flex gap-2">
                          <Button type="button" size="sm" variant="success" onClick={() => handleDecideApp(u.id, "Approved")}>Approve</Button>
                          <Button type="button" size="sm" variant="destructive" onClick={() => handleDecideApp(u.id, "Rejected")}>Reject</Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      )}

      {!loading && tab === "leaves" && (
        <Card className="enter-panel">
          <CardHeader><CardTitle>Staff leave requests</CardTitle></CardHeader>
          <CardContent>
            {leaves.length === 0 ? (
              <EmptyState title="No leave requests" description="Doctor and Receptionist leave requests appear here." />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow><TableHead>Staff</TableHead><TableHead>Role</TableHead><TableHead>Dates</TableHead><TableHead>Reason</TableHead><TableHead>Status</TableHead><TableHead>Decision</TableHead></TableRow>
                </TableHeader>
                <TableBody>
                  {leaves.map((l) => (
                    <TableRow key={l.id}>
                      <TableCell className="font-medium">{l.staff_name}</TableCell>
                      <TableCell><Badge>{l.role}</Badge></TableCell>
                      <TableCell className="tabular-num">{formatDateWithDay(l.start_date)} to {formatDateWithDay(l.end_date)}</TableCell>
                      <TableCell>
                        {l.reason}
                        {l.affected_count ? <p className="text-xs text-danger">{l.affected_count} appt(s) affected</p> : null}
                      </TableCell>
                      <TableCell><StatusBadge status={l.status} /></TableCell>
                      <TableCell>
                        {l.status === "Pending" && (
                          <div className="flex gap-2">
                            <Button type="button" size="sm" variant="success" onClick={() => handleDecideLeave(l.id, "Approved")}>Approve</Button>
                            <Button type="button" size="sm" variant="destructive" onClick={() => handleDecideLeave(l.id, "Rejected")}>Reject</Button>
                          </div>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      )}

      {!loading && tab === "beds" && (
        <div className="space-y-6 enter-panel">
          {["ICU", "General", "Emergency", ...Array.from(new Set(beds.map((b) => b.ward))).filter((w) => !["ICU", "General", "Emergency"].includes(w))].map((wardName) => {
            const wardBeds = beds.filter((b) => b.ward === wardName);
            if (wardBeds.length === 0) return null;
            const occCount = wardBeds.filter((b) => b.status === "Occupied").length;
            const clnCount = wardBeds.filter((b) => b.status === "Cleaning").length;
            const avlCount = wardBeds.filter((b) => b.status === "Available").length;
            return (
              <Card key={wardName}>
                <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 space-y-0">
                  <div className="flex items-center gap-3">
                    <CardTitle>{wardName} Ward</CardTitle>
                    <span className="text-xs text-text-muted tabular-num">
                      {occCount} of {wardBeds.length} occupied ({wardBeds.length ? Math.round((occCount / wardBeds.length) * 100) : 0}%)
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 tabular-num">
                    <Badge variant="danger">Occupied: {occCount}</Badge>
                    <Badge variant="warning">Cleaning: {clnCount}</Badge>
                    <Badge variant="success">Available: {avlCount}</Badge>
                  </div>
                </CardHeader>
                <CardContent>
                  <Table>
                    <TableHeader>
                      <TableRow><TableHead>Bed</TableHead><TableHead>Status</TableHead><TableHead>Patient</TableHead><TableHead>Action</TableHead></TableRow>
                    </TableHeader>
                    <TableBody>
                      {wardBeds.map((b) => (
                        <TableRow key={b.id}>
                          <TableCell className="font-semibold">{b.bed_number}</TableCell>
                          <TableCell><StatusBadge status={b.status} /></TableCell>
                          <TableCell>{b.patient_name || "—"}</TableCell>
                          <TableCell>
                            <div className="flex flex-wrap gap-2">
                              <Select
                                aria-label={`Assign patient to ${b.bed_number}`}
                                value={bedPatMap[b.id] || ""}
                                onChange={(e) => setBedPatMap((p) => ({ ...p, [b.id]: e.target.value }))}
                              >
                                <option value="">Release / Empty</option>
                                {patients.map((p) => (
                                  <option key={p.id} value={p.id}>{p.name}</option>
                                ))}
                              </Select>
                              <Button type="button" size="sm" onClick={() => handleAssignBed(b.id)}>Update</Button>
                              {b.status === "Cleaning" && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="success"
                                  onClick={async () => {
                                    await api(`/api/admin/beds/${b.id}/ready`, { method: "PATCH" });
                                    notify(`Bed ${b.bed_number} marked Available.`);
                                    loadAll();
                                  }}
                                >
                                  Mark ready
                                </Button>
                              )}
                            </div>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </CardContent>
              </Card>
            );
          })}

          <Card>
            <CardHeader><CardTitle>Add ward bed</CardTitle></CardHeader>
            <CardContent>
              <form onSubmit={handleAddBed} className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="space-y-1">
                  <Label htmlFor="nb-ward">Ward</Label>
                  <Select id="nb-ward" value={nbWard} onChange={(e) => setNbWard(e.target.value)}>
                    <option value="ICU">ICU</option><option value="General">General</option><option value="Emergency">Emergency</option>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="nb-num">Bed number</Label>
                  <Input id="nb-num" value={nbNum} onChange={(e) => setNbNum(e.target.value)} required />
                </div>
                <div className="flex items-end"><Button type="submit">Add bed</Button></div>
              </form>
            </CardContent>
          </Card>
        </div>
      )}

      {!loading && tab === "inventory" && (
        <div className="space-y-6 enter-panel">
          <Card>
            <CardHeader>
              <CardTitle>Available medicines &amp; lab catalog (INR)</CardTitle>
            </CardHeader>
            <CardContent>
              {catalog.length === 0 ? (
                <EmptyState title="No medicines in catalog" description="Add a medicine below or upload a CSV file." />
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow><TableHead>Name</TableHead><TableHead>Form</TableHead><TableHead>Purpose</TableHead><TableHead className="text-end">Price (INR)</TableHead><TableHead className="text-end">Stock</TableHead><TableHead>Action</TableHead></TableRow>
                  </TableHeader>
                  <TableBody>
                    {catalog.map((i) => (
                      <TableRow key={i.id}>
                        <TableCell className="font-medium">{i.name}</TableCell>
                        <TableCell><Badge>{i.category}</Badge></TableCell>
                        <TableCell><TruncatedText text={i.purpose} /></TableCell>
                        <TableCell className="text-end font-mono tabular-num">₹{Number(i.price_inr).toFixed(2)}</TableCell>
                        <TableCell className="text-end tabular-num">{i.quantity} {i.unit}</TableCell>
                        <TableCell>
                          <Button
                            type="button"
                            size="sm"
                            variant="destructive"
                            onClick={() => setConfirmDelMed(i)}
                          >
                            Delete
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle>Add medicine manually</CardTitle></CardHeader>
            <CardContent>
              <form onSubmit={handleAddCatalog} className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="space-y-1"><Label htmlFor="iv-name">Name</Label><Input id="iv-name" value={ivName} onChange={(e) => setIvName(e.target.value)} required /></div>
                <div className="space-y-1">
                  <Label htmlFor="iv-cat">Form</Label>
                  <Select id="iv-cat" value={ivCat} onChange={(e) => setIvCat(e.target.value)}>
                    <option>Tablet</option><option>Injection</option><option>Syrup</option><option>Powder</option><option>Lab Test</option>
                  </Select>
                </div>
                <div className="space-y-1"><Label htmlFor="iv-price">Price (INR)</Label><Input id="iv-price" type="number" step="0.01" value={ivPrice} onChange={(e) => setIvPrice(e.target.value)} required /></div>
                <div className="space-y-1"><Label htmlFor="iv-qty">Stock qty</Label><Input id="iv-qty" type="number" value={ivQty} onChange={(e) => setIvQty(e.target.value)} required /></div>
                <div className="space-y-1"><Label htmlFor="iv-unit">Unit</Label><Input id="iv-unit" value={ivUnit} onChange={(e) => setIvUnit(e.target.value)} required /></div>
                <div className="space-y-1"><Label htmlFor="iv-purpose">Purpose</Label><Input id="iv-purpose" value={ivPurpose} onChange={(e) => setIvPurpose(e.target.value)} required /></div>
                <div className="sm:col-span-3"><Button type="submit">Add medicine</Button></div>
              </form>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between gap-2">
              <div>
                <CardTitle>Bulk upload medicine &amp; lab catalog (.csv)</CardTitle>
                <CardDescription>Updates INR prices, purposes, and stock automatically.</CardDescription>
              </div>
              <Button type="button" variant="outline" size="sm" asChild>
                <a href="/api/admin/inventory/sample">Sample CSV</a>
              </Button>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleUploadCsv} className="space-y-3">
                <div className="space-y-1">
                  <Label htmlFor="iv-file">CSV file</Label>
                  <Input id="iv-file" type="file" accept=".csv" onChange={(e) => setIvFile(e.target.files?.[0] || null)} required />
                </div>
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={ivReplace} onChange={(e) => setIvReplace(e.target.checked)} />
                  Remove items not in uploaded file
                </label>
                <Button type="submit">Upload &amp; sync catalog</Button>
              </form>
            </CardContent>
          </Card>
        </div>
      )}

      {!loading && tab === "doctors" && (
        <div className="space-y-6 enter-panel">
          {Object.entries(
            doctors.reduce<Record<string, Doctor[]>>((groups, d) => {
              const key = d.specialization || "General";
              if (!groups[key]) groups[key] = [];
              groups[key].push(d);
              return groups;
            }, {})
          ).map(([spec, specDoctors]) => {
            const activeCount = specDoctors.filter((d) => d.is_active !== false && !d.on_leave).length;
            const inactiveCount = specDoctors.length - activeCount;
            const sortedDocs = [...specDoctors].sort(
              (a, b) =>
                Number(b.is_active !== false && !b.on_leave) -
                Number(a.is_active !== false && !a.on_leave)
            );
            return (
              <Card key={spec}>
                <CardHeader className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <CardTitle>{spec}</CardTitle>
                    <CardDescription>{specDoctors.length} specialist(s)</CardDescription>
                  </div>
                  <div className="flex flex-wrap gap-2 tabular-num">
                    <Badge variant="success">Active: {activeCount}</Badge>
                    {inactiveCount > 0 && <Badge variant="danger">Inactive: {inactiveCount}</Badge>}
                  </div>
                </CardHeader>
                <CardContent>
                  <Table>
                    <TableHeader>
                      <TableRow><TableHead>Doctor</TableHead><TableHead>Experience</TableHead><TableHead>Timings</TableHead><TableHead>Active Status</TableHead><TableHead>Actions</TableHead></TableRow>
                    </TableHeader>
                    <TableBody>
                      {sortedDocs.map((d) => {
                        const isActive = d.is_active !== false && !d.on_leave;
                        return (
                          <TableRow key={d.id}>
                            <TableCell className="font-medium">{d.name}</TableCell>
                            <TableCell className="tabular-num">{d.experience_years} yrs</TableCell>
                            <TableCell className="text-sm text-text-muted">{d.shift_slot || "Morning (09:00-14:00)"} · {d.shift_days || "Mon-Sat"}</TableCell>
                            <TableCell>
                              <div className="flex flex-wrap items-center gap-1.5">
                                <Badge variant={isActive ? "success" : "danger"}>
                                  {d.on_leave ? "On Leave" : isActive ? "Active" : "Inactive"}
                                </Badge>
                                <StatusBadge status={d.available ? "Available" : "Occupied"} />
                              </div>
                            </TableCell>
                            <TableCell>
                              <div className="flex flex-wrap gap-2">
                                <Button type="button" size="sm" variant="outline" onClick={() => {
                                  setSchDoc(d);
                                  setSchSlot(d.shift_slot || "Morning (09:00-14:00)");
                                  setSchDays(d.shift_days || "Mon-Sat");
                                  setSchCap(String(d.daily_capacity || 25));
                                }}>Schedule</Button>
                                {d.user_id && (
                                  <Button type="button" size="sm" variant={d.is_active === false ? "success" : "destructive"} onClick={() => handleToggleUser(d.user_id!)}>
                                    {d.is_active === false ? "Activate" : "Deactivate"}
                                  </Button>
                                )}
                              </div>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </CardContent>
              </Card>
            );
          })}

          {invites.filter((inv) => inv.role === "Doctor").length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>Pending doctor invitations</CardTitle>
                <CardDescription>Invited doctors appear on the active roster after they click Accept.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-2">
                {invites.filter((inv) => inv.role === "Doctor").map((inv) => (
                  <div key={inv.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-bg-muted p-3">
                    <div>
                      <p className="font-medium">{inv.full_name} · {inv.specialization || "General"}</p>
                      <p className="text-xs text-text-muted">{inv.email}</p>
                    </div>
                    <div className="flex gap-2">
                      <Button type="button" size="sm" variant="outline" onClick={() => handleResendInvite(inv.id)}>Resend invite</Button>
                      <Button type="button" size="sm" variant="destructive" onClick={() => setConfirmCancelInv(inv)}>Cancel</Button>
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader><CardTitle>Add doctor</CardTitle></CardHeader>
            <CardContent>
              <form onSubmit={handleAddDoctor} className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="space-y-1"><Label htmlFor="dn-name">Doctor name</Label><Input id="dn-name" value={dnName} onChange={(e) => setDnName(e.target.value)} required /></div>
                <div className="space-y-1"><Label htmlFor="dn-spec">Specialization</Label><Input id="dn-spec" value={dnSpec} onChange={(e) => setDnSpec(e.target.value)} required /></div>
                <div className="space-y-1"><Label htmlFor="dn-exp">Experience (years)</Label><Input id="dn-exp" type="number" value={dnExp} onChange={(e) => setDnExp(e.target.value)} required /></div>
                <div className="space-y-1"><Label htmlFor="dn-phone">Phone</Label><Input id="dn-phone" value={dnPhone} onChange={(e) => setDnPhone(e.target.value)} /></div>
                <div className="space-y-1 sm:col-span-2"><Label htmlFor="dn-email">Email</Label><Input id="dn-email" type="email" value={dnEmail} onChange={(e) => setDnEmail(e.target.value)} required /></div>
                <div className="space-y-1">
                  <Label htmlFor="dn-slot">Shift timings</Label>
                  <Select id="dn-slot" value={dnSlot} onChange={(e) => setDnSlot(e.target.value)}>
                    <option value="Morning (09:00-14:00)">Morning (09:00-14:00)</option>
                    <option value="Afternoon (14:00-19:00)">Afternoon (14:00-19:00)</option>
                    <option value="Night (19:00-23:00)">Night (19:00-23:00)</option>
                  </Select>
                </div>
                <div className="space-y-1"><Label htmlFor="dn-days">Working days</Label><Input id="dn-days" value={dnDays} onChange={(e) => setDnDays(e.target.value)} required /></div>
                <div className="space-y-1"><Label htmlFor="dn-cap">Daily capacity</Label><Input id="dn-cap" type="number" min={1} max={200} value={dnCap} onChange={(e) => setDnCap(e.target.value)} required /></div>
                <div className="sm:col-span-3"><Button type="submit">Add doctor &amp; send email</Button></div>
              </form>
            </CardContent>
          </Card>
        </div>
      )}

      {!loading && tab === "patients" && (
        <Card className="enter-panel">
          <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <CardTitle>Patients &amp; checkup history</CardTitle>
              <CardDescription>Patient details, disease, phone, arrival &amp; departed timings, attending doctor, and checkup status.</CardDescription>
            </div>
            <div className="flex flex-wrap items-end gap-2">
              <Button type="button" variant="outline" size="sm" asChild>
                <a href="/api/admin/export/patients">
                  <Download className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                  Patients CSV
                </a>
              </Button>
              <Button type="button" variant="outline" size="sm" asChild>
                <a href="/api/admin/export/appointments">
                  <Download className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                  Appointments CSV
                </a>
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={handleEmailDailySummary}>Email Daily Summary</Button>
              <Button type="button" size="sm" onClick={handleSendReminders}>Send reminders</Button>
              <div className="space-y-1 sm:w-64">
                <Label htmlFor="adm-pat-search">Search patient</Label>
                <Input
                  id="adm-pat-search"
                  type="search"
                  value={patSearch}
                  onChange={(e) => setPatSearch(e.target.value)}
                />
              </div>
            </div>
          </CardHeader>
          <CardContent>
            {patients.length === 0 ? (
              <EmptyState title="No patients registered" description="Patients appear here after registration or walk-in check-in." />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Patient &amp; Phone</TableHead>
                    <TableHead>Disease / Diagnosis</TableHead>
                    <TableHead>Arrival &amp; Departed</TableHead>
                    <TableHead>Doctor &amp; Timings</TableHead>
                    <TableHead>Checkup Status</TableHead>
                    <TableHead>Action</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {patients
                    .filter((p) => {
                      const q = patSearch.trim().toLowerCase();
                      return !q || `${p.name} ${p.phone} ${p.disease}`.toLowerCase().includes(q);
                    })
                    .map((p) => {
                    const latestAppt = appts.find((a) => a.patient_id === p.id);
                    const latestLog = dailyLogs.find((l) => l.patient_name === p.name);
                    const docObj = doctors.find((d) => d.id === latestAppt?.doctor_id || d.name === (latestAppt?.doctor_name || latestLog?.doctor_name));
                    const arrivalDate = latestAppt?.appointment_date || p.created_at?.slice(0, 10) || "—";
                    const departedText = latestLog
                      ? `${latestLog.visit_date} · ${latestLog.completed_time}`
                      : latestAppt?.status === "Completed"
                      ? `${latestAppt.appointment_date} · Completed`
                      : "In care / Pending";
                    const docName = latestAppt?.doctor_name || latestLog?.doctor_name || "Pending assignment";
                    const docTiming = docObj ? `${docObj.shift_slot || "Morning (09:00-14:00)"}` : "—";
                    const checkupStatus = latestAppt?.status || (latestLog ? "Completed" : "Registered");
                    return (
                      <TableRow key={p.id}>
                        <TableCell>
                          <p className="font-medium">{p.name}</p>
                          <p className="text-xs text-text-muted">{p.age} yrs, {p.gender} · {p.phone || "No phone"}</p>
                        </TableCell>
                        <TableCell>
                          <p className="text-sm font-medium">{p.disease || "—"}</p>
                          {latestLog?.diagnosis && <p className="text-xs text-text-muted">Dx: {latestLog.diagnosis}</p>}
                        </TableCell>
                        <TableCell className="tabular-num text-xs">
                          <p><span className="text-text-muted">Arrived:</span> {arrivalDate}</p>
                          <p className="mt-0.5"><span className="text-text-muted">Departed:</span> {departedText}</p>
                        </TableCell>
                        <TableCell>
                          <p className="font-medium">{docName}</p>
                          <p className="text-xs text-text-muted">{docTiming}</p>
                        </TableCell>
                        <TableCell>
                          <StatusBadge status={checkupStatus} />
                        </TableCell>
                        <TableCell>
                          <Button type="button" size="sm" variant="destructive" onClick={() => setConfirmDelPat(p)}>Delete</Button>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      )}

      {!loading && tab === "receptionists" && (
        <div className="space-y-6 enter-panel">
          <Card>
            <CardHeader className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle>Receptionists</CardTitle>
                <CardDescription>Currently active and inactive front-desk staff.</CardDescription>
              </div>
              <div className="flex gap-2 tabular-num">
                <Badge variant="success">Active: {receptionists.filter((r) => r.is_active).length}</Badge>
                <Badge variant="danger">Inactive: {receptionists.filter((r) => !r.is_active).length}</Badge>
              </div>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow><TableHead>Name</TableHead><TableHead>Username</TableHead><TableHead>Active Status</TableHead><TableHead>Action</TableHead></TableRow>
                </TableHeader>
                <TableBody>
                  {[...receptionists].sort((a, b) => Number(b.is_active) - Number(a.is_active)).map((r) => (
                    <TableRow key={r.id}>
                      <TableCell className="font-medium">{r.full_name || r.username}</TableCell>
                      <TableCell>{r.username}</TableCell>
                      <TableCell><StatusBadge status={r.is_active ? "Approved" : "Rejected"} /></TableCell>
                      <TableCell>
                        <Button type="button" size="sm" variant={r.is_active ? "destructive" : "success"} onClick={() => handleToggleUser(r.id)}>
                          {r.is_active ? "Deactivate" : "Activate"}
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>

          {invites.filter((inv) => inv.role === "Receptionist").length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>Pending receptionist invitations</CardTitle>
                <CardDescription>Invited receptionists become active once they click Accept.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-2">
                {invites.filter((inv) => inv.role === "Receptionist").map((inv) => (
                  <div key={inv.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-bg-muted p-3">
                    <div>
                      <p className="font-medium">{inv.full_name}</p>
                      <p className="text-xs text-text-muted">{inv.email}</p>
                    </div>
                    <div className="flex gap-2">
                      <Button type="button" size="sm" variant="outline" onClick={() => handleResendInvite(inv.id)}>Resend invite</Button>
                      <Button type="button" size="sm" variant="destructive" onClick={() => setConfirmCancelInv(inv)}>Cancel</Button>
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader><CardTitle>Add receptionist</CardTitle></CardHeader>
            <CardContent>
              <form onSubmit={handleAddRec} className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="space-y-1"><Label htmlFor="rn-name">Full name</Label><Input id="rn-name" value={rnName} onChange={(e) => setRnName(e.target.value)} required /></div>
                <div className="space-y-1"><Label htmlFor="rn-phone">Phone</Label><Input id="rn-phone" value={rnPhone} onChange={(e) => setRnPhone(e.target.value)} /></div>
                <div className="space-y-1"><Label htmlFor="rn-email">Email</Label><Input id="rn-email" type="email" value={rnEmail} onChange={(e) => setRnEmail(e.target.value)} required /></div>
                <div className="sm:col-span-3"><Button type="submit">Add receptionist</Button></div>
              </form>
            </CardContent>
          </Card>
        </div>
      )}

      {!loading && tab === "audit" && (
        <div className="space-y-4 enter-panel">
          {n8nStatus && (
            <Card>
              <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
                <div>
                  <CardTitle>n8n Workflow Automation</CardTitle>
                  <CardDescription>
                    Outbound events: appointment.routed, patient.icu_shift, emergency.admitted, leave.decided, doctor.invited
                  </CardDescription>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={n8nStatus.webhook_configured ? "success" : "default"}>
                    Webhook: {n8nStatus.webhook_configured ? "Configured" : "Not Set"}
                  </Badge>
                  <Badge variant={n8nStatus.api_key_configured ? "success" : "default"}>
                    API Key: {n8nStatus.api_key_configured ? "Configured" : "Not Set"}
                  </Badge>
                  <Button type="button" variant="outline" size="sm" onClick={handleTestN8n} disabled={!n8nStatus.webhook_configured}>
                    Test n8n Webhook
                  </Button>
                </div>
              </CardHeader>
              <CardContent className="text-xs text-text-muted">
                Inbound endpoints (require <code className="font-mono">X-Automation-Key</code>): {n8nStatus.endpoints.join(" · ")}
              </CardContent>
            </Card>
          )}
        <Card className="enter-panel">
          <CardHeader className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle>Audit log</CardTitle>
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" variant="outline" size="sm" onClick={handleSeedDemo}>Load Sample Data (12+)</Button>
                <Button type="button" variant="outline" size="sm" asChild>
                  <a href={`/api/admin/audit/export?actor=${encodeURIComponent(auActor)}&from_date=${auFrom}&to_date=${auTo}`}>
                    <Download className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                    Export audit CSV
                  </a>
                </Button>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1"><Label htmlFor="au-actor">Filter user</Label><Input id="au-actor" type="search" value={auActor} onChange={(e) => setAuActor(e.target.value)} /></div>
              <div className="space-y-1"><Label htmlFor="au-from">From date</Label><Input id="au-from" type="date" value={auFrom} onChange={(e) => setAuFrom(e.target.value)} /></div>
              <div className="space-y-1"><Label htmlFor="au-to">To date</Label><Input id="au-to" type="date" value={auTo} onChange={(e) => setAuTo(e.target.value)} /></div>
            </div>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Patient</TableHead>
                  <TableHead>Visit Date</TableHead>
                  <TableHead>Disease / Admitted For</TableHead>
                  <TableHead>Routed By</TableHead>
                  <TableHead>Doctor Seen</TableHead>
                  <TableHead>Action &amp; Time</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {audit.map((a) => (
                  <TableRow key={a.id}>
                    <TableCell>
                      {a.patient_name ? (
                        <div>
                          <p className="font-medium">
                            {a.patient_name} {a.token_number ? <Badge className="tabular-num">#{a.token_number}</Badge> : null}
                          </p>
                          <p className="text-xs text-text-muted">
                            {a.patient_age ?? "—"} yrs, {a.patient_gender || "—"} {a.patient_phone ? `· ${a.patient_phone}` : ""}
                          </p>
                        </div>
                      ) : (
                        <span className="font-medium">{a.actor}</span>
                      )}
                    </TableCell>
                    <TableCell className="tabular-num text-sm">{a.visit_date || a.created_at.slice(0, 10)}</TableCell>
                    <TableCell><TruncatedText text={a.disease || "—"} /></TableCell>
                    <TableCell>{a.routed_by || "—"}</TableCell>
                    <TableCell>
                      {a.doctor_name ? (
                        <div>
                          <p className="font-medium">{a.doctor_name}</p>
                          {a.doctor_specialization && <p className="text-xs text-text-muted">{a.doctor_specialization}</p>}
                        </div>
                      ) : (
                        "—"
                      )}
                    </TableCell>
                    <TableCell>
                      <p className="text-sm"><TruncatedText text={a.action} /></p>
                      <p className="text-xs text-text-muted tabular-num">{a.actor} · {a.created_at.slice(0, 19)}</p>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
        </div>
      )}

      <Dialog open={Boolean(schDoc)} onOpenChange={(o) => !o && setSchDoc(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Doctor schedule — {schDoc?.name}</DialogTitle></DialogHeader>
          <form onSubmit={handleSaveSchedule} className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="sch-slot">Shift window</Label>
              <Select id="sch-slot" value={schSlot} onChange={(e) => setSchSlot(e.target.value)}>
                <option>Morning (09:00-14:00)</option>
                <option>Afternoon (14:00-19:00)</option>
                <option>Night (19:00-08:00)</option>
                <option>All Day (09:00-19:00)</option>
              </Select>
            </div>
            <div className="space-y-1"><Label htmlFor="sch-days">Duty days</Label><Input id="sch-days" value={schDays} onChange={(e) => setSchDays(e.target.value)} required /></div>
            <div className="space-y-1"><Label htmlFor="sch-cap">Daily capacity</Label><Input id="sch-cap" type="number" min={1} max={200} value={schCap} onChange={(e) => setSchCap(e.target.value)} required /></div>
            <Button type="submit">Save schedule</Button>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(confirmDelPat)} onOpenChange={(o) => !o && setConfirmDelPat(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete patient {confirmDelPat?.name}?</DialogTitle>
            <DialogDescription>This permanently removes the patient and their appointments.</DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setConfirmDelPat(null)}>Keep patient</Button>
            <Button type="button" variant="destructive" onClick={handleDeletePatient}>Delete permanently</Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(confirmDelMed)} onOpenChange={(o) => !o && setConfirmDelMed(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove {confirmDelMed?.name}?</DialogTitle>
            <DialogDescription>This removes the item from the hospital pharmacy catalog.</DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setConfirmDelMed(null)}>Cancel</Button>
            <Button
              type="button"
              variant="destructive"
              onClick={async () => {
                if (!confirmDelMed) return;
                await api(`/api/admin/inventory/${confirmDelMed.id}`, { method: "DELETE" });
                setConfirmDelMed(null);
                notify("Catalog item removed.");
                loadAll();
              }}
            >
              Remove item
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(confirmCancelInv)} onOpenChange={(o) => !o && setConfirmCancelInv(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Cancel invitation for {confirmCancelInv?.full_name}?</DialogTitle>
            <DialogDescription>Their invited profile and link will be permanently removed.</DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setConfirmCancelInv(null)}>Keep</Button>
            <Button
              type="button"
              variant="destructive"
              onClick={async () => {
                if (!confirmCancelInv) return;
                await handleCancelInvite(confirmCancelInv.id);
                setConfirmCancelInv(null);
              }}
            >
              Cancel invitation
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </PortalShell>
  );
}
