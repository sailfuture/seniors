import { NextRequest, NextResponse } from "next/server"
import { getApiSession } from "@/lib/api-auth"
import { canManageStaff, isStaffRole } from "@/lib/roles"
import { saveStaffRole } from "@/lib/staff.server"

export const runtime = "nodejs"

/**
 * Sets a staff member's Senior Dashboard tier (the `senior_staff_roles`
 * override). Admins only, and never their own. The write carries the
 * staff-list service key — see lib/staff.server.ts.
 */
export async function POST(req: NextRequest) {
  const user = await getApiSession(req)
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 })
  if (!canManageStaff(user.role)) {
    return NextResponse.json({ error: "Only admins can change roles." }, { status: 403 })
  }

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  const teachersId = typeof body?.teachers_id === "string" ? body.teachers_id.trim() : ""
  const role = body?.role
  if (!teachersId || !isStaffRole(role)) {
    return NextResponse.json({ error: "A staff member and a role are required." }, { status: 400 })
  }

  const result = await saveStaffRole(teachersId, role, user.email)
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ overrides: result.overrides })
}
