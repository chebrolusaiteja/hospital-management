# MediCore — Multi-Portal Hospital Management System

A role-separated Hospital Management System built with **Flask**, **PostgreSQL** (`DATABASE_URL`), a compiled **C DSA engine** (`hospital.c`), and **Chart.js**.

## Portals
- **`/login` & `/register`**: Public sign-in and self-registration (Patients activate immediately; Doctor & Receptionist applications await Admin approval).
- **`/admin`**: Hospital KPIs, Chart.js analytics, Appointment Routing, Staff Approvals, Doctor Onboarding, Bed/Ward Occupancy, Audit Log, CSV Exports, and Emergency/OPD Queues.
- **`/doctor`**: Routed appointments, digital Diagnosis/Prescription/Lab Test entry, Patient History, Availability toggle, and Emergency Queue.
- **`/patient`**: Appointment requests (`Pending Routing`), prescriptions & billing status, live OPD Queue tracker, profile editor, and printable Medical Card.
- **`/receptionist`**: One-click Walk-In Check-In + OPD Token, Appointment Routing, Payment collection, Doctor Availability Board, and Emergency/OPD Queues.

## C Engine (`hospital.c`)
Compiled with `gcc` and invoked via `subprocess`:
- **Emergency Queue**: Min-Heap (`push`, `pop`)
- **OPD Token Queue**: Linked-List Queue (`enqueue`, `dequeue`)

## Run with Docker
```bash
docker build -t hospital-hms .
docker run -p 5000:5000 \
  -e DATABASE_URL="postgresql://user:pass@host:5432/dbname" \
  -e SECRET_KEY="replace-with-a-unique-random-secret" \
  hospital-hms
```
