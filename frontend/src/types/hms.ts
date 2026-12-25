export type Role = "Admin" | "Doctor" | "Receptionist" | "Patient";

export interface User {
  id: number;
  username: string;
  role: Role;
  full_name: string;
  patient_id: number | null;
  doctor_id: number | null;
}

export interface Patient {
  id: number;
  name: string;
  age: number;
  gender: string;
  disease: string;
  phone: string;
  blood_group?: string;
  allergies?: string;
  created_at?: string;
  user_id?: number | null;
  email?: string | null;
}

export interface Doctor {
  id: number;
  name: string;
  specialization: string;
  phone: string;
  experience_years: number;
  available: boolean;
  user_id?: number | null;
  is_active?: boolean;
  on_leave?: boolean;
  leave_start?: string | null;
  leave_end?: string | null;
  daily_capacity?: number;
  shift_slot?: string;
  shift_days?: string;
  today_booked?: number;
}

export interface Appointment {
  id: number;
  patient_id: number;
  doctor_id: number | null;
  patient_name: string;
  patient_age?: number;
  patient_gender?: string;
  patient_phone?: string;
  age?: number;
  gender?: string;
  phone?: string;
  disease?: string;
  allergies?: string;
  doctor_name: string;
  doctor_specialization?: string;
  specialization?: string;
  appointment_date: string;
  status: string;
  notes?: string;
  vitals?: string;
  diagnosis?: string;
  prescription?: string;
  lab_test?: string;
  lab_result?: string;
  lab_status?: string;
  pharmacy_status?: string;
  consultation_fee?: string | number;
  lab_fee?: string | number;
  fee?: string | number;
  paid?: boolean;
  receipt_no?: string | null;
  paid_at?: string | null;
  token_number?: number | null;
  ahead_count?: number | null;
  priority?: string;
  icu_requested?: boolean;
  icu_reason?: string | null;
  doctor_on_leave?: boolean;
  assigned_bed?: string | null;
  assigned_ward?: string | null;
  follow_up_date?: string | null;
  feedback_rating?: number | null;
  feedback_comment?: string | null;
  family_member_name?: string | null;
  family_relation?: string | null;
}

export interface FamilyMember {
  id: number;
  name: string;
  relation: string;
  age: number;
  gender: string;
  phone?: string;
}

export interface Bed {
  id: number;
  ward: string;
  bed_number: string;
  patient_id: number | null;
  patient_name?: string | null;
  status: string;
}

export interface LeaveRequest {
  id: number;
  user_id: number;
  doctor_id: number | null;
  role: string;
  staff_name: string;
  specialization: string;
  start_date: string;
  end_date: string;
  reason: string;
  status: string;
  affected_count?: number;
}

export interface DailyLog {
  id: number;
  appointment_id: number;
  visit_date: string;
  completed_time: string;
  discharged?: boolean;
  discharged_time?: string | null;
  patient_name: string;
  patient_age: number;
  patient_gender: string;
  patient_phone: string;
  patient_disease: string;
  doctor_name: string;
  doctor_specialization: string;
  diagnosis?: string;
  prescription?: string;
  lab_test?: string;
  lab_result?: string;
  fee: string | number;
  paid: boolean;
  feedback_rating?: number | null;
  feedback_comment?: string | null;
}

export interface InventoryItem {
  id: number;
  name: string;
  category: string;
  purpose: string;
  price_inr: number;
  quantity: number;
  unit: string;
  in_stock: boolean;
}

export interface ExternalRecord {
  id: number;
  hospital_name: string;
  visit_date: string;
  doctor_name: string;
  record_type: string;
  amount_paid: number;
  notes: string;
  file_name: string;
  has_file: boolean;
}

export interface AuditLog {
  id: number;
  actor: string;
  action: string;
  patient_name?: string | null;
  patient_age?: number | null;
  patient_gender?: string | null;
  patient_phone?: string | null;
  visit_date?: string | null;
  disease?: string | null;
  routed_by?: string | null;
  doctor_name?: string | null;
  doctor_specialization?: string | null;
  token_number?: number | null;
  ward_bed?: string | null;
  created_at: string;
}

export interface QueueResult {
  steps: string[];
  result: Array<{ priority?: number; token?: number; name: string }>;
}

export interface IcuStatus {
  icu_total: number;
  icu_free: number;
  available_icu_beds: Array<{ id: number; bed_number: string }>;
  requests: Array<{
    appointment_id: number;
    patient_id: number;
    patient_name: string;
    age: number;
    gender: string;
    vitals?: string;
    icu_reason: string;
    doctor_name: string;
  }>;
}
