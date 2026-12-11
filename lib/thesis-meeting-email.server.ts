import { Resend } from "resend"
import { APP_URL, escapeHtml, renderBrandedEmail } from "@/lib/email-template"
import { fetchStaff } from "@/lib/staff"
import type { MeetingFormat } from "@/lib/thesis-meetings"

/** The type in a subject line. */
const MEETING_TYPE_SHORT: Record<MeetingFormat, string> = { "in-person": "in person", video: "virtual" }

/** The "Meeting type" line every meeting email carries. */
const MEETING_TYPE: Record<MeetingFormat, string> = {
  "in-person": "In person",
  video: "Virtual (Google Meet)",
}

/**
 * The app's own emails about thesis meetings.
 *
 *  - The confirmation once a meeting is booked: who, when and where, with a
 *    link to the event in Google Calendar. It goes to the adults around the
 *    meeting (the thesis advisor, the thesis supervisor, the course teachers
 *    and whoever booked); the student has Google's own invitation.
 *  - The notice that school attendance has the student out on the day of a
 *    booked meeting, so an advisor doesn't come in for nothing. It goes to
 *    the same adults and to the student, who can say so if the mark is wrong.
 *    It says which days, never why.
 */

const FROM =
  process.env.THESIS_EMAIL_FROM ??
  process.env.ADVISOR_EMAIL_FROM ??
  "SailFuture Academy <noreply@sailfutureacademy.org>"

/**
 * Who teaches the senior class, as staff ids from the teachers table. They
 * get every booking confirmation. THESIS_COURSE_TEACHER_EMAILS (comma
 * separated) adds addresses without a code change.
 */
const COURSE_TEACHER_STAFF_IDS: string[] = [
  "330335f0-f338-4d10-b5f2-91d38abf6114", // Ms. Witeck
  "6dec2a22-d5db-494e-b1a3-0bce11f35c6b", // Mr. Thompson
]

export interface Recipient {
  email: string
  name?: string
}

/** The course teachers' addresses: the listed staff plus the env setting. */
export async function courseTeacherRecipients(): Promise<Recipient[]> {
  const out: Recipient[] = []
  if (COURSE_TEACHER_STAFF_IDS.length) {
    const staff = await fetchStaff()
    for (const t of staff) {
      if (COURSE_TEACHER_STAFF_IDS.includes(String(t.id)) && t.email) {
        out.push({ email: t.email, name: `${t.firstName} ${t.lastName}`.trim() || undefined })
      }
    }
  }
  for (const raw of (process.env.THESIS_COURSE_TEACHER_EMAILS ?? "").split(/[,;\s]+/)) {
    const email = raw.trim().toLowerCase()
    if (email.includes("@")) out.push({ email })
  }
  return out
}

export interface BookingConfirmation {
  to: Recipient[]
  studentName: string
  /** The student's thesis advisors, by name; empty when they have none. */
  advisorNames: string[]
  /** "Thursday, November 12, 2026" */
  dateLabel: string
  /** "12:00 – 1:00 pm" */
  timeLabel: string
  /** In person or a video call. */
  format: MeetingFormat
  location: string
  bookedBy: string
  /** Replies go to whoever booked. */
  replyTo?: string
  /** The event in Google Calendar; falls back to the Schedule page. */
  eventUrl?: string
  /** The meeting's Google Meet link, when Google made one. */
  meetUrl?: string
}

export function bookingConfirmationHtml(c: BookingConfirmation): string {
  const student = escapeHtml(c.studentName)
  const meet = c.format === "video" && c.meetUrl?.startsWith("https://") ? c.meetUrl : ""
  const how = c.format === "video" ? "virtual meeting" : "in-person meeting"
  return renderBrandedEmail({
    title: "Thesis meeting booked",
    subtitle: `${c.studentName} · ${c.dateLabel} · ${MEETING_TYPE[c.format]}`,
    preheader: `${c.studentName}, ${c.dateLabel}, ${c.timeLabel} Eastern`,
    paragraphs: [
      `<strong>${escapeHtml(c.bookedBy)}</strong> booked a Business Thesis ${how} with <strong>${student}</strong> during the senior class.`,
      `It is on the shared Senior Thesis Meetings calendar, and Google Calendar has sent an invitation to ${student} and everyone attending.`,
      ...(meet
        ? [
            `Join on Google Meet: <a href="${escapeHtml(meet)}" style="color:#0d2345; font-weight:600;">${escapeHtml(meet.replace(/^https:\/\//, ""))}</a>. The same link is on the calendar invitation.`,
          ]
        : c.format === "video"
          ? ["Google couldn’t add a Meet link to this one, so add a video link in Google Calendar before the meeting."]
          : [`It’s in person at ${escapeHtml(c.location)}, so there’s no video link.`]),
    ],
    tiles: [
      { label: "Student", body: c.studentName },
      { label: "Meeting type", body: MEETING_TYPE[c.format] },
      { label: "When", body: `${c.dateLabel}, ${c.timeLabel} Eastern` },
      {
        label: c.advisorNames.length > 1 ? "Thesis advisors" : "Thesis advisor",
        body: c.advisorNames.length ? c.advisorNames.join(", ") : "None assigned yet",
      },
      { label: "Where", body: c.format === "video" ? "Google Meet (link above)" : c.location },
    ],
    cta: { label: "Open the calendar invite", url: c.eventUrl || `${APP_URL}/schedule` },
    footnote: `To cancel this meeting, open the <a href="${APP_URL}/schedule" style="color:#0d2345;">Schedule page</a> in the SailFuture Academy Senior Dashboard. Replies to this email go to ${escapeHtml(c.bookedBy)}.`,
  })
}

/** Sends the confirmation. Returns an error message, or null when it went. */
export async function sendBookingConfirmation(c: BookingConfirmation): Promise<string | null> {
  const seen = new Set<string>()
  const to = c.to
    .map((r) => r.email.trim().toLowerCase())
    .filter((e) => e.includes("@") && !seen.has(e) && Boolean(seen.add(e)))
  if (to.length === 0) return "no one to email"
  const apiKey = process.env.RESEND_API_KEY
  if (!apiKey) return "RESEND_API_KEY is missing"
  try {
    const { error } = await new Resend(apiKey).emails.send({
      from: FROM,
      to,
      ...(c.replyTo ? { replyTo: c.replyTo } : {}),
      subject: `Thesis meeting booked (${MEETING_TYPE_SHORT[c.format]}): ${c.studentName}, ${c.dateLabel}`,
      html: bookingConfirmationHtml(c),
    })
    return error ? error.message : null
  } catch (err) {
    return err instanceof Error ? err.message : "email failed"
  }
}

/** The lowercased, de-duplicated addresses in a recipient list. */
function addresses(list: Recipient[]): string[] {
  const seen = new Set<string>()
  return list
    .map((r) => r.email.trim().toLowerCase())
    .filter((e) => e.includes("@") && !seen.has(e) && Boolean(seen.add(e)))
}

export interface AbsenceNotice {
  to: Recipient[]
  studentName: string
  /** Who the line asking the student to speak up is addressed to. */
  studentFirstName: string
  /** The student's thesis advisors, by name; empty when they have none. */
  advisorNames: string[]
  /** The meeting's day: "Thursday, November 12, 2026" */
  dateLabel: string
  /** "12:00 pm – 1:00 pm" */
  timeLabel: string
  /** The days the student is out: "today", "Thu, Nov 12" or "Nov 9 – Nov 12". */
  outLabel: string
  /** Out for only part of the day, so class may be unaffected. */
  partial: boolean
  /** Marked out in today's attendance, rather than told ahead of time. */
  markedToday: boolean
  /** In person or a video call; missing for a meeting booked before the
      app asked. */
  format?: MeetingFormat
  /** Replies go to the senior class teachers. */
  replyTo?: string[]
}

export function absenceNoticeHtml(n: AbsenceNotice): string {
  const student = escapeHtml(n.studentName)
  const date = escapeHtml(n.dateLabel)
  const lead = n.partial
    ? `<strong>${student}</strong> is absent from school for part of <strong>${date}</strong> and may not be able to attend their Business Thesis meeting that day.`
    : `<strong>${student}</strong> is absent from school on <strong>${date}</strong> and won’t be able to attend their Business Thesis meeting that day.`
  const advice = n.partial
    ? n.format === "video"
      ? `${student} may still be in class at the meeting time. Please check with the senior class teachers before the call.`
      : `${student} may still be in class at the meeting time. If you are coming in for it, please check with the senior class teachers first.`
    : n.format === "video"
      ? `The meeting is still on the calendar for now, but please don’t plan on joining the call unless you hear otherwise from the senior class teachers.`
      : `The meeting is still on the calendar for now, but please don’t make the trip in unless you hear otherwise from the senior class teachers.`
  return renderBrandedEmail({
    title: "Student Absent for Thesis Meeting",
    subtitle: `${n.studentName} · ${n.dateLabel}${n.format ? ` · ${MEETING_TYPE[n.format]}` : ""}`,
    preheader: n.partial
      ? `${n.studentName} is absent for part of ${n.dateLabel} and may miss their thesis meeting`
      : `${n.studentName} is absent on ${n.dateLabel} and won’t be at their thesis meeting`,
    paragraphs: [
      lead,
      advice,
      `<strong>${escapeHtml(n.studentFirstName)}</strong>, if you will be at school for this meeting after all, reply to this email so your teachers know.`,
    ],
    tiles: [
      { label: "Student", body: n.studentName },
      { label: "Meeting", body: `${n.dateLabel}, ${n.timeLabel} Eastern` },
      ...(n.format ? [{ label: "Meeting type", body: MEETING_TYPE[n.format] }] : []),
      {
        label: n.advisorNames.length > 1 ? "Thesis advisors" : "Thesis advisor",
        body: n.advisorNames.length ? n.advisorNames.join(", ") : "None assigned yet",
      },
      {
        label: "Attendance",
        body: n.partial
          ? "Absent for part of the day"
          : n.markedToday
            ? "Marked absent today"
            : `Absent ${n.outLabel}`,
      },
    ],
    cta: { label: "Open the Schedule page", url: `${APP_URL}/schedule` },
    footnote: `To cancel this meeting and book another class day, open the <a href="${APP_URL}/schedule" style="color:#0d2345;">Schedule page</a> in the SailFuture Academy Senior Dashboard. This notice comes from the school’s attendance records and is sent once per meeting. Replies go to the senior class teachers.`,
  })
}

/** Copied on every absence notice, on top of the student and their adults. */
const ABSENCE_CC = ["mlong@sailfuture.org"]

/** Sends the notice. Returns an error message, or null when it went. */
export async function sendAbsenceNotice(n: AbsenceNotice): Promise<string | null> {
  const to = addresses(n.to)
  if (to.length === 0) return "no one to email"
  const apiKey = process.env.RESEND_API_KEY
  if (!apiKey) return "RESEND_API_KEY is missing"
  try {
    const { error } = await new Resend(apiKey).emails.send({
      from: FROM,
      to,
      // Always copied on absence notices.
      ...(ABSENCE_CC.some((cc) => !to.includes(cc))
        ? { cc: ABSENCE_CC.filter((cc) => !to.includes(cc)) }
        : {}),
      ...(n.replyTo?.length ? { replyTo: n.replyTo } : {}),
      subject: `Student Absent for Thesis Meeting: ${n.studentName}, ${n.dateLabel}`,
      html: absenceNoticeHtml(n),
    })
    return error ? error.message : null
  } catch (err) {
    return err instanceof Error ? err.message : "email failed"
  }
}
