import type { StaffRole } from "@/lib/roles"
import {
  STAFF_ROLES_ENDPOINT,
  TEACHERS_ENDPOINT,
  staffName,
  staffRoleFromToddle,
  toStaffMember,
  type AddStaffResult,
  type StaffMember,
  type StaffRoleOverride,
} from "@/lib/staff"

/**
 * Staff writes, server only.
 *
 * Apply and every staff app decide who is staff, and who is an Admin, from
 * the teachers table, so Xano changes a teachers row only for a request that
 * carries the staff-list service key (its `teachers_guard` function). The
 * same key covers this app's own `senior_staff_roles` rows, because an
 * "admin" tier here can add staff. Reads stay public.
 *
 * The key lives in XANO_TEACHERS_KEY (never NEXT_PUBLIC, so it is in no
 * browser bundle). The routes under /api/staff check the signed-in person is
 * an admin, then call these.
 */

let warnedMissingKey = false

/** The Authorization header Xano's teachers_guard checks. Empty when the key
 *  isn't configured, so the save goes out anyway and fails as Xano's refusal
 *  (and this one log line) rather than a crash here. */
function writeHeaders(): Record<string, string> {
  const key = process.env.XANO_TEACHERS_KEY?.trim()
  if (!key) {
    if (!warnedMissingKey) {
      warnedMissingKey = true
      console.error("XANO_TEACHERS_KEY is not set; Xano refuses staff changes without it")
    }
    return {}
  }
  return { Authorization: `Bearer ${key}` }
}

const JSON_HEADERS = { "Content-Type": "application/json" }

function isStaffRoleValue(v: unknown): v is StaffRole {
  return v === "admin" || v === "teacher" || v === "supervisor"
}

/** Archived rows included. `GET teachers` leaves them out, so it can neither
 *  find a former staff member to bring back nor stop a second row being
 *  made for their email. */
const ALL_TEACHERS_ENDPOINT = "https://xsc3-mvx7-r86m.n7e.xano.io/api:fJsHVIeC/teachers_all"

/** Every teachers row, read fresh: a decision to write is made from it. */
async function readTeachers(): Promise<StaffMember[] | null> {
  try {
    const res = await fetch(ALL_TEACHERS_ENDPOINT, { cache: "no-store" })
    if (!res.ok) return null
    const rows = await res.json()
    return Array.isArray(rows) ? (rows as StaffMember[]) : null
  } catch {
    return null
  }
}

async function readOverrides(): Promise<StaffRoleOverride[] | null> {
  try {
    const res = await fetch(STAFF_ROLES_ENDPOINT, { cache: "no-store" })
    if (!res.ok) return null
    const rows = await res.json()
    if (!Array.isArray(rows)) return null
    return (rows as StaffRoleOverride[]).filter((r) => isStaffRoleValue(r.role))
  } catch {
    return null
  }
}

/** The value written to Toddle's role column for a new staff member. Only
 *  admins are "Admin" in Toddle; supervisors are teachers there and get their
 *  tier from an override row. */
function toddleRoleFor(role: StaffRole): string {
  return role === "admin" ? "Admin" : "Teacher"
}

/**
 * Adds a staff member to Toddle's teachers table. An archived row with the
 * same email is brought back rather than duplicated, since the email is the
 * sign-in identity. The dashboard tier is set separately (saveStaffRole) so a
 * supervisor still reads as "Teacher" in Toddle.
 */
export async function createStaffMember(data: {
  firstName: string
  lastName: string
  email: string
  role: StaffRole
}): Promise<AddStaffResult> {
  const email = data.email.trim().toLowerCase()
  const fields = {
    firstName: data.firstName.trim(),
    lastName: data.lastName.trim(),
    role: toddleRoleFor(data.role),
    isArchived: false,
  }

  try {
    const rows = await readTeachers()
    if (!rows) return { ok: false, error: "Couldn't reach Toddle — please try again." }
    const existing = rows.find((t) => t.email?.trim().toLowerCase() === email)

    if (existing && existing.isArchived !== true) {
      return { ok: false, error: `${staffName(existing)} is already on staff.` }
    }

    const res = existing
      ? await fetch(`${TEACHERS_ENDPOINT}/${encodeURIComponent(String(existing.id))}`, {
          method: "PATCH",
          headers: { ...JSON_HEADERS, ...writeHeaders() },
          body: JSON.stringify(fields),
        })
      : await fetch(TEACHERS_ENDPOINT, {
          method: "POST",
          headers: { ...JSON_HEADERS, ...writeHeaders() },
          body: JSON.stringify({ ...fields, email }),
        })
    if (!res.ok) {
      console.error(`teachers ${existing ? "PATCH" : "POST"} answered ${res.status}`)
      return { ok: false, error: "Toddle didn't accept the new staff member — please try again." }
    }

    const saved = (await res.json().catch(() => null)) as StaffMember | null
    const id = saved?.id ?? existing?.id
    if (id == null) return { ok: false, error: "Toddle didn't return the new staff member — refresh to check." }
    const member = toStaffMember({ ...existing, ...saved, ...fields, email, id } as StaffMember)
    return { ok: true, member, reactivated: !!existing }
  } catch {
    return { ok: false, error: "Couldn't reach Toddle — please try again." }
  }
}

export type SaveStaffRoleResult =
  | { ok: true; overrides: StaffRoleOverride[] }
  | { ok: false; status: number; error: string }

/**
 * Sets a staff member's tier. Creates or updates their override row, or
 * removes it when the requested tier is what Toddle's column already implies
 * (so the table only holds real exceptions). The member's Toddle role and
 * the current overrides are read here, never taken from the browser.
 * `exceptEmail` is the signed-in admin: nobody changes their own tier.
 */
export async function saveStaffRole(
  teachersId: string,
  role: StaffRole,
  exceptEmail?: string
): Promise<SaveStaffRoleResult> {
  const failed = { ok: false, status: 502, error: "Couldn't change the role — please try again." } as const

  const [rows, overrides] = await Promise.all([readTeachers(), readOverrides()])
  if (!rows || !overrides) return failed

  const member = rows.find((t) => String(t.id) === teachersId)
  if (!member) return { ok: false, status: 404, error: "That staff member isn't on the roster." }
  const mine = exceptEmail?.trim().toLowerCase()
  if (mine && member.email?.trim().toLowerCase() === mine) {
    return { ok: false, status: 403, error: "You can't change your own role." }
  }

  const existing = overrides.find((x) => String(x.teachers_id) === teachersId)
  const others = overrides.filter((x) => x !== existing)
  const isDefault = role === staffRoleFromToddle(member.role)

  try {
    if (isDefault) {
      if (!existing) return { ok: true, overrides }
      const res = await fetch(`${STAFF_ROLES_ENDPOINT}/${existing.id}`, {
        method: "DELETE",
        headers: writeHeaders(),
      })
      if (!res.ok) console.error(`senior_staff_roles DELETE answered ${res.status}`)
      return res.ok ? { ok: true, overrides: others } : failed
    }
    if (existing) {
      const res = await fetch(`${STAFF_ROLES_ENDPOINT}/${existing.id}`, {
        method: "PATCH",
        headers: { ...JSON_HEADERS, ...writeHeaders() },
        body: JSON.stringify({ role }),
      })
      if (!res.ok) console.error(`senior_staff_roles PATCH answered ${res.status}`)
      return res.ok ? { ok: true, overrides: [...others, { ...existing, role }] } : failed
    }
    const res = await fetch(STAFF_ROLES_ENDPOINT, {
      method: "POST",
      headers: { ...JSON_HEADERS, ...writeHeaders() },
      body: JSON.stringify({ teachers_id: teachersId, role }),
    })
    if (!res.ok) {
      console.error(`senior_staff_roles POST answered ${res.status}`)
      return failed
    }
    const created = (await res.json()) as StaffRoleOverride
    return { ok: true, overrides: [...others, created] }
  } catch {
    return failed
  }
}
