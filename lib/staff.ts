import type { StaffRole } from "@/lib/roles"

/**
 * Staff members come from the shared Toddle `teachers` table. This app only
 * writes to it when an admin adds someone (or brings back an archived row);
 * everything else about a staff member is managed in Toddle. The Senior
 * Dashboard tier (admin / teacher / supervisor) is stored in this app's own
 * `senior_staff_roles` table so changing it here never touches what Toddle
 * means by "Admin".
 *
 * This file is shared with the browser, so it only reads. Xano refuses a
 * change to either table without the staff-list service key, which only the
 * server holds: the two writes below go through /api/staff (see
 * lib/staff.server.ts).
 */
export const TEACHERS_ENDPOINT = "https://xsc3-mvx7-r86m.n7e.xano.io/api:fJsHVIeC/teachers"

export const STAFF_ROLES_ENDPOINT = "https://xsc3-mvx7-r86m.n7e.xano.io/api:psozOWLd/senior_staff_roles"

export interface StaffMember {
  id: string
  email: string
  firstName: string
  lastName: string
  /** Toddle's role column: "Admin" / "Teacher" / blank. */
  role?: string | null
  isArchived?: boolean
  picture?: { url?: string } | null
  headshot?: { url?: string } | null
}

export interface StaffRoleOverride {
  id: number
  teachers_id: string
  role: StaffRole
  created_at?: number
}

export function staffName(t: Pick<StaffMember, "firstName" | "lastName" | "email">): string {
  return `${t.firstName ?? ""} ${t.lastName ?? ""}`.trim() || t.email
}

export function staffInitials(t: Pick<StaffMember, "firstName" | "lastName" | "email">): string {
  const f = (t.firstName ?? "").charAt(0)
  const l = (t.lastName ?? "").charAt(0)
  return (f + l).toUpperCase() || (t.email ?? "").charAt(0).toUpperCase() || "?"
}

export function staffPhoto(t: StaffMember): string | undefined {
  return t.headshot?.url || t.picture?.url || undefined
}

/** Toddle's role column decides the default tier: "Admin" → admin, else teacher. */
export function staffRoleFromToddle(role: unknown): StaffRole {
  return String(role ?? "").trim().toLowerCase() === "admin" ? "admin" : "teacher"
}

function isStaffRoleValue(v: unknown): v is StaffRole {
  return v === "admin" || v === "teacher" || v === "supervisor"
}

export function toStaffMember(t: StaffMember): StaffMember {
  return {
    id: String(t.id),
    email: t.email,
    firstName: t.firstName ?? "",
    lastName: t.lastName ?? "",
    role: t.role ?? null,
    isArchived: t.isArchived,
    picture: t.picture ?? null,
    headshot: t.headshot ?? null,
  }
}

/** Active (non-archived) staff, with only the fields the Users page shows. */
export async function fetchStaff(): Promise<StaffMember[]> {
  try {
    const res = await fetch(TEACHERS_ENDPOINT)
    if (!res.ok) return []
    const rows = await res.json()
    if (!Array.isArray(rows)) return []
    return (rows as StaffMember[])
      .filter((t) => t.isArchived !== true && t.email)
      .map(toStaffMember)
  } catch {
    return []
  }
}

export async function fetchStaffRoleOverrides(): Promise<StaffRoleOverride[]> {
  try {
    const res = await fetch(STAFF_ROLES_ENDPOINT)
    if (!res.ok) return []
    const rows = await res.json()
    if (!Array.isArray(rows)) return []
    return (rows as StaffRoleOverride[]).filter((r) => isStaffRoleValue(r.role))
  } catch {
    return []
  }
}

/** The tier a staff member resolves to: their override, else Toddle's column. */
export function effectiveStaffRole(
  member: Pick<StaffMember, "id" | "role">,
  overrides: StaffRoleOverride[]
): StaffRole {
  const o = overrides.find((x) => String(x.teachers_id) === String(member.id))
  return o?.role ?? staffRoleFromToddle(member.role)
}

/**
 * Sets a staff member's tier. The server creates or updates their override
 * row, or removes it when the requested tier is what Toddle's column already
 * implies (so the table only holds real exceptions). Returns the new override
 * list, or null when it didn't save.
 */
export async function setStaffRole(
  member: Pick<StaffMember, "id">,
  role: StaffRole
): Promise<StaffRoleOverride[] | null> {
  try {
    const res = await fetch("/api/staff/role", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ teachers_id: String(member.id), role }),
    })
    if (!res.ok) return null
    const data = (await res.json()) as { overrides?: unknown }
    return Array.isArray(data.overrides) ? (data.overrides as StaffRoleOverride[]) : null
  } catch {
    return null
  }
}

export type AddStaffResult =
  | { ok: true; member: StaffMember; reactivated: boolean }
  | { ok: false; error: string }

/**
 * Adds a staff member to Toddle's teachers table. An archived row with the
 * same email is brought back rather than duplicated, since the email is the
 * sign-in identity. The dashboard tier is set separately (setStaffRole) so a
 * supervisor still reads as "Teacher" in Toddle.
 */
export async function addStaffMember(data: {
  firstName: string
  lastName: string
  email: string
  role: StaffRole
}): Promise<AddStaffResult> {
  try {
    const res = await fetch("/api/staff", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    })
    const result = (await res.json().catch(() => null)) as AddStaffResult | null
    if (result && typeof result.ok === "boolean") return result
    return { ok: false, error: "Couldn't add the staff member — please try again." }
  } catch {
    return { ok: false, error: "Couldn't reach the server — please try again." }
  }
}
