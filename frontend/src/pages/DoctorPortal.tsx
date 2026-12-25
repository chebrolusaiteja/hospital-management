import React, { useEffect, useState } from "react";
import { AlertTriangle, CalendarOff, ClipboardCheck, ShieldAlert, Stethoscope } from "lucide-react";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Label, Select, Textarea } from "@/components/ui/input";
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
  countLeaveDays,
  formatDateWithDay,
  type ToastMessage,
} from "@/components/PortalShell";
import type { Appointment, Doctor, ExternalRecord, IcuStatus, InventoryItem, LeaveRequest, QueueResult, User } from "@/types/hms";

interface DoctorMeResponse {
  doctor: Doctor;
  appointments: Appointment[];
  current_appt: Appointment | null;
  next_waiting: Appointment | null;
  external_records?: ExternalRecord[];
}

export function DoctorPortal({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [tab, setTab] = useState("schedule");
  const [data, setData] = useState<DoctorMeResponse | null>(null);
  const [icu, setIcu] = useState<IcuStatus | null>(null);
  const [leaves, setLeaves] = useState<LeaveRequest[]>([]);
  const [heap, setHeap] = useState<QueueResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<ToastMessage | null>(null);

  const [filter, setFilter] = useState("today");
  const [search, setSearch] = useState("");

  // Clinical modal
  const [clinAppt, setClinAppt] = useState<Appointment | null>(null);
  const [diag, setDiag] = useState("");
  const [rx, setRx] = useState("");
  const [labTest, setLabTest] = useState("");
  const [labRes, setLabRes] = useState("");
  const [followUp, setFollowUp] = useState("");

  // ICU modal
  const [icuAppt, setIcuAppt] = useState<Appointment | null>(null);
  const [icuReason, setIcuReason] = useState("");

  // Refer modal
  const [referAppt, setReferAppt] = useState<Appointment | null>(null);
  const [referSpec, setReferSpec] = useState("");
  const [referReason, setReferReason] = useState("");

  // Leave form
  const [lvStart, setLvStart] = useState("");
  const [lvEnd, setLvEnd] = useState("");
  const [lvReason, setLvReason] = useState("");
  const [meds, setMeds] = useState<InventoryItem[]>([]);
  const [pickedMed, setPickedMed] = useState("");

  function notify(text: string, variant: "success" | "error" = "success") {
    setToast({ id: Date.now(), text, variant });
  }

  async function loadAll() {
    try {
      const [docRes, icuRes, lvRes, heapRes, medRes] = await Promise.all([
        api<DoctorMeResponse>("/api/doctor/me"),
        api<IcuStatus>("/api/icu/status"),
        api<LeaveRequest[]>("/api/leaves"),
        api<QueueResult>("/api/queues/emergency"),
        api<InventoryItem[]>("/api/doctor/catalog").catch(() => []),
      ]);
      setData(docRes);
      setIcu(icuRes);
      setLeaves(lvRes);
      setHeap(heapRes);
      setMeds(medRes);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load doctor schedule.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  async function handleCallNext() {
    try {
      const res = await api<{ called?: { patient_name: string } }>("/api/doctor/call-next", { method: "POST" });
      notify(res.called ? `Called ${res.called.patient_name} into checkup.` : "Called next patient.");
      loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not call next patient.", "error");
    }
  }

  async function handleCompleteNext(aid: number) {
    try {
      const res = await api<{ next: { patient_name: string } | null }>(`/api/doctor/appointments/${aid}/complete-next`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      notify(res.next ? `Checkup completed. Called next: ${res.next.patient_name}.` : "Checkup completed. No patients waiting.");
      loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not complete checkup.", "error");
    }
  }

  async function handleSaveClinical(e: React.FormEvent) {
    e.preventDefault();
    if (!clinAppt) return;
    try {
      await api(`/api/doctor/appointments/${clinAppt.id}/clinical`, {
        method: "PATCH",
        body: JSON.stringify({
          diagnosis: diag,
          prescription: rx,
          lab_test: labTest,
          lab_result: labRes,
          follow_up_date: followUp || null,
        }),
      });
      setClinAppt(null);
      notify("Clinical notes saved and checkup marked completed.");
      loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not save clinical notes.", "error");
    }
  }

  async function handleRequestIcu(e: React.FormEvent) {
    e.preventDefault();
    if (!icuAppt) return;
    try {
      await api(`/api/doctor/appointments/${icuAppt.id}/request-icu`, {
        method: "POST",
        body: JSON.stringify({ reason: icuReason }),
      });
      setIcuAppt(null);
      setIcuReason("");
      notify("ICU shift alert sent to Admin and Receptionist.");
      loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not request ICU shift.", "error");
    }
  }

  async function handleDischarge(aid: number) {
    try {
      const res = await api<{ released: Array<{ bed_number: string }> }>(`/api/doctor/appointments/${aid}/discharge`, {
        method: "POST",
      });
      const freed = res.released.map((b) => b.bed_number).join(", ");
      notify(freed ? `Patient discharged. Bed ${freed} marked Cleaning.` : "Patient discharged.");
      loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not discharge patient.", "error");
    }
  }

  async function handleRefer(e: React.FormEvent) {
    e.preventDefault();
    if (!referAppt) return;
    try {
      await api(`/api/doctor/appointments/${referAppt.id}/refer`, {
        method: "POST",
        body: JSON.stringify({ target_specialization: referSpec, reason: referReason }),
      });
      setReferAppt(null);
      setReferSpec("");
      setReferReason("");
      notify("Patient referred back to Receptionist for specialist routing.");
      loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not refer patient.", "error");
    }
  }

  async function handleToggleAvailability() {
    if (!data?.doctor) return;
    try {
      await api(`/api/doctors/${data.doctor.id}/availability`, { method: "PATCH" });
      notify("Availability status updated.");
      loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not update availability.", "error");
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

  const todayStr = new Date().toISOString().slice(0, 10);
  const appts = (data?.appointments || []).filter((a) => {
    if (filter === "today" && a.appointment_date !== todayStr) return false;
    if (["In Checkup", "Assigned", "Completed"].includes(filter) && a.status !== filter) return false;
    if (search.trim() && !`${a.patient_name} ${a.disease || ""} ${a.diagnosis || ""}`.toLowerCase().includes(search.trim().toLowerCase())) {
      return false;
    }
    return true;
  });

  const cur = data?.current_appt;
  const nxt = data?.next_waiting;

  return (
    <PortalShell
      title="Doctor Portal"
      user={user}
      activeTab={tab}
      onTabChange={setTab}
      onLogout={onLogout}
      toast={toast}
      navItems={[
        { id: "schedule", label: "My Appointments", icon: <Stethoscope className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" /> },
        { id: "leave", label: "Request Leave", icon: <CalendarOff className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" /> },
        { id: "emergency", label: "Emergency Queue", icon: <ShieldAlert className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" /> },
      ]}
    >
      {loading && <LoadingPanel />}
      {error && <ErrorRetryState message={error} onRetry={loadAll} />}

      {!loading && data && tab === "schedule" && (
        <div className="space-y-6 enter-panel">
          <Card>
            <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <CardTitle>{data.doctor?.name}</CardTitle>
                <CardDescription>
                  {data.doctor?.specialization} · {data.doctor?.available ? "Available" : "Unavailable"}
                </CardDescription>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {icu && (
                  <Badge variant={icu.icu_free > 0 ? "success" : "danger"} className="tabular-num">
                    ICU Beds Free: {icu.icu_free} / {icu.icu_total}
                  </Badge>
                )}
                <Button type="button" variant="outline" size="sm" onClick={handleToggleAvailability}>
                  Toggle availability
                </Button>
              </div>
            </CardHeader>
          </Card>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Now in checkup</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {!cur ? (
                  <div className="space-y-3">
                    <EmptyState title="No active checkup" description="Waiting patients appear here when called." />
                    {nxt && (
                      <Button type="button" size="sm" onClick={handleCallNext}>
                        Call Next Patient ({nxt.patient_name})
                      </Button>
                    )}
                  </div>
                ) : (
                  <>
                    <div className="flex flex-wrap items-center gap-2">
                      {cur.token_number && <Badge variant="success">Token #{cur.token_number}</Badge>}
                      <span className="font-semibold">{cur.patient_name}</span>
                      <span className="text-sm text-text-muted">({cur.age} yrs, {cur.gender})</span>
                    </div>
                    <p className="text-sm text-text-muted">
                      Concern: {cur.disease} {cur.notes ? `· ${cur.notes}` : ""}
                    </p>
                    {cur.allergies && (
                      <Badge variant="danger">
                        <AlertTriangle className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                        Allergy alert: {cur.allergies}
                      </Badge>
                    )}
                    {cur.vitals && <p className="text-sm"><strong>Vitals:</strong> {cur.vitals}</p>}
                    {(() => {
                      const prev = (data.appointments || []).find(
                        (a) => a.patient_id === cur.patient_id && a.id !== cur.id && a.status === "Completed"
                      );
                      return prev ? (
                        <div className="rounded-md border border-border bg-bg-muted p-2.5 text-xs">
                          <span className="font-semibold">Last visit ({prev.appointment_date}):</span>{" "}
                          {prev.diagnosis || prev.disease || "Checkup"}{prev.prescription ? ` · Rx: ${prev.prescription}` : ""}
                        </div>
                      ) : null;
                    })()}
                    {data.external_records && data.external_records.length > 0 && (
                      <div className="rounded-md border border-border bg-bg-muted p-2.5 text-xs space-y-1">
                        <p className="font-semibold">Recent External Hospital Records:</p>
                        {data.external_records.map((er) => (
                          <div key={er.id} className="flex flex-wrap items-center justify-between gap-2">
                            <span>
                              {er.hospital_name} ({er.visit_date}) · {er.record_type}
                              {er.notes ? ` — ${er.notes}` : ""}
                            </span>
                            {er.has_file && (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={async () => {
                                  const f = await api<{ file_name: string; file_data: string }>(`/api/patient/external-records/${er.id}/file`);
                                  const a = document.createElement("a");
                                  a.href = f.file_data;
                                  a.download = f.file_name || "record";
                                  a.click();
                                }}
                              >
                                Download
                              </Button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                    <div className="flex flex-wrap gap-2 pt-2">
                      <Button type="button" size="sm" variant="success" onClick={() => handleCompleteNext(cur.id)}>
                        <ClipboardCheck className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                        Complete Checkup
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => {
                          setClinAppt(cur);
                          setDiag(cur.diagnosis || "");
                          setRx(cur.prescription || "");
                          setLabTest(cur.lab_test || "");
                          setLabRes(cur.lab_result || "");
                          setFollowUp(cur.follow_up_date || "");
                        }}
                      >
                        Add Rx / Follow-Up
                      </Button>
                      <Button type="button" size="sm" variant="destructive" onClick={() => setIcuAppt(cur)}>
                        Shift to ICU
                      </Button>
                      <Button type="button" size="sm" variant="outline" onClick={() => setReferAppt(cur)}>
                        Refer Specialist
                      </Button>
                      {cur.assigned_bed && (
                        <Button type="button" size="sm" variant="outline" onClick={() => handleDischarge(cur.id)}>
                          Discharge Bed ({cur.assigned_bed})
                        </Button>
                      )}
                    </div>
                  </>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Next waiting patient</CardTitle>
              </CardHeader>
              <CardContent>
                {!nxt ? (
                  <EmptyState title="No patients waiting" description="New routed patients will queue up in token order." />
                ) : (
                  <div className="space-y-2">
                    <div className="flex items-center gap-2">
                      {nxt.token_number && <Badge>Token #{nxt.token_number}</Badge>}
                      <span className="font-semibold">{nxt.patient_name}</span>
                      <span className="text-sm text-text-muted">({nxt.age} yrs, {nxt.gender})</span>
                    </div>
                    <p className="text-sm text-text-muted">Concern: {nxt.disease} · {nxt.appointment_date}</p>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <CardTitle>Assigned schedule &amp; treated history</CardTitle>
              </div>
              <div className="flex flex-wrap gap-3">
                <div className="space-y-1">
                  <Label htmlFor="doc-search">Search patient or Dx</Label>
                  <Input id="doc-search" type="search" value={search} onChange={(e) => setSearch(e.target.value)} />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="doc-filter">Filter</Label>
                  <Select id="doc-filter" value={filter} onChange={(e) => setFilter(e.target.value)}>
                    <option value="today">Today</option>
                    <option value="all">All appointments</option>
                    <option value="In Checkup">In Checkup</option>
                    <option value="Assigned">Assigned</option>
                    <option value="Completed">Completed</option>
                  </Select>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              {appts.length === 0 ? (
                <EmptyState title="No matching appointments" description="Change the filter or search term to view other visits." />
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="text-end">Token</TableHead>
                      <TableHead>Patient</TableHead>
                      <TableHead>Concern / Notes</TableHead>
                      <TableHead>Date</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {appts.map((a) => (
                      <TableRow key={a.id}>
                        <TableCell className="text-end font-mono tabular-num">
                          {a.token_number ? `#${a.token_number}` : `#${a.id}`}
                        </TableCell>
                        <TableCell>
                          <p className="font-medium">{a.patient_name}</p>
                          <p className="text-xs text-text-muted">{a.age} yrs, {a.gender}</p>
                        </TableCell>
                        <TableCell>
                          <TruncatedText text={a.diagnosis || a.disease || a.notes || "—"} />
                        </TableCell>
                        <TableCell className="tabular-num">{a.appointment_date}</TableCell>
                        <TableCell><StatusBadge status={a.status} /></TableCell>
                        <TableCell>
                          <div className="flex flex-wrap gap-2">
                            <Button
                              type="button"
                              size="sm"
                              onClick={() => {
                                setClinAppt(a);
                                setDiag(a.diagnosis || "");
                                setRx(a.prescription || "");
                                setLabTest(a.lab_test || "");
                                setLabRes(a.lab_result || "");
                                setFollowUp(a.follow_up_date || "");
                              }}
                            >
                              Rx / Complete
                            </Button>
                            <Button type="button" size="sm" variant="outline" onClick={() => setReferAppt(a)}>
                              Refer
                            </Button>
                            {a.assigned_bed ? (
                              <Button type="button" size="sm" variant="outline" onClick={() => handleDischarge(a.id)}>
                                Discharge
                              </Button>
                            ) : (
                              <Button type="button" size="sm" variant="destructive" onClick={() => setIcuAppt(a)}>
                                Shift ICU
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

      {!loading && tab === "leave" && (
        <div className="space-y-6 enter-panel">
          <Card>
            <CardHeader>
              <CardTitle>Request leave</CardTitle>
              <CardDescription>Approved leave alerts Receptionist to route patients to another specialist.</CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleSubmitLeave} className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <Label htmlFor="dlv-start">From (Date / Day / Year)</Label>
                  <Input id="dlv-start" type="date" value={lvStart} onChange={(e) => setLvStart(e.target.value)} required />
                  {lvStart && <p className="text-xs text-text-muted">{formatDateWithDay(lvStart)}</p>}
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="dlv-end">To (Date / Day / Year)</Label>
                  <Input id="dlv-end" type="date" value={lvEnd} onChange={(e) => setLvEnd(e.target.value)} required />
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
                <div className="space-y-1.5 sm:col-span-3">
                  <Label htmlFor="dlv-reason">Reason</Label>
                  <Input id="dlv-reason" value={lvReason} onChange={(e) => setLvReason(e.target.value)} required />
                </div>
                <div className="sm:col-span-3">
                  <Button type="submit">Send to Admin for Approval</Button>
                </div>
              </form>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>My leave requests</CardTitle>
            </CardHeader>
            <CardContent>
              {leaves.length === 0 ? (
                <EmptyState title="No leave requests" description="Your submitted leave requests appear here." />
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>From (Day, Date, Year)</TableHead>
                      <TableHead>To (Day, Date, Year)</TableHead>
                      <TableHead>Reason</TableHead>
                      <TableHead>Admin Approval</TableHead>
                    </TableRow>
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

      {!loading && tab === "emergency" && (
        <Card className="enter-panel">
          <CardHeader>
            <CardTitle>Emergency</CardTitle>
            <CardDescription>Live priority queue ordered by severity (1 = highest).</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {!heap || heap.result.length === 0 ? (
              <EmptyState title="Emergency queue empty" description="Admitted emergency cases appear in heap priority order." />
            ) : (
              heap.result.map((item, idx) => (
                <div key={`${item.name}-${idx}`} className="flex items-center justify-between rounded-md border border-border bg-bg-muted p-3">
                  <span className="font-medium">{item.name}</span>
                  <Badge variant="danger" className="tabular-num">Severity {item.priority}</Badge>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      )}

      <Dialog open={Boolean(clinAppt)} onOpenChange={(o) => !o && setClinAppt(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Clinical notes &amp; Rx — {clinAppt?.patient_name}</DialogTitle>
            <DialogDescription>Record diagnosis, prescription, lab results, and follow-up date.</DialogDescription>
          </DialogHeader>
          {clinAppt?.allergies && (
            <Badge variant="danger">Allergy alert: {clinAppt.allergies}</Badge>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setDiag("Viral Fever");
                setRx("Paracetamol 500mg TID x 3 days, Hydration & Rest");
                setLabTest("CBC");
              }}
            >
              Preset: Viral Fever
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setDiag("Upper Respiratory Infection");
                setRx("Azithromycin 500mg OD x 3 days, Cetirizine 10mg HS");
              }}
            >
              Preset: Cough / Cold
            </Button>
          </div>
          <form onSubmit={handleSaveClinical} className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="cl-diag">Diagnosis</Label>
              <Input id="cl-diag" value={diag} onChange={(e) => setDiag(e.target.value)} required />
            </div>
            <div className="space-y-1">
              <Label htmlFor="cl-rx">Prescription (Rx)</Label>
              <Textarea id="cl-rx" value={rx} onChange={(e) => setRx(e.target.value)} required />
              {clinAppt?.allergies &&
                clinAppt.allergies
                  .toLowerCase()
                  .split(/[,;\s]+/)
                  .filter((w) => w.length > 2)
                  .some((w) => rx.toLowerCase().includes(w)) && (
                  <p className="text-xs font-medium text-danger">
                    Warning: Prescription text matches patient allergy ({clinAppt.allergies}).
                  </p>
                )}
            </div>
            {meds.length > 0 && (
              <div className="space-y-2 rounded-md border border-border bg-bg-muted p-2.5">
                <Label htmlFor="cl-med-pick" className="text-xs">Quick add from hospital pharmacy</Label>
                <div className="flex flex-wrap gap-2">
                  <Select
                    id="cl-med-pick"
                    value={pickedMed}
                    onChange={(e) => setPickedMed(e.target.value)}
                    className="flex-1 min-w-44"
                  >
                    <option value="">Choose medicine...</option>
                    {meds.filter((m) => m.category !== "Lab Test").map((m) => (
                      <option key={m.id} value={m.name}>{m.name} ({m.category})</option>
                    ))}
                  </Select>
                  {["1-0-1 (5d)", "1-0-0 (5d)", "0-0-1 (5d)", "SOS"].map((dose) => (
                    <Button
                      key={dose}
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={!pickedMed}
                      onClick={() => {
                        setRx((prev) => (prev ? `${prev}, ${pickedMed} ${dose}` : `${pickedMed} ${dose}`));
                      }}
                    >
                      + {dose}
                    </Button>
                  ))}
                </div>
              </div>
            )}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="cl-lab">Lab test (optional)</Label>
                <Input id="cl-lab" value={labTest} onChange={(e) => setLabTest(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="cl-res">Lab result (optional)</Label>
                <Input id="cl-res" value={labRes} onChange={(e) => setLabRes(e.target.value)} />
              </div>
            </div>
            <div className="space-y-1">
              <Label htmlFor="cl-follow">Recommended follow-up date (optional)</Label>
              <Input id="cl-follow" type="date" value={followUp} onChange={(e) => setFollowUp(e.target.value)} />
            </div>
            <Button type="submit" variant="success">Save &amp; mark completed</Button>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(icuAppt)} onOpenChange={(o) => !o && setIcuAppt(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Recommend ICU shift — {icuAppt?.patient_name}</DialogTitle>
            <DialogDescription>Send an urgent ICU transfer alert to Admin and Receptionist.</DialogDescription>
          </DialogHeader>
          <form onSubmit={handleRequestIcu} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="icu-reason">Clinical reason</Label>
              <Input id="icu-reason" value={icuReason} onChange={(e) => setIcuReason(e.target.value)} required />
            </div>
            <Button type="submit" variant="destructive">Send ICU shift alert</Button>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(referAppt)} onOpenChange={(o) => !o && setReferAppt(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Refer to specialist — {referAppt?.patient_name}</DialogTitle>
            <DialogDescription>Return appointment to Receptionist with specialist referral note.</DialogDescription>
          </DialogHeader>
          <form onSubmit={handleRefer} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="ref-spec">Target specialization</Label>
              <Input id="ref-spec" value={referSpec} onChange={(e) => setReferSpec(e.target.value)} required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ref-reason">Referral reason</Label>
              <Input id="ref-reason" value={referReason} onChange={(e) => setReferReason(e.target.value)} required />
            </div>
            <Button type="submit">Send referral</Button>
          </form>
        </DialogContent>
      </Dialog>
    </PortalShell>
  );
}
