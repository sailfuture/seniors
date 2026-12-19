/**
 * Who wrote a reviewer's comment.
 *
 * The comment tables keep no author name. A staff comment carries
 * `teachers_id`, and Xano returns the matching staff row beside it as
 * `_teachers`; a thesis advisor's comment carries `advisors_id` instead
 * (Business Thesis, since 2026-11-10). A comment with neither can still be
 * placed when the review log recorded an action on the same question at the
 * same moment, which is what a revision note is.
 */

import type { ResponseEvent } from "@/lib/response-events"

interface StaffRef {
  firstName?: string | null
  lastName?: string | null
  name?: string | null
}

/** The parts of a comment row that say who wrote it. */
export interface AuthoredComment {
  field_name?: string | null
  created_at?: string | number | null
  teacher_name?: string | null
  advisors_id?: number | string | null
  [key: string]: unknown
}

/** A name that says nothing: what a reviewer without a session name was logged as. */
const isGeneric = (name: string) => /^(teacher|advisor)$/i.test(name)

const toMs = (ts: string | number | null | undefined): number => {
  if (!ts) return 0
  if (typeof ts === "number") return ts
  return /^\d+$/.test(ts) ? Number(ts) : new Date(ts).getTime()
}

/** The staff member who wrote a comment, when the row names one. */
export function commentStaffName(c: AuthoredComment): string | undefined {
  const joined = c._teachers as StaffRef[] | StaffRef | null | undefined
  const staff = (Array.isArray(joined) ? joined[0] : joined) ?? (c._teacher as StaffRef | null | undefined)
  const name = staff ? `${staff.firstName ?? ""} ${staff.lastName ?? ""}`.trim() || (staff.name ?? "").trim() : ""
  if (name) return name
  const written = (c.teacher_name ?? "").trim()
  return written && !isGeneric(written) ? written : undefined
}

/** A review event's actor, or nothing when the log only says "Teacher". */
export function eventActorName(e: ResponseEvent | null | undefined, keepAdvisorTag = false): string | undefined {
  const raw = (e?.actor_name ?? "").trim()
  const bare = raw.replace(/\s*\(advisor\)\s*$/i, "").trim()
  if (!bare || isGeneric(bare)) return undefined
  return keepAdvisorTag ? raw : bare
}

/** A revision note is saved moments after the request it goes with. */
export const SAME_ACTION_MS = 2 * 60_000

/**
 * The reviewer the log names for an action taken on this comment's question
 * as the comment was written. `sameQuestion` narrows the events when they
 * cover more than one question; by default the field name decides.
 */
export function loggedCommentAuthor(
  c: AuthoredComment,
  events: ResponseEvent[],
  { keepAdvisorTag = false, sameQuestion }: { keepAdvisorTag?: boolean; sameQuestion?: (e: ResponseEvent) => boolean } = {}
): string | undefined {
  const at = toMs(c.created_at)
  if (!at) return undefined
  const match = events.find(
    (e) =>
      e.event_type !== "submitted" &&
      eventActorName(e) !== undefined &&
      (sameQuestion ? sameQuestion(e) : e.field_name === c.field_name) &&
      Math.abs(toMs(e.created_at) - at) <= SAME_ACTION_MS
  )
  return eventActorName(match, keepAdvisorTag)
}

/** Who wrote a comment, as a stable key: one per staff member, one per
 *  thesis advisor, and one for the student. Rows that carry neither id (old
 *  Life Map comments) share "unknown". */
export function commentAuthorKey(c: AuthoredComment & { teachers_id?: unknown; isStudentReply?: unknown }): string {
  if (c.isStudentReply === true) return "student"
  const advisorId = Number(c.advisors_id ?? 0)
  if (advisorId > 0) return `advisor:${advisorId}`
  const staffId = c.teachers_id
  if (staffId != null && String(staffId) !== "" && String(staffId) !== "0") return `staff:${staffId}`
  return "unknown"
}

/** The signed-in reviewer or student, as far as comment ownership goes. */
export interface CommentViewer {
  viewer: "teacher" | "student"
  teachersId?: string | number | null
  advisorsId?: number | string | null
}

/** Whether this comment was written by the person viewing it: a student's own
 *  reply, a staff member's comment (same teachers_id), or a thesis advisor's
 *  (same advisors_id). Comments with no author id belong to nobody. */
export function isOwnComment(
  c: AuthoredComment & { teachers_id?: unknown; isStudentReply?: unknown },
  me: CommentViewer
): boolean {
  const key = commentAuthorKey(c)
  if (me.viewer === "student") return key === "student"
  if (key === "student") return false
  const advisorId = Number(me.advisorsId ?? 0)
  if (advisorId > 0) return key === `advisor:${advisorId}`
  return me.teachersId != null && String(me.teachersId) !== "" && key === `staff:${me.teachersId}`
}

/** Highlight colors as RGB triples, read by the `--rt-c` variable in
 *  globals.css. Amber first, so a single reviewer's highlights look as they
 *  always have. */
export const COMMENT_AUTHOR_COLORS = [
  "245 158 11", // amber
  "14 165 233", // sky
  "244 63 94", // rose
  "16 185 129", // emerald
  "139 92 246", // violet
  "249 115 22", // orange
  "20 184 166", // teal
  "217 70 239", // fuchsia
] as const

/** One color per author, in the order the authors first appear. */
export function assignAuthorColors(keysInOrder: string[]): Map<string, string> {
  const out = new Map<string, string>()
  for (const key of keysInOrder) {
    if (out.has(key)) continue
    out.set(key, COMMENT_AUTHOR_COLORS[out.size % COMMENT_AUTHOR_COLORS.length])
  }
  return out
}
