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
app.config["SESSION_COOKIE_HTTPONLY"] = True
app.config["SESSION_COOKIE_SAMESITE"] = "Lax"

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


def run_c_engine(op, args):
    cmd = [C_BINARY, op] + [str(a) for a in args]
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=5)
    if proc.returncode != 0:
        raise RuntimeError(proc.stderr or "C binary execution failed")
    return json.loads(proc.stdout)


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


@app.route("/api/users", methods=["GET", "POST"])
@login_required(roles=["Admin"])
def users():
    conn = get_db()
    cur = conn.cursor()
    if request.method == "POST":
        d = request.get_json(force=True)
        username = d["username"].strip()
        role = d["role"]
        if role not in ("Admin", "Doctor", "Receptionist"):
            return jsonify({"error": "Invalid role"}), 400
        try:
            cur.execute(
                "INSERT INTO users (username, password_hash, role) VALUES (%s, %s, %s) RETURNING id, username, role",
                (username, generate_password_hash(d["password"]), role),
            )
            row = cur.fetchone()
            conn.commit()
        except psycopg2.IntegrityError:
            conn.rollback()
            cur.close()
            conn.close()
            return jsonify({"error": "Username already exists"}), 409
        cur.close()
        conn.close()
        return jsonify(row), 201

    cur.execute("SELECT id, username, role FROM users ORDER BY id ASC")
    rows = cur.fetchall()
    cur.close()
    conn.close()
    return jsonify(rows)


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


@app.route("/api/patients/<int:pid>", methods=["PUT", "DELETE"])
@login_required()
def modify_patient(pid):
    conn = get_db()
    cur = conn.cursor()
    if request.method == "DELETE":
        if session["user"]["role"] not in ("Admin", "Receptionist"):
            cur.close()
            conn.close()
            return jsonify({"error": "Insufficient permissions"}), 403
        cur.execute("DELETE FROM patients WHERE id = %s", (pid,))
        conn.commit()
        cur.close()
        conn.close()
        return jsonify({"deleted": pid})

    d = request.get_json(force=True)
    cur.execute(
        "UPDATE patients SET name=%s, age=%s, gender=%s, disease=%s, phone=%s WHERE id=%s RETURNING *",
        (d["name"], int(d["age"]), d["gender"], d["disease"], d.get("phone", ""), pid),
    )
    row = cur.fetchone()
    conn.commit()
    cur.close()
    conn.close()
    return jsonify(row)


@app.route("/api/patients/<int:pid>/history")
@login_required()
def patient_history(pid):
    conn = get_db()
    cur = conn.cursor()
    cur.execute("""
        SELECT a.id, a.appointment_date, a.status, a.notes, d.name AS doctor_name, d.specialization
        FROM appointments a
        JOIN doctors d ON a.doctor_id = d.id
        WHERE a.patient_id = %s
        ORDER BY a.appointment_date DESC, a.id DESC
    """, (pid,))
    rows = cur.fetchall()
    cur.close()
    conn.close()
    return jsonify(rows)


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


@app.route("/api/doctors/<int:did>/availability", methods=["PATCH"])
@login_required()
def toggle_doctor_availability(did):
    conn = get_db()
    cur = conn.cursor()
    cur.execute("UPDATE doctors SET available = NOT available WHERE id = %s RETURNING *", (did,))
    row = cur.fetchone()
    conn.commit()
    cur.close()
    conn.close()
    return jsonify(row)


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


@app.route("/api/appointments/<int:aid>", methods=["PATCH"])
@login_required()
def update_appointment_status(aid):
    d = request.get_json(force=True)
    status = d.get("status")
    if status not in ("Scheduled", "Completed", "Cancelled"):
        return jsonify({"error": "Invalid status"}), 400
    conn = get_db()
    cur = conn.cursor()
    cur.execute("UPDATE appointments SET status = %s WHERE id = %s RETURNING *", (status, aid))
    row = cur.fetchone()
    conn.commit()
    cur.close()
    conn.close()
    return jsonify(row)


@app.route("/api/dashboard")
@login_required()
def dashboard():
    conn = get_db()
    cur = conn.cursor()
    cur.execute("SELECT COUNT(*) AS count FROM patients")
    patients_count = cur.fetchone()["count"]
    cur.execute("SELECT COUNT(*) AS count FROM doctors")
    doctors_count = cur.fetchone()["count"]
    cur.execute("SELECT COUNT(*) AS count FROM appointments WHERE appointment_date = CURRENT_DATE")
    today_appts = cur.fetchone()["count"]
    cur.execute("SELECT COUNT(*) AS count FROM emergency_queue")
    emergency_count = cur.fetchone()["count"]
    cur.execute("SELECT created_at::text AS day, COUNT(*) AS count FROM patients GROUP BY created_at ORDER BY created_at DESC LIMIT 7")
    patients_per_day = cur.fetchall()
    cur.execute("SELECT disease, COUNT(*) AS count FROM patients GROUP BY disease ORDER BY count DESC LIMIT 6")
    common_diseases = cur.fetchall()
    cur.close()
    conn.close()
    return jsonify({
        "patients_count": patients_count,
        "doctors_count": doctors_count,
        "today_appointments": today_appts,
        "emergency_count": emergency_count,
        "patients_per_day": list(reversed(patients_per_day)),
        "common_diseases": common_diseases,
    })


@app.route("/api/queues/emergency", methods=["GET", "POST"])
@login_required()
def emergency_queue_api():
    conn = get_db()
    cur = conn.cursor()
    cur.execute("SELECT priority, name FROM emergency_queue ORDER BY id ASC")
    rows = cur.fetchall()
    csv = ",".join(f"{r['priority']}:{r['name']}" for r in rows)

    if request.method == "GET":
        cur.close()
        conn.close()
        return jsonify({"steps": [], "result": rows})

    d = request.get_json(force=True)
    action = d.get("action", "list")
    args = [action, csv]
    if action == "push":
        args.extend([int(d.get("priority", 5)), d.get("name", "Patient").replace(",", " ").replace(":", " ")])

    res = run_c_engine("heap", args)
    cur.execute("DELETE FROM emergency_queue")
    for item in res["result"]:
        cur.execute("INSERT INTO emergency_queue (priority, name) VALUES (%s, %s)", (item["priority"], item["name"]))
    conn.commit()
    cur.close()
    conn.close()
    return jsonify(res)


@app.route("/api/queues/opd", methods=["GET", "POST"])
@login_required()
def opd_queue_api():
    conn = get_db()
    cur = conn.cursor()
    cur.execute("SELECT token, name FROM opd_queue ORDER BY id ASC")
    rows = cur.fetchall()
    csv = ",".join(f"{r['token']}:{r['name']}" for r in rows)

    if request.method == "GET":
        cur.close()
        conn.close()
        return jsonify({"steps": [], "result": rows})

    d = request.get_json(force=True)
    action = d.get("action", "list")
    args = [action, csv]
    if action == "enqueue":
        next_token = (max((r["token"] for r in rows), default=100) + 1)
        args.extend([next_token, d.get("name", "Patient").replace(",", " ").replace(":", " ")])

    res = run_c_engine("queue", args)
    cur.execute("DELETE FROM opd_queue")
    for item in res["result"]:
        cur.execute("INSERT INTO opd_queue (token, name) VALUES (%s, %s)", (item["token"], item["name"]))
    conn.commit()
    cur.close()
    conn.close()
    return jsonify(res)


@app.route("/api/dsa/<op>", methods=["POST"])
@login_required()
def run_dsa(op):
    data = request.get_json(force=True)
    return jsonify(run_c_engine(op, data.get("args", [])))


if __name__ == "__main__":
    init_db()
    app.run(host="0.0.0.0", port=int(os.environ.get("PORT", 5000)), debug=os.environ.get("FLASK_DEBUG") == "1")
else:
    try:
        init_db()
    except Exception as exc:
        print(f"DB init skipped on import: {exc}")
