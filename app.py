import json
import os
import subprocess
from functools import wraps
from flask import Flask, jsonify, render_template, request, session
import psycopg2
from psycopg2.extras import RealDictCursor
from werkzeug.security import check_password_hash, generate_password_hash

app = Flask(__name__)
app.secret_key = os.environ.get("SECRET_KEY", "dev-hospital-secret-key")

DATABASE_URL = os.environ.get("DATABASE_URL")
C_BINARY = os.path.join(os.path.dirname(__file__), "hospital.exe" if os.name == "nt" else "hospital")


def get_db():
    if not DATABASE_URL:
        raise RuntimeError("DATABASE_URL environment variable is not set")
    return psycopg2.connect(DATABASE_URL, cursor_factory=RealDictCursor)


def init_db():
    if not DATABASE_URL:
        return
    conn = get_db()
    cur = conn.cursor()
    cur.execute("""
        CREATE TABLE IF NOT EXISTS users (
            id SERIAL PRIMARY KEY,
            username VARCHAR(64) UNIQUE NOT NULL,
            password_hash TEXT NOT NULL,
            role VARCHAR(32) NOT NULL
        );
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
        CREATE TABLE IF NOT EXISTS appointments (
            id SERIAL PRIMARY KEY,
            patient_id INT REFERENCES patients(id) ON DELETE CASCADE,
            doctor_id INT REFERENCES doctors(id) ON DELETE CASCADE,
            appointment_date DATE NOT NULL DEFAULT CURRENT_DATE,
            status VARCHAR(32) DEFAULT 'Scheduled',
            notes TEXT
        );
    """)
    default_users = [
        ("admin", "admin123", "Admin"),
        ("doctor", "doctor123", "Doctor"),
        ("receptionist", "recep123", "Receptionist"),
    ]
    for username, pwd, role in default_users:
        cur.execute(
            "INSERT INTO users (username, password_hash, role) VALUES (%s, %s, %s) ON CONFLICT (username) DO NOTHING",
            (username, generate_password_hash(pwd), role),
        )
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


@app.route("/")
def index():
    return render_template("index.html")


@app.route("/api/login", methods=["POST"])
def login():
    data = request.get_json(force=True)
    username = data.get("username", "").strip()
    password = data.get("password", "")
    conn = get_db()
    cur = conn.cursor()
    cur.execute("SELECT id, username, password_hash, role FROM users WHERE username = %s", (username,))
    user = cur.fetchone()
    cur.close()
    conn.close()
    if not user or not check_password_hash(user["password_hash"], password):
        return jsonify({"error": "Invalid credentials"}), 401
    session["user"] = {"id": user["id"], "username": user["username"], "role": user["role"]}
    return jsonify({"user": session["user"]})


@app.route("/api/logout", methods=["POST"])
def logout():
    session.pop("user", None)
    return jsonify({"ok": True})


@app.route("/api/me")
def me():
    return jsonify({"user": session.get("user")})


@app.route("/api/patients", methods=["GET", "POST"])
@login_required()
def patients():
    conn = get_db()
    cur = conn.cursor()
    if request.method == "POST":
        d = request.get_json(force=True)
        cur.execute(
            "INSERT INTO patients (name, age, gender, disease, phone) VALUES (%s, %s, %s, %s, %s) RETURNING *",
            (d["name"], int(d["age"]), d["gender"], d["disease"], d.get("phone", "")),
        )
        row = cur.fetchone()
        conn.commit()
        cur.close()
        conn.close()
        return jsonify(row), 201

    q = f"%{request.args.get('q', '').strip()}%"
    cur.execute(
        "SELECT * FROM patients WHERE name ILIKE %s OR disease ILIKE %s ORDER BY id DESC",
        (q, q),
    )
    rows = cur.fetchall()
    cur.close()
    conn.close()
    return jsonify(rows)


@app.route("/api/patients/<int:pid>", methods=["DELETE"])
@login_required(roles=["Admin", "Receptionist"])
def delete_patient(pid):
    conn = get_db()
    cur = conn.cursor()
    cur.execute("DELETE FROM patients WHERE id = %s", (pid,))
    conn.commit()
    cur.close()
    conn.close()
    return jsonify({"deleted": pid})


@app.route("/api/doctors", methods=["GET", "POST"])
@login_required()
def doctors():
    conn = get_db()
    cur = conn.cursor()
    if request.method == "POST":
        d = request.get_json(force=True)
        cur.execute(
            "INSERT INTO doctors (name, specialization, phone) VALUES (%s, %s, %s) RETURNING *",
            (d["name"], d["specialization"], d.get("phone", "")),
        )
        row = cur.fetchone()
        conn.commit()
        cur.close()
        conn.close()
        return jsonify(row), 201

    q = f"%{request.args.get('q', '').strip()}%"
    cur.execute(
        "SELECT * FROM doctors WHERE name ILIKE %s OR specialization ILIKE %s ORDER BY id DESC",
        (q, q),
    )
    rows = cur.fetchall()
    cur.close()
    conn.close()
    return jsonify(rows)


@app.route("/api/appointments", methods=["GET", "POST"])
@login_required()
def appointments():
    conn = get_db()
    cur = conn.cursor()
    if request.method == "POST":
        d = request.get_json(force=True)
        cur.execute(
            "INSERT INTO appointments (patient_id, doctor_id, appointment_date, notes) VALUES (%s, %s, %s, %s) RETURNING *",
            (int(d["patient_id"]), int(d["doctor_id"]), d.get("appointment_date"), d.get("notes", "")),
        )
        row = cur.fetchone()
        conn.commit()
        cur.close()
        conn.close()
        return jsonify(row), 201

    q = f"%{request.args.get('q', '').strip()}%"
    today_only = request.args.get("today") == "true"
    sql = """
        SELECT a.*, p.name AS patient_name, p.disease, d.name AS doctor_name
        FROM appointments a
        JOIN patients p ON a.patient_id = p.id
        JOIN doctors d ON a.doctor_id = d.id
        WHERE (p.name ILIKE %s OR d.name ILIKE %s OR p.disease ILIKE %s)
    """
    if today_only:
        sql += " AND a.appointment_date = CURRENT_DATE"
    sql += " ORDER BY a.appointment_date DESC, a.id DESC"
    cur.execute(sql, (q, q, q))
    rows = cur.fetchall()
    cur.close()
    conn.close()
    return jsonify(rows)


@app.route("/api/dashboard")
@login_required()
def dashboard():
    conn = get_db()
    cur = conn.cursor()
    cur.execute("SELECT COUNT(*) AS count FROM doctors")
    doctors_count = cur.fetchone()["count"]
    cur.execute("SELECT COUNT(*) AS count FROM appointments WHERE appointment_date = CURRENT_DATE")
    today_appts = cur.fetchone()["count"]
    cur.execute("SELECT created_at::text AS day, COUNT(*) AS count FROM patients GROUP BY created_at ORDER BY created_at DESC LIMIT 7")
    patients_per_day = cur.fetchall()
    cur.execute("SELECT disease, COUNT(*) AS count FROM patients GROUP BY disease ORDER BY count DESC LIMIT 6")
    common_diseases = cur.fetchall()
    cur.close()
    conn.close()
    return jsonify({
        "doctors_count": doctors_count,
        "today_appointments": today_appts,
        "patients_per_day": list(reversed(patients_per_day)),
        "common_diseases": common_diseases,
    })


@app.route("/api/dsa/<op>", methods=["POST"])
@login_required()
def run_dsa(op):
    data = request.get_json(force=True)
    args = [C_BINARY, op] + [str(a) for a in data.get("args", [])]
    proc = subprocess.run(args, capture_output=True, text=True, timeout=5)
    if proc.returncode != 0:
        return jsonify({"error": proc.stderr or "C binary execution failed"}), 500
    return jsonify(json.loads(proc.stdout))


if __name__ == "__main__":
    init_db()
    app.run(host="0.0.0.0", port=int(os.environ.get("PORT", 5000)), debug=True)
else:
    try:
        init_db()
    except Exception as exc:
        print(f"DB init skipped on import: {exc}")
