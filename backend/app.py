import csv
import hashlib
import io
import json
import os
import secrets
import smtplib
import subprocess
import threading
import time
import urllib.parse
import urllib.request
from email.message import EmailMessage
from collections import defaultdict
from contextlib import contextmanager
from datetime import datetime
from functools import wraps
from flask import Flask, Response, jsonify, redirect, render_template, request, session
import psycopg2
from psycopg2 import pool as pg_pool
from psycopg2.extras import RealDictCursor
from werkzeug.middleware.proxy_fix import ProxyFix
from werkzeug.security import check_password_hash, generate_password_hash

app = Flask(__name__)
app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1, x_host=1, x_prefix=1)
app.secret_key = os.environ.get("SECRET_KEY") or secrets.token_hex(32)
app.config["SESSION_COOKIE_HTTPONLY"] = True
app.config["SESSION_COOKIE_SAMESITE"] = "Lax"
app.config["SESSION_COOKIE_SECURE"] = bool(os.environ.get("RAILWAY_ENVIRONMENT") or os.environ.get("HTTPS"))
app.config["MAX_CONTENT_LENGTH"] = 5 * 1024 * 1024

DATABASE_URL = os.environ.get("DATABASE_URL")
ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
C_BINARY = os.path.join(os.path.dirname(os.path.abspath(__file__)), "hospital.exe" if os.name == "nt" else "hospital")
ROLE_HOME = {"Admin": "/admin", "Doctor": "/doctor", "Patient": "/patient", "Receptionist": "/receptionist"}
_RATE_BUCKETS = defaultdict(list)
_RATE_LOCK = threading.Lock()
_DB_POOL = None
_DB_POOL_LOCK = threading.Lock()
_CACHE = {}
_CACHE_LOCK = threading.Lock()
_QUEUE_VERSION = 0
_QUEUE_COND = threading.Condition()


def cache_get(key, ttl=30):
    now = time.time()
    with _CACHE_LOCK:
        entry = _CACHE.get(key)
        if entry and now - entry[0] < ttl:
            return entry[1]
    return None


def cache_set(key, val):
    with _CACHE_LOCK:
        _CACHE[key] = (time.time(), val)


def cache_invalidate(*prefixes):
    with _CACHE_LOCK:
        for k in list(_CACHE.keys()):
            if any(k.startswith(p) for p in prefixes):
                _CACHE.pop(k, None)


def notify_queue_change():
    global _QUEUE_VERSION
    with _QUEUE_COND:
        _QUEUE_VERSION += 1
        _QUEUE_COND.notify_all()


class _PooledConn:
    def __init__(self, conn, pool):
        self._conn = conn
        self._pool = pool

    def __getattr__(self, name):
        return getattr(self._conn, name)

    def close(self):
        if self._conn is not None:
            try:
                self._pool.putconn(self._conn, close=bool(getattr(self._conn, "closed", 0)))
            except Exception:
                pass
            self._conn = None


def get_db():
    global _DB_POOL
    if not DATABASE_URL:
        raise RuntimeError("DATABASE_URL environment variable is not set")
    if _DB_POOL is None:
        with _DB_POOL_LOCK:
            if _DB_POOL is None:
                _DB_POOL = pg_pool.ThreadedConnectionPool(1, 36, DATABASE_URL, cursor_factory=RealDictCursor)
    conn = _DB_POOL.getconn()
    if getattr(conn, "closed", 0):
        _DB_POOL.putconn(conn, close=True)
        conn = _DB_POOL.getconn()
    return _PooledConn(conn, _DB_POOL)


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
    ip = request.remote_addr or ""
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
    if request.path.startswith("/api/automation/"):
        return
    if request.method in ("POST", "PUT", "PATCH", "DELETE") and request.path.startswith("/api/"):
        expected = session.get("_csrf_token")
        provided = request.headers.get("X-CSRFToken")
        if not expected or not provided or not secrets.compare_digest(expected, provided):
            return jsonify({"error": "Invalid or missing CSRF token"}), 403


def emit_n8n_event(event_type, payload):
    webhook_url = (os.environ.get("N8N_WEBHOOK_URL") or "").strip()
    if not webhook_url:
        return False
    body = json.dumps({
        "event": event_type,
        "timestamp": datetime.utcnow().isoformat() + "Z",
        "data": payload,
    }, default=str).encode("utf-8")
    headers = {"Content-Type": "application/json"}
    secret = (os.environ.get("N8N_WEBHOOK_SECRET") or "").strip()
    if secret:
        headers["X-Webhook-Secret"] = secret

    def _send():
        try:
            req = urllib.request.Request(webhook_url, data=body, headers=headers, method="POST")
            with urllib.request.urlopen(req, timeout=5):
                pass
        except Exception as exc:
            print(f"n8n webhook ({event_type}) skipped: {exc}")

    threading.Thread(target=_send, daemon=True).start()
    return True


def require_automation_key(fn):
    @wraps(fn)
    def wrapper(*args, **kwargs):
        expected = (os.environ.get("N8N_API_KEY") or "").strip()
        provided = (request.headers.get("X-Automation-Key") or "").strip()
        if not expected:
            return jsonify({"error": "N8N_API_KEY is not configured on the server"}), 503
        if not provided or not secrets.compare_digest(expected, provided):
            return jsonify({"error": "Invalid or missing X-Automation-Key"}), 401
        return fn(*args, **kwargs)
    return wrapper


def is_rate_limited(bucket_key, limit=10, window=60):
    now = time.time()
    ip = request.remote_addr or "unknown"
    key = f"{bucket_key}:{ip}"
    with _RATE_LOCK:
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


def log_audit(
    cur,
    actor,
    action,
    patient_name=None,
    patient_age=None,
    patient_gender=None,
    patient_phone=None,
    visit_date=None,
    disease=None,
    routed_by=None,
    doctor_name=None,
    doctor_specialization=None,
    token_number=None,
    ward_bed=None,
):
    cur.execute(
        """
        INSERT INTO audit_logs (
            actor, action, patient_name, patient_age, patient_gender, patient_phone,
            visit_date, disease, routed_by, doctor_name, doctor_specialization,
            token_number, ward_bed
        ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
        """,
        (
            actor,
            action,
            patient_name,
            patient_age,
            patient_gender,
            patient_phone,
            visit_date,
            disease,
            routed_by,
            doctor_name,
            doctor_specialization,
            token_number,
            ward_bed,
        ),
    )


def log_appointment_audit(cur, actor, action, appointment_id, routed_by=None, ward_bed=None):
    cur.execute(
        """
        SELECT a.appointment_date::text AS visit_date, a.token_number, a.diagnosis, a.notes,
               p.name AS patient_name, p.age AS patient_age, p.gender AS patient_gender,
               p.phone AS patient_phone, p.disease,
               COALESCE(d.name, 'Unassigned') AS doctor_name,
               COALESCE(d.specialization, '') AS doctor_specialization
        FROM appointments a
        JOIN patients p ON a.patient_id = p.id
        LEFT JOIN doctors d ON a.doctor_id = d.id
        WHERE a.id = %s
        """,
        (appointment_id,),
    )
    info = cur.fetchone()
    if not info:
        log_audit(cur, actor, action)
        return
    disease_val = info.get("diagnosis") or info.get("disease") or info.get("notes") or ""
    log_audit(
        cur,
        actor,
        action,
        patient_name=info["patient_name"],
        patient_age=info["patient_age"],
        patient_gender=info["patient_gender"],
        patient_phone=info["patient_phone"],
        visit_date=info["visit_date"],
        disease=disease_val,
        routed_by=routed_by,
        doctor_name=info["doctor_name"],
        doctor_specialization=info["doctor_specialization"],
        token_number=info["token_number"],
        ward_bed=ward_bed,
    )


def record_daily_treatment_log(cur, appointment_id):
    cur.execute("""
        SELECT a.id, a.diagnosis, a.prescription, a.lab_test, a.lab_result, a.fee, a.paid,
               p.name AS patient_name, p.age AS patient_age, p.gender AS patient_gender, p.phone AS patient_phone, p.disease AS patient_disease,
               COALESCE(d.name, 'Unassigned') AS doctor_name, COALESCE(d.specialization, '') AS doctor_specialization
        FROM appointments a
        JOIN patients p ON a.patient_id = p.id
        LEFT JOIN doctors d ON a.doctor_id = d.id
        WHERE a.id = %s
    """, (appointment_id,))
    row = cur.fetchone()
    if not row:
        return
    cur.execute("""
        INSERT INTO daily_treatment_logs (
            appointment_id, visit_date, completed_at, patient_name, patient_age, patient_gender,
            patient_phone, patient_disease, doctor_name, doctor_specialization,
            diagnosis, prescription, lab_test, lab_result, fee, paid
        ) VALUES (%s, CURRENT_DATE, CURRENT_TIMESTAMP, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
        ON CONFLICT (appointment_id) DO UPDATE SET
            diagnosis = EXCLUDED.diagnosis,
            prescription = EXCLUDED.prescription,
            lab_test = EXCLUDED.lab_test,
            lab_result = EXCLUDED.lab_result,
            fee = EXCLUDED.fee,
            paid = EXCLUDED.paid,
            completed_at = CURRENT_TIMESTAMP
    """, (
        row["id"], row["patient_name"], row["patient_age"], row["patient_gender"],
        row["patient_phone"], row["patient_disease"], row["doctor_name"], row["doctor_specialization"],
        row["diagnosis"], row["prescription"], row["lab_test"], row["lab_result"], row["fee"], row["paid"],
    ))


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
            experience_years INT DEFAULT 0,
            available BOOLEAN DEFAULT TRUE
        );
        ALTER TABLE doctors ADD COLUMN IF NOT EXISTS experience_years INT DEFAULT 0;
        ALTER TABLE doctors ADD COLUMN IF NOT EXISTS daily_capacity INT DEFAULT 25;
        ALTER TABLE doctors ADD COLUMN IF NOT EXISTS shift_slot VARCHAR(32) DEFAULT 'Morning (09:00-14:00)';
        ALTER TABLE doctors ADD COLUMN IF NOT EXISTS shift_days VARCHAR(64) DEFAULT 'Mon-Sat';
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
        ALTER TABLE users ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT TRUE;
        ALTER TABLE users ADD COLUMN IF NOT EXISTS experience_years INT DEFAULT 0;
        ALTER TABLE users ADD COLUMN IF NOT EXISTS needs_password_setup BOOLEAN DEFAULT FALSE;

        CREATE TABLE IF NOT EXISTS password_resets (
            id SERIAL PRIMARY KEY,
            user_id INT REFERENCES users(id) ON DELETE CASCADE,
            token_hash TEXT NOT NULL,
            expires_at TIMESTAMP NOT NULL,
            used BOOLEAN DEFAULT FALSE
        );

        CREATE TABLE IF NOT EXISTS doctor_invites (
            id SERIAL PRIMARY KEY,
            user_id INT REFERENCES users(id) ON DELETE CASCADE,
            doctor_id INT REFERENCES doctors(id) ON DELETE CASCADE,
            token_hash VARCHAR(128) UNIQUE NOT NULL,
            used BOOLEAN DEFAULT FALSE,
            expires_at TIMESTAMP NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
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
            paid BOOLEAN DEFAULT FALSE,
            token_number INT,
            approved_at TIMESTAMP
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
        ALTER TABLE appointments ADD COLUMN IF NOT EXISTS token_number INT;
        ALTER TABLE appointments ADD COLUMN IF NOT EXISTS approved_at TIMESTAMP;
        ALTER TABLE appointments ADD COLUMN IF NOT EXISTS priority VARCHAR(16) DEFAULT 'Normal';
        ALTER TABLE appointments ADD COLUMN IF NOT EXISTS icu_requested BOOLEAN DEFAULT FALSE;
        ALTER TABLE appointments ADD COLUMN IF NOT EXISTS icu_reason TEXT;
        ALTER TABLE appointments ADD COLUMN IF NOT EXISTS icu_requested_at TIMESTAMP;
        ALTER TABLE appointments ADD COLUMN IF NOT EXISTS receipt_no VARCHAR(32);
        ALTER TABLE appointments ADD COLUMN IF NOT EXISTS paid_at TIMESTAMP;
        ALTER TABLE appointments ADD COLUMN IF NOT EXISTS follow_up_date DATE;
        ALTER TABLE appointments ADD COLUMN IF NOT EXISTS feedback_rating INT;
        ALTER TABLE appointments ADD COLUMN IF NOT EXISTS feedback_comment TEXT;
        ALTER TABLE appointments ADD COLUMN IF NOT EXISTS reminder_sent BOOLEAN DEFAULT FALSE;

        CREATE TABLE IF NOT EXISTS family_members (
            id SERIAL PRIMARY KEY,
            user_id INT REFERENCES users(id) ON DELETE CASCADE,
            name VARCHAR(120) NOT NULL,
            relation VARCHAR(40) NOT NULL,
            age INT,
            gender VARCHAR(16),
            phone VARCHAR(32),
            blood_group VARCHAR(16),
            allergies TEXT
        );

        CREATE TABLE IF NOT EXISTS external_records (
            id SERIAL PRIMARY KEY,
            patient_id INT REFERENCES patients(id) ON DELETE CASCADE,
            hospital_name VARCHAR(160) NOT NULL,
            visit_date DATE NOT NULL DEFAULT CURRENT_DATE,
            doctor_name VARCHAR(120) DEFAULT '',
            record_type VARCHAR(48) DEFAULT 'Receipt',
            amount_paid NUMERIC(10,2) DEFAULT 0.00,
            notes TEXT DEFAULT '',
            file_name VARCHAR(200) DEFAULT '',
            file_data TEXT DEFAULT '',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
        ALTER TABLE appointments ADD COLUMN IF NOT EXISTS family_member_id INT REFERENCES family_members(id) ON DELETE SET NULL;
        ALTER TABLE appointments ADD COLUMN IF NOT EXISTS lab_status VARCHAR(32) DEFAULT 'None';
        ALTER TABLE appointments ADD COLUMN IF NOT EXISTS pharmacy_status VARCHAR(32) DEFAULT 'None';

        CREATE TABLE IF NOT EXISTS inventory_items (
            id SERIAL PRIMARY KEY,
            name VARCHAR(120) NOT NULL,
            category VARCHAR(64) DEFAULT 'Tablet',
            purpose TEXT DEFAULT '',
            price_inr NUMERIC(10,2) DEFAULT 0.00,
            quantity INT NOT NULL DEFAULT 0,
            min_threshold INT NOT NULL DEFAULT 10,
            unit VARCHAR(32) DEFAULT 'units',
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
        ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS purpose TEXT DEFAULT '';
        ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS price_inr NUMERIC(10,2) DEFAULT 0.00;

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
        ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS patient_name VARCHAR(120);
        ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS patient_age INT;
        ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS patient_gender VARCHAR(16);
        ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS patient_phone VARCHAR(32);
        ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS visit_date VARCHAR(20);
        ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS disease TEXT;
        ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS routed_by VARCHAR(64);
        ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS doctor_name VARCHAR(120);
        ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS doctor_specialization VARCHAR(120);
        ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS token_number INT;
        ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS ward_bed VARCHAR(32);
        CREATE TABLE IF NOT EXISTS daily_treatment_logs (
            id SERIAL PRIMARY KEY,
            appointment_id INT UNIQUE,
            visit_date DATE NOT NULL DEFAULT CURRENT_DATE,
            completed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            patient_name VARCHAR(120) NOT NULL,
            patient_age INT,
            patient_gender VARCHAR(16),
            patient_phone VARCHAR(32),
            patient_disease VARCHAR(120),
            doctor_name VARCHAR(120) NOT NULL,
            doctor_specialization VARCHAR(120),
            diagnosis TEXT,
            prescription TEXT,
            lab_test VARCHAR(120),
            lab_result TEXT,
            fee NUMERIC(10,2) DEFAULT 50.00,
            paid BOOLEAN DEFAULT FALSE,
            discharged BOOLEAN DEFAULT FALSE,
            discharged_at TIMESTAMP
        );
        ALTER TABLE daily_treatment_logs ADD COLUMN IF NOT EXISTS discharged BOOLEAN DEFAULT FALSE;
        ALTER TABLE daily_treatment_logs ADD COLUMN IF NOT EXISTS discharged_at TIMESTAMP;
        CREATE INDEX IF NOT EXISTS idx_appts_date_status_doc ON appointments(appointment_date, status, doctor_id);
        CREATE INDEX IF NOT EXISTS idx_daily_logs_date ON daily_treatment_logs(visit_date);
        CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at);

        CREATE TABLE IF NOT EXISTS leave_requests (
            id SERIAL PRIMARY KEY,
            user_id INT REFERENCES users(id) ON DELETE CASCADE,
            doctor_id INT REFERENCES doctors(id) ON DELETE SET NULL,
            role VARCHAR(20) NOT NULL,
            staff_name VARCHAR(120) NOT NULL,
            specialization VARCHAR(120),
            start_date DATE NOT NULL,
            end_date DATE NOT NULL,
            reason TEXT NOT NULL,
            status VARCHAR(20) DEFAULT 'Pending',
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
    cur.execute("SELECT COUNT(*) AS cnt FROM inventory_items")
    if cur.fetchone()["cnt"] == 0:
        seed_catalog = [
            ("Paracetamol 500mg", "Tablet", "Fever and mild to moderate pain relief", 15.00, 200, "strip of 10"),
            ("Cetirizine 10mg", "Tablet", "Allergy, sneezing, itching, and cold relief", 25.00, 150, "strip of 10"),
            ("Pantoprazole 40mg", "Tablet", "Acidity, heartburn, and gastric ulcer protection", 60.00, 120, "strip of 10"),
            ("Azithromycin 500mg", "Tablet", "Bacterial throat, chest, and ear infections", 110.00, 80, "strip of 5"),
            ("Amlodipine 5mg", "Tablet", "High blood pressure and chest pain management", 45.00, 140, "strip of 10"),
            ("Ceftriaxone 1g", "Injection", "Serious bacterial infections and inpatient care", 120.00, 40, "vial"),
            ("Ondansetron 2mg/ml", "Injection", "Rapid relief from nausea and vomiting", 35.00, 60, "ampoule"),
            ("Diclofenac Sodium 75mg", "Injection", "Acute severe pain and inflammation", 30.00, 50, "ampoule"),
            ("Dextromethorphan Cough Syrup", "Syrup", "Dry cough and throat irritation relief", 95.00, 75, "100ml bottle"),
            ("Amoxicillin Oral Suspension", "Syrup", "Pediatric bacterial infections", 85.00, 55, "60ml bottle"),
            ("Lactulose Solution", "Syrup", "Constipation relief and liver support", 140.00, 45, "200ml bottle"),
            ("ORS Rehydration Sachet", "Powder", "Oral rehydration for dehydration and diarrhea", 20.00, 300, "21g sachet"),
            ("Protein Nutrition Powder", "Powder", "Post-illness recovery and nutritional support", 280.00, 35, "200g tin"),
            ("CBC Blood Test", "Lab Test", "Complete blood count for infection and anemia screening", 350.00, 999, "test"),
            ("Lipid Profile", "Lab Test", "Cholesterol and heart risk assessment", 600.00, 999, "test"),
        ]
        for s in seed_catalog:
            cur.execute(
                "INSERT INTO inventory_items (name, category, purpose, price_inr, quantity, unit) VALUES (%s, %s, %s, %s, %s, %s)",
                s,
            )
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
    cache_invalidate("doctors:")


def login_required(roles=None):
    def decorator(fn):
        @wraps(fn)
        def wrapper(*args, **kwargs):
            user = session.get("user")
            if not user:
                return jsonify({"error": "Authentication required"}), 401
            uid = user.get("id")
            if uid:
                ckey = f"user_active:{uid}"
                active_ok = cache_get(ckey, ttl=15)
                if active_ok is None:
                    with db_cursor() as (conn, cur):
                        cur.execute(
                            "SELECT COALESCE(is_active, TRUE) AS is_active, status FROM users WHERE id = %s",
                            (uid,),
                        )
                        u = cur.fetchone()
                    active_ok = bool(u and u["is_active"] and u["status"] == "Approved")
                    cache_set(ckey, active_ok)
                if not active_ok:
                    session.clear()
                    return jsonify({"error": "Account is inactive or not approved"}), 401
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


def serve_spa():
    dist_index = os.path.join(ROOT_DIR, "frontend", "dist", "index.html")
    if os.path.exists(dist_index):
        with open(dist_index, "r", encoding="utf-8") as fh:
            html = fh.read()
        html = html.replace("{{ csrf_token|default('') }}", get_csrf_token())
        return Response(
            html,
            mimetype="text/html",
            headers={"Cache-Control": "no-cache, no-store, must-revalidate"},
        )
    return None


@app.route("/assets/<path:filename>")
def spa_assets(filename):
    from flask import send_from_directory
    assets_dir = os.path.join(ROOT_DIR, "frontend", "dist", "assets")
    return send_from_directory(assets_dir, filename)


@app.route("/favicon.svg")
def spa_favicon():
    from flask import send_from_directory
    dist_dir = os.path.join(ROOT_DIR, "frontend", "dist")
    return send_from_directory(dist_dir, "favicon.svg", mimetype="image/svg+xml")


# ---------- Page Routes ----------
@app.route("/")
def index():
    spa = serve_spa()
    if spa:
        return spa
    user = session.get("user")
    portal_url = ROLE_HOME.get(user.get("role"), "/login") if user else None
    return render_template("landing.html", user=user, portal_url=portal_url)


@app.route("/login")
def login_page():
    spa = serve_spa()
    if spa:
        return spa
    if session.get("user"):
        return redirect("/")
    role = request.args.get("role", "")
    return render_template("login.html", selected_role=role)


@app.route("/register")
def register_page():
    spa = serve_spa()
    if spa:
        return spa
    return redirect("/") if session.get("user") else render_template("register.html")


@app.route("/reset-password")
def reset_password_page():
    spa = serve_spa()
    if spa:
        return spa
    return render_template("reset_password.html", token=request.args.get("token", ""))


@app.route("/doctor-invite")
def doctor_invite_page():
    spa = serve_spa()
    if spa:
        return spa
    return redirect("/login")


@app.route("/privacy")
def privacy_page():
    spa = serve_spa()
    if spa:
        return spa
    return render_template("privacy.html")


@app.route("/terms")
def terms_page():
    spa = serve_spa()
    if spa:
        return spa
    return render_template("terms.html")


def _guarded_portal_spa(expected_role, fallback_template):
    user = session.get("user")
    if not user:
        return redirect(f"/login?role={expected_role}")
    if user.get("role") != expected_role:
        return redirect(ROLE_HOME.get(user.get("role"), "/login"))
    spa = serve_spa()
    if spa:
        return spa
    return portal_page(expected_role, fallback_template)


@app.route("/admin")
def admin_page():
    return _guarded_portal_spa("Admin", "admin.html")


@app.route("/doctor")
def doctor_page():
    return _guarded_portal_spa("Doctor", "doctor.html")


@app.route("/patient")
def patient_page():
    return _guarded_portal_spa("Patient", "patient.html")


@app.route("/receptionist")
def receptionist_page():
    return _guarded_portal_spa("Receptionist", "receptionist.html")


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
    cur.execute("SELECT id, username, password_hash, role, status, full_name, patient_id, doctor_id, COALESCE(is_active, TRUE) AS is_active FROM users WHERE username = %s OR LOWER(email) = LOWER(%s)", (username, username))
    user = cur.fetchone()
    cur.close()
    conn.close()
    if not user or not check_password_hash(user["password_hash"], password):
        return jsonify({"error": "Invalid username or password"}), 401
    if not user["is_active"]:
        return jsonify({"error": "Your account has been deactivated. Contact Admin."}), 403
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
    if not email or "@" not in email:
        return jsonify({"error": "A valid email address is required"}), 400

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
            exp_years = max(0, int(d.get("experience_years") or 0)) if str(d.get("experience_years") or "").isdigit() else 0
            cur.execute(
                "INSERT INTO users (username, email, password_hash, role, status, full_name, specialization, phone, license_no, experience_years) VALUES (%s, %s, %s, %s, 'Pending', %s, %s, %s, %s, %s)",
                (username, email or None, generate_password_hash(password), role, full_name, d.get("specialization", ""), d.get("phone", ""), d.get("license_no", ""), exp_years),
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


def send_resend_email(to_email, subject, text, async_send=True):
    resend_key = get_resend_key()
    if not resend_key or not to_email or "@" not in str(to_email):
        return False
    payload = json.dumps({
        "from": os.environ.get("RESEND_FROM", "Anshinkan <onboarding@resend.dev>"),
        "to": [to_email],
        "subject": subject,
        "text": text,
    }).encode("utf-8")

    def _deliver():
        req = urllib.request.Request(
            "https://api.resend.com/emails",
            data=payload,
            headers={"Authorization": f"Bearer {resend_key}", "Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=10) as resp:
                return 200 <= resp.status < 300
        except Exception as exc:
            print(f"Resend email error: {exc}")
            return False

    if async_send:
        threading.Thread(target=_deliver, daemon=True).start()
        return True
    return _deliver()


def send_reset_email(to_email, reset_url):
    resend_key = get_resend_key()
    if resend_key:
        payload = json.dumps({
            "from": os.environ.get("RESEND_FROM", "Anshinkan <onboarding@resend.dev>"),
            "to": [to_email],
            "subject": "Anshinkan — Password Reset",
            "text": f"Reset your Anshinkan password using this link (valid for 15 minutes):\n\n{reset_url}\n",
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
    msg["Subject"] = "Anshinkan — Password Reset"
    msg["From"] = os.environ.get("SMTP_FROM", user)
    msg["To"] = to_email
    msg.set_content(f"Reset your Anshinkan password using this link (valid for 15 minutes):\n\n{reset_url}\n")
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
        cur.execute("UPDATE users SET password_hash = %s, needs_password_setup = FALSE WHERE id = %s", (generate_password_hash(new_pwd), pr["user_id"]))
        cur.execute("UPDATE password_resets SET used = TRUE WHERE id = %s", (pr["id"],))
        log_audit(cur, f"user:{pr['user_id']}", "Completed email password reset")
    return jsonify({"message": "Password updated! You can sign in now."})


@app.route("/api/auth/check-account", methods=["POST"])
def auth_check_account():
    if is_rate_limited("auth_check", limit=10, window=60):
        return jsonify({"error": "Too many attempts. Please wait a minute."}), 429
    d = request.get_json(force=True)
    identifier = (d.get("email") or "").strip()
    if not identifier:
        return jsonify({"error": "Email is required"}), 400
    with db_cursor() as (conn, cur):
        cur.execute(
            "SELECT id, full_name, role, status, COALESCE(needs_password_setup, FALSE) AS needs_password_setup FROM users WHERE LOWER(email) = LOWER(%s) OR LOWER(username) = LOWER(%s) LIMIT 1",
            (identifier, identifier),
        )
        u = cur.fetchone()
    if not u:
        return jsonify({"exists": False, "needs_password_setup": False})
    return jsonify({
        "exists": True,
        "needs_password_setup": bool(u["needs_password_setup"]),
        "full_name": u.get("full_name") or "",
        "role": u.get("role") or "",
        "status": u.get("status") or "",
    })


@app.route("/api/auth/setup-password", methods=["POST"])
def auth_setup_password():
    if is_rate_limited("auth_setup", limit=5, window=60):
        return jsonify({"error": "Too many attempts. Please wait a minute."}), 429
    d = request.get_json(force=True)
    identifier = (d.get("email") or "").strip()
    new_pwd = d.get("password") or ""
    if not identifier or len(new_pwd) < 4:
        return jsonify({"error": "Valid email and password (min 4 chars) required"}), 400
    with db_cursor(commit=True) as (conn, cur):
        cur.execute(
            """
            UPDATE users
            SET password_hash = %s, needs_password_setup = FALSE
            WHERE (LOWER(email) = LOWER(%s) OR LOWER(username) = LOWER(%s))
              AND COALESCE(needs_password_setup, FALSE) = TRUE
              AND status = 'Approved'
            RETURNING id, username, role
            """,
            (generate_password_hash(new_pwd), identifier, identifier),
        )
        row = cur.fetchone()
        if not row:
            return jsonify({"error": "Password is already set for this account, or account was not found. Please sign in normally."}), 400
        log_audit(cur, row["username"], f"Completed first-time password setup ({row['role']})")
    return jsonify({"message": "Password created! You can sign in now."})


# ---------- Admin: Approvals, Doctors, Beds, Audit, Export ----------
@app.route("/api/admin/applications", methods=["GET"])
@login_required(roles=["Admin"])
def list_applications():
    conn = get_db()
    cur = conn.cursor()
    cur.execute("SELECT id, username, role, status, full_name, specialization, phone, license_no, COALESCE(experience_years, 0) AS experience_years FROM users WHERE status = 'Pending' ORDER BY id DESC")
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
            "INSERT INTO doctors (name, specialization, phone, experience_years) VALUES (%s, %s, %s, %s) RETURNING id",
            (u["full_name"] or u["username"], u["specialization"] or "General Medicine", u["phone"] or "", u.get("experience_years") or 0),
        )
        doc_id = cur.fetchone()["id"]

    cur.execute("UPDATE users SET status = %s, doctor_id = %s WHERE id = %s", (decision, doc_id, uid))
    log_audit(cur, session["user"]["username"], f"{decision} {u['role']} application for {u['full_name'] or u['username']}")
    conn.commit()
    cur.close()
    conn.close()
    cache_invalidate("doctors:")

    email_sent = False
    target_email = u.get("email") or (u["username"] if "@" in (u.get("username") or "") else None)
    if target_email:
        login_url = f"{request.host_url.rstrip('/')}/login"
        if decision == "Approved":
            details_block = ""
            if u["role"] == "Doctor" and doc_id:
                with db_cursor() as (_c2, cur2):
                    cur2.execute("SELECT name, specialization, phone, experience_years, shift_slot, shift_days, daily_capacity FROM doctors WHERE id = %s", (doc_id,))
                    doc_info = cur2.fetchone()
                if doc_info:
                    details_block = (
                        f"Doctor Name: {doc_info['name']}\n"
                        f"Specialization: {doc_info['specialization']}\n"
                        f"Experience: {doc_info['experience_years']} years\n"
                        f"Phone: {doc_info['phone'] or 'N/A'}\n"
                        f"Shift Timings: {doc_info.get('shift_slot') or 'Morning (09:00-14:00)'} ({doc_info.get('shift_days') or 'Mon-Sat'})\n"
                        f"Daily Capacity: {doc_info.get('daily_capacity') or 25} patients/day\n"
                    )
            elif u.get("specialization"):
                details_block = f"Specialization: {u['specialization']}\n"
            email_sent = send_resend_email(
                target_email,
                f"Anshinkan — {u['role']} Application Approved",
                f"Hello {u.get('full_name') or u['username']},\n\n"
                f"Your {u['role']} application to join Anshinkan has been Approved by Admin.\n\n"
                f"{details_block}"
                f"Email / Username: {target_email} ({u['username']})\n"
                f"Sign in here: {login_url}\n\n"
                f"— Anshinkan",
            )
        else:
            email_sent = send_resend_email(
                target_email,
                f"Anshinkan — {u['role']} Application Update",
                f"Hello {u.get('full_name') or u['username']},\n\n"
                f"Your {u['role']} application to join Anshinkan was declined by Admin.\n\n"
                f"— Anshinkan",
            )
    emit_n8n_event("staff.application_decided", {
        "user_id": uid,
        "role": u["role"],
        "name": u.get("full_name") or u["username"],
        "email": target_email,
        "decision": decision,
        "specialization": u.get("specialization"),
    })
    return jsonify({"status": decision, "email_sent": email_sent})


def send_setup_link(cur, user_id, target_email, subject="Anshinkan — Set Your Password"):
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
    exp_years = max(0, int(d.get("experience_years") or 0)) if str(d.get("experience_years") or "").isdigit() else 0
    shift_slot = (d.get("shift_slot") or "Morning (09:00-14:00)").strip()
    shift_days = (d.get("shift_days") or "Mon-Sat").strip()
    daily_cap = max(1, min(200, int(d.get("daily_capacity") or 25))) if str(d.get("daily_capacity") or "").isdigit() else 25
    if not email or "@" not in email or not name or not spec:
        return jsonify({"error": "Name, specialization, and a valid email are required"}), 400
    temp_pwd = secrets.token_urlsafe(24)
    email_sent = False
    with db_cursor(commit=True) as (conn, cur):
        cur.execute("SELECT id FROM users WHERE LOWER(email) = LOWER(%s) OR LOWER(username) = LOWER(%s)", (email, username))
        if cur.fetchone():
            return jsonify({"error": "An account with this email already exists"}), 409
        cur.execute(
            "INSERT INTO doctors (name, specialization, phone, experience_years, shift_slot, shift_days, daily_capacity) VALUES (%s, %s, %s, %s, %s, %s, %s) RETURNING *",
            (name, spec, phone, exp_years, shift_slot, shift_days, daily_cap),
        )
        doc = cur.fetchone()
        cur.execute(
            "INSERT INTO users (username, email, password_hash, role, status, full_name, specialization, phone, doctor_id, experience_years, needs_password_setup) VALUES (%s, %s, %s, 'Doctor', 'Invited', %s, %s, %s, %s, %s, TRUE) RETURNING id",
            (username, email, generate_password_hash(temp_pwd), name, spec, phone, doc["id"], exp_years),
        )
        uid = cur.fetchone()["id"]
        raw_token = secrets.token_urlsafe(32)
        tok_hash = hashlib.sha256(raw_token.encode()).hexdigest()
        cur.execute("INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES (%s, %s, NOW() + INTERVAL '24 hours')", (uid, tok_hash))
        raw_invite = secrets.token_urlsafe(32)
        inv_hash = hashlib.sha256(raw_invite.encode()).hexdigest()
        cur.execute(
            "INSERT INTO doctor_invites (user_id, doctor_id, token_hash, expires_at) VALUES (%s, %s, %s, NOW() + INTERVAL '48 hours')",
            (uid, doc["id"], inv_hash),
        )
        base_url = request.host_url.rstrip("/")
        setup_url = f"{base_url}/reset-password?token={raw_token}"
        accept_url = f"{base_url}/doctor-invite?token={raw_invite}&action=accept"
        decline_url = f"{base_url}/doctor-invite?token={raw_invite}&action=decline"
        email_sent = send_resend_email(
            email,
            f"Anshinkan — Invitation for Dr. {name} (Details & Response)",
            f"Hello {name},\n\n"
            f"You have been invited by Admin to join Anshinkan.\n\n"
            f"Doctor Name: {name}\n"
            f"Specialization: {spec}\n"
            f"Experience: {exp_years} years\n"
            f"Phone: {phone or 'N/A'}\n"
            f"Email / Username: {email}\n"
            f"Shift Timings: {shift_slot} ({shift_days})\n"
            f"Daily Capacity: {daily_cap} patients/day\n\n"
            f"1) Accept to Join Anshinkan:\n{accept_url}\n\n"
            f"2) Not Interested (Decline & Remove Profile):\n{decline_url}\n\n"
            f"After accepting, set your password within 24 hours here:\n{setup_url}\n\n"
            f"— Anshinkan",
        )
        log_audit(cur, session["user"]["username"], f"Invited Doctor {name} ({spec})")
    emit_n8n_event("doctor.invited", {
        "doctor_id": doc["id"],
        "name": name,
        "specialization": spec,
        "email": email,
        "phone": phone,
        "shift_slot": shift_slot,
        "shift_days": shift_days,
        "daily_capacity": daily_cap,
    })
    return jsonify({**doc, "email_sent": email_sent}), 201


@app.route("/api/doctor/invite-response", methods=["POST"])
def doctor_invite_response():
    d = request.get_json(force=True)
    raw_token = (d.get("token") or "").strip()
    action = (d.get("action") or "").strip().lower()
    if not raw_token or action not in ("accept", "decline"):
        return jsonify({"error": "Valid invite token and action (accept or decline) required"}), 400
    tok_hash = hashlib.sha256(raw_token.encode()).hexdigest()
    with db_cursor(commit=True) as (conn, cur):
        cur.execute(
            """
            SELECT di.id AS invite_id, di.user_id, di.doctor_id,
                   u.username, u.email, u.full_name, u.specialization, u.status
            FROM doctor_invites di
            JOIN users u ON u.id = di.user_id
            WHERE di.token_hash = %s AND di.used = FALSE AND di.expires_at > NOW()
            LIMIT 1
            """,
            (tok_hash,),
        )
        inv = cur.fetchone()
        if not inv or inv["status"] != "Invited":
            return jsonify({"error": "This invitation link is invalid, expired, or already used."}), 400
        cur.execute("UPDATE doctor_invites SET used = TRUE WHERE id = %s", (inv["invite_id"],))

        doc_name = inv.get("full_name") or inv["username"]
        doc_spec = inv.get("specialization") or "Specialist"
        cur.execute("SELECT email, username FROM users WHERE role = 'Admin' AND is_active = TRUE")
        admins = cur.fetchall()

        if action == "accept":
            cur.execute("UPDATE users SET status = 'Approved' WHERE id = %s", (inv["user_id"],))
            log_audit(cur, inv["username"], f"{inv['role'] if 'role' in inv else 'Staff'} {doc_name} accepted invitation to join")
            cache_invalidate("doctors:")
            for adm in admins:
                adm_email = adm.get("email") or (adm["username"] if "@" in (adm.get("username") or "") else None)
                send_resend_email(
                    adm_email,
                    f"Anshinkan — Invitation Accepted: {doc_name}",
                    f"Hello Admin,\n\n{doc_name} ({doc_spec}) has accepted the invitation to join Anshinkan and is now active on the roster.\n\n— Anshinkan",
                )
            return jsonify({
                "status": "accepted",
                "email": inv.get("email") or inv["username"],
                "message": "Invitation accepted! You can now set your password and sign in.",
            })

        cur.execute("DELETE FROM users WHERE id = %s AND status = 'Invited'", (inv["user_id"],))
        if inv.get("doctor_id"):
            cur.execute("DELETE FROM doctors WHERE id = %s", (inv["doctor_id"],))
        log_audit(cur, inv["username"], f"{doc_name} declined invitation — removed")
        for adm in admins:
            adm_email = adm.get("email") or (adm["username"] if "@" in (adm.get("username") or "") else None)
            send_resend_email(
                adm_email,
                f"Anshinkan — Invitation Declined: {doc_name}",
                f"Hello Admin,\n\n{doc_name} ({doc_spec}) selected Not Interested and declined the invitation. Their profile has been removed.\n\n— Anshinkan",
            )
    return jsonify({"status": "declined", "message": "You have declined the invitation. Your profile has been removed."})


@app.route("/api/admin/invites", methods=["GET"])
@login_required(roles=["Admin"])
def list_pending_invites():
    with db_cursor() as (conn, cur):
        cur.execute(
            """
            SELECT di.id, di.user_id, di.doctor_id, u.role, u.full_name, u.email,
                   u.specialization, u.phone, di.expires_at::text AS expires_at
            FROM doctor_invites di
            JOIN users u ON u.id = di.user_id
            WHERE u.status = 'Invited' AND di.used = FALSE
            ORDER BY di.id DESC
            """
        )
        rows = cur.fetchall()
    return jsonify(rows)


@app.route("/api/admin/invites/<int:iid>/resend", methods=["POST"])
@login_required(roles=["Admin"])
def resend_staff_invite(iid):
    with db_cursor(commit=True) as (conn, cur):
        cur.execute(
            """
            SELECT di.id, di.user_id, di.doctor_id, u.role, u.full_name, u.email, u.username, u.specialization
            FROM doctor_invites di
            JOIN users u ON u.id = di.user_id
            WHERE di.id = %s AND u.status = 'Invited'
            """,
            (iid,),
        )
        inv = cur.fetchone()
        if not inv:
            return jsonify({"error": "Pending invitation not found"}), 404
        raw_invite = secrets.token_urlsafe(32)
        inv_hash = hashlib.sha256(raw_invite.encode()).hexdigest()
        cur.execute(
            "UPDATE doctor_invites SET token_hash = %s, used = FALSE, expires_at = NOW() + INTERVAL '48 hours' WHERE id = %s",
            (inv_hash, iid),
        )
        base_url = request.host_url.rstrip("/")
        accept_url = f"{base_url}/doctor-invite?token={raw_invite}&action=accept"
        decline_url = f"{base_url}/doctor-invite?token={raw_invite}&action=decline"
        target_email = inv.get("email") or inv["username"]
        sent = send_resend_email(
            target_email,
            f"Anshinkan — Reminder: {inv['role']} Invitation for {inv.get('full_name') or inv['username']}",
            f"Hello {inv.get('full_name') or inv['username']},\n\n"
            f"This is a reminder of your invitation to join Anshinkan as {inv['role']}.\n\n"
            f"1) Accept to Join:\n{accept_url}\n\n"
            f"2) Not Interested (Decline & Remove):\n{decline_url}\n\n— Anshinkan",
        )
    return jsonify({"email_sent": sent})


@app.route("/api/admin/invites/<int:iid>", methods=["DELETE"])
@login_required(roles=["Admin"])
def cancel_staff_invite(iid):
    with db_cursor(commit=True) as (conn, cur):
        cur.execute(
            "SELECT di.user_id, di.doctor_id, u.full_name, u.username FROM doctor_invites di JOIN users u ON u.id = di.user_id WHERE di.id = %s AND u.status = 'Invited'",
            (iid,),
        )
        inv = cur.fetchone()
        if not inv:
            return jsonify({"error": "Pending invitation not found"}), 404
        cur.execute("DELETE FROM users WHERE id = %s AND status = 'Invited'", (inv["user_id"],))
        if inv.get("doctor_id"):
            cur.execute("DELETE FROM doctors WHERE id = %s", (inv["doctor_id"],))
        log_audit(cur, session["user"]["username"], f"Cancelled invitation for {inv.get('full_name') or inv['username']}")
    return jsonify({"cancelled": iid})


@app.route("/api/admin/receptionists", methods=["GET", "POST"])
@login_required(roles=["Admin"])
def list_receptionists():
    if request.method == "POST":
        d = request.get_json(force=True)
        email = d.get("email", "").strip().lower()
        name = d.get("name", "").strip()
        phone = d.get("phone", "").strip()
        if not email or "@" not in email or not name:
            return jsonify({"error": "Name and a valid email are required"}), 400
        temp_pwd = secrets.token_urlsafe(24)
        with db_cursor(commit=True) as (conn, cur):
            cur.execute("SELECT id FROM users WHERE LOWER(email) = LOWER(%s) OR username = %s", (email, email))
            if cur.fetchone():
                return jsonify({"error": "An account with this email already exists"}), 409
            cur.execute(
                "INSERT INTO users (username, email, password_hash, role, status, full_name, phone, needs_password_setup) VALUES (%s, %s, %s, 'Receptionist', 'Invited', %s, %s, TRUE) RETURNING id, username, full_name, phone, status",
                (email, email, generate_password_hash(temp_pwd), name, phone),
            )
            row = cur.fetchone()
            raw_token = secrets.token_urlsafe(32)
            tok_hash = hashlib.sha256(raw_token.encode()).hexdigest()
            cur.execute("INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES (%s, %s, NOW() + INTERVAL '24 hours')", (row["id"], tok_hash))
            raw_invite = secrets.token_urlsafe(32)
            inv_hash = hashlib.sha256(raw_invite.encode()).hexdigest()
            cur.execute(
                "INSERT INTO doctor_invites (user_id, token_hash, expires_at) VALUES (%s, %s, NOW() + INTERVAL '48 hours')",
                (row["id"], inv_hash),
            )
            base_url = request.host_url.rstrip("/")
            setup_url = f"{base_url}/reset-password?token={raw_token}"
            accept_url = f"{base_url}/doctor-invite?token={raw_invite}&action=accept"
            decline_url = f"{base_url}/doctor-invite?token={raw_invite}&action=decline"
            email_sent = send_resend_email(
                email,
                f"Anshinkan — Receptionist Invitation for {name}",
                f"Hello {name},\n\n"
                f"You have been invited by Admin to join Anshinkan as a Receptionist.\n\n"
                f"Name: {name}\nPhone: {phone or 'N/A'}\nEmail / Username: {email}\n\n"
                f"1) Accept to Join Anshinkan:\n{accept_url}\n\n"
                f"2) Not Interested (Decline & Remove Profile):\n{decline_url}\n\n"
                f"After accepting, set your password within 24 hours here:\n{setup_url}\n\n"
                f"— Anshinkan",
            )
            log_audit(cur, session["user"]["username"], f"Invited Receptionist {name}")
        return jsonify({**row, "email_sent": email_sent}), 201

    conn = get_db()
    cur = conn.cursor()
    cur.execute("SELECT id, username, full_name, phone, status, COALESCE(is_active, TRUE) AS is_active FROM users WHERE role = 'Receptionist' ORDER BY id DESC")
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


@app.route("/api/admin/users/<int:uid>/toggle-active", methods=["POST"])
@login_required(roles=["Admin"])
def toggle_user_active(uid):
    if uid == session["user"]["id"]:
        return jsonify({"error": "Cannot deactivate your own account"}), 400
    with db_cursor(commit=True) as (conn, cur):
        cur.execute(
            "UPDATE users SET is_active = NOT COALESCE(is_active, TRUE) WHERE id = %s RETURNING id, username, COALESCE(is_active, TRUE) AS is_active",
            (uid,),
        )
        row = cur.fetchone()
        if not row:
            return jsonify({"error": "User not found"}), 404
        log_audit(cur, session["user"]["username"], f"{'Activated' if row['is_active'] else 'Deactivated'} user {row['username']}")
    return jsonify(row)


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


@app.route("/api/icu/status", methods=["GET"])
@login_required(roles=["Admin", "Doctor", "Receptionist"])
def icu_status():
    with db_cursor() as (conn, cur):
        cur.execute(
            """
            SELECT COUNT(*) AS total,
                   COALESCE(SUM(CASE WHEN status = 'Available' THEN 1 ELSE 0 END), 0) AS free_count
            FROM beds WHERE ward = 'ICU'
            """
        )
        counts = cur.fetchone()
        cur.execute("SELECT id, bed_number FROM beds WHERE ward = 'ICU' AND status = 'Available' ORDER BY id ASC")
        avail_beds = cur.fetchall()
        cur.execute(
            """
            SELECT a.id AS appointment_id, a.patient_id, p.name AS patient_name, p.age, p.gender,
                   a.vitals, a.icu_reason, to_char(a.icu_requested_at, 'YYYY-MM-DD HH24:MI') AS requested_at,
                   COALESCE(d.name, 'Unassigned') AS doctor_name
            FROM appointments a
            JOIN patients p ON a.patient_id = p.id
            LEFT JOIN doctors d ON a.doctor_id = d.id
            WHERE a.icu_requested = TRUE
            ORDER BY a.icu_requested_at ASC NULLS LAST, a.id ASC
            """
        )
        reqs = cur.fetchall()
    return jsonify({
        "icu_total": counts["total"],
        "icu_free": counts["free_count"],
        "available_icu_beds": avail_beds,
        "requests": reqs,
    })


@app.route("/api/doctor/appointments/<int:aid>/request-icu", methods=["POST"])
@login_required(roles=["Admin", "Doctor", "Receptionist"])
def request_icu_shift(aid):
    d = request.get_json(silent=True) or {}
    reason = (d.get("reason") or "Critical condition — requires ICU monitoring").strip()
    user = session["user"]
    with db_cursor(commit=True) as (conn, cur):
        if user["role"] == "Doctor":
            cur.execute(
                """
                UPDATE appointments
                SET icu_requested = TRUE, icu_reason = %s, icu_requested_at = NOW(), priority = 'Serious'
                WHERE id = %s AND doctor_id = %s
                RETURNING id, patient_id, icu_requested, icu_reason
                """,
                (reason, aid, user.get("doctor_id")),
            )
        else:
            cur.execute(
                """
                UPDATE appointments
                SET icu_requested = TRUE, icu_reason = %s, icu_requested_at = NOW(), priority = 'Serious'
                WHERE id = %s
                RETURNING id, patient_id, icu_requested, icu_reason
                """,
                (reason, aid),
            )
        row = cur.fetchone()
        if not row:
            return jsonify({"error": "Appointment not found"}), 404
        log_appointment_audit(cur, session["user"]["username"], f"Requested ICU shift for appointment #{aid}: {reason}", aid)
    emit_n8n_event("patient.icu_shift", {
        "appointment_id": aid,
        "patient_id": row["patient_id"],
        "reason": reason,
        "requested_by": session["user"]["username"],
    })
    return jsonify(row)


@app.route("/api/icu/assign", methods=["POST"])
@login_required(roles=["Admin", "Receptionist"])
def assign_icu_bed():
    d = request.get_json(force=True)
    aid = int(d["appointment_id"])
    bid = int(d["bed_id"])
    with db_cursor(commit=True) as (conn, cur):
        cur.execute("SELECT id, patient_id FROM appointments WHERE id = %s", (aid,))
        appt = cur.fetchone()
        if not appt:
            return jsonify({"error": "Appointment not found"}), 404
        cur.execute("SELECT id, ward, bed_number, status FROM beds WHERE id = %s", (bid,))
        bed = cur.fetchone()
        if not bed or bed["ward"] != "ICU" or bed["status"] != "Available":
            return jsonify({"error": "Selected ICU bed is not available"}), 400
        cur.execute("UPDATE beds SET patient_id = NULL, status = 'Available' WHERE patient_id = %s", (appt["patient_id"],))
        cur.execute("UPDATE beds SET patient_id = %s, status = 'Occupied' WHERE id = %s", (appt["patient_id"], bid))
        cur.execute("UPDATE appointments SET icu_requested = FALSE WHERE id = %s", (aid,))
        log_audit(cur, session["user"]["username"], f"Shifted patient #{appt['patient_id']} (appt #{aid}) to ICU bed {bed['bed_number']}")
    return jsonify({"ok": True, "bed_number": bed["bed_number"]})


@app.route("/api/icu/release-patient-bed/<int:pid>", methods=["POST"])
@login_required(roles=["Admin", "Doctor", "Receptionist"])
def release_patient_bed(pid):
    user = session["user"]
    with db_cursor(commit=True) as (conn, cur):
        if user["role"] == "Doctor":
            cur.execute(
                "SELECT 1 FROM appointments WHERE patient_id = %s AND doctor_id = %s LIMIT 1",
                (pid, user.get("doctor_id")),
            )
            if not cur.fetchone():
                return jsonify({"error": "Forbidden: patient is not assigned to you"}), 403
        cur.execute("UPDATE beds SET patient_id = NULL, status = 'Available' WHERE patient_id = %s RETURNING bed_number, ward", (pid,))
        released = cur.fetchall()
        cur.execute("UPDATE appointments SET icu_requested = FALSE WHERE patient_id = %s AND icu_requested = TRUE", (pid,))
        if released:
            log_audit(cur, session["user"]["username"], f"Discharged patient #{pid} from bed {', '.join(r['bed_number'] for r in released)}")
    return jsonify({"released": released})


@app.route("/api/doctor/appointments/<int:aid>/discharge", methods=["POST"])
@login_required(roles=["Doctor", "Admin"])
def discharge_patient_appointment(aid):
    with db_cursor(commit=True) as (conn, cur):
        cur.execute("SELECT id, patient_id, doctor_id FROM appointments WHERE id = %s", (aid,))
        appt = cur.fetchone()
        if not appt:
            return jsonify({"error": "Appointment not found"}), 404
        if session["user"]["role"] == "Doctor" and appt["doctor_id"] != session["user"].get("doctor_id"):
            return jsonify({"error": "Not your appointment"}), 403
        cur.execute("UPDATE beds SET patient_id = NULL, status = 'Cleaning' WHERE patient_id = %s RETURNING bed_number, ward", (appt["patient_id"],))
        released = cur.fetchall()
        cur.execute("UPDATE appointments SET status = 'Completed', icu_requested = FALSE WHERE id = %s", (aid,))
        record_daily_treatment_log(cur, aid)
        cur.execute("UPDATE daily_treatment_logs SET discharged = TRUE, discharged_at = NOW() WHERE appointment_id = %s", (aid,))
        bed_str = ", ".join(r["bed_number"] for r in released) if released else "none"
        log_audit(cur, session["user"]["username"], f"Discharged patient #{appt['patient_id']} (appt #{aid}), bed(s) marked Cleaning: {bed_str}")
    return jsonify({"ok": True, "discharged": True, "released": released})


@app.route("/api/admin/beds/<int:bid>/ready", methods=["PATCH"])
@login_required(roles=["Admin", "Receptionist"])
def mark_bed_ready(bid):
    with db_cursor(commit=True) as (conn, cur):
        cur.execute("UPDATE beds SET status = 'Available', patient_id = NULL WHERE id = %s RETURNING *", (bid,))
        row = cur.fetchone()
        if not row:
            return jsonify({"error": "Bed not found"}), 404
        log_audit(cur, session["user"]["username"], f"Marked bed {row['bed_number']} Available (sanitized)")
    return jsonify(row)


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


@app.route("/api/admin/audit", methods=["GET"])
@login_required(roles=["Admin"])
def get_audit_logs():
    actor = request.args.get("actor", "").strip()
    from_date = request.args.get("from_date", "").strip()
    to_date = request.args.get("to_date", "").strip()
    clauses = ["1=1"]
    params = []
    if actor:
        clauses.append("actor ILIKE %s")
        params.append(f"%{actor}%")
    if from_date:
        clauses.append("created_at::date >= %s")
        params.append(from_date)
    if to_date:
        clauses.append("created_at::date <= %s")
        params.append(to_date)
    where_sql = " AND ".join(clauses)
    with db_cursor() as (conn, cur):
        cur.execute(
            f"""
            SELECT id, actor, action, patient_name, patient_age, patient_gender, patient_phone,
                   visit_date, disease, routed_by, doctor_name, doctor_specialization,
                   token_number, ward_bed, created_at::text
            FROM audit_logs
            WHERE {where_sql}
            ORDER BY id DESC
            LIMIT 100
            """,
            tuple(params),
        )
        rows = cur.fetchall()
    return jsonify(rows)


@app.route("/api/admin/audit/export")
@login_required(roles=["Admin"])
def export_audit_logs():
    actor = request.args.get("actor", "").strip()
    from_date = request.args.get("from_date", "").strip()
    to_date = request.args.get("to_date", "").strip()
    clauses = ["1=1"]
    params = []
    if actor:
        clauses.append("actor ILIKE %s")
        params.append(f"%{actor}%")
    if from_date:
        clauses.append("created_at::date >= %s")
        params.append(from_date)
    if to_date:
        clauses.append("created_at::date <= %s")
        params.append(to_date)
    where_sql = " AND ".join(clauses)
    with db_cursor() as (conn, cur):
        cur.execute(
            f"""
            SELECT id, actor, action, patient_name, patient_age, patient_gender, patient_phone,
                   visit_date, disease, routed_by, doctor_name, doctor_specialization,
                   token_number, ward_bed, created_at::text AS timestamp
            FROM audit_logs
            WHERE {where_sql}
            ORDER BY id DESC
            LIMIT 1000
            """,
            tuple(params),
        )
        rows = cur.fetchall()
    buf = io.StringIO()
    if rows:
        writer = csv.DictWriter(buf, fieldnames=rows[0].keys())
        writer.writeheader()
        writer.writerows(rows)
    return Response(buf.getvalue(), mimetype="text/csv", headers={"Content-Disposition": "attachment; filename=audit-logs.csv"})


@app.route("/api/admin/seed-demo", methods=["POST"])
@login_required(roles=["Admin"])
def admin_seed_demo():
    today_str = datetime.utcnow().strftime("%Y-%m-%d")
    yesterday_str = (datetime.utcnow() - timedelta(days=1)).strftime("%Y-%m-%d")
    tomorrow_str = (datetime.utcnow() + timedelta(days=1)).strftime("%Y-%m-%d")
    demo_pwd = generate_password_hash("demo1234")

    demo_doctors = [
        ("Dr. Sankar", "Cardiology", "9848011101", 14, True, "Morning (09:00-14:00)", "Mon-Sat", 25, True),
        ("Dr. Suthar", "Cardiology", "9848011102", 9, True, "Afternoon (14:00-19:00)", "Mon-Sat", 25, True),
        ("Dr. Amritha", "Cardiology", "9848011103", 6, False, "Morning (09:00-14:00)", "Mon-Fri", 20, False),
        ("Dr. Madhav", "Dermatology", "9848011104", 11, True, "Morning (09:00-14:00)", "Mon-Sat", 25, True),
        ("Dr. Sreekhar", "Dermatology", "9848011105", 7, True, "Afternoon (14:00-19:00)", "Tue-Sun", 25, True),
        ("Dr. Kavya", "Dentistry", "9848011106", 8, True, "Morning (09:00-14:00)", "Mon-Sat", 20, True),
        ("Dr. Arjun", "Dentistry", "9848011107", 5, True, "Afternoon (14:00-19:00)", "Mon-Sat", 20, True),
        ("Dr. Vikram", "Neurology", "9848011108", 15, True, "Morning (09:00-14:00)", "Mon-Fri", 18, True),
        ("Dr. Meera", "Neurology", "9848011109", 10, True, "Night (19:00-23:00)", "Mon-Sat", 18, True),
        ("Dr. Priya", "General Medicine", "9848011110", 12, True, "Morning (09:00-14:00)", "Mon-Sat", 30, True),
        ("Dr. Karthik", "General Medicine", "9848011111", 6, True, "Afternoon (14:00-19:00)", "Mon-Sat", 30, True),
        ("Dr. Nisha", "General Medicine", "9848011112", 4, False, "Night (19:00-23:00)", "Wed-Sun", 25, False),
    ]

    demo_patients = [
        ("Aarav Rao", 34, "Male", "Chest tightness & palpitations", "9000112201", "O+", "Penicillin"),
        ("Meera Nair", 29, "Female", "Persistent skin rash", "9000112202", "A+", "Sulfa drugs"),
        ("Vikram Patel", 52, "Male", "Hypertension follow-up", "9000112203", "B+", ""),
        ("Ananya Sharma", 24, "Female", "Acute migraine", "9000112204", "AB+", ""),
        ("Rohan Das", 45, "Male", "Severe toothache & swelling", "9000112205", "O-", "Ibuprofen"),
        ("Lakshmi Devi", 63, "Female", "Shortness of breath", "9000112206", "A-", "Aspirin"),
        ("Kiran Verma", 38, "Male", "Seasonal viral fever", "9000112207", "B-", ""),
        ("Sneha Reddy", 31, "Female", "Allergic dermatitis", "9000112208", "O+", "Latex"),
        ("Suresh Menon", 58, "Male", "Post-angioplasty review", "9000112209", "A+", ""),
        ("Divya Krishnan", 27, "Female", "Root canal evaluation", "9000112210", "B+", ""),
        ("Pranav Joshi", 41, "Male", "Vertigo & numbness", "9000112211", "AB-", ""),
        ("Harika Gupta", 19, "Female", "High fever & cough", "9000112212", "O+", ""),
    ]

    demo_beds = [
        ("ICU", "ICU-01"), ("ICU", "ICU-02"), ("ICU", "ICU-03"), ("ICU", "ICU-04"),
        ("General", "GEN-01"), ("General", "GEN-02"), ("General", "GEN-03"), ("General", "GEN-04"), ("General", "GEN-05"),
        ("Emergency", "EMR-01"), ("Emergency", "EMR-02"), ("Emergency", "EMR-03"),
    ]

    demo_meds = [
        ("Amoxicillin 500mg", "Tablet", "Bacterial respiratory and dental infections", 95.00, 140, "strip of 10"),
        ("Azithromycin 500mg", "Tablet", "Throat, sinus, and chest bacterial infections", 118.00, 90, "strip of 5"),
        ("Metformin 500mg", "Tablet", "Type 2 diabetes blood sugar control", 42.00, 220, "strip of 15"),
        ("Atorvastatin 10mg", "Tablet", "Cholesterol management and heart protection", 78.00, 160, "strip of 15"),
        ("Ceftriaxone 1g", "Injection", "Broad-spectrum IV antibiotic for severe infections", 145.00, 45, "vial"),
        ("Ondansetron 4mg", "Injection", "Acute nausea and vomiting relief", 38.00, 80, "ampoule"),
        ("Ambroxol Cough Syrup", "Syrup", "Productive cough and mucus clearance", 85.00, 75, "100ml bottle"),
        ("ORS Electrolyte Powder", "Powder", "Oral rehydration for dehydration and fever", 22.00, 300, "sachet"),
        ("Complete Blood Count (CBC)", "Lab Test", "Red/white blood cell and platelet panel", 350.00, 999, "test"),
        ("Lipid Profile Panel", "Lab Test", "Cholesterol and triglyceride cardiac screening", 650.00, 999, "test"),
    ]

    with db_cursor(commit=True) as (conn, cur):
        doc_ids = {}
        for name, spec, phone, exp, avail, slot, days, cap, active in demo_doctors:
            cur.execute("SELECT id FROM doctors WHERE name = %s", (name,))
            existing_doc = cur.fetchone()
            if existing_doc:
                doc_ids[name] = existing_doc["id"]
            else:
                cur.execute(
                    """
                    INSERT INTO doctors (name, specialization, phone, experience_years, available, shift_slot, shift_days, daily_capacity)
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s) RETURNING id
                    """,
                    (name, spec, phone, exp, avail, slot, days, cap),
                )
                did = cur.fetchone()["id"]
                doc_ids[name] = did
                uname = name.lower().replace("dr. ", "dr_").replace(" ", "_")
                cur.execute(
                    """
                    INSERT INTO users (username, email, password_hash, role, status, full_name, specialization, phone, experience_years, doctor_id, is_active)
                    VALUES (%s, %s, %s, 'Doctor', 'Approved', %s, %s, %s, %s, %s, %s)
                    ON CONFLICT (username) DO NOTHING
                    """,
                    (uname, f"{uname}@anshinkan.local", demo_pwd, name, spec, phone, exp, did, active),
                )

        for rname, runame, rphone, ractive in [
            ("Priya Nair", "rec_priya", "9848022201", True),
            ("Karthik Rao", "rec_karthik", "9848022202", True),
            ("Neha Kapoor", "rec_neha", "9848022203", False),
        ]:
            cur.execute(
                """
                INSERT INTO users (username, email, password_hash, role, status, full_name, phone, is_active)
                VALUES (%s, %s, %s, 'Receptionist', 'Approved', %s, %s, %s)
                ON CONFLICT (username) DO NOTHING
                """,
                (runame, f"{runame}@anshinkan.local", demo_pwd, rname, rphone, ractive),
            )

        pat_ids = {}
        for pname, age, gender, disease, phone, bg, allergy in demo_patients:
            cur.execute("SELECT id FROM patients WHERE name = %s", (pname,))
            existing_pat = cur.fetchone()
            if existing_pat:
                pat_ids[pname] = existing_pat["id"]
            else:
                cur.execute(
                    """
                    INSERT INTO patients (name, age, gender, disease, phone, blood_group, allergies)
                    VALUES (%s, %s, %s, %s, %s, %s, %s) RETURNING id
                    """,
                    (pname, age, gender, disease, phone, bg, allergy),
                )
                pid = cur.fetchone()["id"]
                pat_ids[pname] = pid

        for ward, bnum in demo_beds:
            cur.execute(
                "INSERT INTO beds (ward, bed_number, status) VALUES (%s, %s, 'Available') ON CONFLICT (bed_number) DO NOTHING",
                (ward, bnum),
            )
        # Set realistic occupied/cleaning states on a few demo beds
        cur.execute("UPDATE beds SET status = 'Occupied', patient_id = %s WHERE bed_number = 'ICU-01' AND patient_id IS NULL", (pat_ids["Lakshmi Devi"],))
        cur.execute("UPDATE beds SET status = 'Cleaning' WHERE bed_number = 'ICU-02' AND status = 'Available'")
        cur.execute("UPDATE beds SET status = 'Occupied', patient_id = %s WHERE bed_number = 'GEN-01' AND patient_id IS NULL", (pat_ids["Suresh Menon"],))
        cur.execute("UPDATE beds SET status = 'Occupied', patient_id = %s WHERE bed_number = 'EMR-01' AND patient_id IS NULL", (pat_ids["Aarav Rao"],))

        for m in demo_meds:
            cur.execute("SELECT id FROM inventory_items WHERE name = %s", (m[0],))
            if not cur.fetchone():
                cur.execute(
                    "INSERT INTO inventory_items (name, category, purpose, price_inr, quantity, unit) VALUES (%s, %s, %s, %s, %s, %s)",
                    m,
                )

        cur.execute("SELECT COUNT(*) AS cnt FROM appointments")
        if cur.fetchone()["cnt"] < 12:
            sample_appts = [
                ("Aarav Rao", "Dr. Sankar", today_str, "In Checkup", 101, "BP 138/88 · HR 96", "Mild sinus tachycardia", "Metoprolol 25mg OD", "ECG + Troponin", "Normal sinus rhythm", 80.00, False, "Serious", "rec_priya"),
                ("Meera Nair", "Dr. Madhav", today_str, "Assigned", 102, "Temp 98.6F", "", "", "", "", 50.00, False, "Normal", "rec_priya"),
                ("Vikram Patel", "Dr. Sankar", today_str, "Assigned", 103, "BP 142/90", "", "", "", "", 50.00, False, "Normal", "rec_karthik"),
                ("Ananya Sharma", "Dr. Vikram", today_str, "Assigned", 104, "", "", "", "", "", 60.00, False, "Normal", "rec_priya"),
                ("Rohan Das", "Dr. Kavya", today_str, "Pending Routing", None, "", "", "", "", "", 50.00, False, "Normal", None),
                ("Lakshmi Devi", "Dr. Sankar", today_str, "In Checkup", 105, "SpO2 94% · BP 150/92", "Acute dyspnea", "Furosemide 40mg", "Chest X-Ray", "Mild congestion", 120.00, False, "Serious", "rec_karthik"),
                ("Kiran Verma", "Dr. Priya", yesterday_str, "Completed", 91, "Temp 101.4F", "Viral pyrexia", "Paracetamol 500mg SOS", "CBC", "WBC 6,800 (Normal)", 50.00, True, "Normal", "rec_priya"),
                ("Sneha Reddy", "Dr. Sreekhar", yesterday_str, "Completed", 92, "BP 118/76", "Contact dermatitis", "Cetirizine 10mg HS", "", "", 50.00, True, "Normal", "rec_priya"),
                ("Suresh Menon", "Dr. Suthar", yesterday_str, "Completed", 93, "BP 126/80", "Stable post-angioplasty", "Atorvastatin 10mg HS", "Lipid Profile", "LDL 88 mg/dL", 110.00, True, "Normal", "rec_karthik"),
                ("Divya Krishnan", "Dr. Arjun", yesterday_str, "Completed", 94, "BP 114/72", "Dental caries #36", "Amoxicillin 500mg TID", "", "", 75.00, True, "Normal", "rec_priya"),
                ("Pranav Joshi", "Dr. Meera", yesterday_str, "Completed", 95, "BP 122/78", "Benign positional vertigo", "Betahistine 16mg BD", "", "", 85.00, False, "Normal", "rec_karthik"),
                ("Harika Gupta", "Dr. Karthik", yesterday_str, "Completed", 96, "Temp 100.8F", "Acute upper respiratory infection", "Azithromycin 500mg OD", "CBC", "Mild neutrophilia", 65.00, True, "Normal", "rec_priya"),
            ]
            for pname, dname, adate, st, tok, vit, diag, rx, ltest, lres, fee, paid, prio, rby in sample_appts:
                cur.execute(
                    """
                    INSERT INTO appointments (
                        patient_id, doctor_id, appointment_date, status, token_number,
                        vitals, diagnosis, prescription, lab_test, lab_result,
                        fee, paid, priority, receipt_no, paid_at
                    ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, CASE WHEN %s THEN NOW() ELSE NULL END)
                    RETURNING id
                    """,
                    (
                        pat_ids[pname], doc_ids[dname], adate, st, tok,
                        vit, diag, rx, ltest, lres, fee, paid, prio,
                        f"RCP-{adate.replace('-', '')}-{tok or 99}" if paid else None,
                        paid,
                    ),
                )
                aid = cur.fetchone()["id"]
                if st == "Completed":
                    record_daily_treatment_log(cur, aid)
                if rby:
                    log_appointment_audit(cur, rby, f"Routed & scheduled appointment #{aid} ({st})", aid, routed_by=rby)

        cur.execute("SELECT COUNT(*) AS cnt FROM emergency_queue")
        if cur.fetchone()["cnt"] == 0:
            for prio, ename in [(1, "Lakshmi Devi"), (2, "Aarav Rao"), (4, "Pranav Joshi"), (6, "Harika Gupta")]:
                cur.execute("INSERT INTO emergency_queue (priority, name) VALUES (%s, %s)", (prio, ename))

        cur.execute("SELECT COUNT(*) AS cnt FROM opd_queue")
        if cur.fetchone()["cnt"] == 0:
            for tok, oname in [(101, "Kiran Verma"), (102, "Sneha Reddy"), (103, "Rohan Das"), (104, "Ananya Sharma")]:
                cur.execute("INSERT INTO opd_queue (token, name) VALUES (%s, %s)", (tok, oname))

        cur.execute("SELECT COUNT(*) AS cnt FROM leave_requests")
        if cur.fetchone()["cnt"] == 0:
            cur.execute("SELECT id, doctor_id, full_name, specialization FROM users WHERE role = 'Doctor' LIMIT 3")
            for idx, du in enumerate(cur.fetchall()):
                cur.execute(
                    """
                    INSERT INTO leave_requests (user_id, doctor_id, role, staff_name, specialization, start_date, end_date, reason, status)
                    VALUES (%s, %s, 'Doctor', %s, %s, %s, %s, %s, %s)
                    """,
                    (
                        du["id"],
                        du["doctor_id"],
                        du["full_name"],
                        du["specialization"] or "General",
                        tomorrow_str,
                        tomorrow_str,
                        ["Medical conference", "Family function", "Personal leave"][idx % 3],
                        "Pending" if idx < 2 else "Approved",
                    ),
                )

        cur.execute("SELECT COUNT(*) AS cnt FROM external_records")
        if cur.fetchone()["cnt"] == 0 and pat_ids.get("Aarav Rao"):
            for ehosp, edate, edoc, etype, eamt, enotes in [
                ("Apollo Diagnostics", yesterday_str, "Dr. Ramesh", "Lab Report", 650.00, "Lipid profile & ECG baseline"),
                ("Care City Hospital", yesterday_str, "Dr. Kavita", "Receipt", 450.00, "Outpatient consultation receipt"),
            ]:
                cur.execute(
                    """
                    INSERT INTO external_records (patient_id, hospital_name, visit_date, doctor_name, record_type, amount_paid, notes)
                    VALUES (%s, %s, %s, %s, %s, %s, %s)
                    """,
                    (pat_ids["Aarav Rao"], ehosp, edate, edoc, etype, eamt, enotes),
                )

    cache_invalidate("doctors:", "pharmacy:")
    return jsonify({"message": "Loaded 12+ synthetic records across all portals and detailed audit logs."})


@app.route("/api/admin/inventory", methods=["GET", "POST"])
@login_required(roles=["Admin"])
def admin_inventory():
    if request.method == "POST":
        d = request.get_json(force=True)
        name = (d.get("name") or "").strip()
        if not name:
            return jsonify({"error": "Item name required"}), 400
        qty = max(0, int(d.get("quantity") or 0))
        min_t = max(0, int(d.get("min_threshold") or 10))
        price = parse_fee(d.get("price_inr"), 0.0)
        purpose = (d.get("purpose") or "").strip()
        with db_cursor(commit=True) as (conn, cur):
            cur.execute(
                "INSERT INTO inventory_items (name, category, purpose, price_inr, quantity, min_threshold, unit) VALUES (%s, %s, %s, %s, %s, %s, %s) RETURNING *",
                (name, (d.get("category") or "Tablet").strip(), purpose, price, qty, min_t, (d.get("unit") or "units").strip()),
            )
            row = cur.fetchone()
            log_audit(cur, session["user"]["username"], f"Added catalog item {name} (INR {price:.2f})")
        cache_invalidate("pharmacy:")
        return jsonify(row), 201
    with db_cursor() as (conn, cur):
        cur.execute("SELECT *, (quantity > 0) AS in_stock FROM inventory_items ORDER BY category ASC, name ASC, id ASC")
        rows = cur.fetchall()
    return jsonify(rows)


@app.route("/api/admin/inventory/<int:iid>", methods=["PATCH", "DELETE"])
@login_required(roles=["Admin"])
def admin_inventory_item(iid):
    with db_cursor(commit=True) as (conn, cur):
        if request.method == "DELETE":
            cur.execute("DELETE FROM inventory_items WHERE id = %s RETURNING name", (iid,))
            row = cur.fetchone()
            if not row:
                return jsonify({"error": "Item not found"}), 404
            log_audit(cur, session["user"]["username"], f"Deleted catalog item {row['name']}")
            cache_invalidate("pharmacy:")
            return jsonify({"deleted": iid})
        d = request.get_json(force=True)
        qty = max(0, int(d.get("quantity") or 0))
        price = parse_fee(d.get("price_inr"), None) if d.get("price_inr") is not None else None
        purpose = d.get("purpose")
        cur.execute(
            """
            UPDATE inventory_items
            SET quantity = %s,
                price_inr = COALESCE(%s, price_inr),
                purpose = COALESCE(%s, purpose),
                updated_at = NOW()
            WHERE id = %s RETURNING *, (quantity > 0) AS in_stock
            """,
            (qty, price, purpose, iid),
        )
        row = cur.fetchone()
        if not row:
            return jsonify({"error": "Item not found"}), 404
        log_audit(cur, session["user"]["username"], f"Updated catalog {row['name']} (qty {qty})")
    return jsonify(row)


@app.route("/api/admin/inventory/sample")
@login_required(roles=["Admin"])
def download_inventory_sample():
    sample = (
        "name,category,purpose,price_inr,quantity,unit\n"
        "Paracetamol 500mg,Tablet,Fever and mild to moderate pain relief,15.00,200,strip of 10\n"
        "Ceftriaxone 1g,Injection,Serious bacterial infections,120.00,40,vial\n"
        "Dextromethorphan Cough Syrup,Syrup,Dry cough relief,95.00,75,100ml bottle\n"
        "ORS Rehydration Sachet,Powder,Oral rehydration for dehydration,20.00,300,21g sachet\n"
        "CBC Blood Test,Lab Test,Complete blood count screening,350.00,999,test\n"
    )
    return Response(sample, mimetype="text/csv", headers={"Content-Disposition": "attachment; filename=hospital-medicines-sample.csv"})


@app.route("/api/admin/inventory/upload", methods=["POST"])
@login_required(roles=["Admin"])
def upload_inventory_csv():
    f = request.files.get("file")
    if not f or not f.filename.lower().endswith(".csv"):
        return jsonify({"error": "Please upload a valid .csv file"}), 400
    replace_all = request.form.get("replace_all", "").lower() in ("true", "1", "on")
    raw = f.read().decode("utf-8-sig", errors="replace")
    reader = csv.DictReader(io.StringIO(raw))
    inserted, updated, deleted = 0, 0, 0
    seen_keys = []
    with db_cursor(commit=True) as (conn, cur):
        for r in reader:
            name = (r.get("name") or "").strip()
            cat = (r.get("category") or "Tablet").strip()
            if not name:
                continue
            purpose = (r.get("purpose") or "").strip()
            price = parse_fee(r.get("price_inr"), 0.0)
            try:
                qty = max(0, int(float(r.get("quantity") or 0)))
            except ValueError:
                qty = 0
            unit = (r.get("unit") or "units").strip()
            seen_keys.append((name.lower(), cat.lower()))
            cur.execute("SELECT id FROM inventory_items WHERE LOWER(name) = %s AND LOWER(category) = %s LIMIT 1", (name.lower(), cat.lower()))
            ex = cur.fetchone()
            if ex:
                cur.execute(
                    "UPDATE inventory_items SET name=%s, category=%s, purpose=%s, price_inr=%s, quantity=%s, unit=%s, updated_at=NOW() WHERE id=%s",
                    (name, cat, purpose, price, qty, unit, ex["id"]),
                )
                updated += 1
            else:
                cur.execute(
                    "INSERT INTO inventory_items (name, category, purpose, price_inr, quantity, unit) VALUES (%s, %s, %s, %s, %s, %s)",
                    (name, cat, purpose, price, qty, unit),
                )
                inserted += 1
        if replace_all and seen_keys:
            cur.execute("SELECT id, name, category FROM inventory_items")
            for ex in cur.fetchall():
                if (ex["name"].lower(), ex["category"].lower()) not in seen_keys:
                    cur.execute("DELETE FROM inventory_items WHERE id = %s", (ex["id"],))
                    deleted += 1
        log_audit(cur, session["user"]["username"], f"Bulk CSV catalog upload: {inserted} added, {updated} updated, {deleted} deleted")
    return jsonify({"inserted": inserted, "updated": updated, "deleted": deleted})


@app.route("/api/patient/pharmacy", methods=["GET"])
@login_required()
def get_pharmacy_catalog():
    with db_cursor() as (conn, cur):
        cur.execute("SELECT id, name, category, purpose, price_inr::float AS price_inr, quantity, unit, (quantity > 0) AS in_stock FROM inventory_items ORDER BY category ASC, name ASC")
        rows = cur.fetchall()
    return jsonify(rows)


@app.route("/api/admin/daily-logs", methods=["GET"])
@login_required(roles=["Admin"])
def get_daily_logs():
    target_date = request.args.get("date", "").strip()
    from_date = request.args.get("from_date", "").strip()
    to_date = request.args.get("to_date", "").strip()
    doctor_q = request.args.get("doctor", "").strip()
    patient_q = request.args.get("patient", "").strip()
    clauses = []
    params = []
    if from_date and to_date:
        clauses.append("l.visit_date BETWEEN %s AND %s")
        params.extend([from_date, to_date])
    elif target_date:
        clauses.append("l.visit_date = %s")
        params.append(target_date)
    else:
        clauses.append("l.visit_date = CURRENT_DATE")
    if doctor_q:
        clauses.append("l.doctor_name ILIKE %s")
        params.append(f"%{doctor_q}%")
    if patient_q:
        clauses.append("l.patient_name ILIKE %s")
        params.append(f"%{patient_q}%")
    where_sql = " AND ".join(clauses)
    with db_cursor() as (conn, cur):
        cur.execute(
            f"""
            SELECT l.*, l.visit_date::text AS visit_date,
                   to_char(l.completed_at, 'HH24:MI') AS completed_time,
                   to_char(l.discharged_at, 'HH24:MI') AS discharged_time,
                   a.feedback_rating, a.feedback_comment
            FROM daily_treatment_logs l
            LEFT JOIN appointments a ON a.id = l.appointment_id
            WHERE {where_sql}
            ORDER BY l.completed_at DESC
            """,
            tuple(params),
        )
        rows = cur.fetchall()
    return jsonify(rows)


@app.route("/api/leaves", methods=["GET", "POST"])
@login_required(roles=["Doctor", "Receptionist"])
def staff_leaves():
    user = session["user"]
    if request.method == "POST":
        d = request.get_json(force=True)
        start_date = (d.get("start_date") or "").strip()
        end_date = (d.get("end_date") or "").strip()
        reason = (d.get("reason") or "").strip()
        if not start_date or not end_date or not reason:
            return jsonify({"error": "From date, To date, and reason are required"}), 400
        if end_date < start_date:
            return jsonify({"error": "To date cannot be before From date"}), 400
        with db_cursor(commit=True) as (conn, cur):
            spec = "Front Desk"
            doc_id = user.get("doctor_id")
            if doc_id:
                cur.execute("SELECT specialization FROM doctors WHERE id = %s", (doc_id,))
                dr = cur.fetchone()
                if dr and dr.get("specialization"):
                    spec = dr["specialization"]
            cur.execute(
                """
                INSERT INTO leave_requests (user_id, doctor_id, role, staff_name, specialization, start_date, end_date, reason)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                RETURNING id, user_id, doctor_id, role, staff_name, specialization,
                          start_date::text AS start_date, end_date::text AS end_date, reason, status
                """,
                (user["id"], doc_id, user["role"], user.get("full_name") or user["username"], spec, start_date, end_date, reason),
            )
            row = cur.fetchone()
            log_audit(cur, user["username"], f"Requested leave from {start_date} to {end_date}")
        return jsonify(row), 201

    with db_cursor() as (conn, cur):
        cur.execute(
            """
            SELECT id, user_id, doctor_id, role, staff_name, specialization,
                   start_date::text AS start_date, end_date::text AS end_date, reason, status,
                   to_char(created_at, 'YYYY-MM-DD HH24:MI') AS requested_at
            FROM leave_requests
            WHERE user_id = %s
            ORDER BY id DESC
            """,
            (user["id"],),
        )
        rows = cur.fetchall()
    return jsonify(rows)


@app.route("/api/admin/leaves", methods=["GET"])
@login_required(roles=["Admin"])
def admin_leaves():
    with db_cursor() as (conn, cur):
        cur.execute(
            """
            SELECT l.id, l.user_id, l.doctor_id, l.role, l.staff_name, l.specialization,
                   l.start_date::text AS start_date, l.end_date::text AS end_date, l.reason, l.status,
                   to_char(l.created_at, 'YYYY-MM-DD HH24:MI') AS requested_at,
                   CASE WHEN l.doctor_id IS NOT NULL THEN (
                       SELECT COUNT(*) FROM appointments a
                       WHERE a.doctor_id = l.doctor_id
                         AND a.status IN ('Assigned', 'In Checkup')
                         AND a.appointment_date BETWEEN l.start_date AND l.end_date
                   ) ELSE 0 END AS affected_count
            FROM leave_requests l
            ORDER BY CASE WHEN l.status = 'Pending' THEN 0 ELSE 1 END, l.id DESC
            """
        )
        rows = cur.fetchall()
    return jsonify(rows)


@app.route("/api/admin/leaves/<int:lid>/decision", methods=["POST"])
@login_required(roles=["Admin"])
def decide_leave(lid):
    d = request.get_json(force=True)
    decision = d.get("decision")
    if decision not in ("Approved", "Rejected"):
        return jsonify({"error": "Invalid decision"}), 400
    emails_sent = 0
    with db_cursor(commit=True) as (conn, cur):
        cur.execute(
            """
            UPDATE leave_requests SET status = %s WHERE id = %s
            RETURNING id, user_id, doctor_id, staff_name, role, specialization,
                      start_date::text AS start_date, end_date::text AS end_date, reason, status
            """,
            (decision, lid),
        )
        row = cur.fetchone()
        if not row:
            return jsonify({"error": "Leave request not found"}), 404
        log_audit(cur, session["user"]["username"], f"{decision} leave #{lid} for {row['staff_name']} ({row['start_date']} to {row['end_date']})")

        status_word = "Accepted (Approved)" if decision == "Approved" else "Denied (Rejected)"
        cur.execute("SELECT email, username FROM users WHERE id = %s", (row["user_id"],))
        staff_user = cur.fetchone()
        if staff_user:
            staff_email = staff_user.get("email") or (staff_user["username"] if "@" in (staff_user.get("username") or "") else None)
            if send_resend_email(
                staff_email,
                f"Anshinkan — Leave Request {status_word} ({row['start_date']} to {row['end_date']})",
                f"Hello {row['staff_name']},\n\n"
                f"Your leave request from {row['start_date']} to {row['end_date']} "
                f"(Reason: {row['reason'] or 'N/A'}) has been {status_word} by Admin.\n\n"
                f"— Anshinkan",
            ):
                emails_sent += 1

        if row["role"] == "Doctor":
            cur.execute("SELECT email, username FROM users WHERE role = 'Receptionist' AND is_active = TRUE")
            for rec in cur.fetchall():
                rec_email = rec.get("email") or (rec["username"] if "@" in (rec.get("username") or "") else None)
                if send_resend_email(
                    rec_email,
                    f"Anshinkan — Doctor Leave {status_word}: {row['staff_name']}",
                    f"Front Desk Notice,\n\n"
                    f"Leave request for {row['staff_name']} ({row.get('specialization') or 'Specialist'}) "
                    f"from {row['start_date']} to {row['end_date']} has been {status_word} by Admin.\n"
                    + ("Please reroute affected appointments accordingly.\n\n" if decision == "Approved" else "Doctor remains on regular schedule.\n\n")
                    + "— Anshinkan",
                ):
                    emails_sent += 1
    emit_n8n_event("leave.decided", {
        "leave_id": lid,
        "staff_name": row["staff_name"],
        "role": row["role"],
        "specialization": row.get("specialization"),
        "start_date": row["start_date"],
        "end_date": row["end_date"],
        "decision": decision,
    })
    return jsonify({**row, "emails_sent": emails_sent})


@app.route("/api/admin/daily-logs/export")
@login_required(roles=["Admin"])
def export_daily_logs():
    target_date = request.args.get("date", "").strip()
    from_date = request.args.get("from_date", "").strip()
    to_date = request.args.get("to_date", "").strip()
    doctor_q = request.args.get("doctor", "").strip()
    clauses = []
    params = []
    if from_date and to_date:
        clauses.append("visit_date BETWEEN %s AND %s")
        params.extend([from_date, to_date])
    elif target_date:
        clauses.append("visit_date = %s")
        params.append(target_date)
    else:
        clauses.append("visit_date = CURRENT_DATE")
    if doctor_q:
        clauses.append("doctor_name ILIKE %s")
        params.append(f"%{doctor_q}%")
    where_sql = " AND ".join(clauses)
    with db_cursor() as (conn, cur):
        cur.execute(
            f"""
            SELECT visit_date::text, to_char(completed_at, 'HH24:MI') AS completed_time,
                   patient_name, patient_age, patient_gender, patient_phone, patient_disease,
                   doctor_name, doctor_specialization, diagnosis, prescription, lab_test, lab_result,
                   fee, paid, discharged, to_char(discharged_at, 'HH24:MI') AS discharged_time
            FROM daily_treatment_logs WHERE {where_sql} ORDER BY completed_at DESC
            """,
            tuple(params),
        )
        rows = cur.fetchall()
    buf = io.StringIO()
    if rows:
        writer = csv.DictWriter(buf, fieldnames=rows[0].keys())
        writer.writeheader()
        writer.writerows(rows)
    fname = f"daily-visits-{target_date or 'today'}.csv"
    return Response(buf.getvalue(), mimetype="text/csv", headers={"Content-Disposition": f"attachment; filename={fname}"})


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

    q_raw = request.args.get('q', '').strip()
    q = f"%{q_raw}%"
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
    cache_invalidate("doctors:")
    cache_invalidate("doctors:")
    return jsonify(row)


@app.route("/api/patients/<int:pid>/history")
@login_required(roles=["Admin", "Doctor", "Receptionist"])
def patient_history(pid):
    user = session["user"]
    conn = get_db()
    cur = conn.cursor()
    if user["role"] == "Doctor":
        cur.execute(
            "SELECT 1 FROM appointments WHERE patient_id = %s AND doctor_id = %s LIMIT 1",
            (pid, user.get("doctor_id")),
        )
        if not cur.fetchone():
            cur.close()
            conn.close()
            return jsonify({"error": "Forbidden: patient is not assigned to you"}), 403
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
    q_raw = request.args.get('q', '').strip()
    if not q_raw:
        cached = cache_get("doctors:all", ttl=30)
        if cached is not None:
            return jsonify(cached)
    conn = get_db()
    cur = conn.cursor()
    q = f"%{q_raw}%"
    cur.execute("""
        SELECT d.*, u.id AS user_id, COALESCE(u.is_active, TRUE) AS is_active,
               (lv.id IS NOT NULL) AS on_leave,
               lv.start_date::text AS leave_start,
               lv.end_date::text AS leave_end,
               (SELECT COUNT(*) FROM appointments a WHERE a.doctor_id = d.id AND a.appointment_date = CURRENT_DATE AND a.status != 'Cancelled') AS today_booked
        FROM doctors d
        LEFT JOIN users u ON u.doctor_id = d.id
        LEFT JOIN LATERAL (
            SELECT id, start_date, end_date
            FROM leave_requests
            WHERE doctor_id = d.id
              AND status = 'Approved'
              AND CURRENT_DATE BETWEEN start_date AND end_date
            ORDER BY id DESC
            LIMIT 1
        ) lv ON TRUE
        WHERE (u.status IS NULL OR u.status = 'Approved')
          AND (d.name ILIKE %s OR d.specialization ILIKE %s)
        ORDER BY d.specialization ASC, COALESCE(d.experience_years, 0) DESC, d.name ASC, d.id ASC
    """, (q, q))
    rows = cur.fetchall()
    cur.close()
    conn.close()
    if not q_raw:
        cache_set("doctors:all", rows)
    return jsonify(rows)


@app.route("/api/admin/doctors/<int:did>/experience", methods=["PATCH"])
@login_required(roles=["Admin"])
def update_doctor_experience(did):
    d = request.get_json(force=True)
    exp_years = max(0, int(d.get("experience_years") or 0))
    with db_cursor(commit=True) as (conn, cur):
        cur.execute("UPDATE doctors SET experience_years = %s WHERE id = %s RETURNING *", (exp_years, did))
        row = cur.fetchone()
        if not row:
            return jsonify({"error": "Doctor not found"}), 404
        cur.execute("UPDATE users SET experience_years = %s WHERE doctor_id = %s", (exp_years, did))
        log_audit(cur, session["user"]["username"], f"Updated experience for {row['name']} to {exp_years} yrs")
    return jsonify(row)


@app.route("/api/admin/doctors/<int:did>/schedule", methods=["PATCH"])
@login_required(roles=["Admin"])
def update_doctor_schedule(did):
    d = request.get_json(force=True)
    cap = max(1, min(200, int(d.get("daily_capacity") or 25)))
    slot = (d.get("shift_slot") or "Morning (09:00-14:00)").strip()
    days = (d.get("shift_days") or "Mon-Sat").strip()
    with db_cursor(commit=True) as (conn, cur):
        cur.execute(
            "UPDATE doctors SET daily_capacity = %s, shift_slot = %s, shift_days = %s WHERE id = %s RETURNING *",
            (cap, slot, days, did),
        )
        row = cur.fetchone()
        if not row:
            return jsonify({"error": "Doctor not found"}), 404
        log_audit(cur, session["user"]["username"], f"Updated schedule for {row['name']}: {slot} ({days}), cap {cap}/day")
    return jsonify(row)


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
    cache_invalidate("doctors:")
    cache_invalidate("doctors:")
    return jsonify(row)


def next_token_for_date(cur, appt_date):
    cur.execute("LOCK TABLE appointments IN SHARE ROW EXCLUSIVE MODE")
    cur.execute(
        "SELECT COALESCE(MAX(token_number), 0) + 1 AS nxt FROM appointments WHERE appointment_date = %s",
        (appt_date,),
    )
    return cur.fetchone()["nxt"]


@app.route("/api/appointments", methods=["GET", "POST"])
@login_required(roles=["Admin", "Receptionist"])
def appointments():
    conn = get_db()
    cur = conn.cursor()
    if request.method == "POST":
        d = request.get_json(force=True)
        pid = int(d["patient_id"])
        doc_id = int(d["doctor_id"]) if d.get("doctor_id") else None
        status = "Assigned" if doc_id else "Pending Routing"
        priority = "Serious" if d.get("priority") == "Serious" else "Normal"
        appt_date = d.get("appointment_date") or datetime.utcnow().strftime("%Y-%m-%d")
        token_num = next_token_for_date(cur, appt_date) if doc_id else None
        row = None
        if doc_id:
            cur.execute(
                "SELECT id FROM appointments WHERE patient_id = %s AND status = 'Pending Routing' ORDER BY id ASC LIMIT 1",
                (pid,),
            )
            pending_row = cur.fetchone()
            if pending_row:
                cur.execute(
                    """
                    UPDATE appointments
                    SET doctor_id = %s, appointment_date = %s, status = 'Assigned',
                        notes = COALESCE(NULLIF(%s, ''), notes),
                        token_number = %s, approved_at = NOW(), priority = %s
                    WHERE id = %s
                    RETURNING *
                    """,
                    (doc_id, appt_date, d.get("notes", ""), token_num, priority, pending_row["id"]),
                )
                row = cur.fetchone()
        if not row:
            cur.execute(
                "INSERT INTO appointments (patient_id, doctor_id, appointment_date, status, notes, fee, token_number, approved_at, priority) VALUES (%s, %s, %s, %s, %s, %s, %s, CASE WHEN %s IS NOT NULL THEN NOW() ELSE NULL END, %s) RETURNING *",
                (pid, doc_id, appt_date, status, d.get("notes", ""), parse_fee(d.get("fee"), 50.0), token_num, token_num, priority),
            )
            row = cur.fetchone()
        email_sent = False
        if doc_id and row:
            log_appointment_audit(
                cur,
                session["user"]["username"],
                f"Booked & routed appointment #{row['id']} (Token #{token_num})",
                row["id"],
                routed_by=session["user"]["username"],
            )
            cur.execute(
                """
                SELECT u.email, p.name AS patient_name, p.age AS patient_age, p.gender AS patient_gender,
                       p.phone AS patient_phone, p.disease, d.name AS doc_name, COALESCE(d.specialization, '') AS doc_spec
                FROM patients p
                LEFT JOIN users u ON u.patient_id = p.id
                LEFT JOIN doctors d ON d.id = %s
                WHERE p.id = %s
                """,
                (doc_id, pid),
            )
            info = cur.fetchone()
            if info and info.get("email"):
                disease_text = info.get("disease") or d.get("notes") or "General Checkup"
                email_sent = send_resend_email(
                    info["email"],
                    f"Anshinkan — Appointment Confirmed (Token #{token_num})",
                    f"Hello {info['patient_name']},\n\n"
                    f"Your appointment on {appt_date} has been confirmed.\n\n"
                    f"Token Number: #{token_num}\n"
                    f"Patient: {info['patient_name']} ({info['patient_age']} yrs, {info['patient_gender']}, {info.get('patient_phone') or 'N/A'})\n"
                    f"Disease / Symptoms: {disease_text}\n"
                    f"Assigned Doctor: {info['doc_name']} ({info['doc_spec']})\n\n"
                    f"— Anshinkan",
                )
        conn.commit()
        cur.close()
        conn.close()
        if doc_id and row:
            notify_queue_change()
            emit_n8n_event("appointment.routed", {
                "appointment_id": row["id"],
                "token_number": token_num,
                "doctor_id": doc_id,
                "appointment_date": str(appt_date),
                "routed_by": session["user"]["username"],
            })
        return jsonify({**row, "email_sent": email_sent}), 201

    q_raw = request.args.get('q', '').strip()
    q = f"%{q_raw}%"
    today_only = request.args.get("today") == "true"
    limit = min(int(request.args.get("limit", 200)), 500)
    offset = max(int(request.args.get("offset", 0)), 0)
    sql = """
        SELECT a.*, p.name AS patient_name, p.age AS patient_age, p.gender AS patient_gender,
               p.phone AS patient_phone, p.disease, COALESCE(d.name, 'Unassigned') AS doctor_name,
               COALESCE(d.specialization, '') AS doctor_specialization,
               (lv.id IS NOT NULL AND a.status IN ('Assigned', 'In Checkup')) AS doctor_on_leave,
               lv.start_date::text AS leave_start, lv.end_date::text AS leave_end
        FROM appointments a
        JOIN patients p ON a.patient_id = p.id
        LEFT JOIN doctors d ON a.doctor_id = d.id
        LEFT JOIN LATERAL (
            SELECT id, start_date, end_date
            FROM leave_requests
            WHERE doctor_id = a.doctor_id
              AND status = 'Approved'
              AND a.appointment_date BETWEEN start_date AND end_date
            LIMIT 1
        ) lv ON TRUE
        WHERE (p.name ILIKE %s OR COALESCE(d.name, '') ILIKE %s OR p.disease ILIKE %s)
    """
    if today_only:
        sql += " AND a.appointment_date = CURRENT_DATE"
    sql += " ORDER BY CASE WHEN a.status = 'Pending Routing' THEN 0 ELSE 1 END, CASE WHEN a.status = 'Pending Routing' AND a.priority = 'Serious' THEN 0 ELSE 1 END, CASE WHEN a.status = 'Pending Routing' THEN a.id ELSE NULL END ASC, a.appointment_date DESC, a.token_number ASC NULLS LAST, a.id DESC LIMIT %s OFFSET %s"
    cur.execute(sql, (q, q, q, limit, offset))
    rows = cur.fetchall()
    cur.close()
    conn.close()
    return jsonify(rows)


@app.route("/api/appointments/<int:aid>/route", methods=["PATCH"])
@login_required(roles=["Receptionist"])
def route_appointment(aid):
    d = request.get_json(force=True)
    doc_id = int(d["doctor_id"])
    with db_cursor(commit=True) as (conn, cur):
        cur.execute("SELECT id, appointment_date, token_number FROM appointments WHERE id = %s", (aid,))
        existing = cur.fetchone()
        if not existing:
            return jsonify({"error": "Appointment not found"}), 404
        cur.execute(
            """
            SELECT start_date::text AS start_date, end_date::text AS end_date
            FROM leave_requests
            WHERE doctor_id = %s AND status = 'Approved' AND %s BETWEEN start_date AND end_date
            LIMIT 1
            """,
            (doc_id, existing["appointment_date"]),
        )
        lv = cur.fetchone()
        if lv:
            return jsonify({"error": f"Doctor is on approved leave ({lv['start_date']} to {lv['end_date']}). Please choose another specialist."}), 400
        cur.execute("SELECT COALESCE(daily_capacity, 25) AS cap FROM doctors WHERE id = %s", (doc_id,))
        doc_row = cur.fetchone()
        cap = doc_row["cap"] if doc_row else 25
        cur.execute(
            "SELECT COUNT(*) AS cnt FROM appointments WHERE doctor_id = %s AND appointment_date = %s AND status != 'Cancelled' AND id != %s",
            (doc_id, existing["appointment_date"], aid),
        )
        cnt = cur.fetchone()["cnt"]
        if cnt >= cap:
            return jsonify({"error": f"Doctor has reached daily capacity ({cnt}/{cap}) for {existing['appointment_date']}."}), 400
        token_num = existing["token_number"]
        if token_num is None:
            token_num = next_token_for_date(cur, existing["appointment_date"])
        cur.execute(
            "UPDATE appointments SET doctor_id = %s, status = 'Assigned', token_number = %s, approved_at = COALESCE(approved_at, NOW()) WHERE id = %s RETURNING *",
            (doc_id, token_num, aid),
        )
        row = cur.fetchone()
        log_appointment_audit(
            cur,
            session["user"]["username"],
            f"Approved & routed appointment #{aid} (Token #{token_num})",
            aid,
            routed_by=session["user"]["username"],
        )
        try:
            cur.execute(
                """
                SELECT u.email, p.name AS patient_name, p.age AS patient_age, p.gender AS patient_gender,
                       p.phone AS patient_phone, p.disease, a.notes,
                       d.name AS doc_name, COALESCE(d.specialization, '') AS doc_spec
                FROM appointments a
                JOIN patients p ON p.id = a.patient_id
                LEFT JOIN users u ON u.patient_id = a.patient_id
                LEFT JOIN doctors d ON d.id = %s
                WHERE a.id = %s
                """,
                (doc_id, aid),
            )
            info = cur.fetchone()
            if info and info.get("email") and get_resend_key():
                disease_text = info.get("disease") or info.get("notes") or "General Checkup"
                requests.post(
                    "https://api.resend.com/emails",
                    headers={"Authorization": f"Bearer {get_resend_key()}", "Content-Type": "application/json"},
                    json={
                        "from": os.environ.get("RESEND_FROM", "Anshinkan <onboarding@resend.dev>"),
                        "to": [info["email"]],
                        "subject": f"Anshinkan — {'Doctor Updated' if existing.get('token_number') else 'Appointment Approved'} (Token #{token_num})",
                        "html": (
                            f"<p>Hello <strong>{info['patient_name']}</strong>,</p>"
                            f"<p>Your appointment on <strong>{existing['appointment_date']}</strong> has been approved.</p>"
                            f"<p>"
                            f"<strong>Approved Token Number:</strong> #{token_num}<br/>"
                            f"<strong>Patient Details:</strong> {info['patient_name']} ({info['patient_age']} yrs, {info['patient_gender']}, {info.get('patient_phone') or 'N/A'})<br/>"
                            f"<strong>Disease / Symptoms:</strong> {disease_text}<br/>"
                            f"<strong>Assigned Doctor:</strong> {info['doc_name']} ({info['doc_spec']})"
                            f"</p>"
                            f"<p>— Anshinkan</p>"
                        ),
                    },
                    timeout=5,
                )
        except Exception:
            pass
    notify_queue_change()
    emit_n8n_event("appointment.routed", {
        "appointment_id": aid,
        "token_number": token_num,
        "doctor_id": doc_id,
        "appointment_date": str(existing["appointment_date"]),
        "routed_by": session["user"]["username"],
    })
    return jsonify(row)


@app.route("/api/appointments/<int:aid>/priority", methods=["PATCH"])
@login_required(roles=["Admin", "Receptionist"])
def update_priority(aid):
    d = request.get_json(force=True)
    priority = "Serious" if d.get("priority") == "Serious" else "Normal"
    with db_cursor(commit=True) as (conn, cur):
        cur.execute("UPDATE appointments SET priority = %s WHERE id = %s RETURNING *", (priority, aid))
        row = cur.fetchone()
        if not row:
            return jsonify({"error": "Appointment not found"}), 404
    return jsonify(row)


@app.route("/api/appointments/<int:aid>/vitals", methods=["PATCH"])
@login_required(roles=["Admin", "Doctor", "Receptionist"])
def update_vitals(aid):
    d = request.get_json(force=True)
    vitals = (d.get("vitals") or "").strip()
    with db_cursor(commit=True) as (conn, cur):
        cur.execute("UPDATE appointments SET vitals = %s WHERE id = %s RETURNING *", (vitals, aid))
        row = cur.fetchone()
        if not row:
            return jsonify({"error": "Appointment not found"}), 404
    return jsonify(row)


@app.route("/api/appointments/<int:aid>/pay", methods=["PATCH"])
@login_required(roles=["Admin", "Receptionist"])
def pay_appointment(aid):
    d = request.get_json(force=True)
    c_fee = parse_fee(d.get("consultation_fee"), 50.0)
    l_fee = parse_fee(d.get("lab_fee"), 0.0)
    total = round(c_fee + l_fee, 2)
    receipt_no = f"RCP-{datetime.utcnow().strftime('%Y%m%d')}-{aid:04d}"
    conn = get_db()
    cur = conn.cursor()
    cur.execute(
        "UPDATE appointments SET paid = TRUE, consultation_fee = %s, lab_fee = %s, fee = %s, receipt_no = COALESCE(receipt_no, %s), paid_at = COALESCE(paid_at, NOW()) WHERE id = %s RETURNING *",
        (c_fee, l_fee, total, receipt_no, aid),
    )
    row = cur.fetchone()
    log_audit(cur, session["user"]["username"], f"Marked appointment #{aid} paid (${total:.2f})")
    conn.commit()
    cur.close()
    conn.close()
    cache_invalidate("doctors:")
    cache_invalidate("doctors:")
    return jsonify(row)


@app.route("/api/appointments/<int:aid>", methods=["PATCH"])
@login_required(roles=["Admin", "Doctor", "Receptionist"])
def update_appointment_status(aid):
    d = request.get_json(force=True)
    status = d.get("status")
    if status not in ("Pending Routing", "Assigned", "In Checkup", "Completed", "Cancelled"):
        return jsonify({"error": "Invalid status"}), 400
    conn = get_db()
    cur = conn.cursor()
    if session["user"]["role"] == "Doctor":
        cur.execute("UPDATE appointments SET status = %s WHERE id = %s AND doctor_id = %s RETURNING *",
                    (status, aid, session["user"].get("doctor_id")))
    else:
        cur.execute("UPDATE appointments SET status = %s WHERE id = %s RETURNING *", (status, aid))
    row = cur.fetchone()
    if status == "Completed" and row:
        record_daily_treatment_log(cur, aid)
    conn.commit()
    cur.close()
    conn.close()
    cache_invalidate("doctors:")
    cache_invalidate("doctors:")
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
        SELECT a.*, p.name AS patient_name, p.age, p.gender, p.disease, p.phone,
               p.allergies, p.blood_group,
               b.bed_number AS assigned_bed, b.ward AS assigned_ward
        FROM appointments a
        JOIN patients p ON a.patient_id = p.id
        LEFT JOIN beds b ON b.patient_id = a.patient_id
        WHERE a.doctor_id = %s
        ORDER BY CASE WHEN a.status = 'In Checkup' THEN 0 WHEN a.status = 'Assigned' THEN 1 ELSE 2 END,
                 a.appointment_date ASC, a.token_number ASC NULLS LAST, a.id ASC
    """, (did,))
    appts = cur.fetchall()
    cur.close()
    conn.close()
    current_appt = next((a for a in appts if a["status"] == "In Checkup"), None) or next((a for a in appts if a["status"] == "Assigned"), None)
    next_waiting = next((a for a in appts if a["status"] == "Assigned" and (not current_appt or a["id"] != current_appt["id"])), None)
    ext_records = []
    if current_appt:
        with db_cursor() as (_c2, cur2):
            cur2.execute(
                """
                SELECT id, hospital_name, visit_date::text AS visit_date, doctor_name,
                       record_type, amount_paid::float AS amount_paid, notes,
                       file_name, (LENGTH(COALESCE(file_data, '')) > 0) AS has_file
                FROM external_records
                WHERE patient_id = %s
                ORDER BY visit_date DESC, id DESC
                LIMIT 5
                """,
                (current_appt["patient_id"],),
            )
            ext_records = cur2.fetchall()
    return jsonify({
        "doctor": doc,
        "appointments": appts,
        "current_appt": current_appt,
        "next_waiting": next_waiting,
        "external_records": ext_records,
    })


@app.route("/api/doctor/appointments/<int:aid>/complete-next", methods=["POST"])
@login_required(roles=["Doctor"])
def complete_and_call_next(aid):
    did = session["user"].get("doctor_id")
    d = request.get_json(silent=True) or {}
    with db_cursor(commit=True) as (conn, cur):
        if any(k in d for k in ("diagnosis", "prescription", "lab_test", "lab_result")):
            cur.execute("""
                UPDATE appointments
                SET diagnosis = COALESCE(NULLIF(%s, ''), diagnosis),
                    prescription = COALESCE(NULLIF(%s, ''), prescription),
                    lab_test = COALESCE(NULLIF(%s, ''), lab_test),
                    lab_result = COALESCE(NULLIF(%s, ''), lab_result),
                    status = 'Completed'
                WHERE id = %s AND doctor_id = %s
                RETURNING id
            """, (d.get("diagnosis", ""), d.get("prescription", ""), d.get("lab_test", ""), d.get("lab_result", ""), aid, did))
        else:
            cur.execute("UPDATE appointments SET status = 'Completed' WHERE id = %s AND doctor_id = %s RETURNING id", (aid, did))
        if not cur.fetchone():
            return jsonify({"error": "Appointment not found"}), 404

        cur.execute("""
            SELECT a.id, p.name AS patient_name
            FROM appointments a JOIN patients p ON a.patient_id = p.id
            WHERE a.doctor_id = %s AND a.status = 'Assigned'
            ORDER BY a.appointment_date ASC, a.token_number ASC NULLS LAST, a.id ASC
            LIMIT 1
        """, (did,))
        nxt = cur.fetchone()
        if nxt:
            cur.execute("UPDATE appointments SET status = 'In Checkup' WHERE id = %s", (nxt["id"],))
            cur.execute("LOCK TABLE opd_queue IN EXCLUSIVE MODE")
            cur.execute("SELECT token, name FROM opd_queue ORDER BY id ASC")
            opd_rows = cur.fetchall()
            if opd_rows and opd_rows[0]["name"].lower() == nxt["patient_name"].lower():
                csv_q = ",".join(f"{r['token']}:{r['name']}" for r in opd_rows)
                res = run_c_engine("queue", ["dequeue", csv_q])
                cur.execute("DELETE FROM opd_queue")
                for item in res["result"]:
                    cur.execute("INSERT INTO opd_queue (token, name) VALUES (%s, %s)", (item["token"], item["name"]))
        log_appointment_audit(
            cur,
            session["user"]["username"],
            f"Completed appointment #{aid}" + (f" and called #{nxt['id']} ({nxt['patient_name']})" if nxt else ""),
            aid,
        )
        record_daily_treatment_log(cur, aid)
    notify_queue_change()
    return jsonify({"completed": aid, "next": nxt})


@app.route("/api/doctor/call-next", methods=["POST"])
@login_required(roles=["Doctor"])
def doctor_call_next():
    did = session["user"].get("doctor_id")
    with db_cursor(commit=True) as (conn, cur):
        cur.execute(
            "SELECT id FROM appointments WHERE doctor_id = %s AND status = 'In Checkup' LIMIT 1",
            (did,),
        )
        if cur.fetchone():
            return jsonify({"error": "A patient is already in checkup."}), 400
        cur.execute(
            """
            SELECT a.id, p.name AS patient_name
            FROM appointments a JOIN patients p ON a.patient_id = p.id
            WHERE a.doctor_id = %s AND a.status = 'Assigned'
            ORDER BY a.appointment_date ASC, a.token_number ASC NULLS LAST, a.id ASC
            LIMIT 1
            """,
            (did,),
        )
        nxt = cur.fetchone()
        if not nxt:
            return jsonify({"error": "No waiting patients assigned to you."}), 404
        cur.execute("UPDATE appointments SET status = 'In Checkup' WHERE id = %s", (nxt["id"],))
        log_appointment_audit(cur, session["user"]["username"], f"Called next patient #{nxt['id']} ({nxt['patient_name']})", nxt["id"])
    notify_queue_change()
    return jsonify({"called": nxt})


@app.route("/api/doctor/catalog", methods=["GET"])
@login_required(roles=["Doctor"])
def doctor_catalog():
    with db_cursor() as (conn, cur):
        cur.execute(
            "SELECT id, name, category, purpose, price_inr::float AS price_inr, quantity, unit FROM inventory_items WHERE quantity > 0 ORDER BY category ASC, name ASC"
        )
        rows = cur.fetchall()
    return jsonify(rows)


@app.route("/api/admin/daily-summary-email", methods=["POST"])
@login_required(roles=["Admin"])
def admin_daily_summary_email():
    with db_cursor() as (conn, cur):
        cur.execute(
            """
            SELECT COUNT(*) AS completed_cnt,
                   COALESCE(SUM(CASE WHEN paid THEN fee ELSE 0 END), 0)::float AS collected,
                   COUNT(*) FILTER (WHERE NOT paid) AS unpaid_cnt
            FROM daily_treatment_logs
            WHERE visit_date = CURRENT_DATE
            """
        )
        stats = cur.fetchone()
        cur.execute(
            """
            SELECT COUNT(*) AS total_beds,
                   COUNT(*) FILTER (WHERE status = 'Occupied') AS occupied_beds,
                   COUNT(*) FILTER (WHERE ward = 'ICU' AND status = 'Occupied') AS icu_occupied,
                   COUNT(*) FILTER (WHERE ward = 'ICU') AS icu_total
            FROM beds
            """
        )
        bed_stats = cur.fetchone()
        cur.execute("SELECT email, username FROM users WHERE role = 'Admin' AND is_active = TRUE")
        admins = cur.fetchall()
    sent = 0
    summary_text = (
        f"Anshinkan — End-of-Day Summary ({datetime.utcnow().strftime('%Y-%m-%d')})\n\n"
        f"Completed Checkups Today: {stats['completed_cnt']}\n"
        f"Revenue Collected Today: ₹{stats['collected']:.2f}\n"
        f"Unpaid Bills Today: {stats['unpaid_cnt']}\n"
        f"Total Bed Occupancy: {bed_stats['occupied_beds']}/{bed_stats['total_beds']}\n"
        f"ICU Occupancy: {bed_stats['icu_occupied']}/{bed_stats['icu_total']}\n\n"
        f"— Anshinkan"
    )
    for adm in admins:
        adm_email = adm.get("email") or (adm["username"] if "@" in (adm.get("username") or "") else None)
        if send_resend_email(adm_email, f"Anshinkan — Daily Summary ({datetime.utcnow().strftime('%Y-%m-%d')})", summary_text):
            sent += 1
    return jsonify({"sent": sent, "completed": stats["completed_cnt"], "collected": stats["collected"]})


@app.route("/api/doctor/appointments/<int:aid>/clinical", methods=["PATCH"])
@login_required(roles=["Doctor"])
def save_clinical_notes(aid):
    d = request.get_json(force=True)
    conn = get_db()
    cur = conn.cursor()
    lab_test = d.get("lab_test", "")
    lab_res = d.get("lab_result", "")
    rx_txt = d.get("prescription", "")
    lab_status = d.get("lab_status") or ("Report Ready" if lab_res else ("Ordered" if lab_test else "None"))
    pharm_status = d.get("pharmacy_status") or ("Prescribed" if rx_txt else "None")
    cur.execute("""
        UPDATE appointments
        SET diagnosis = %s, prescription = %s, lab_test = %s, lab_result = %s, follow_up_date = %s,
            lab_status = %s, pharmacy_status = %s, status = 'Completed'
        WHERE id = %s AND doctor_id = %s
        RETURNING *
    """, (d.get("diagnosis", ""), rx_txt, lab_test, lab_res, d.get("follow_up_date") or None, lab_status, pharm_status, aid, session["user"].get("doctor_id")))
    row = cur.fetchone()
    if row:
        record_daily_treatment_log(cur, aid)
    conn.commit()
    cur.close()
    conn.close()
    cache_invalidate("doctors:")
    cache_invalidate("doctors:")
    return jsonify(row)


@app.route("/api/appointments/<int:aid>/handoff", methods=["PATCH"])
@login_required(roles=["Admin", "Doctor", "Receptionist"])
def update_handoff_status(aid):
    d = request.get_json(force=True)
    lab_s = d.get("lab_status")
    pharm_s = d.get("pharmacy_status")
    if lab_s and lab_s not in ("None", "Ordered", "Sample Collected", "Report Ready"):
        return jsonify({"error": "Invalid lab status"}), 400
    if pharm_s and pharm_s not in ("None", "Prescribed", "Dispensed"):
        return jsonify({"error": "Invalid pharmacy status"}), 400
    with db_cursor(commit=True) as (conn, cur):
        cur.execute(
            """
            UPDATE appointments
            SET lab_status = COALESCE(%s, lab_status),
                pharmacy_status = COALESCE(%s, pharmacy_status)
            WHERE id = %s RETURNING id, lab_status, pharmacy_status
            """,
            (lab_s, pharm_s, aid),
        )
        row = cur.fetchone()
        if not row:
            return jsonify({"error": "Appointment not found"}), 404
    return jsonify(row)


@app.route("/api/doctor/appointments/<int:aid>/refer", methods=["POST"])
@login_required(roles=["Doctor"])
def refer_appointment(aid):
    d = request.get_json(force=True)
    target_spec = (d.get("target_specialization") or "").strip()
    reason = (d.get("reason") or "").strip()
    if not target_spec:
        return jsonify({"error": "Target specialization is required"}), 400
    did = session["user"].get("doctor_id")
    with db_cursor(commit=True) as (conn, cur):
        cur.execute("SELECT id, notes FROM appointments WHERE id = %s AND doctor_id = %s", (aid, did))
        cur_appt = cur.fetchone()
        if not cur_appt:
            return jsonify({"error": "Appointment not found"}), 404
        ref_note = f"[Referred to {target_spec}{': ' + reason if reason else ''}]"
        new_notes = f"{cur_appt.get('notes') or ''} {ref_note}".strip()
        cur.execute(
            "UPDATE appointments SET doctor_id = NULL, status = 'Pending Routing', notes = %s WHERE id = %s RETURNING *",
            (new_notes, aid),
        )
        row = cur.fetchone()
        log_audit(cur, session["user"]["username"], f"Referred appointment #{aid} to {target_spec}")
    return jsonify(row)


@app.route("/api/patient/appointments/<int:aid>/feedback", methods=["POST"])
@login_required(roles=["Patient"])
def submit_patient_feedback(aid):
    pid = session["user"].get("patient_id")
    d = request.get_json(force=True)
    rating = int(d.get("rating") or 0)
    comment = (d.get("comment") or "").strip()
    if rating < 1 or rating > 5:
        return jsonify({"error": "Rating must be between 1 and 5"}), 400
    with db_cursor(commit=True) as (conn, cur):
        cur.execute(
            "UPDATE appointments SET feedback_rating = %s, feedback_comment = %s WHERE id = %s AND patient_id = %s AND status = 'Completed' RETURNING id, feedback_rating, feedback_comment",
            (rating, comment, aid, pid),
        )
        row = cur.fetchone()
        if not row:
            return jsonify({"error": "Completed appointment not found"}), 404
    return jsonify(row)


@app.route("/api/admin/send-reminders", methods=["POST"])
@login_required(roles=["Admin"])
def send_followup_reminders():
    sent = 0
    with db_cursor(commit=True) as (conn, cur):
        cur.execute(
            """
            SELECT a.id, a.follow_up_date::text AS follow_up_date, a.prescription,
                   p.name AS patient_name, u.email, COALESCE(d.name, 'Your Doctor') AS doctor_name
            FROM appointments a
            JOIN patients p ON a.patient_id = p.id
            LEFT JOIN users u ON u.patient_id = a.patient_id
            LEFT JOIN doctors d ON a.doctor_id = d.id
            WHERE a.follow_up_date = CURRENT_DATE + INTERVAL '1 day'
              AND COALESCE(a.reminder_sent, FALSE) = FALSE
            """
        )
        due = cur.fetchall()
        key = get_resend_key()
        for r in due:
            if r.get("email") and key:
                try:
                    requests.post(
                        "https://api.resend.com/emails",
                        headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
                        json={
                            "from": os.environ.get("RESEND_FROM", "Anshinkan <onboarding@resend.dev>"),
                            "to": [r["email"]],
                            "subject": f"Anshinkan — Follow-Up Reminder for {r['follow_up_date']}",
                            "html": f"<p>Hello {r['patient_name']},</p><p>Reminder: you have a follow-up with <strong>{r['doctor_name']}</strong> tomorrow (<strong>{r['follow_up_date']}</strong>).</p>{'<p><strong>Prescription:</strong> ' + r['prescription'] + '</p>' if r.get('prescription') else ''}",
                        },
                        timeout=5,
                    )
                    sent += 1
                except Exception:
                    pass
            cur.execute("UPDATE appointments SET reminder_sent = TRUE WHERE id = %s", (r["id"],))
        log_audit(cur, session["user"]["username"], f"Processed {len(due)} follow-up reminders ({sent} emailed)")
    return jsonify({"checked": len(due), "sent": sent})


@app.route("/api/patient/family", methods=["GET", "POST"])
@login_required(roles=["Patient"])
def patient_family():
    uid = session["user"]["id"]
    if request.method == "POST":
        d = request.get_json(force=True)
        name = (d.get("name") or "").strip()
        rel = (d.get("relation") or "").strip()
        if not name or not rel:
            return jsonify({"error": "Name and relation are required"}), 400
        with db_cursor(commit=True) as (conn, cur):
            cur.execute(
                "INSERT INTO family_members (user_id, name, relation, age, gender, phone, blood_group, allergies) VALUES (%s, %s, %s, %s, %s, %s, %s, %s) RETURNING *",
                (uid, name, rel, parse_age(d.get("age") or 25), d.get("gender") or "Other", d.get("phone") or "", d.get("blood_group") or "", d.get("allergies") or ""),
            )
            row = cur.fetchone()
        return jsonify(row), 201
    with db_cursor() as (conn, cur):
        cur.execute("SELECT * FROM family_members WHERE user_id = %s ORDER BY id ASC", (uid,))
        rows = cur.fetchall()
    return jsonify(rows)


@app.route("/api/patient/external-records", methods=["GET", "POST"])
@login_required(roles=["Patient"])
def patient_external_records():
    pid = session["user"].get("patient_id")
    if request.method == "POST":
        d = request.get_json(force=True)
        hospital_name = (d.get("hospital_name") or "").strip()
        if not hospital_name:
            return jsonify({"error": "Hospital name is required"}), 400
        visit_date = (d.get("visit_date") or "").strip() or datetime.utcnow().strftime("%Y-%m-%d")
        doctor_name = (d.get("doctor_name") or "").strip()
        record_type = (d.get("record_type") or "Receipt").strip()
        amount_paid = parse_fee(d.get("amount_paid"), 0.0)
        notes = (d.get("notes") or "").strip()
        file_name = (d.get("file_name") or "").strip()[:200]
        file_data = d.get("file_data") or ""
        if len(file_data) > 3_000_000:
            return jsonify({"error": "Uploaded file is too large (max ~2 MB)"}), 400
        with db_cursor(commit=True) as (conn, cur):
            cur.execute(
                """
                INSERT INTO external_records (
                    patient_id, hospital_name, visit_date, doctor_name,
                    record_type, amount_paid, notes, file_name, file_data
                ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
                RETURNING id, hospital_name, visit_date::text AS visit_date, doctor_name,
                          record_type, amount_paid::float AS amount_paid, notes,
                          file_name, (LENGTH(COALESCE(file_data, '')) > 0) AS has_file
                """,
                (pid, hospital_name, visit_date, doctor_name, record_type, amount_paid, notes, file_name, file_data),
            )
            row = cur.fetchone()
        return jsonify(row), 201

    with db_cursor() as (conn, cur):
        cur.execute(
            """
            SELECT id, hospital_name, visit_date::text AS visit_date, doctor_name,
                   record_type, amount_paid::float AS amount_paid, notes,
                   file_name, (LENGTH(COALESCE(file_data, '')) > 0) AS has_file
            FROM external_records
            WHERE patient_id = %s
            ORDER BY visit_date DESC, id DESC
            """,
            (pid,),
        )
        rows = cur.fetchall()
    return jsonify(rows)


@app.route("/api/patient/external-records/<int:rid>", methods=["DELETE"])
@login_required(roles=["Patient"])
def delete_external_record(rid):
    pid = session["user"].get("patient_id")
    with db_cursor(commit=True) as (conn, cur):
        cur.execute("DELETE FROM external_records WHERE id = %s AND patient_id = %s RETURNING id", (rid, pid))
        if not cur.fetchone():
            return jsonify({"error": "Record not found"}), 404
    return jsonify({"deleted": rid})


@app.route("/api/patient/external-records/<int:rid>/file", methods=["GET"])
@login_required(roles=["Patient", "Doctor"])
def get_external_record_file(rid):
    user = session["user"]
    with db_cursor() as (conn, cur):
        if user["role"] == "Patient":
            cur.execute("SELECT file_name, file_data FROM external_records WHERE id = %s AND patient_id = %s", (rid, user.get("patient_id")))
        else:
            cur.execute(
                """
                SELECT er.file_name, er.file_data
                FROM external_records er
                WHERE er.id = %s
                  AND EXISTS (
                    SELECT 1 FROM appointments a
                    WHERE a.patient_id = er.patient_id AND a.doctor_id = %s
                  )
                """,
                (rid, user.get("doctor_id")),
            )
        row = cur.fetchone()
    if not row or not row.get("file_data"):
        return jsonify({"error": "File not found"}), 404
    return jsonify({"file_name": row["file_name"], "file_data": row["file_data"]})


@app.route("/queue-display")
def queue_display_page():
    spa = serve_spa()
    if spa:
        return spa
    return render_template("queue_display.html")


@app.route("/api/queue-stream")
def queue_stream():
    def generate():
        last_v = -1
        try:
            while True:
                changed = False
                with _QUEUE_COND:
                    if _QUEUE_VERSION == last_v:
                        _QUEUE_COND.wait(timeout=15)
                    if _QUEUE_VERSION != last_v:
                        last_v = _QUEUE_VERSION
                        changed = True
                if changed:
                    yield f"data: {json.dumps({'v': last_v})}\n\n"
                else:
                    yield ": keepalive\n\n"
        except GeneratorExit:
            return
    return Response(generate(), mimetype="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@app.route("/api/queue-display")
def queue_display_api():
    with db_cursor() as (conn, cur):
        cur.execute(
            """
            SELECT a.token_number, a.status, p.name AS patient_name,
                   COALESCE(d.name, 'Unassigned') AS doctor_name,
                   COALESCE(d.specialization, '') AS specialization
            FROM appointments a
            JOIN patients p ON a.patient_id = p.id
            LEFT JOIN doctors d ON a.doctor_id = d.id
            WHERE a.appointment_date = CURRENT_DATE
              AND a.status IN ('In Checkup', 'Assigned')
              AND a.token_number IS NOT NULL
            ORDER BY CASE WHEN a.status = 'In Checkup' THEN 0 ELSE 1 END, a.token_number ASC
            LIMIT 25
            """
        )
        appts = cur.fetchall()
        cur.execute("SELECT token, name FROM opd_queue ORDER BY id ASC LIMIT 10")
        opd = cur.fetchall()
    return jsonify({"appointments": appts, "opd": opd})


@app.route("/api/patient/me", methods=["GET", "POST"])
@login_required(roles=["Patient"])
def patient_me():
    pid = session["user"].get("patient_id")
    conn = get_db()
    cur = conn.cursor()
    if request.method == "POST":
        d = request.get_json(force=True)
        fm_id = int(d["family_member_id"]) if d.get("family_member_id") else None
        cur.execute("SELECT * FROM patients WHERE id = %s", (pid,))
        cur_pat = cur.fetchone()
        if cur_pat and not fm_id:
            new_name = (d.get("name") or cur_pat["name"]).strip()
            new_age = parse_age(d["age"]) if d.get("age") not in (None, "") else cur_pat["age"]
            new_gender = d.get("gender") or cur_pat["gender"]
            new_phone = d.get("phone") if d.get("phone") is not None else (cur_pat.get("phone") or "")
            new_blood = d.get("blood_group") if d.get("blood_group") is not None else (cur_pat.get("blood_group") or "")
            new_allergies = d.get("allergies") if d.get("allergies") is not None else (cur_pat.get("allergies") or "")
            new_disease = (d.get("disease") or cur_pat["disease"] or d.get("notes") or "General Consultation").strip()
            cur.execute(
                "UPDATE patients SET name=%s, age=%s, gender=%s, phone=%s, blood_group=%s, allergies=%s, disease=%s WHERE id=%s",
                (new_name, new_age, new_gender, new_phone, new_blood, new_allergies, new_disease, pid),
            )
            cur.execute("UPDATE users SET full_name=%s, phone=%s WHERE patient_id=%s", (new_name, new_phone, pid))
            session["user"]["full_name"] = new_name
            session.modified = True
        cur.execute(
            "INSERT INTO appointments (patient_id, family_member_id, doctor_id, appointment_date, status, notes) VALUES (%s, %s, NULL, %s, 'Pending Routing', %s) RETURNING *",
            (pid, fm_id, d.get("appointment_date"), d.get("notes", "")),
        )
        row = cur.fetchone()
        conn.commit()
        cur.close()
        conn.close()
        return jsonify(row), 201

    cur.execute("SELECT * FROM patients WHERE id = %s", (pid,))
    patient = cur.fetchone()
    cur.execute("SELECT * FROM family_members WHERE user_id = %s ORDER BY id ASC", (session["user"]["id"],))
    family = cur.fetchall()
    cur.execute("""
        SELECT a.*, COALESCE(d.name, 'Awaiting Receptionist Approval') AS doctor_name,
               COALESCE(d.specialization, '—') AS specialization,
               fm.name AS family_member_name, fm.relation AS family_relation,
               EXISTS(
                   SELECT 1 FROM leave_requests lv
                   WHERE lv.doctor_id = a.doctor_id
                     AND lv.status = 'Approved'
                     AND a.status IN ('Assigned', 'In Checkup')
                     AND a.appointment_date BETWEEN lv.start_date AND lv.end_date
               ) AS doctor_on_leave
        FROM appointments a
        LEFT JOIN doctors d ON a.doctor_id = d.id
        LEFT JOIN family_members fm ON a.family_member_id = fm.id
        WHERE a.patient_id = %s
        ORDER BY a.appointment_date DESC, a.id DESC
    """, (pid,))
    appts = cur.fetchall()
    for a in appts:
        if a.get("token_number") is not None and a["status"] in ("Assigned", "In Checkup"):
            cur.execute(
                """
                SELECT COUNT(*) AS cnt FROM appointments
                WHERE appointment_date = %s
                  AND status IN ('Assigned', 'In Checkup')
                  AND token_number IS NOT NULL
                  AND token_number < %s
                """,
                (a["appointment_date"], a["token_number"]),
            )
            a["ahead_count"] = cur.fetchone()["cnt"]
        else:
            a["ahead_count"] = None
    cur.execute("SELECT token, name FROM opd_queue ORDER BY id ASC")
    opd_rows = cur.fetchall()
    opd_pos = next(({"token": r["token"], "ahead": idx} for idx, r in enumerate(opd_rows) if patient and r["name"].lower() == patient["name"].lower()), None)
    cur.execute("SELECT bed_number, ward FROM beds WHERE patient_id = %s LIMIT 1", (pid,))
    assigned_bed = cur.fetchone()
    cur.close()
    conn.close()
    return jsonify({"patient": patient, "family": family, "appointments": appts, "opd_status": opd_pos, "assigned_bed": assigned_bed})


@app.route("/api/patient/profile", methods=["PUT"])
@login_required(roles=["Patient"])
def update_patient_profile():
    pid = session["user"].get("patient_id")
    d = request.get_json(force=True)
    conn = get_db()
    cur = conn.cursor()
    cur.execute(
        "UPDATE patients SET age=%s, phone=%s, disease=%s WHERE id=%s RETURNING *",
        (parse_age(d["age"]), d.get("phone", ""), d.get("disease", ""), pid),
    )
    row = cur.fetchone()
    conn.commit()
    cur.close()
    conn.close()
    cache_invalidate("doctors:")
    cache_invalidate("doctors:")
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
    cache_invalidate("doctors:")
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
    cache_invalidate("doctors:")
    return jsonify(row or {"error": "Cannot reschedule this appointment"}), 200 if row else 400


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
        appt_row = None
        if d.get("doctor_id"):
            doc_id = int(d["doctor_id"])
            today_str = datetime.utcnow().strftime("%Y-%m-%d")
            appt_tok = next_token_for_date(cur, today_str)
            priority = "Serious" if d.get("priority") == "Serious" else "Normal"
            cur.execute(
                "INSERT INTO appointments (patient_id, doctor_id, appointment_date, status, notes, token_number, approved_at, priority) VALUES (%s, %s, %s, 'Assigned', %s, %s, NOW(), %s) RETURNING *",
                (patient["id"], doc_id, today_str, f"Walk-in: {d['disease']}", appt_tok, priority),
            )
            appt_row = cur.fetchone()
        log_audit(cur, session["user"]["username"], f"Walk-in check-in + OPD Token #{next_token} for {name}")
    return jsonify({"patient": patient, "token": next_token, "opd": res, "appointment": appt_row}), 201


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
    cur.execute("SELECT COUNT(*) AS count FROM leave_requests WHERE status = 'Pending'")
    pending_leaves = cur.fetchone()["count"]
    cur.execute("SELECT COUNT(*) AS count FROM emergency_queue")
    emergency_count = cur.fetchone()["count"]
    cur.execute("SELECT COALESCE(SUM(fee), 0)::float AS total FROM appointments WHERE paid = TRUE")
    total_revenue = cur.fetchone()["total"]
    cur.execute("SELECT COALESCE(SUM(CASE WHEN paid THEN 1 ELSE 0 END), 0) AS paid_count, COALESCE(SUM(CASE WHEN NOT paid THEN 1 ELSE 0 END), 0) AS unpaid_count FROM appointments")
    billing_split = cur.fetchone()
    cur.execute("SELECT COUNT(*) AS count FROM beds WHERE status = 'Occupied'")
    occupied_beds = cur.fetchone()["count"]
    cur.execute("SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN status = 'Occupied' THEN 1 ELSE 0 END), 0) AS occupied, COALESCE(SUM(CASE WHEN status = 'Cleaning' THEN 1 ELSE 0 END), 0) AS cleaning, COALESCE(SUM(CASE WHEN status = 'Available' THEN 1 ELSE 0 END), 0) AS available, COALESCE(SUM(CASE WHEN ward = 'ICU' THEN 1 ELSE 0 END), 0) AS icu_total, COALESCE(SUM(CASE WHEN ward = 'ICU' AND status = 'Occupied' THEN 1 ELSE 0 END), 0) AS icu_occupied FROM beds")
    bed_util = cur.fetchone()
    cur.execute("SELECT COALESCE(SUM(CASE WHEN status = 'Approved' THEN 1 ELSE 0 END), 0) AS approved, COALESCE(SUM(CASE WHEN status = 'Pending' THEN 1 ELSE 0 END), 0) AS pending, COALESCE(SUM(CASE WHEN status = 'Rejected' THEN 1 ELSE 0 END), 0) AS rejected FROM leave_requests WHERE date_trunc('month', start_date) = date_trunc('month', CURRENT_DATE)")
    monthly_leaves = cur.fetchone()
    cur.execute("SELECT COUNT(*) AS count FROM inventory_items WHERE quantity <= min_threshold")
    low_stock_count = cur.fetchone()["count"]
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
        "pending_leaves": pending_leaves,
        "low_stock_count": low_stock_count,
        "emergency_count": emergency_count,
        "total_revenue": total_revenue,
        "billing_split": {"paid": billing_split["paid_count"], "unpaid": billing_split["unpaid_count"]},
        "occupied_beds": occupied_beds,
        "bed_utilization": bed_util,
        "monthly_leaves": monthly_leaves,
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
    if action == "push":
        emit_n8n_event("emergency.admitted", {
            "patient_name": d.get("name", "Patient"),
            "priority": d.get("priority", 5),
            "admitted_by": session["user"]["username"],
        })
    return jsonify(res)


@app.route("/api/admin/n8n/status", methods=["GET"])
@login_required(roles=["Admin"])
def admin_n8n_status():
    return jsonify({
        "webhook_configured": bool((os.environ.get("N8N_WEBHOOK_URL") or "").strip()),
        "secret_configured": bool((os.environ.get("N8N_WEBHOOK_SECRET") or "").strip()),
        "api_key_configured": bool((os.environ.get("N8N_API_KEY") or "").strip()),
        "endpoints": [
            "/api/automation/daily-summary",
            "/api/automation/upcoming-appointments",
            "/api/automation/low-stock",
        ],
    })


@app.route("/api/admin/n8n/test", methods=["POST"])
@login_required(roles=["Admin"])
def admin_n8n_test():
    if not (os.environ.get("N8N_WEBHOOK_URL") or "").strip():
        return jsonify({"error": "N8N_WEBHOOK_URL is not configured in environment variables"}), 400
    emit_n8n_event("test", {
        "triggered_by": session["user"]["username"],
        "message": "Anshinkan n8n webhook test",
    })
    return jsonify({"ok": True, "message": "Test event dispatched to n8n webhook."})


@app.route("/api/automation/daily-summary", methods=["GET"])
@require_automation_key
def automation_daily_summary():
    with db_cursor() as (conn, cur):
        cur.execute(
            """
            SELECT COUNT(*) AS completed_cnt,
                   COALESCE(SUM(CASE WHEN paid THEN fee ELSE 0 END), 0)::float AS collected,
                   COUNT(*) FILTER (WHERE NOT paid) AS unpaid_cnt
            FROM daily_treatment_logs
            WHERE visit_date = CURRENT_DATE
            """
        )
        stats = cur.fetchone()
        cur.execute(
            """
            SELECT COUNT(*) AS total_beds,
                   COUNT(*) FILTER (WHERE status = 'Occupied') AS occupied_beds,
                   COUNT(*) FILTER (WHERE ward = 'ICU' AND status = 'Occupied') AS icu_occupied,
                   COUNT(*) FILTER (WHERE ward = 'ICU') AS icu_total
            FROM beds
            """
        )
        beds = cur.fetchone()
    return jsonify({"date": datetime.utcnow().strftime("%Y-%m-%d"), "currency": "INR", **stats, **beds})


@app.route("/api/automation/upcoming-appointments", methods=["GET"])
@require_automation_key
def automation_upcoming_appointments():
    with db_cursor() as (conn, cur):
        cur.execute(
            """
            SELECT a.id, a.appointment_date::text AS appointment_date, a.token_number, a.status,
                   p.name AS patient_name, p.phone AS patient_phone, u.email AS patient_email,
                   COALESCE(d.name, 'Unassigned') AS doctor_name, COALESCE(d.specialization, '') AS specialization
            FROM appointments a
            JOIN patients p ON p.id = a.patient_id
            LEFT JOIN users u ON u.patient_id = a.patient_id
            LEFT JOIN doctors d ON d.id = a.doctor_id
            WHERE a.appointment_date IN (CURRENT_DATE, CURRENT_DATE + INTERVAL '1 day')
              AND a.status IN ('Assigned', 'Pending Routing')
            ORDER BY a.appointment_date ASC, a.token_number ASC NULLS LAST
            """
        )
        rows = cur.fetchall()
    return jsonify(rows)


@app.route("/api/automation/low-stock", methods=["GET"])
@require_automation_key
def automation_low_stock():
    threshold = max(1, min(100, int(request.args.get("threshold", 10))))
    with db_cursor() as (conn, cur):
        cur.execute(
            """
            SELECT id, name, category, quantity, price_inr::float AS price_inr, unit
            FROM inventory_items
            WHERE quantity <= %s
            ORDER BY quantity ASC, name ASC
            """,
            (threshold,),
        )
        rows = cur.fetchall()
    return jsonify(rows)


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
