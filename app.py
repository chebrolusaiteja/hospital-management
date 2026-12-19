import csv
import hashlib
import io
import json
import os
import secrets
import smtplib
import subprocess
import time
import urllib.parse
import urllib.request
from email.message import EmailMessage
from collections import defaultdict
from contextlib import contextmanager
from functools import wraps
from flask import Flask, Response, jsonify, redirect, render_template, request, session
import psycopg2
from psycopg2.extras import RealDictCursor
from werkzeug.security import check_password_hash, generate_password_hash

app = Flask(__name__)
app.secret_key = os.environ.get("SECRET_KEY") or secrets.token_hex(32)
app.config["SESSION_COOKIE_HTTPONLY"] = True
app.config["SESSION_COOKIE_SAMESITE"] = "Lax"
app.config["SESSION_COOKIE_SECURE"] = bool(os.environ.get("RAILWAY_ENVIRONMENT") or os.environ.get("HTTPS"))

DATABASE_URL = os.environ.get("DATABASE_URL")
C_BINARY = os.path.join(os.path.dirname(__file__), "hospital.exe" if os.name == "nt" else "hospital")
ROLE_HOME = {"Admin": "/admin", "Doctor": "/doctor", "Patient": "/patient", "Receptionist": "/receptionist"}
_RATE_BUCKETS = defaultdict(list)


def get_db():
    if not DATABASE_URL:
        raise RuntimeError("DATABASE_URL environment variable is not set")
    return psycopg2.connect(DATABASE_URL, cursor_factory=RealDictCursor)


@contextmanager
def db_cursor(commit=False):
    conn = get_db()
    cur = conn.cursor()
    try:
        yield conn, cur
        if commit:
            conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        cur.close()
        conn.close()


def get_csrf_token():
    if "_csrf_token" not in session:
        session["_csrf_token"] = secrets.token_hex(32)
    return session["_csrf_token"]


@app.context_processor
def inject_csrf():
    return {
        "csrf_token": get_csrf_token(),
        "turnstile_site_key": os.environ.get("TURNSTILE_SITE_KEY", "").strip(),
    }


def verify_turnstile(token, expected_action):
    secret = os.environ.get("TURNSTILE_SECRET_KEY", "").strip()
    if not secret:
        return True
    if not token or len(token) > 2048:
        return False
    ip = request.headers.get("X-Forwarded-For", request.remote_addr or "").split(",")[0].strip()
    data = urllib.parse.urlencode({"secret": secret, "response": token, "remoteip": ip}).encode("utf-8")
    req = urllib.request.Request("https://challenges.cloudflare.com/turnstile/v0/siteverify", data=data, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            res = json.loads(resp.read().decode("utf-8"))
        if not res.get("success"):
            return False
        if res.get("action") and res.get("action") != expected_action:
            return False
        return True
    except Exception:
        return False


@app.before_request
def verify_csrf():
    if request.method in ("POST", "PUT", "PATCH", "DELETE") and request.path.startswith("/api/"):
        expected = session.get("_csrf_token")
        provided = request.headers.get("X-CSRFToken")
        if not expected or not provided or not secrets.compare_digest(expected, provided):
            return jsonify({"error": "Invalid or missing CSRF token"}), 403


def is_rate_limited(bucket_key, limit=10, window=60):
    now = time.time()
    ip = request.headers.get("X-Forwarded-For", request.remote_addr or "unknown").split(",")[0].strip()
    key = f"{bucket_key}:{ip}"
    _RATE_BUCKETS[key] = [t for t in _RATE_BUCKETS[key] if now - t < window]
    if len(_RATE_BUCKETS[key]) >= limit:
        return True
    _RATE_BUCKETS[key].append(now)
    return False


@app.after_request
def add_security_headers(resp):
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["X-Frame-Options"] = "DENY"
    resp.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    return resp


def parse_age(val):
    age = int(val)
    if age < 0 or age > 130:
        raise ValueError("Age must be between 0 and 130")
    return age


def parse_fee(val, default=0.0):
    fee = float(default if val is None else val)
    if fee < 0 or fee > 100000:
        raise ValueError("Fee must be between 0 and 100000")
    return round(fee, 2)


def parse_priority(val):
    p = int(val)
    if p < 1 or p > 10:
        raise ValueError("Priority must be between 1 and 10")
    return p


@app.errorhandler(ValueError)
@app.errorhandler(KeyError)
def handle_bad_input(err):
    return jsonify({"error": f"Invalid input: {err}"}), 400


def log_audit(cur, actor, action):
    cur.execute("INSERT INTO audit_logs (actor, action) VALUES (%s, %s)", (actor, action))


def init_db():
    if not DATABASE_URL:
        return
    conn = get_db()
    cur = conn.cursor()
    cur.execute("""
        CREATE TABLE IF NOT EXISTS patients (
            id SERIAL PRIMARY KEY,
            name VARCHAR(120) NOT NULL,
            age INT NOT NULL,
            gender VARCHAR(16) NOT NULL,
            disease VARCHAR(120) NOT NULL,
            phone VARCHAR(32),
            created_at DATE DEFAULT CURRENT_DATE
        );
        CREATE TABLE IF NOT EXISTS doctors (
            id SERIAL PRIMARY KEY,
            name VARCHAR(120) NOT NULL,
            specialization VARCHAR(120) NOT NULL,
            phone VARCHAR(32),
            available BOOLEAN DEFAULT TRUE
        );
        CREATE TABLE IF NOT EXISTS users (
            id SERIAL PRIMARY KEY,
            username VARCHAR(64) UNIQUE NOT NULL,
            password_hash TEXT NOT NULL,
            role VARCHAR(32) NOT NULL,
            status VARCHAR(20) DEFAULT 'Approved',
            full_name VARCHAR(120),
            specialization VARCHAR(120),
            phone VARCHAR(32),
            license_no VARCHAR(64),
            patient_id INT REFERENCES patients(id) ON DELETE SET NULL,
            doctor_id INT REFERENCES doctors(id) ON DELETE SET NULL
        );
        ALTER TABLE users ADD COLUMN IF NOT EXISTS status VARCHAR(20) DEFAULT 'Approved';
        ALTER TABLE users ADD COLUMN IF NOT EXISTS full_name VARCHAR(120);
        ALTER TABLE users ADD COLUMN IF NOT EXISTS specialization VARCHAR(120);
        ALTER TABLE users ADD COLUMN IF NOT EXISTS phone VARCHAR(32);
        ALTER TABLE users ADD COLUMN IF NOT EXISTS license_no VARCHAR(64);
        ALTER TABLE users ADD COLUMN IF NOT EXISTS email VARCHAR(160);
        ALTER TABLE users ADD COLUMN IF NOT EXISTS patient_id INT REFERENCES patients(id) ON DELETE SET NULL;
        ALTER TABLE users ADD COLUMN IF NOT EXISTS doctor_id INT REFERENCES doctors(id) ON DELETE SET NULL;

        CREATE TABLE IF NOT EXISTS password_resets (
            id SERIAL PRIMARY KEY,
            user_id INT REFERENCES users(id) ON DELETE CASCADE,
            token_hash TEXT NOT NULL,
            expires_at TIMESTAMP NOT NULL,
            used BOOLEAN DEFAULT FALSE
        );

        CREATE TABLE IF NOT EXISTS appointments (
            id SERIAL PRIMARY KEY,
            patient_id INT REFERENCES patients(id) ON DELETE CASCADE,
            doctor_id INT REFERENCES doctors(id) ON DELETE CASCADE,
            appointment_date DATE NOT NULL DEFAULT CURRENT_DATE,
            status VARCHAR(32) DEFAULT 'Pending Routing',
            notes TEXT,
            diagnosis TEXT,
            prescription TEXT,
            lab_test VARCHAR(120),
            lab_result TEXT,
            consultation_fee NUMERIC(10,2) DEFAULT 50.00,
            lab_fee NUMERIC(10,2) DEFAULT 0.00,
            fee NUMERIC(10,2) DEFAULT 50.00,
            paid BOOLEAN DEFAULT FALSE
        );
        ALTER TABLE appointments ALTER COLUMN doctor_id DROP NOT NULL;
        ALTER TABLE appointments ADD COLUMN IF NOT EXISTS diagnosis TEXT;
        ALTER TABLE appointments ADD COLUMN IF NOT EXISTS prescription TEXT;
        ALTER TABLE appointments ADD COLUMN IF NOT EXISTS lab_test VARCHAR(120);
        ALTER TABLE appointments ADD COLUMN IF NOT EXISTS lab_result TEXT;
        ALTER TABLE appointments ADD COLUMN IF NOT EXISTS consultation_fee NUMERIC(10,2) DEFAULT 50.00;
        ALTER TABLE appointments ADD COLUMN IF NOT EXISTS lab_fee NUMERIC(10,2) DEFAULT 0.00;
        ALTER TABLE appointments ADD COLUMN IF NOT EXISTS fee NUMERIC(10,2) DEFAULT 50.00;
        ALTER TABLE appointments ADD COLUMN IF NOT EXISTS paid BOOLEAN DEFAULT FALSE;
        ALTER TABLE appointments ADD COLUMN IF NOT EXISTS vitals TEXT DEFAULT '';
        ALTER TABLE patients ADD COLUMN IF NOT EXISTS blood_group VARCHAR(16) DEFAULT '';
        ALTER TABLE patients ADD COLUMN IF NOT EXISTS allergies TEXT DEFAULT '';
        ALTER TABLE doctors ADD COLUMN IF NOT EXISTS daily_limit INTEGER DEFAULT 20;
        ALTER TABLE doctors ADD COLUMN IF NOT EXISTS schedule_notes TEXT DEFAULT '';

        CREATE TABLE IF NOT EXISTS pharmacy_inventory (
            id SERIAL PRIMARY KEY,
            name VARCHAR(120) UNIQUE NOT NULL,
            category VARCHAR(64) DEFAULT 'General',
            stock INTEGER DEFAULT 0,
            unit VARCHAR(32) DEFAULT 'tabs',
            reorder_level INTEGER DEFAULT 20,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS patient_documents (
            id SERIAL PRIMARY KEY,
            patient_id INT REFERENCES patients(id) ON DELETE CASCADE,
            title VARCHAR(160) NOT NULL,
            doc_type VARCHAR(40) DEFAULT 'Report',
            filename VARCHAR(200) NOT NULL,
            mime_type VARCHAR(100) NOT NULL,
            file_data TEXT NOT NULL,
            uploaded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS beds (
            id SERIAL PRIMARY KEY,
            ward VARCHAR(32) NOT NULL,
            bed_number VARCHAR(16) UNIQUE NOT NULL,
            patient_id INT REFERENCES patients(id) ON DELETE SET NULL,
            status VARCHAR(16) DEFAULT 'Available'
        );
        CREATE TABLE IF NOT EXISTS audit_logs (
            id SERIAL PRIMARY KEY,
            actor VARCHAR(64) NOT NULL,
            action TEXT NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE IF NOT EXISTS emergency_queue (
            id SERIAL PRIMARY KEY,
            priority INT NOT NULL,
            name VARCHAR(120) NOT NULL
        );
        CREATE TABLE IF NOT EXISTS opd_queue (
            id SERIAL PRIMARY KEY,
            token INT NOT NULL,
            name VARCHAR(120) NOT NULL
        );
    """)
    cur.execute("SELECT id FROM users WHERE username = 'admin123@gmail.com'")
    if not cur.fetchone():
        cur.execute("SELECT id FROM users WHERE username = 'admin'")
        old_admin = cur.fetchone()
        if old_admin:
            cur.execute("UPDATE users SET username = %s, password_hash = %s WHERE id = %s",
                        ("admin123@gmail.com", generate_password_hash("admin123"), old_admin["id"]))
        else:
            cur.execute(
                "INSERT INTO users (username, password_hash, role, status, full_name) VALUES (%s, %s, 'Admin', 'Approved', %s)",
                ("admin123@gmail.com", generate_password_hash("admin123"), "Hospital Administrator"),
            )
    cur.execute(
        "INSERT INTO users (username, password_hash, role, status, full_name) VALUES (%s, %s, %s, 'Approved', %s) ON CONFLICT (username) DO NOTHING",
        ("receptionist", generate_password_hash("recep123"), "Receptionist", "Front Desk Reception"),
    )
    cur.execute("SELECT id, doctor_id FROM users WHERE username = 'doctor'")
    doc_user = cur.fetchone()
    if not doc_user:
        cur.execute("INSERT INTO doctors (name, specialization, phone) VALUES (%s, %s, %s) RETURNING id",
                    ("Dr. Sarah Jenkins", "General Medicine", "555-0101"))
        doc_id = cur.fetchone()["id"]
        cur.execute(
            "INSERT INTO users (username, password_hash, role, status, full_name, specialization, doctor_id) VALUES (%s, %s, %s, 'Approved', %s, %s, %s)",
            ("doctor", generate_password_hash("doctor123"), "Doctor", "Dr. Sarah Jenkins", "General Medicine", doc_id),
        )
    elif not doc_user["doctor_id"]:
        cur.execute("INSERT INTO doctors (name, specialization, phone) VALUES (%s, %s, %s) RETURNING id",
                    ("Dr. Sarah Jenkins", "General Medicine", "555-0101"))
        doc_id = cur.fetchone()["id"]
        cur.execute("UPDATE users SET doctor_id = %s, full_name = COALESCE(full_name, %s), specialization = COALESCE(specialization, %s) WHERE id = %s",
                    (doc_id, "Dr. Sarah Jenkins", "General Medicine", doc_user["id"]))

    cur.execute("SELECT COUNT(*) AS count FROM beds")
    if cur.fetchone()["count"] == 0:
        for ward, bnum in [("ICU", "ICU-1"), ("ICU", "ICU-2"), ("General", "GEN-1"), ("General", "GEN-2")]:
            cur.execute("INSERT INTO beds (ward, bed_number) VALUES (%s, %s)", (ward, bnum))

    conn.commit()
    cur.close()
    conn.close()


def login_required(roles=None):
    def decorator(fn):
        @wraps(fn)
        def wrapper(*args, **kwargs):
            user = session.get("user")
            if not user:
                return jsonify({"error": "Authentication required"}), 401
            if roles and user.get("role") not in roles:
                return jsonify({"error": "Insufficient permissions"}), 403
            return fn(*args, **kwargs)
        return wrapper
    return decorator


def portal_page(required_role, template_name):
    user = session.get("user")
    if not user:
        return redirect("/login")
    if user.get("role") != required_role:
        return redirect(ROLE_HOME.get(user.get("role"), "/login"))
    return render_template(template_name, user=user)


def run_c_engine(op, args):
    cmd = [C_BINARY, op] + [str(a) for a in args]
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=5)
    if proc.returncode != 0:
        raise RuntimeError(proc.stderr or "C binary execution failed")
    return json.loads(proc.stdout)


# ---------- Page Routes ----------
@app.route("/")
def index():
    user = session.get("user")
    return redirect(ROLE_HOME.get(user.get("role"), "/login")) if user else redirect("/login")


@app.route("/login")
def login_page():
    if session.get("user"):
        return redirect("/")
    role = request.args.get("role", "")
    return render_template("login.html", selected_role=role)


@app.route("/register")
def register_page():
    return redirect("/") if session.get("user") else render_template("register.html")


@app.route("/reset-password")
def reset_password_page():
    return render_template("reset_password.html", token=request.args.get("token", ""))


@app.route("/admin")
def admin_page():
    return portal_page("Admin", "admin.html")


@app.route("/doctor")
def doctor_page():
    return portal_page("Doctor", "doctor.html")


@app.route("/patient")
def patient_page():
    return portal_page("Patient", "patient.html")


@app.route("/receptionist")
def receptionist_page():
    return portal_page("Receptionist", "receptionist.html")


# ---------- Auth & Registration ----------
@app.route("/api/login", methods=["POST"])
def login():
    if is_rate_limited("login", limit=10, window=60):
        return jsonify({"error": "Too many login attempts. Please wait a minute."}), 429
    d = request.get_json(force=True)
    username = d.get("username", "").strip()
    password = d.get("password", "")
    conn = get_db()
    cur = conn.cursor()
    cur.execute("SELECT id, username, password_hash, role, status, full_name, patient_id, doctor_id FROM users WHERE username = %s OR LOWER(email) = LOWER(%s)", (username, username))
    user = cur.fetchone()
    cur.close()
    conn.close()
    if not user or not check_password_hash(user["password_hash"], password):
        return jsonify({"error": "Invalid username or password"}), 401
    if user["status"] == "Pending":
        return jsonify({"error": "Your account is awaiting Admin approval"}), 403
    if user["status"] == "Rejected":
        return jsonify({"error": "Your application was declined by Admin"}), 403
    expected_role = d.get("expected_role")
    if expected_role and user["role"] != expected_role:
        return jsonify({"error": f"This account is a {user['role']} account. Please sign in through the {user['role']} Portal."}), 403
    session["user"] = {
        "id": user["id"],
        "username": user["username"],
        "role": user["role"],
        "full_name": user["full_name"] or user["username"],
        "patient_id": user["patient_id"],
        "doctor_id": user["doctor_id"],
    }
    return jsonify({"user": session["user"], "redirect": ROLE_HOME.get(user["role"], "/")})


@app.route("/api/register", methods=["POST"])
def register():
    if is_rate_limited("register", limit=10, window=60):
        return jsonify({"error": "Too many registration attempts. Please wait a minute."}), 429
    d = request.get_json(force=True)
    if not verify_turnstile(d.get("cf_turnstile_response", ""), "signup"):
        return jsonify({"error": "Bot verification failed. Please complete the Turnstile check."}), 403
    role = d.get("role", "Patient")
    email = d.get("email", "").strip().lower()
    username = d.get("username", "").strip() or email
    password = d.get("password", "")
    full_name = d.get("full_name", "").strip()
    if role not in ("Patient", "Doctor", "Receptionist") or not username or not password or not full_name:
        return jsonify({"error": "Please fill all required fields"}), 400

    conn = get_db()
    cur = conn.cursor()
    try:
        if email:
            cur.execute("SELECT id FROM users WHERE LOWER(email) = LOWER(%s)", (email,))
            if cur.fetchone():
                cur.close()
                conn.close()
                return jsonify({"error": "An account with this email already exists"}), 409
        if role == "Patient":
            cur.execute(
                "INSERT INTO patients (name, age, gender, disease, phone) VALUES (%s, %s, %s, %s, %s) RETURNING id",
                (full_name, parse_age(d.get("age", 25)), d.get("gender", "Other"), d.get("disease", "General Checkup"), d.get("phone", "")),
            )
            pid = cur.fetchone()["id"]
            cur.execute(
                "INSERT INTO users (username, email, password_hash, role, status, full_name, phone, patient_id) VALUES (%s, %s, %s, 'Patient', 'Approved', %s, %s, %s)",
                (username, email or username, generate_password_hash(password), full_name, d.get("phone", ""), pid),
            )
            log_audit(cur, username, f"Patient self-registered: {full_name}")
            conn.commit()
            msg = "Patient account created! Sign in with your email and password."
        else:
            cur.execute(
                "INSERT INTO users (username, email, password_hash, role, status, full_name, specialization, phone, license_no) VALUES (%s, %s, %s, %s, 'Pending', %s, %s, %s, %s)",
                (username, email or None, generate_password_hash(password), role, full_name, d.get("specialization", ""), d.get("phone", ""), d.get("license_no", "")),
            )
            log_audit(cur, username, f"Submitted {role} application: {full_name}")
            conn.commit()
            msg = f"{role} application submitted! An Admin will review and approve your account."
    except psycopg2.IntegrityError:
        conn.rollback()
        cur.close()
        conn.close()
        return jsonify({"error": "Username already exists"}), 409
    cur.close()
    conn.close()
    return jsonify({"message": msg}), 201


@app.route("/api/logout", methods=["POST"])
def logout():
    session.pop("user", None)
    return jsonify({"ok": True})


@app.route("/api/me")
def me():
    return jsonify({"user": session.get("user")})


@app.route("/api/change-password", methods=["POST"])
@login_required()
def change_own_password():
    d = request.get_json(force=True)
    cur_pwd = d.get("current_password", "")
    new_pwd = d.get("new_password", "")
    if not new_pwd or len(new_pwd) < 4:
        return jsonify({"error": "New password must be at least 4 characters"}), 400
    uid = session["user"]["id"]
    with db_cursor(commit=True) as (conn, cur):
        cur.execute("SELECT password_hash FROM users WHERE id = %s", (uid,))
        row = cur.fetchone()
        if not row or not check_password_hash(row["password_hash"], cur_pwd):
            return jsonify({"error": "Current password is incorrect"}), 401
        cur.execute("UPDATE users SET password_hash = %s WHERE id = %s", (generate_password_hash(new_pwd), uid))
        log_audit(cur, session["user"]["username"], "Changed own password")
    return jsonify({"ok": True})


def get_resend_key():
    for k, v in os.environ.items():
        if k.strip() == "RESEND_API_KEY" and v.strip():
            return v.strip()
    return None


def send_reset_email(to_email, reset_url):
    resend_key = get_resend_key()
    if resend_key:
        payload = json.dumps({
            "from": os.environ.get("RESEND_FROM", "MediCore HMS <onboarding@resend.dev>"),
            "to": [to_email],
            "subject": "MediCore HMS — Password Reset",
            "text": f"Reset your MediCore HMS password using this link (valid for 15 minutes):\n\n{reset_url}\n",
        }).encode("utf-8")
        req = urllib.request.Request(
            "https://api.resend.com/emails",
            data=payload,
            headers={"Authorization": f"Bearer {resend_key}", "Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=10) as resp:
            return 200 <= resp.status < 300

    host = os.environ.get("SMTP_HOST")
    user = os.environ.get("SMTP_USER")
    pwd = os.environ.get("SMTP_PASS")
    if not (host and user and pwd):
        return False
    port = int(os.environ.get("SMTP_PORT", 587))
    msg = EmailMessage()
    msg["Subject"] = "MediCore HMS — Password Reset"
    msg["From"] = os.environ.get("SMTP_FROM", user)
    msg["To"] = to_email
    msg.set_content(f"Reset your MediCore HMS password using this link (valid for 15 minutes):\n\n{reset_url}\n")
    with smtplib.SMTP(host, port, timeout=10) as smtp:
        smtp.starttls()
        smtp.login(user, pwd)
        smtp.send_message(msg)
    return True


@app.route("/api/forgot-password", methods=["POST"])
def forgot_password():
    if is_rate_limited("forgot", limit=5, window=60):
        return jsonify({"error": "Too many reset requests. Please wait a minute."}), 429
    has_resend = bool(get_resend_key())
    has_smtp = bool(os.environ.get("SMTP_HOST") and os.environ.get("SMTP_USER") and os.environ.get("SMTP_PASS"))
    if not (has_resend or has_smtp):
        return jsonify({"error": "Email delivery is not configured on this server. Please contact Admin to reset your password."}), 503
    d = request.get_json(force=True)
    if not verify_turnstile(d.get("cf_turnstile_response", ""), "forgot_password"):
        return jsonify({"error": "Bot verification failed. Please complete the Turnstile check."}), 403
    identifier = d.get("email", "").strip()
    if not identifier:
        return jsonify({"error": "Email or username is required"}), 400
    with db_cursor(commit=True) as (conn, cur):
        cur.execute("SELECT id, username, email FROM users WHERE LOWER(email) = LOWER(%s) OR username = %s", (identifier, identifier))
        u = cur.fetchone()
        if u:
            raw_token = secrets.token_urlsafe(32)
            tok_hash = hashlib.sha256(raw_token.encode()).hexdigest()
            cur.execute("INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES (%s, %s, NOW() + INTERVAL '15 minutes')", (u["id"], tok_hash))
            target_email = u["email"] or (u["username"] if "@" in u["username"] else None)
            if target_email:
                reset_url = f"{request.host_url.rstrip('/')}/reset-password?token={raw_token}"
                send_reset_email(target_email, reset_url)
    return jsonify({"message": "If an account with that email exists, a password reset link has been sent."})


@app.route("/api/reset-password", methods=["POST"])
def complete_password_reset():
    d = request.get_json(force=True)
    raw_token = d.get("token", "").strip()
    new_pwd = d.get("password", "")
    if not raw_token or len(new_pwd) < 4:
        return jsonify({"error": "Valid token and password (min 4 chars) required"}), 400
    tok_hash = hashlib.sha256(raw_token.encode()).hexdigest()
    with db_cursor(commit=True) as (conn, cur):
        cur.execute("SELECT id, user_id FROM password_resets WHERE token_hash = %s AND used = FALSE AND expires_at > NOW()", (tok_hash,))
        pr = cur.fetchone()
        if not pr:
            return jsonify({"error": "Reset link is invalid or expired"}), 400
        cur.execute("UPDATE users SET password_hash = %s WHERE id = %s", (generate_password_hash(new_pwd), pr["user_id"]))
        cur.execute("UPDATE password_resets SET used = TRUE WHERE id = %s", (pr["id"],))
        log_audit(cur, f"user:{pr['user_id']}", "Completed email password reset")
    return jsonify({"message": "Password updated! You can sign in now."})


# ---------- Admin: Approvals, Doctors, Beds, Audit, Export ----------
@app.route("/api/admin/applications", methods=["GET"])
@login_required(roles=["Admin"])
def list_applications():
    conn = get_db()
    cur = conn.cursor()
    cur.execute("SELECT id, username, role, status, full_name, specialization, phone, license_no FROM users WHERE status = 'Pending' ORDER BY id DESC")
    rows = cur.fetchall()
    cur.close()
    conn.close()
    return jsonify(rows)


@app.route("/api/admin/applications/<int:uid>/decision", methods=["POST"])
@login_required(roles=["Admin"])
def decide_application(uid):
    d = request.get_json(force=True)
    decision = d.get("decision")
    if decision not in ("Approved", "Rejected"):
        return jsonify({"error": "Invalid decision"}), 400
    conn = get_db()
    cur = conn.cursor()
    cur.execute("SELECT * FROM users WHERE id = %s", (uid,))
    u = cur.fetchone()
    if not u:
        cur.close()
        conn.close()
        return jsonify({"error": "Application not found"}), 404

    doc_id = u["doctor_id"]
    if decision == "Approved" and u["role"] == "Doctor" and not doc_id:
        cur.execute(
            "INSERT INTO doctors (name, specialization, phone) VALUES (%s, %s, %s) RETURNING id",
            (u["full_name"] or u["username"], u["specialization"] or "General Medicine", u["phone"] or ""),
        )
        doc_id = cur.fetchone()["id"]

    cur.execute("UPDATE users SET status = %s, doctor_id = %s WHERE id = %s", (decision, doc_id, uid))
    log_audit(cur, session["user"]["username"], f"{decision} {u['role']} application for {u['full_name'] or u['username']}")
    conn.commit()
    cur.close()
    conn.close()
    return jsonify({"status": decision})


def send_setup_link(cur, user_id, target_email, subject="MediCore HMS — Set Your Password"):
    if not target_email or not get_resend_key():
        return False
    raw_token = secrets.token_urlsafe(32)
    tok_hash = hashlib.sha256(raw_token.encode()).hexdigest()
    cur.execute("INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES (%s, %s, NOW() + INTERVAL '24 hours')", (user_id, tok_hash))
    try:
        return send_reset_email(target_email, f"{request.host_url.rstrip('/')}/reset-password?token={raw_token}")
    except Exception as exc:
        print(f"Setup email error: {exc}")
        return False


@app.route("/api/admin/doctors", methods=["POST"])
@login_required(roles=["Admin"])
def admin_create_doctor():
    d = request.get_json(force=True)
    email = d.get("email", "").strip().lower()
    username = d.get("username", "").strip() or email
    name = d.get("name", "").strip()
    spec = d.get("specialization", "").strip()
    phone = d.get("phone", "").strip()
    if not username or not name or not spec:
        return jsonify({"error": "Name, specialization, and email/username are required"}), 400
    temp_pwd = secrets.token_urlsafe(24)
    with db_cursor(commit=True) as (conn, cur):
        if email:
            cur.execute("SELECT id FROM users WHERE LOWER(email) = LOWER(%s)", (email,))
            if cur.fetchone():
                return jsonify({"error": "An account with this email already exists"}), 409
        cur.execute("INSERT INTO doctors (name, specialization, phone) VALUES (%s, %s, %s) RETURNING *", (name, spec, phone))
        doc = cur.fetchone()
        cur.execute(
            "INSERT INTO users (username, email, password_hash, role, status, full_name, specialization, phone, doctor_id) VALUES (%s, %s, %s, 'Doctor', 'Approved', %s, %s, %s, %s) RETURNING id",
            (username, email or None, generate_password_hash(temp_pwd), name, spec, phone, doc["id"]),
        )
        uid = cur.fetchone()["id"]
        send_setup_link(cur, uid, email or (username if "@" in username else None))
        log_audit(cur, session["user"]["username"], f"Added Doctor {name} ({spec})")
    return jsonify(doc), 201


@app.route("/api/admin/receptionists", methods=["GET", "POST"])
@login_required(roles=["Admin"])
def list_receptionists():
    if request.method == "POST":
        d = request.get_json(force=True)
        email = d.get("email", "").strip().lower()
        name = d.get("name", "").strip()
        phone = d.get("phone", "").strip()
        if not email or not name:
            return jsonify({"error": "Name and email are required"}), 400
        temp_pwd = secrets.token_urlsafe(24)
        with db_cursor(commit=True) as (conn, cur):
            cur.execute("SELECT id FROM users WHERE LOWER(email) = LOWER(%s) OR username = %s", (email, email))
            if cur.fetchone():
                return jsonify({"error": "An account with this email already exists"}), 409
            cur.execute(
                "INSERT INTO users (username, email, password_hash, role, status, full_name, phone) VALUES (%s, %s, %s, 'Receptionist', 'Approved', %s, %s) RETURNING id, username, full_name, phone, status",
                (email, email, generate_password_hash(temp_pwd), name, phone),
            )
            row = cur.fetchone()
            send_setup_link(cur, row["id"], email)
            log_audit(cur, session["user"]["username"], f"Added Receptionist {name}")
        return jsonify(row), 201

    conn = get_db()
    cur = conn.cursor()
    cur.execute("SELECT id, username, full_name, phone, status FROM users WHERE role = 'Receptionist' ORDER BY id DESC")
    rows = cur.fetchall()
    cur.close()
    conn.close()
    return jsonify(rows)


@app.route("/api/admin/users/<int:uid>/reset-password", methods=["POST"])
@login_required(roles=["Admin"])
def reset_user_password(uid):
    d = request.get_json(force=True)
    new_pwd = d.get("password", "")
    if not new_pwd or len(new_pwd) < 4:
        return jsonify({"error": "Password must be at least 4 characters"}), 400
    with db_cursor(commit=True) as (conn, cur):
        cur.execute("UPDATE users SET password_hash = %s WHERE id = %s RETURNING id, username",
                    (generate_password_hash(new_pwd), uid))
        row = cur.fetchone()
        if not row:
            return jsonify({"error": "User not found"}), 404
        log_audit(cur, session["user"]["username"], f"Reset password for {row['username']}")
    return jsonify({"ok": True, "username": row["username"]})


@app.route("/api/admin/beds", methods=["GET", "POST"])
@login_required(roles=["Admin", "Receptionist"])
def list_beds():
    conn = get_db()
    cur = conn.cursor()
    if request.method == "POST":
        if session["user"]["role"] != "Admin":
            cur.close()
            conn.close()
            return jsonify({"error": "Admin only"}), 403
        d = request.get_json(force=True)
        ward = d.get("ward", "").strip()
        bnum = d.get("bed_number", "").strip()
        if not ward or not bnum:
            cur.close()
            conn.close()
            return jsonify({"error": "Ward and bed number required"}), 400
        try:
            cur.execute("INSERT INTO beds (ward, bed_number) VALUES (%s, %s) RETURNING *", (ward, bnum))
            row = cur.fetchone()
            log_audit(cur, session["user"]["username"], f"Added bed {bnum} ({ward})")
            conn.commit()
        except psycopg2.IntegrityError:
            conn.rollback()
            cur.close()
            conn.close()
            return jsonify({"error": "Bed number already exists"}), 409
        cur.close()
        conn.close()
        return jsonify(row), 201

    cur.execute("""
        SELECT b.*, p.name AS patient_name
        FROM beds b LEFT JOIN patients p ON b.patient_id = p.id
        ORDER BY b.id ASC
    """)
    rows = cur.fetchall()
    cur.close()
    conn.close()
    return jsonify(rows)


@app.route("/api/admin/beds/<int:bid>", methods=["PATCH", "DELETE"])
@login_required(roles=["Admin", "Receptionist"])
def update_bed(bid):
    if request.method == "DELETE":
        if session["user"]["role"] != "Admin":
            return jsonify({"error": "Admin only"}), 403
        with db_cursor(commit=True) as (conn, cur):
            cur.execute("SELECT status, bed_number FROM beds WHERE id = %s", (bid,))
            bed = cur.fetchone()
            if not bed:
                return jsonify({"error": "Bed not found"}), 404
            if bed["status"] != "Available":
                return jsonify({"error": "Cannot delete an occupied bed"}), 400
            cur.execute("DELETE FROM beds WHERE id = %s", (bid,))
            log_audit(cur, session["user"]["username"], f"Deleted bed {bed['bed_number']}")
        return jsonify({"deleted": bid})

    d = request.get_json(force=True)
    pid = d.get("patient_id")
    status = "Occupied" if pid else "Available"
    with db_cursor(commit=True) as (conn, cur):
        cur.execute("UPDATE beds SET patient_id = %s, status = %s WHERE id = %s RETURNING *", (int(pid) if pid else None, status, bid))
        row = cur.fetchone()
        if not row:
            return jsonify({"error": "Bed not found"}), 404
        log_audit(cur, session["user"]["username"], f"Bed #{bid} set to {status}")
    return jsonify(row)


@app.route("/api/admin/analytics")
@login_required(roles=["Admin"])
def admin_analytics():
    conn = get_db()
    cur = conn.cursor()
    cur.execute("SELECT COALESCE(SUM(fee), 0) AS total_revenue FROM appointments WHERE paid = TRUE")
    total_revenue = float(cur.fetchone()["total_revenue"])
    cur.execute("SELECT COALESCE(SUM(fee), 0) AS unpaid_balance FROM appointments WHERE paid = FALSE AND status != 'Cancelled'")
    unpaid_balance = float(cur.fetchone()["unpaid_balance"])
    cur.execute("""
        SELECT COALESCE(d.specialization, 'Unassigned') AS department, COUNT(*) AS visits
        FROM appointments a
        LEFT JOIN doctors d ON a.doctor_id = d.id
        GROUP BY COALESCE(d.specialization, 'Unassigned')
        ORDER BY visits DESC
    """)
    dept_breakdown = cur.fetchall()
    cur.execute("SELECT COUNT(*) AS low_stock FROM pharmacy_inventory WHERE stock <= reorder_level")
    low_stock = cur.fetchone()["low_stock"]
    cur.close()
    conn.close()
    return jsonify({
        "total_revenue": total_revenue,
        "unpaid_balance": unpaid_balance,
        "dept_breakdown": dept_breakdown,
        "low_stock_count": low_stock,
    })


@app.route("/api/admin/inventory", methods=["GET", "POST"])
@login_required(roles=["Admin"])
def admin_inventory():
    conn = get_db()
    cur = conn.cursor()
    if request.method == "POST":
        d = request.get_json(force=True)
        name = (d.get("name") or "").strip()
        if not name:
            cur.close(); conn.close()
            return jsonify({"error": "Medicine name is required"}), 400
        cur.execute(
            "INSERT INTO pharmacy_inventory (name, category, stock, unit, reorder_level) VALUES (%s, %s, %s, %s, %s) ON CONFLICT (name) DO UPDATE SET stock = EXCLUDED.stock, category = EXCLUDED.category, unit = EXCLUDED.unit, reorder_level = EXCLUDED.reorder_level, updated_at = CURRENT_TIMESTAMP RETURNING *",
            (name, d.get("category", "General"), int(d.get("stock") or 0), d.get("unit", "tabs"), int(d.get("reorder_level") or 20)),
        )
        row = cur.fetchone()
        conn.commit()
        cur.close(); conn.close()
        return jsonify(row), 201
    cur.execute("SELECT * FROM pharmacy_inventory ORDER BY (stock <= reorder_level) DESC, name ASC")
    rows = cur.fetchall()
    cur.close(); conn.close()
    return jsonify(rows)


@app.route("/api/admin/inventory/<int:iid>", methods=["PATCH", "DELETE"])
@login_required(roles=["Admin"])
def admin_inventory_item(iid):
    conn = get_db()
    cur = conn.cursor()
    if request.method == "DELETE":
        cur.execute("DELETE FROM pharmacy_inventory WHERE id = %s RETURNING id", (iid,))
        row = cur.fetchone()
        conn.commit(); cur.close(); conn.close()
        return jsonify({"deleted": bool(row)}), 200 if row else 404
    d = request.get_json(force=True)
    cur.execute(
        "UPDATE pharmacy_inventory SET stock = %s, updated_at = CURRENT_TIMESTAMP WHERE id = %s RETURNING *",
        (max(0, int(d.get("stock") or 0)), iid),
    )
    row = cur.fetchone()
    conn.commit(); cur.close(); conn.close()
    return jsonify(row or {"error": "Not found"}), 200 if row else 404


@app.route("/api/admin/audit", methods=["GET"])
@login_required(roles=["Admin"])
def get_audit_logs():
    conn = get_db()
    cur = conn.cursor()
    cur.execute("SELECT id, actor, action, created_at::text FROM audit_logs ORDER BY id DESC LIMIT 25")
    rows = cur.fetchall()
    cur.close()
    conn.close()
    return jsonify(rows)


@app.route("/api/admin/export/<kind>")
@login_required(roles=["Admin"])
def export_csv(kind):
    conn = get_db()
    cur = conn.cursor()
    if kind == "patients":
        cur.execute("SELECT id, name, age, gender, disease, phone, created_at FROM patients ORDER BY id DESC")
    elif kind == "appointments":
        cur.execute("""
            SELECT a.id, p.name AS patient, COALESCE(d.name, 'Unassigned') AS doctor, a.appointment_date, a.status, a.fee, a.paid
            FROM appointments a JOIN patients p ON a.patient_id = p.id LEFT JOIN doctors d ON a.doctor_id = d.id ORDER BY a.id DESC
        """)
    else:
        cur.close()
        conn.close()
        return jsonify({"error": "Invalid export type"}), 400
    rows = cur.fetchall()
    cur.close()
    conn.close()

    buf = io.StringIO()
    if rows:
        writer = csv.DictWriter(buf, fieldnames=rows[0].keys())
        writer.writeheader()
        writer.writerows(rows)
    return Response(buf.getvalue(), mimetype="text/csv", headers={"Content-Disposition": f"attachment; filename={kind}.csv"})


# ---------- Patients, Doctors, Appointments ----------
@app.route("/api/patients", methods=["GET", "POST"])
@login_required(roles=["Admin", "Doctor", "Receptionist"])
def patients():
    conn = get_db()
    cur = conn.cursor()
    if request.method == "POST":
        d = request.get_json(force=True)
        cur.execute(
            "INSERT INTO patients (name, age, gender, disease, phone) VALUES (%s, %s, %s, %s, %s) RETURNING *",
            (d["name"], parse_age(d["age"]), d["gender"], d["disease"], d.get("phone", "")),
        )
        row = cur.fetchone()
        log_audit(cur, session["user"]["username"], f"Added patient {d['name']}")
        conn.commit()
        cur.close()
        conn.close()
        return jsonify(row), 201

    q = f"%{request.args.get('q', '').strip()}%"
    limit = min(int(request.args.get("limit", 200)), 500)
    offset = max(int(request.args.get("offset", 0)), 0)
    cur.execute("""
        SELECT p.*, u.id AS user_id, u.email
        FROM patients p LEFT JOIN users u ON u.patient_id = p.id
        WHERE p.name ILIKE %s OR p.disease ILIKE %s
        ORDER BY p.id DESC LIMIT %s OFFSET %s
    """, (q, q, limit, offset))
    rows = cur.fetchall()
    cur.close()
    conn.close()
    return jsonify(rows)


@app.route("/api/patients/<int:pid>", methods=["PUT", "DELETE"])
@login_required(roles=["Admin", "Receptionist"])
def modify_patient(pid):
    conn = get_db()
    cur = conn.cursor()
    if request.method == "DELETE":
        cur.execute("UPDATE beds SET patient_id = NULL, status = 'Available' WHERE patient_id = %s", (pid,))
        cur.execute("DELETE FROM patients WHERE id = %s", (pid,))
        log_audit(cur, session["user"]["username"], f"Deleted patient #{pid}")
        conn.commit()
        cur.close()
        conn.close()
        return jsonify({"deleted": pid})
    d = request.get_json(force=True)
    cur.execute(
        "UPDATE patients SET name=%s, age=%s, gender=%s, disease=%s, phone=%s WHERE id=%s RETURNING *",
        (d["name"], parse_age(d["age"]), d["gender"], d["disease"], d.get("phone", ""), pid),
    )
    row = cur.fetchone()
    conn.commit()
    cur.close()
    conn.close()
    return jsonify(row)


@app.route("/api/patients/<int:pid>/history")
@login_required(roles=["Admin", "Doctor", "Receptionist"])
def patient_history(pid):
    conn = get_db()
    cur = conn.cursor()
    cur.execute("""
        SELECT a.id, a.appointment_date, a.status, a.notes, a.diagnosis, a.prescription, a.lab_test, a.lab_result,
               COALESCE(d.name, 'Unassigned') AS doctor_name, COALESCE(d.specialization, 'Pending Routing') AS specialization
        FROM appointments a
        LEFT JOIN doctors d ON a.doctor_id = d.id
        WHERE a.patient_id = %s
        ORDER BY a.appointment_date DESC, a.id DESC
    """, (pid,))
    rows = cur.fetchall()
    cur.close()
    conn.close()
    return jsonify(rows)


@app.route("/api/doctors", methods=["GET"])
@login_required()
def doctors():
    conn = get_db()
    cur = conn.cursor()
    q = f"%{request.args.get('q', '').strip()}%"
    cur.execute("""
        SELECT d.*, u.id AS user_id
        FROM doctors d
        LEFT JOIN users u ON u.doctor_id = d.id
        WHERE d.name ILIKE %s OR d.specialization ILIKE %s
        ORDER BY d.id DESC
    """, (q, q))
    rows = cur.fetchall()
    cur.close()
    conn.close()
    return jsonify(rows)


@app.route("/api/doctors/<int:did>/availability", methods=["PATCH"])
@login_required(roles=["Admin", "Doctor"])
def toggle_doctor_availability(did):
    user = session["user"]
    if user["role"] == "Doctor" and user.get("doctor_id") != did:
        return jsonify({"error": "Cannot modify another doctor"}), 403
    conn = get_db()
    cur = conn.cursor()
    cur.execute("UPDATE doctors SET available = NOT available WHERE id = %s RETURNING *", (did,))
    row = cur.fetchone()
    conn.commit()
    cur.close()
    conn.close()
    return jsonify(row)


@app.route("/api/appointments", methods=["GET", "POST"])
@login_required(roles=["Admin", "Receptionist"])
def appointments():
    conn = get_db()
    cur = conn.cursor()
    if request.method == "POST":
        d = request.get_json(force=True)
        doc_id = int(d["doctor_id"]) if d.get("doctor_id") else None
        status = "Assigned" if doc_id else "Pending Routing"
        cur.execute(
            "INSERT INTO appointments (patient_id, doctor_id, appointment_date, status, notes, fee) VALUES (%s, %s, %s, %s, %s, %s) RETURNING *",
            (int(d["patient_id"]), doc_id, d.get("appointment_date"), status, d.get("notes", ""), parse_fee(d.get("fee"), 50.0)),
        )
        row = cur.fetchone()
        conn.commit()
        cur.close()
        conn.close()
        return jsonify(row), 201

    q = f"%{request.args.get('q', '').strip()}%"
    today_only = request.args.get("today") == "true"
    limit = min(int(request.args.get("limit", 200)), 500)
    offset = max(int(request.args.get("offset", 0)), 0)
    sql = """
        SELECT a.*, p.name AS patient_name, p.disease, COALESCE(d.name, 'Unassigned') AS doctor_name
        FROM appointments a
        JOIN patients p ON a.patient_id = p.id
        LEFT JOIN doctors d ON a.doctor_id = d.id
        WHERE (p.name ILIKE %s OR COALESCE(d.name, '') ILIKE %s OR p.disease ILIKE %s)
    """
    if today_only:
        sql += " AND a.appointment_date = CURRENT_DATE"
    sql += " ORDER BY CASE WHEN a.status = 'Pending Routing' THEN 0 ELSE 1 END, a.appointment_date DESC, a.id DESC LIMIT %s OFFSET %s"
    cur.execute(sql, (q, q, q, limit, offset))
    rows = cur.fetchall()
    cur.close()
    conn.close()
    return jsonify(rows)


@app.route("/api/appointments/<int:aid>/route", methods=["PATCH"])
@login_required(roles=["Admin", "Receptionist"])
def route_appointment(aid):
    d = request.get_json(force=True)
    doc_id = int(d["doctor_id"])
    conn = get_db()
    cur = conn.cursor()
    cur.execute("UPDATE appointments SET doctor_id = %s, status = 'Assigned' WHERE id = %s RETURNING *", (doc_id, aid))
    row = cur.fetchone()
    log_audit(cur, session["user"]["username"], f"Routed appointment #{aid} to doctor #{doc_id}")
    conn.commit()
    cur.close()
    conn.close()
    return jsonify(row)


@app.route("/api/appointments/<int:aid>/pay", methods=["PATCH"])
@login_required(roles=["Admin", "Receptionist"])
def pay_appointment(aid):
    d = request.get_json(force=True)
    c_fee = parse_fee(d.get("consultation_fee"), 50.0)
    l_fee = parse_fee(d.get("lab_fee"), 0.0)
    total = round(c_fee + l_fee, 2)
    conn = get_db()
    cur = conn.cursor()
    cur.execute(
        "UPDATE appointments SET paid = TRUE, consultation_fee = %s, lab_fee = %s, fee = %s WHERE id = %s RETURNING *",
        (c_fee, l_fee, total, aid),
    )
    row = cur.fetchone()
    log_audit(cur, session["user"]["username"], f"Marked appointment #{aid} paid (${total:.2f})")
    conn.commit()
    cur.close()
    conn.close()
    return jsonify(row)


@app.route("/api/appointments/<int:aid>", methods=["PATCH"])
@login_required(roles=["Admin", "Doctor", "Receptionist"])
def update_appointment_status(aid):
    d = request.get_json(force=True)
    status = d.get("status")
    if status not in ("Pending Routing", "Assigned", "Completed", "Cancelled"):
        return jsonify({"error": "Invalid status"}), 400
    conn = get_db()
    cur = conn.cursor()
    if session["user"]["role"] == "Doctor":
        cur.execute("UPDATE appointments SET status = %s WHERE id = %s AND doctor_id = %s RETURNING *",
                    (status, aid, session["user"].get("doctor_id")))
    else:
        cur.execute("UPDATE appointments SET status = %s WHERE id = %s RETURNING *", (status, aid))
    row = cur.fetchone()
    conn.commit()
    cur.close()
    conn.close()
    return jsonify(row)


# ---------- Doctor & Patient Scoped APIs ----------
@app.route("/api/doctor/me")
@login_required(roles=["Doctor"])
def doctor_me():
    did = session["user"].get("doctor_id")
    conn = get_db()
    cur = conn.cursor()
    cur.execute("SELECT * FROM doctors WHERE id = %s", (did,))
    doc = cur.fetchone()
    cur.execute("""
        SELECT a.*, p.name AS patient_name, p.age, p.gender, p.disease, p.phone, p.blood_group, p.allergies
        FROM appointments a
        JOIN patients p ON a.patient_id = p.id
        WHERE a.doctor_id = %s
        ORDER BY a.appointment_date DESC, a.id DESC
    """, (did,))
    appts = cur.fetchall()
    cur.execute("""
        SELECT b.id, b.ward, b.bed_number, p.id AS patient_id, p.name AS patient_name, p.disease
        FROM beds b
        JOIN patients p ON b.patient_id = p.id
        WHERE b.status = 'Occupied'
        ORDER BY b.ward ASC, b.bed_number ASC
    """)
    admitted_patients = cur.fetchall()
    cur.close()
    conn.close()
    return jsonify({"doctor": doc, "appointments": appts, "admitted_patients": admitted_patients})


@app.route("/api/doctor/schedule", methods=["PATCH"])
@login_required(roles=["Doctor"])
def update_doctor_schedule():
    did = session["user"].get("doctor_id")
    d = request.get_json(force=True)
    limit_val = max(1, min(100, int(d.get("daily_limit") or 20)))
    notes_val = (d.get("schedule_notes") or "").strip()
    conn = get_db()
    cur = conn.cursor()
    cur.execute(
        "UPDATE doctors SET daily_limit = %s, schedule_notes = %s WHERE id = %s RETURNING *",
        (limit_val, notes_val, did),
    )
    row = cur.fetchone()
    conn.commit()
    cur.close()
    conn.close()
    return jsonify(row)


@app.route("/api/doctor/appointments/<int:aid>/clinical", methods=["PATCH"])
@login_required(roles=["Doctor"])
def save_clinical_notes(aid):
    d = request.get_json(force=True)
    conn = get_db()
    cur = conn.cursor()
    cur.execute("""
        UPDATE appointments
        SET diagnosis = %s, prescription = %s, lab_test = %s, lab_result = %s, vitals = %s, status = 'Completed'
        WHERE id = %s AND doctor_id = %s
        RETURNING *
    """, (d.get("diagnosis", ""), d.get("prescription", ""), d.get("lab_test", ""), d.get("lab_result", ""), d.get("vitals", ""), aid, session["user"].get("doctor_id")))
    row = cur.fetchone()
    conn.commit()
    cur.close()
    conn.close()
    return jsonify(row)


@app.route("/api/patient/me", methods=["GET", "POST"])
@login_required(roles=["Patient"])
def patient_me():
    pid = session["user"].get("patient_id")
    conn = get_db()
    cur = conn.cursor()
    if request.method == "POST":
        d = request.get_json(force=True)
        dept = (d.get("preferred_department") or "").strip()
        urgency = (d.get("urgency") or "Routine").strip()
        raw_notes = (d.get("notes") or "").strip()
        prefix = f"[{urgency}] " if urgency and urgency != "Routine" else ""
        dept_tag = f"(Dept: {dept}) " if dept else ""
        full_notes = f"{prefix}{dept_tag}{raw_notes}".strip()
        cur.execute(
            "INSERT INTO appointments (patient_id, doctor_id, appointment_date, status, notes) VALUES (%s, NULL, %s, 'Pending Routing', %s) RETURNING *",
            (pid, d.get("appointment_date"), full_notes),
        )
        row = cur.fetchone()
        conn.commit()
        user_email = session["user"].get("email")
        if user_email:
            send_email_async(
                user_email,
                f"MediCore HMS — Appointment Request #{row['id']} Received",
                f"Hello {session['user'].get('full_name', 'Patient')},\n\nYour appointment request #{row['id']} for {row['appointment_date']} has been received and is awaiting Admin routing.\n\nNotes: {full_notes}\n\n— MediCore HMS",
            )
        cur.close()
        conn.close()
        return jsonify(row), 201

    cur.execute("SELECT * FROM patients WHERE id = %s", (pid,))
    patient = cur.fetchone()
    cur.execute("""
        SELECT a.*, COALESCE(d.name, 'Awaiting Admin Routing') AS doctor_name, COALESCE(d.specialization, '—') AS specialization
        FROM appointments a
        LEFT JOIN doctors d ON a.doctor_id = d.id
        WHERE a.patient_id = %s
        ORDER BY a.appointment_date DESC, a.id DESC
    """, (pid,))
    appts = cur.fetchall()
    cur.execute("SELECT token, name FROM opd_queue ORDER BY id ASC")
    opd_rows = cur.fetchall()
    opd_pos = next(({"token": r["token"], "ahead": idx} for idx, r in enumerate(opd_rows) if patient and r["name"].lower() == patient["name"].lower()), None)
    cur.execute("SELECT bed_number, ward FROM beds WHERE patient_id = %s LIMIT 1", (pid,))
    assigned_bed = cur.fetchone()

    # Patient summary KPIs
    upcoming_count = sum(1 for a in appts if a["status"] in ("Pending Routing", "Assigned"))
    completed_count = sum(1 for a in appts if a["status"] == "Completed")
    prescriptions_count = sum(1 for a in appts if (a.get("prescription") or "").strip())
    lab_reports_count = sum(1 for a in appts if (a.get("lab_test") or "").strip())
    unpaid_total = round(sum(float(a.get("fee") or 50) for a in appts if not a.get("paid") and a["status"] != "Cancelled"), 2)
    paid_total = round(sum(float(a.get("fee") or 50) for a in appts if a.get("paid")), 2)

    # Privacy-safe live hospital facilities snapshot
    cur.execute("SELECT id, name, specialization, available FROM doctors ORDER BY specialization ASC, name ASC")
    doctors_list = cur.fetchall()
    cur.execute("SELECT ward, COUNT(*) AS total, SUM(CASE WHEN status = 'Available' THEN 1 ELSE 0 END) AS available FROM beds GROUP BY ward ORDER BY ward ASC")
    wards = cur.fetchall()
    cur.execute("SELECT COUNT(*) AS cnt FROM emergency_queue")
    emerg_cnt = cur.fetchone()["cnt"]

    cur.close()
    conn.close()
    return jsonify({
        "patient": patient,
        "appointments": appts,
        "opd_status": opd_pos,
        "assigned_bed": assigned_bed,
        "summary": {
            "total_visits": len(appts),
            "upcoming_count": upcoming_count,
            "completed_count": completed_count,
            "prescriptions_count": prescriptions_count,
            "lab_reports_count": lab_reports_count,
            "unpaid_total": unpaid_total,
            "paid_total": paid_total,
        },
        "facilities": {
            "doctors": doctors_list,
            "wards": wards,
            "opd_waiting": len(opd_rows),
            "emergency_waiting": emerg_cnt,
        },
    })


@app.route("/api/patient/profile", methods=["PUT"])
@login_required(roles=["Patient"])
def update_patient_profile():
    pid = session["user"].get("patient_id")
    d = request.get_json(force=True)
    conn = get_db()
    cur = conn.cursor()
    cur.execute(
        "UPDATE patients SET age=%s, phone=%s, disease=%s, blood_group=%s, allergies=%s WHERE id=%s RETURNING *",
        (parse_age(d["age"]), d.get("phone", ""), d.get("disease", ""), d.get("blood_group", ""), d.get("allergies", ""), pid),
    )
    row = cur.fetchone()
    conn.commit()
    cur.close()
    conn.close()
    return jsonify(row)


@app.route("/api/patient/appointments/<int:aid>/cancel", methods=["PATCH"])
@login_required(roles=["Patient"])
def cancel_own_appointment(aid):
    pid = session["user"].get("patient_id")
    conn = get_db()
    cur = conn.cursor()
    cur.execute(
        "UPDATE appointments SET status = 'Cancelled' WHERE id = %s AND patient_id = %s AND status IN ('Pending Routing', 'Assigned') RETURNING *",
        (aid, pid),
    )
    row = cur.fetchone()
    conn.commit()
    cur.close()
    conn.close()
    return jsonify(row or {"error": "Cannot cancel this appointment"}), 200 if row else 400


@app.route("/api/patient/appointments/<int:aid>/reschedule", methods=["PATCH"])
@login_required(roles=["Patient"])
def reschedule_own_appointment(aid):
    pid = session["user"].get("patient_id")
    d = request.get_json(force=True)
    new_date = d.get("appointment_date")
    if not new_date:
        return jsonify({"error": "New appointment date required"}), 400
    conn = get_db()
    cur = conn.cursor()
    cur.execute(
        "UPDATE appointments SET appointment_date = %s WHERE id = %s AND patient_id = %s AND status IN ('Pending Routing', 'Assigned') RETURNING *",
        (new_date, aid, pid),
    )
    row = cur.fetchone()
    conn.commit()
    cur.close()
    conn.close()
    return jsonify(row or {"error": "Cannot reschedule this appointment"}), 200 if row else 400


@app.route("/api/patient/documents", methods=["GET", "POST"])
@login_required(roles=["Patient"])
def patient_documents():
    import base64
    pid = session["user"].get("patient_id")
    conn = get_db()
    cur = conn.cursor()
    if request.method == "POST":
        f = request.files.get("file")
        title = (request.form.get("title") or "").strip()
        doc_type = (request.form.get("doc_type") or "Report").strip()
        if not f or not f.filename:
            cur.close(); conn.close()
            return jsonify({"error": "Please select a file"}), 400
        allowed_ext = {".pdf", ".png", ".jpg", ".jpeg", ".webp", ".txt"}
        ext = os.path.splitext(f.filename)[1].lower()
        if ext not in allowed_ext:
            cur.close(); conn.close()
            return jsonify({"error": "Allowed file types: PDF, PNG, JPG, WEBP, TXT"}), 400
        raw = f.read()
        if len(raw) > 2 * 1024 * 1024:
            cur.close(); conn.close()
            return jsonify({"error": "File size must be under 2 MB"}), 400
        b64 = base64.b64encode(raw).decode("ascii")
        cur.execute(
            "INSERT INTO patient_documents (patient_id, title, doc_type, filename, mime_type, file_data) VALUES (%s, %s, %s, %s, %s, %s) RETURNING id, title, doc_type, filename, mime_type, uploaded_at",
            (pid, title or f.filename, doc_type, f.filename, f.mimetype or "application/octet-stream", b64),
        )
        row = cur.fetchone()
        conn.commit(); cur.close(); conn.close()
        return jsonify(row), 201
    cur.execute("SELECT id, title, doc_type, filename, mime_type, uploaded_at FROM patient_documents WHERE patient_id = %s ORDER BY uploaded_at DESC", (pid,))
    rows = cur.fetchall()
    cur.close(); conn.close()
    return jsonify(rows)


@app.route("/api/patient/documents/<int:doc_id>", methods=["GET", "DELETE"])
@login_required(roles=["Patient"])
def patient_document_item(doc_id):
    import base64
    pid = session["user"].get("patient_id")
    conn = get_db()
    cur = conn.cursor()
    if request.method == "DELETE":
        cur.execute("DELETE FROM patient_documents WHERE id = %s AND patient_id = %s RETURNING id", (doc_id, pid))
        row = cur.fetchone()
        conn.commit(); cur.close(); conn.close()
        return jsonify({"deleted": bool(row)}), 200 if row else 404
    cur.execute("SELECT filename, mime_type, file_data FROM patient_documents WHERE id = %s AND patient_id = %s", (doc_id, pid))
    row = cur.fetchone()
    cur.close(); conn.close()
    if not row:
        return jsonify({"error": "Document not found"}), 404
    data = base64.b64decode(row["file_data"])
    return send_file(io.BytesIO(data), mimetype=row["mime_type"], as_attachment=True, download_name=row["filename"])


# ---------- Receptionist Quick Walk-In ----------
@app.route("/api/receptionist/walkin", methods=["POST"])
@login_required(roles=["Admin", "Receptionist"])
def walkin_checkin():
    d = request.get_json(force=True)
    name = d["name"].strip()
    email = d.get("email", "").strip().lower()
    with db_cursor(commit=True) as (conn, cur):
        cur.execute("LOCK TABLE opd_queue IN EXCLUSIVE MODE")
        cur.execute(
            "INSERT INTO patients (name, age, gender, disease, phone) VALUES (%s, %s, %s, %s, %s) RETURNING *",
            (name, parse_age(d["age"]), d["gender"], d["disease"], d.get("phone", "")),
        )
        patient = cur.fetchone()
        if email:
            cur.execute("SELECT id FROM users WHERE LOWER(email) = LOWER(%s) OR username = %s", (email, email))
            if not cur.fetchone():
                cur.execute(
                    "INSERT INTO users (username, email, password_hash, role, status, full_name, phone, patient_id) VALUES (%s, %s, %s, 'Patient', 'Approved', %s, %s, %s) RETURNING id",
                    (email, email, generate_password_hash(secrets.token_urlsafe(24)), name, d.get("phone", ""), patient["id"]),
                )
                send_setup_link(cur, cur.fetchone()["id"], email)
        cur.execute("SELECT token, name FROM opd_queue ORDER BY id ASC")
        rows = cur.fetchall()
        csv_q = ",".join(f"{r['token']}:{r['name']}" for r in rows)
        if len(rows) >= 100 or len(csv_q) >= 1900:
            return jsonify({"error": "OPD queue capacity reached (100)"}), 400
        next_token = max((r["token"] for r in rows), default=100) + 1
        res = run_c_engine("queue", ["enqueue", csv_q, next_token, name.replace(",", " ").replace(":", " ")])
        cur.execute("DELETE FROM opd_queue")
        for item in res["result"]:
            cur.execute("INSERT INTO opd_queue (token, name) VALUES (%s, %s)", (item["token"], item["name"]))
        log_audit(cur, session["user"]["username"], f"Walk-in check-in + OPD Token #{next_token} for {name}")
    return jsonify({"patient": patient, "token": next_token, "opd": res}), 201


# ---------- Dashboard & C Queues ----------
@app.route("/api/dashboard")
@login_required(roles=["Admin", "Receptionist"])
def dashboard():
    conn = get_db()
    cur = conn.cursor()
    cur.execute("SELECT COUNT(*) AS count FROM patients")
    patients_count = cur.fetchone()["count"]
    cur.execute("SELECT COUNT(*) AS count FROM doctors")
    doctors_count = cur.fetchone()["count"]
    cur.execute("SELECT COUNT(*) AS count FROM appointments WHERE status = 'Pending Routing'")
    pending_routes = cur.fetchone()["count"]
    cur.execute("SELECT COUNT(*) AS count FROM users WHERE status = 'Pending'")
    pending_apps = cur.fetchone()["count"]
    cur.execute("SELECT COUNT(*) AS count FROM emergency_queue")
    emergency_count = cur.fetchone()["count"]
    cur.execute("SELECT COALESCE(SUM(fee), 0)::float AS total FROM appointments WHERE paid = TRUE")
    total_revenue = cur.fetchone()["total"]
    cur.execute("SELECT COALESCE(SUM(CASE WHEN paid THEN 1 ELSE 0 END), 0) AS paid_count, COALESCE(SUM(CASE WHEN NOT paid THEN 1 ELSE 0 END), 0) AS unpaid_count FROM appointments")
    billing_split = cur.fetchone()
    cur.execute("SELECT COUNT(*) AS count FROM beds WHERE status = 'Occupied'")
    occupied_beds = cur.fetchone()["count"]
    cur.execute("SELECT created_at::text AS day, COUNT(*) AS count FROM patients GROUP BY created_at ORDER BY created_at DESC LIMIT 7")
    patients_per_day = cur.fetchall()
    cur.execute("SELECT disease, COUNT(*) AS count FROM patients GROUP BY disease ORDER BY count DESC LIMIT 6")
    common_diseases = cur.fetchall()
    cur.close()
    conn.close()
    return jsonify({
        "patients_count": patients_count,
        "doctors_count": doctors_count,
        "pending_routes": pending_routes,
        "pending_apps": pending_apps,
        "emergency_count": emergency_count,
        "total_revenue": total_revenue,
        "billing_split": {"paid": billing_split["paid_count"], "unpaid": billing_split["unpaid_count"]},
        "occupied_beds": occupied_beds,
        "patients_per_day": list(reversed(patients_per_day)),
        "common_diseases": common_diseases,
    })


@app.route("/api/queues/emergency", methods=["GET", "POST"])
@login_required(roles=["Admin", "Doctor", "Receptionist"])
def emergency_queue_api():
    if request.method == "GET":
        with db_cursor() as (conn, cur):
            cur.execute("SELECT priority, name FROM emergency_queue ORDER BY id ASC")
            rows = cur.fetchall()
        return jsonify({"steps": [], "result": rows})
    d = request.get_json(force=True)
    action = d.get("action", "list")
    with db_cursor(commit=True) as (conn, cur):
        cur.execute("LOCK TABLE emergency_queue IN EXCLUSIVE MODE")
        cur.execute("SELECT priority, name FROM emergency_queue ORDER BY id ASC")
        rows = cur.fetchall()
        csv_q = ",".join(f"{r['priority']}:{r['name']}" for r in rows)
        args = [action, csv_q]
        if action == "push":
            if len(rows) >= 100 or len(csv_q) >= 1900:
                return jsonify({"error": "Emergency queue capacity reached (100)"}), 400
            args.extend([parse_priority(d.get("priority", 5)), d.get("name", "Patient").replace(",", " ").replace(":", " ")])
        res = run_c_engine("heap", args)
        cur.execute("DELETE FROM emergency_queue")
        for item in res["result"]:
            cur.execute("INSERT INTO emergency_queue (priority, name) VALUES (%s, %s)", (item["priority"], item["name"]))
    return jsonify(res)


@app.route("/api/queues/opd", methods=["GET", "POST"])
@login_required(roles=["Admin", "Receptionist"])
def opd_queue_api():
    if request.method == "GET":
        with db_cursor() as (conn, cur):
            cur.execute("SELECT token, name FROM opd_queue ORDER BY id ASC")
            rows = cur.fetchall()
        return jsonify({"steps": [], "result": rows})
    d = request.get_json(force=True)
    action = d.get("action", "list")
    with db_cursor(commit=True) as (conn, cur):
        cur.execute("LOCK TABLE opd_queue IN EXCLUSIVE MODE")
        cur.execute("SELECT token, name FROM opd_queue ORDER BY id ASC")
        rows = cur.fetchall()
        csv_q = ",".join(f"{r['token']}:{r['name']}" for r in rows)
        args = [action, csv_q]
        if action == "enqueue":
            if len(rows) >= 100 or len(csv_q) >= 1900:
                return jsonify({"error": "OPD queue capacity reached (100)"}), 400
            next_token = max((r["token"] for r in rows), default=100) + 1
            args.extend([next_token, d.get("name", "Patient").replace(",", " ").replace(":", " ")])
        res = run_c_engine("queue", args)
        cur.execute("DELETE FROM opd_queue")
        for item in res["result"]:
            cur.execute("INSERT INTO opd_queue (token, name) VALUES (%s, %s)", (item["token"], item["name"]))
    return jsonify(res)


if __name__ == "__main__":
    init_db()
    app.run(host="0.0.0.0", port=int(os.environ.get("PORT", 5000)), debug=os.environ.get("FLASK_DEBUG") == "1")
else:
    try:
        init_db()
    except Exception as exc:
        print(f"DB init skipped on import: {exc}")
