import { NextRequest, NextResponse } from "next/server"
import { getApiSession } from "@/lib/api-auth"
import { canManageStaff, isStaffRole } from "@/lib/roles"
import { createStaffMember } from "@/lib/staff.server"

export const runtime = "nodejs"

/**
 * Adds a staff member to the shared teachers roster (or brings an archived
 * one back). Admins only. The write carries the staff-list service key,
 * which is why it happens here and not in the browser — see
 * lib/staff.server.ts.
 */
export async function POST(req: NextRequest) {
  const user = await getApiSession(req)
  if (!user) return NextResponse.json({ ok: false, error: "Not signed in" }, { status: 401 })
  if (!canManageStaff(user.role)) {
    return NextResponse.json({ ok: false, error: "Only admins can add staff." }, { status: 403 })
  }

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  const firstName = typeof body?.firstName === "string" ? body.firstName.trim() : ""
  const lastName = typeof body?.lastName === "string" ? body.lastName.trim() : ""
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : ""
  const role = body?.role

  if (!firstName || !email) {
    return NextResponse.json({ ok: false, error: "First name and email are required." }, { status: 400 })
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return NextResponse.json({ ok: false, error: "That email doesn't look right." }, { status: 400 })
  }
  if (!isStaffRole(role)) {
    return NextResponse.json({ ok: false, error: "Pick a role for the new staff member." }, { status: 400 })
  }

  const result = await createStaffMember({ firstName, lastName, email, role })
  // A refusal the form can show ("already on staff", Toddle unreachable) is
  // an answer, not a broken request: the form reads `ok` either way.
  return NextResponse.json(result)
}
