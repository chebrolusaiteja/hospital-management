import React, { useState } from "react";
import { ArrowLeft } from "lucide-react";
import { BrandLogo } from "@/components/BrandLogo";
import { OrbitalLoader } from "@/components/MotionPrimitives";
import { api, refreshCsrf } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { Input, Label, Select } from "@/components/ui/input";
import { Alert } from "@/components/ui/alert";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { Role, User } from "@/types/hms";

export function LoginPage({
  initialRole,
  onSuccess,
  onNavigate,
}: {
  initialRole?: string;
  onSuccess: (user: User, redirect: string) => void;
  onNavigate: (path: string) => void;
}) {
  const validRoles: Role[] = ["Patient", "Doctor", "Receptionist", "Admin"];
  const [role, setRole] = useState<Role>(
    validRoles.includes(initialRole as Role) ? (initialRole as Role) : "Patient"
  );
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [fieldError, setFieldError] = useState("");
  const [formError, setFormError] = useState("");
  const [loading, setLoading] = useState(false);

  const [forgotMode, setForgotMode] = useState(false);
  const [setupMode, setSetupMode] = useState(false);
  const [setupEmail, setSetupEmail] = useState("");
  const [setupVerified, setSetupVerified] = useState(false);
  const [setupPass, setSetupPass] = useState("");
  const [setupConfirm, setSetupConfirm] = useState("");
  const [forgotEmail, setForgotEmail] = useState("");
  const [forgotMsg, setForgotMsg] = useState("");

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError("");
    if (!username.trim()) {
      setFieldError("Enter your email or username.");
      return;
    }
    setLoading(true);
    try {
      const res = await api<{ user: User; redirect: string }>("/api/login", {
        method: "POST",
        body: JSON.stringify({ username: username.trim(), password, expected_role: role }),
      });
      await refreshCsrf(res.redirect);
      onSuccess(res.user, res.redirect);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not sign in. Check your credentials.");
    } finally {
      setLoading(false);
    }
  }

  async function handleForgot(e: React.FormEvent) {
    e.preventDefault();
    setFormError("");
    setForgotMsg("");
    setLoading(true);
    try {
      const res = await api<{ message: string }>("/api/forgot-password", {
        method: "POST",
        body: JSON.stringify({ email: forgotEmail.trim() }),
      });
      setForgotMsg(res.message);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not send reset email.");
    } finally {
      setLoading(false);
    }
  }

  async function handleCheckAccount(e: React.FormEvent) {
    e.preventDefault();
    setFormError("");
    setForgotMsg("");
    setLoading(true);
    try {
      const res = await api<{ exists: boolean; needs_password_setup: boolean }>(
        "/api/auth/check-account",
        {
          method: "POST",
          body: JSON.stringify({ email: setupEmail.trim() }),
        }
      );
      if (!res.exists) {
        setFormError("No account found for this email. Ask Admin to add you or create an account.");
        setSetupVerified(false);
      } else if (!res.needs_password_setup) {
        setUsername(setupEmail.trim());
        setSetupMode(false);
        setSetupVerified(false);
        setForgotMsg("A password is already set for this account. Please sign in normally or use Forgot password.");
      } else {
        setSetupVerified(true);
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not check account.");
    } finally {
      setLoading(false);
    }
  }

  async function handleFirstTimePassword(e: React.FormEvent) {
    e.preventDefault();
    setFormError("");
    if (setupPass !== setupConfirm) {
      setFormError("Passwords do not match.");
      return;
    }
    setLoading(true);
    try {
      const res = await api<{ message: string }>("/api/auth/setup-password", {
        method: "POST",
        body: JSON.stringify({ email: setupEmail.trim(), password: setupPass }),
      });
      setUsername(setupEmail.trim());
      setSetupMode(false);
      setSetupVerified(false);
      setSetupPass("");
      setSetupConfirm("");
      setForgotMsg(res.message);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not create password.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="min-h-screen bg-bg-default px-4 py-8 sm:px-6">
      <div className="mx-auto max-w-md space-y-6">
        <Button type="button" variant="link" size="sm" className="text-text-muted hover:text-text-primary" onClick={() => onNavigate("/")}>
          <ArrowLeft className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
          Back to home
        </Button>

        <Card>
          <CardHeader>
            <div className="mb-1">
              <BrandLogo />
            </div>
            <h1 className="text-2xl font-bold tracking-tight">
              {setupMode
                ? "First-time staff password setup"
                : forgotMode
                ? "Reset your password"
                : "Sign in to your portal"}
            </h1>
            <CardDescription>
              {setupMode
                ? "Enter the email added by Admin to check if your password needs to be created."
                : forgotMode
                ? "Enter the email linked to your account to receive a reset link."
                : "Select your role and enter your credentials."}
            </CardDescription>
          </CardHeader>

          <CardContent className="space-y-4">
            {formError && <Alert variant="error" className="motion-error-nudge">{formError}</Alert>}
            {forgotMsg && <Alert variant="success">{forgotMsg}</Alert>}

            {!forgotMode && !setupMode ? (
              <form onSubmit={handleSubmit} className="space-y-4">
                <div className="space-y-2">
                  <Label>Portal role</Label>
                  <Tabs value={role} onValueChange={(v) => setRole(v as Role)}>
                    <TabsList className="grid w-full grid-cols-2 sm:grid-cols-4">
                      {validRoles.map((r) => (
                        <TabsTrigger key={r} value={r}>
                          {r}
                        </TabsTrigger>
                      ))}
                    </TabsList>
                  </Tabs>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="login-user">Email or username</Label>
                  <Input
                    id="login-user"
                    autoComplete="username"
                    value={username}
                    onChange={(e) => {
                      setUsername(e.target.value);
                      if (fieldError) setFieldError("");
                    }}
                    onBlur={() => {
                      if (!username.trim()) setFieldError("Email or username is required.");
                    }}
                    required
                  />
                  {fieldError && <p className="text-xs text-danger">{fieldError}</p>}
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="login-pass">Password</Label>
                  <Input
                    id="login-pass"
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                  />
                </div>

                <Button type="submit" className="w-full" disabled={loading}>
                  {loading && <OrbitalLoader className="h-4 w-4" />}
                  {loading ? "Signing in..." : `Sign in as ${role}`}
                </Button>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 text-sm">
                  <Button type="button" variant="link" onClick={() => setForgotMode(true)}>
                    Forgot password?
                  </Button>
                  <Button
                    type="button"
                    variant="link"
                    onClick={() => {
                      setFormError("");
                      setForgotMsg("");
                      setSetupVerified(false);
                      setSetupMode(true);
                    }}
                  >
                    Admin-added? Set password
                  </Button>
                  <Button type="button" variant="link" onClick={() => onNavigate("/register")}>
                    Create account
                  </Button>
                </div>
              </form>
            ) : setupMode ? (
              !setupVerified ? (
                <form onSubmit={handleCheckAccount} className="space-y-4">
                  <div className="space-y-1.5">
                    <Label htmlFor="setup-email">Email added by Admin</Label>
                    <Input
                      id="setup-email"
                      type="email"
                      value={setupEmail}
                      onChange={(e) => setSetupEmail(e.target.value)}
                      required
                    />
                  </div>
                  <Button type="submit" className="w-full" disabled={loading}>
                    {loading && <OrbitalLoader className="h-4 w-4" />}
                    {loading ? "Checking..." : "Check email"}
                  </Button>
                  <Button type="button" variant="ghost" className="w-full" onClick={() => setSetupMode(false)}>
                    Back to sign in
                  </Button>
                </form>
              ) : (
                <form onSubmit={handleFirstTimePassword} className="space-y-4">
                  <div className="space-y-1.5">
                    <Label htmlFor="setup-pass">Create password (min 4 characters)</Label>
                    <Input
                      id="setup-pass"
                      type="password"
                      minLength={4}
                      value={setupPass}
                      onChange={(e) => setSetupPass(e.target.value)}
                      required
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="setup-confirm">Confirm password</Label>
                    <Input
                      id="setup-confirm"
                      type="password"
                      minLength={4}
                      value={setupConfirm}
                      onChange={(e) => setSetupConfirm(e.target.value)}
                      required
                    />
                  </div>
                  <Button type="submit" className="w-full" disabled={loading}>
                    {loading && <OrbitalLoader className="h-4 w-4" />}
                    {loading ? "Creating password..." : "Create password"}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    className="w-full"
                    onClick={() => {
                      setSetupVerified(false);
                      setSetupMode(false);
                    }}
                  >
                    Back to sign in
                  </Button>
                </form>
              )
            ) : (
              <form onSubmit={handleForgot} className="space-y-4">
                <div className="space-y-1.5">
                  <Label htmlFor="forgot-email">Account email</Label>
                  <Input
                    id="forgot-email"
                    type="email"
                    value={forgotEmail}
                    onChange={(e) => setForgotEmail(e.target.value)}
                    required
                  />
                </div>
                <Button type="submit" className="w-full" disabled={loading}>
                  {loading ? "Sending link..." : "Send reset link"}
                </Button>
                <Button type="button" variant="ghost" className="w-full" onClick={() => setForgotMode(false)}>
                  Back to sign in
                </Button>
              </form>
            )}
          </CardContent>
        </Card>
      </div>
    </main>
  );
}

export function RegisterPage({ onNavigate }: { onNavigate: (path: string) => void }) {
  const [role, setRole] = useState<"Patient" | "Doctor" | "Receptionist">("Patient");
  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [age, setAge] = useState("25");
  const [gender, setGender] = useState("Male");
  const [disease, setDisease] = useState("");
  const [spec, setSpec] = useState("");
  const [licenseNo, setLicenseNo] = useState("");
  const [expYears, setExpYears] = useState("0");
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setSuccess("");
    setLoading(true);
    try {
      const res = await api<{ message: string }>("/api/register", {
        method: "POST",
        body: JSON.stringify({
          role,
          full_name: fullName.trim(),
          phone: phone.trim(),
          age,
          gender,
          disease: disease.trim() || "General Checkup",
          specialization: spec.trim(),
          license_no: licenseNo.trim(),
          experience_years: expYears || 0,
          email: email.trim(),
          username: role === "Patient" ? email.trim() : username.trim(),
          password,
        }),
      });
      setSuccess(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not complete registration.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="min-h-screen bg-bg-default px-4 py-8 sm:px-6">
      <div className="mx-auto max-w-lg space-y-6">
        <Button type="button" variant="link" size="sm" className="text-text-muted hover:text-text-primary" onClick={() => onNavigate("/login")}>
          <ArrowLeft className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
          Back to sign in
        </Button>

        <Card>
          <CardHeader>
            <div className="mb-1">
              <BrandLogo />
            </div>
            <h1 className="text-2xl font-bold tracking-tight">Create an account</h1>
            <CardDescription>
              Patients get instant access. Doctors and Receptionists await Admin approval.
            </CardDescription>
          </CardHeader>

          <CardContent className="space-y-4">
            {error && <Alert variant="error" className="motion-error-nudge">{error}</Alert>}
            {success && (
              <Alert variant="success" title="Account submitted">
                <div className="space-y-2">
                  <p>{success}</p>
                  <Button type="button" size="sm" onClick={() => onNavigate("/login")}>
                    Go to sign in
                  </Button>
                </div>
              </Alert>
            )}

            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="space-y-2">
                <Label>Account type</Label>
                <Tabs value={role} onValueChange={(v) => setRole(v as "Patient" | "Doctor" | "Receptionist")}>
                  <TabsList className="grid w-full grid-cols-3">
                    <TabsTrigger value="Patient">Patient</TabsTrigger>
                    <TabsTrigger value="Doctor">Doctor</TabsTrigger>
                    <TabsTrigger value="Receptionist">Receptionist</TabsTrigger>
                  </TabsList>
                </Tabs>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="reg-name">Full name</Label>
                  <Input id="reg-name" value={fullName} onChange={(e) => setFullName(e.target.value)} required />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="reg-phone">Phone number</Label>
                  <Input id="reg-phone" value={phone} onChange={(e) => setPhone(e.target.value)} required />
                </div>
              </div>

              {role === "Patient" && (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="reg-age">Age</Label>
                    <Input id="reg-age" type="number" min={0} max={150} value={age} onChange={(e) => setAge(e.target.value)} required />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="reg-gender">Gender</Label>
                    <Select id="reg-gender" value={gender} onChange={(e) => setGender(e.target.value)}>
                      <option value="Male">Male</option>
                      <option value="Female">Female</option>
                      <option value="Other">Other</option>
                    </Select>
                  </div>
                  <div className="space-y-1.5 sm:col-span-2">
                    <Label htmlFor="reg-disease">Primary health concern (optional)</Label>
                    <Input id="reg-disease" value={disease} onChange={(e) => setDisease(e.target.value)} />
                  </div>
                </div>
              )}

              {role === "Doctor" && (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="reg-spec">Specialization</Label>
                    <Input id="reg-spec" value={spec} onChange={(e) => setSpec(e.target.value)} required />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="reg-lic">License number</Label>
                    <Input id="reg-lic" value={licenseNo} onChange={(e) => setLicenseNo(e.target.value)} required />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="reg-exp">Experience (years)</Label>
                    <Input id="reg-exp" type="number" min={0} max={70} value={expYears} onChange={(e) => setExpYears(e.target.value)} />
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <Label htmlFor="reg-email">
                  {role === "Patient" ? "Email address (used to sign in)" : "Email address (for approval notification)"}
                </Label>
                <Input id="reg-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
              </div>

              {role !== "Patient" && (
                <div className="space-y-1.5">
                  <Label htmlFor="reg-user">Username</Label>
                  <Input id="reg-user" value={username} onChange={(e) => setUsername(e.target.value)} required />
                </div>
              )}

              <div className="space-y-1.5">
                <Label htmlFor="reg-pass">Password</Label>
                <Input id="reg-pass" type="password" minLength={4} value={password} onChange={(e) => setPassword(e.target.value)} required />
              </div>

              <Button type="submit" className="w-full" disabled={loading}>
                {loading && <OrbitalLoader className="h-4 w-4" />}
                {loading
                  ? "Submitting..."
                  : role === "Patient"
                  ? "Create patient account"
                  : `Submit ${role} application`}
              </Button>
            </form>
          </CardContent>
        </Card>
      </div>
    </main>
  );
}

export function ResetPasswordPage({ token, onNavigate }: { token: string; onNavigate: (path: string) => void }) {
  const [password, setPassword] = useState("");
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setMsg("");
    setLoading(true);
    try {
      const res = await api<{ message: string }>("/api/reset-password", {
        method: "POST",
        body: JSON.stringify({ token, password }),
      });
      setMsg(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update password.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="min-h-screen bg-bg-default px-4 py-8 sm:px-6">
      <div className="mx-auto max-w-md space-y-6">
        <Card>
          <CardHeader>
            <div className="mb-1">
              <BrandLogo />
            </div>
            <h1 className="text-2xl font-bold tracking-tight">Set a new password</h1>
          </CardHeader>
          <CardContent className="space-y-4">
            {error && <Alert variant="error" className="motion-error-nudge">{error}</Alert>}
            {msg && (
              <Alert variant="success">
                <div className="space-y-2">
                  <p>{msg}</p>
                  <Button type="button" size="sm" onClick={() => onNavigate("/login")}>
                    Sign in now
                  </Button>
                </div>
              </Alert>
            )}
            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="reset-pwd">New password (min 4 characters)</Label>
                <Input
                  id="reset-pwd"
                  type="password"
                  minLength={4}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />
              </div>
              <Button type="submit" className="w-full" disabled={loading}>
                {loading ? "Updating..." : "Save new password"}
              </Button>
            </form>
          </CardContent>
        </Card>
      </div>
    </main>
  );
}

export function DoctorInvitePage({
  token,
  initialAction,
  onNavigate,
}: {
  token: string;
  initialAction: string;
  onNavigate: (path: string) => void;
}) {
  const action = initialAction === "decline" ? "decline" : "accept";
  const [msg, setMsg] = useState("");
  const [status, setStatus] = useState<"idle" | "accepted" | "declined">("idle");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleConfirm() {
    setError("");
    setLoading(true);
    try {
      const res = await api<{ status: "accepted" | "declined"; message: string }>("/api/doctor/invite-response", {
        method: "POST",
        body: JSON.stringify({ token, action }),
      });
      setStatus(res.status);
      setMsg(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not process invitation.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="min-h-screen bg-bg-default px-4 py-8 sm:px-6">
      <div className="mx-auto max-w-md space-y-6">
        <Card>
          <CardHeader>
            <div className="mb-1">
              <BrandLogo />
            </div>
            <h1 className="text-2xl font-bold tracking-tight">
              {action === "decline" ? "Decline staff invitation" : "Accept staff invitation"}
            </h1>
            <CardDescription>
              {action === "decline"
                ? "Confirm that you are not interested in joining Anshinkan. Your invited profile will be removed."
                : "Confirm that you accept this invitation to join Anshinkan."}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {error && <Alert variant="error" className="motion-error-nudge">{error}</Alert>}
            {msg && (
              <Alert variant={status === "accepted" ? "success" : "warning"}>
                <div className="space-y-2">
                  <p>{msg}</p>
                  {status === "accepted" && (
                    <Button type="button" size="sm" onClick={() => onNavigate("/login")}>
                      Set password &amp; sign in
                    </Button>
                  )}
                </div>
              </Alert>
            )}
            {status === "idle" && (
              <div className="flex flex-col gap-2">
                <Button
                  type="button"
                  variant={action === "decline" ? "destructive" : "default"}
                  disabled={loading || !token}
                  onClick={handleConfirm}
                >
                  {loading && <OrbitalLoader className="h-4 w-4" />}
                  {loading
                    ? "Submitting..."
                    : action === "decline"
                    ? "Confirm Not Interested"
                    : "Confirm & Join Anshinkan"}
                </Button>
                <Button type="button" variant="ghost" onClick={() => onNavigate("/")}>
                  Cancel
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </main>
  );
}

export function LegalPage({ kind, onNavigate }: { kind: "privacy" | "terms"; onNavigate: (path: string) => void }) {
  return (
    <main className="min-h-screen bg-bg-default px-4 py-8 sm:px-6">
      <div className="mx-auto max-w-3xl space-y-6">
        <Button type="button" variant="link" size="sm" className="text-text-muted hover:text-text-primary" onClick={() => onNavigate("/")}>
          <ArrowLeft className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
          Back to home
        </Button>
        <Card>
          <CardHeader>
            <h1 className="text-2xl font-bold">
              {kind === "privacy" ? "Privacy Policy (Draft)" : "Terms of Service (Draft)"}
            </h1>
            <CardDescription>Anshinkan — Clinical Hospital Operations</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm text-text-muted max-w-prose">
            <p>
              Patient registration records, appointments, vitals, prescriptions, and billing receipts are stored in PostgreSQL
              solely for clinical coordination between patients, receptionists, doctors, and hospital administrators.
            </p>
            <p>
              Transactional emails for appointment approvals, follow-up reminders, and password resets are delivered through Resend
              when configured by the administrator.
            </p>
          </CardContent>
        </Card>
      </div>
    </main>
  );
}
