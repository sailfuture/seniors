"use client"

import { useMemo, useRef, useState, type RefObject } from "react"
import Link from "next/link"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  Alert02Icon,
  ArrowDown01Icon,
  Calendar03Icon,
  CalendarAdd01Icon,
  Clock01Icon,
  CalendarDownload01Icon,
  Copy01Icon,
  Delete02Icon,
  Tick02Icon,
  UserMultiple02Icon,
  Video01Icon,
} from "@hugeicons/core-free-icons"
import { ScheduleCard, useSchoolCalendarData } from "@/components/class-schedule"
import { advisorAllowsProduct, advisorInitials, advisorName, type Advisor } from "@/lib/advisors"
import { classYearOf, currentClassYear, studentName, type RosterStudent } from "@/lib/students"
import { useAdvisorAssignments, useAdvisors, useStudents } from "@/lib/queries"
import {
  MEETING_FORMATS,
  MEETING_MINUTES,
  bookThesisMeeting,
  bookingStartTimes,
  cancelThesisMeeting,
  fetchThesisMeetings,
  formatMeetingTime,
  formatSlot,
  meetingIncludes,
  meetingsForStudent,
  type StudentMeetings,
  type ThesisMeeting,
  type CalendarSubscription,
  type MeetingFormat,
  type ThesisMeetingsResponse,
} from "@/lib/thesis-meetings"
import { absenceDays, absenceOn, fetchStudentAbsences, type StudentAbsence } from "@/lib/student-absences"
import { relativeTime } from "@/lib/format-time"
import { fetchFinishedThesisStudents } from "@/lib/project-completion"
import {
  CLASS_MEETING,
  addDays,
  defaultTerm,
  defaultYear,
  eventCategory,
  formatCalendarDate,
  formatEventTime,
  meetingOutlook,
  schoolInstant,
  schoolNow,
  termsOfYear,
  yearsWithDays,
  type MeetingSession,
} from "@/lib/school-calendar"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { cn } from "@/lib/utils"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogMedia,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  useComboboxAnchor,
} from "@/components/ui/combobox"
import { InputGroupAddon } from "@/components/ui/input-group"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"

/** A student who hasn't met in this long, with nothing booked, needs a nudge. */
const STALE_DAYS = 21
const DAY_MS = 86_400_000
/** Class days offered for booking when the school calendar can't say how
    long the year runs. */
const BOOKING_WEEKS = 8

/** What the booking dialog opens on: a student, a class day, both or neither. */
interface BookingRequest {
  studentId?: string
  date?: string
}

export function useThesisMeetings() {
  return useQuery({
    queryKey: ["thesis-meetings"],
    queryFn: fetchThesisMeetings,
    staleTime: 60_000,
  })
}

interface StudentRow {
  student: RosterStudent
  advisors: Advisor[]
  /** On an advisor's own page, the viewer is always the advisor. */
  hasAdvisor: boolean
  meetings: StudentMeetings | null
}

/**
 * Thesis meetings: when the class meets, every upcoming booking, and a
 * per-student breakdown of whether meetings are happening. Thesis
 * supervisors and advisors book an hour during class right here; the meeting
 * goes on the shared calendar and Google invites the student, their advisor
 * and the thesis supervisor. Students never book.
 *
 * Staff (the Schedule page) see every senior. With `advisorId` (an advisor's
 * home page) it covers only that advisor's own Business Thesis students, and
 * the API already returns only their meetings. `termPicker` lets the class
 * schedule switch between the year's terms instead of showing just the
 * current one.
 */
export function ThesisSchedule({
  advisorId,
  showClassSchedule = true,
  termPicker = false,
}: {
  advisorId?: string | number | null
  showClassSchedule?: boolean
  termPicker?: boolean
} = {}) {
  const forAdvisor = advisorId != null
  const [day, setDay] = useState<MeetingSession | null>(null)
  const [openStudentId, setOpenStudentId] = useState<string | null>(null)
  const [booking, setBooking] = useState<BookingRequest | null>(null)
  const [logging, setLogging] = useState<{ studentId?: string } | null>(null)
  const {
    calendarQuery,
    meetingsQuery,
    advisorsQuery,
    studentsQuery,
    data,
    meetings,
    absences,
    rows,
    now,
    today,
    canBook,
    bookableDays,
  } = useMeetingPlanner(advisorId, booking?.date)

  const studentsByEmail = useMemo(
    () =>
      new Map(
        (studentsQuery.data ?? []).map((s) => [(s.studentEmail ?? "").trim().toLowerCase(), s])
      ),
    [studentsQuery.data]
  )

  // Names and faces for a meeting's guests: the roster and the advisors.
  const people = useMemo(() => {
    const map = new Map<string, MeetingPerson>()
    for (const a of advisorsQuery.data ?? []) {
      const email = (a.email ?? "").trim().toLowerCase()
      if (email) map.set(email, { name: advisorName(a), role: "Thesis advisor", image: a.profileImage })
    }
    for (const [email, s] of studentsByEmail) {
      if (email) {
        map.set(email, { name: studentName(s), role: "Student", image: s.profileImage, studentId: String(s.id) })
      }
    }
    return map
  }, [advisorsQuery.data, studentsByEmail])

  // Everything on today's date, whether it's still to come, under way or
  // already over, and then every later booking.
  const upcoming = useMemo(
    () =>
      meetings
        .filter((m) => !m.canceled && (m.start > now || dayKey(m.start) === today))
        .sort((a, b) => a.start - b.start),
    [meetings, now, today]
  )

  const configured = data?.configured !== false

  // An advisor cancels only meetings they are on; staff cancel any.
  const viewerEmail = forAdvisor
    ? (advisorsQuery.data?.find((a) => Number(a.id) === Number(advisorId))?.email ?? "")
    : null

  return (
    <div className="flex flex-col gap-6">
      <DaySheet
        day={day}
        onClose={() => setDay(null)}
        meetings={meetings}
        studentsByEmail={studentsByEmail}
        absences={absences}
        rows={rows}
        loading={meetingsQuery.isPending}
        configured={configured}
        onBook={canBook === null ? undefined : (date) => setBooking({ date })}
      />

      <UpcomingCard
        forAdvisor={forAdvisor}
        onBook={canBook === null ? undefined : () => setBooking({})}
        onLog={canBook === true ? () => setLogging({}) : undefined}
        subscribe={data?.subscribe}
        meetings={upcoming}
        now={now}
        today={today}
        absences={absences}
        rows={rows}
        loading={meetingsQuery.isPending}
        configured={configured}
        failed={Boolean(data && data.configured && !data.ok)}
        viewerEmail={viewerEmail}
        canCancel={canBook === true}
        onOpenStudent={setOpenStudentId}
      />
      {/* What's on today and next leads; the class calendar follows it. */}
      {showClassSchedule && (
        <ScheduleCard
          calendar={calendarQuery.data}
          status={calendarQuery.status}
          onSelectDay={setDay}
          termPicker={termPicker}
        />
      )}
      <StudentMeetingsSheet
        row={rows?.find((r) => String(r.student.id) === openStudentId) ?? null}
        meetings={meetings}
        people={people}
        now={now}
        forAdvisor={forAdvisor}
        viewerEmail={viewerEmail}
        canCancel={canBook === true}
        onBook={canBook === null ? undefined : (studentId) => setBooking({ studentId })}
        onLog={canBook === true ? (studentId) => setLogging({ studentId }) : undefined}
        onClose={() => setOpenStudentId(null)}
      />
      <LogMeetingDialog
        request={logging}
        onClose={() => setLogging(null)}
        forAdvisor={forAdvisor}
        rows={rows}
        meetings={meetings}
      />
      <BookingDialog
        request={booking}
        onClose={() => setBooking(null)}
        forAdvisor={forAdvisor}
        canBook={canBook === true}
        missing={data?.missing ?? []}
        rows={rows}
        days={bookableDays}
        meetings={meetings}
        absences={absences}
      />

      <Card>
        <CardHeader className="border-b">
          <div className="flex items-center gap-3">
            <IconTile icon={UserMultiple02Icon} />
            <div>
              <CardTitle>{forAdvisor ? "Your students’ meetings" : "Meetings by student"}</CardTitle>
              <CardDescription>
                {forAdvisor
                  ? "Thesis meetings on the shared calendar with each student you advise: how many have happened, and the last and next one."
                  : "Every senior’s thesis meetings from the shared calendar: how many have happened, and the last and next one."}
              </CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="px-0">
          {!configured ? (
            forAdvisor ? (
              <p className="text-muted-foreground px-6 text-sm">
                Meeting tracking isn&rsquo;t connected yet. SailFuture Academy staff are setting up
                the shared meetings calendar.
              </p>
            ) : (
              <SetupSteps />
            )
          ) : !rows || meetingsQuery.isPending ? (
            <div className="space-y-2 px-6">
              {Array.from({ length: 5 }).map((_, i) => (
                <Skeleton key={i} className="h-10 w-full" />
              ))}
            </div>
          ) : !data?.ok ? (
            <p className="text-muted-foreground px-6 text-sm">
              The meetings calendar couldn&rsquo;t be read just now. Try again in a few minutes.
            </p>
          ) : rows.length === 0 ? (
            <p className="text-muted-foreground px-6 text-sm">
              {forAdvisor ? "No Business Thesis students are assigned to you yet." : "No seniors on the roster yet."}
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-6">Student</TableHead>
                  {!forAdvisor && <TableHead>Advisor</TableHead>}
                  <TableHead className="text-right">Met</TableHead>
                  <TableHead>Last meeting</TableHead>
                  <TableHead>Next meeting</TableHead>
                  <TableHead className="pr-6">Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <MeetingRow
                    key={r.student.id}
                    row={r}
                    now={now}
                    forAdvisor={forAdvisor}
                    onOpen={() => setOpenStudentId(String(r.student.id))}
                  />
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

/**
 * What booking and logging need: the meetings, the students in scope with
 * their advisors and meetings, who is out of school, and the class days on
 * offer. With `advisorId` the students are that advisor's Business Thesis
 * students; without it, the current senior class. `askedDate` brings the
 * term that date falls in instead of the current one.
 */
function useMeetingPlanner(advisorId: string | number | null | undefined, askedDate: string | undefined) {
  const scoped = advisorId != null
  const calendarQuery = useSchoolCalendarData()
  const meetingsQuery = useThesisMeetings()
  const advisorsQuery = useAdvisors()
  const assignmentsQuery = useAdvisorAssignments()
  const studentsQuery = useStudents()
  const [now] = useState(() => Date.now())
  const [today] = useState(() => schoolNow().date)

  const data = meetingsQuery.data
  const meetings = useMemo(() => (data?.ok ? data.meetings : []), [data])
  // Who school attendance has out, and when. Nothing is flagged until it
  // loads, or when it can't be read.
  const absences = useQuery({
    queryKey: ["student-absences"],
    queryFn: fetchStudentAbsences,
    staleTime: 5 * 60_000,
  }).data
  // Students whose thesis is locked or fully approved need no more meetings,
  // so they leave the list. Until this loads (or if it can't), no one is hidden.
  const finished = useQuery({
    queryKey: ["thesis-finished-students"],
    queryFn: fetchFinishedThesisStudents,
    staleTime: 5 * 60_000,
  }).data

  const rows = useMemo<StudentRow[] | null>(() => {
    const advisors = advisorsQuery.data
    const assignments = assignmentsQuery.data
    const students = studentsQuery.data
    if (!advisors || !assignments || !students) return null
    const active = new Map(
      advisors
        .filter((a) => a.isActive !== false && advisorAllowsProduct(a, "business-thesis"))
        .map((a) => [Number(a.id), a])
    )
    const year = currentClassYear()
    const advisedIds = scoped
      ? new Set(
          assignments
            .filter((a) => a.type === "business-thesis" && Number(a.advisors_id) === Number(advisorId))
            .map((a) => String(a.students_id))
        )
      : null
    return students
      .filter((s) => (advisedIds ? advisedIds.has(String(s.id)) : classYearOf(s) === year))
      .filter((s) => !finished?.has(String(s.id)))
      .map((student) => {
        const mine = assignments
          .filter((a) => a.type === "business-thesis" && String(a.students_id) === String(student.id))
          .map((a) => active.get(Number(a.advisors_id)))
          .filter((a): a is Advisor => Boolean(a))
        return {
          student,
          advisors: mine,
          hasAdvisor: scoped || mine.length > 0,
          meetings: data?.ok
            ? meetingsForStudent(meetings, student, mine.map((a) => a.email), now)
            : null,
        }
      })
      .sort((x, y) => attentionRank(x, now) - attentionRank(y, now) || studentName(x.student).localeCompare(studentName(y.student)))
  }, [advisorsQuery.data, assignmentsQuery.data, studentsQuery.data, data, meetings, now, scoped, advisorId, finished])

  /** Null while the meetings are still loading. */
  const canBook = data ? data.canBook === true : null

  // Every class day left in the current term (or the coming weeks when the
  // calendar can't say), including the ones that can't be booked: the day
  // picker shows those too, with the reason. A day opened from a later term's
  // schedule brings that term's days instead.
  const bookableDays = useMemo(() => {
    const cal = calendarQuery.data
    let from = today
    let through = addDays(today, BOOKING_WEEKS * 7 - 1)
    if (cal) {
      const year = defaultYear(yearsWithDays(cal), today)
      const terms = (year ? termsOfYear(cal, year.id) : []).filter((t) => t.end >= today)
      const term =
        (askedDate ? terms.find((t) => t.start <= askedDate && askedDate <= t.end) : undefined) ??
        defaultTerm(terms, today)
      if (term) {
        if (term.start > today) from = term.start
        through = term.end
      }
    }
    return meetingOutlook(cal?.days ?? [], { from, through }, undefined, cal?.events ?? []).sessions
  }, [calendarQuery.data, today, askedDate])

  return {
    calendarQuery,
    meetingsQuery,
    advisorsQuery,
    studentsQuery,
    data,
    meetings,
    absences,
    rows,
    now,
    today,
    canBook,
    bookableDays,
  }
}

/**
 * "Book a thesis meeting" and "Log a past meeting" for one advisor's
 * students, with their dialogs, for staff pages outside the Schedule (the
 * advisor activity page). The viewer is staff, not the advisor; the student
 * pickers list only that advisor's Business Thesis students.
 */
export function AdvisorMeetingButtons({ advisorId }: { advisorId: string | number }) {
  const [booking, setBooking] = useState<BookingRequest | null>(null)
  const [logging, setLogging] = useState<{ studentId?: string } | null>(null)
  const { data, meetings, absences, rows, canBook, bookableDays } = useMeetingPlanner(advisorId, booking?.date)
  return (
    <div className="flex flex-wrap items-center gap-2">
      {canBook === true && <LogButton size="sm" onLog={() => setLogging({})} />}
      <BookButton size="sm" label="Book a meeting" onBook={canBook === null ? undefined : () => setBooking({})} />
      <LogMeetingDialog
        request={logging}
        onClose={() => setLogging(null)}
        forAdvisor={false}
        rows={rows}
        meetings={meetings}
      />
      <BookingDialog
        request={booking}
        onClose={() => setBooking(null)}
        forAdvisor={false}
        canBook={canBook === true}
        missing={data?.missing ?? []}
        rows={rows}
        days={bookableDays}
        meetings={meetings}
        absences={absences}
      />
    </div>
  )
}

/** Lower sorts first: students who need a meeting lead the table. */
function attentionRank(r: StudentRow, now: number): number {
  const s = statusOf(r, now)
  return s.tone === "warn" ? 0 : s.tone === "muted" ? 2 : 1
}

function statusOf(r: StudentRow, now: number): { label: string; tone: "warn" | "ok" | "muted" } {
  const m = r.meetings
  if (!m) return { label: "–", tone: "muted" }
  if (m.next) return { label: "Booked", tone: "ok" }
  if (!m.last) return { label: r.hasAdvisor ? "No meetings yet" : "No advisor, no meetings", tone: "warn" }
  const days = Math.floor((now - m.last.start) / DAY_MS)
  if (days > STALE_DAYS) return { label: `Last met ${Math.floor(days / 7)} weeks ago`, tone: "warn" }
  return { label: "On track", tone: "ok" }
}

/** Table rows that open a sheet: click, or Enter/Space when focused. */
function rowButtonProps(open: () => void) {
  return {
    role: "button" as const,
    tabIndex: 0,
    onClick: open,
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault()
        open()
      }
    },
    className: "focus-visible:bg-muted/60 cursor-pointer outline-none",
  }
}

const initialsOf = (s: RosterStudent) => `${s.firstName.charAt(0)}${s.lastName.charAt(0)}`.toUpperCase()

function MeetingRow({
  row,
  now,
  forAdvisor,
  onOpen,
}: {
  row: StudentRow
  now: number
  forAdvisor: boolean
  onOpen: () => void
}) {
  const { student, advisors, meetings: m } = row
  const status = statusOf(row, now)
  const initials = initialsOf(student)
  return (
    <TableRow {...rowButtonProps(onOpen)} aria-label={`${studentName(student)}: meetings`}>
      <TableCell className="pl-6">
        <div className="flex items-center gap-2.5">
          <Avatar className="size-7">
            <AvatarImage src={student.profileImage || undefined} alt="" />
            <AvatarFallback className="text-[10px]">{initials}</AvatarFallback>
          </Avatar>
          <span className="font-medium">{studentName(student)}</span>
        </div>
      </TableCell>
      {!forAdvisor && (
        <TableCell className="text-muted-foreground">
          {advisors.length ? <AdvisorChips advisors={advisors} /> : "None"}
        </TableCell>
      )}
      <TableCell className="text-right tabular-nums">{m?.held.length ?? "–"}</TableCell>
      <TableCell className="text-muted-foreground">
        {m?.last ? (
          <span title={formatMeetingTime(m.last.start)}>{relativeTime(m.last.start, now)}</span>
        ) : (
          "–"
        )}
      </TableCell>
      <TableCell className="text-muted-foreground">
        {m?.next ? formatMeetingTime(m.next.start) : "–"}
      </TableCell>
      <TableCell className="pr-6">
        <span
          className={cn(
            "text-sm",
            status.tone === "warn" && "font-medium text-amber-700",
            status.tone === "muted" && "text-muted-foreground"
          )}
        >
          {status.label}
        </span>
      </TableCell>
    </TableRow>
  )
}

/** Each advisor's photo (or initials) beside their name. */
function AdvisorChips({ advisors }: { advisors: Advisor[] }) {
  return (
    <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
      {advisors.map((a) => (
        <span key={a.id} className="flex items-center gap-2">
          <Avatar className="size-7">
            <AvatarImage src={a.profileImage || undefined} alt="" />
            <AvatarFallback className="text-[10px]">{advisorInitials(a)}</AvatarFallback>
          </Avatar>
          {advisorName(a)}
        </span>
      ))}
    </span>
  )
}

function IconTile({ icon }: { icon: typeof Calendar03Icon }) {
  return (
    <div className="bg-primary/10 flex size-10 shrink-0 items-center justify-center rounded-lg">
      <HugeiconsIcon icon={icon} strokeWidth={2} className="text-primary size-5" />
    </div>
  )
}

/** "Book a thesis meeting": opens the booking dialog. */
function BookButton({
  onBook,
  label = "Book a thesis meeting",
  size,
  className,
}: {
  /** Undefined until the meetings have loaded. */
  onBook: (() => void) | undefined
  label?: string
  size?: "sm"
  className?: string
}) {
  return (
    <Button size={size} className={cn("gap-2", className)} disabled={!onBook} onClick={onBook}>
      <HugeiconsIcon icon={CalendarAdd01Icon} strokeWidth={2} className="size-4" />
      {label}
    </Button>
  )
}

/** "Log a past meeting": opens the dialog for one that already happened. */
function LogButton({ onLog, size }: { onLog: () => void; size?: "sm" }) {
  return (
    <Button size={size} variant="outline" className="gap-2" onClick={onLog}>
      <HugeiconsIcon icon={Clock01Icon} strokeWidth={2} className="size-4" />
      Log a past meeting
    </Button>
  )
}

/** Two stretches of time that share at least a minute. */
const overlaps = (aStart: number, aEnd: number, bStart: number, bEnd: number) => aStart < bEnd && bStart < aEnd

/**
 * Booking a thesis meeting, in the app: one student, a class day and an hour
 * inside the class session. Saving puts the meeting on the shared calendar
 * and Google emails the student, their advisor and the thesis supervisor.
 */
function BookingDialog({
  request,
  onClose,
  forAdvisor,
  canBook,
  missing,
  rows,
  days,
  meetings,
  absences,
}: {
  /** What to open on; null while closed. */
  request: BookingRequest | null
  onClose: () => void
  forAdvisor: boolean
  canBook: boolean
  /** The settings the deployment lacks, when the server names them (staff only). */
  missing: string[]
  /** Null while the roster is still loading. */
  rows: StudentRow[] | null
  days: MeetingSession[]
  meetings: ThesisMeeting[]
  absences: StudentAbsence[] | undefined
}) {
  // The student picker's popup mounts inside the dialog; a modal dialog
  // blocks clicks and scrolling anywhere else.
  const dialogRef = useRef<HTMLDivElement>(null)
  return (
    <Dialog open={request !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent ref={dialogRef} className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader className="pr-8">
          <DialogTitle>Book a thesis meeting</DialogTitle>
          <DialogDescription>
            An hour during the senior class, {CLASS_MEETING.startLabel} – {CLASS_MEETING.endLabel} Eastern.
            More than one meeting can run at the same time.
          </DialogDescription>
        </DialogHeader>
        {request &&
          (canBook && rows === null ? (
            // The form picks its student as it opens, so it waits for the roster.
            <p className="text-muted-foreground rounded-lg border border-dashed p-4 text-sm">Loading students…</p>
          ) : canBook && rows ? (
            <BookingForm
              request={request}
              onClose={onClose}
              container={dialogRef}
              forAdvisor={forAdvisor}
              rows={rows}
              days={days}
              meetings={meetings}
              absences={absences}
            />
          ) : (
            <div className="text-muted-foreground flex flex-col gap-2 rounded-lg border border-dashed p-4 text-sm">
              {forAdvisor ? (
                <p>Booking isn’t open yet. SailFuture Academy staff are connecting the meetings calendar.</p>
              ) : missing.length > 0 ? (
                <>
                  <p>
                    Booking isn’t connected to the meetings calendar yet. This deployment is missing{" "}
                    {missing.length === 1 ? "one setting" : `${missing.length} settings`}:
                  </p>
                  <ul className="text-foreground list-disc pl-5 font-mono text-xs break-words">
                    {missing.map((name) => (
                      <li key={name}>{name}</li>
                    ))}
                  </ul>
                  <p>
                    Add {missing.length === 1 ? "it" : "them"} to this project in Vercel for the Production
                    environment, then redeploy.
                  </p>
                </>
              ) : (
                <p>
                  Booking isn’t connected to the meetings calendar yet. Add GOOGLE_CALENDAR_CLIENT_EMAIL,
                  GOOGLE_CALENDAR_PRIVATE_KEY and GOOGLE_CALENDAR_IMPERSONATE to this project in Vercel (the same
                  values the apply portal uses), then redeploy.
                </p>
              )}
            </div>
          ))}
      </DialogContent>
    </Dialog>
  )
}

/** "today", "on Thu, Nov 12" or "Nov 9 – Nov 12", to finish "is out of school …". */
const absenceWhen = (a: StudentAbsence) =>
  a.from === a.through && absenceDays(a) !== "today" ? `on ${absenceDays(a)}` : absenceDays(a)

/** School attendance has the student out on the day of a meeting. */
function OutBadge({ absence, name }: { absence: StudentAbsence; name: string }) {
  return (
    <Badge
      variant="outline"
      title={
        absence.partial
          ? `School attendance has ${name} out for part of this day.`
          : `School attendance has ${name} out of school ${absenceWhen(absence)}.`
      }
      className="shrink-0 border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300"
    >
      {absence.partial ? "Out part of day" : "Out of school"}
    </Badge>
  )
}

/** Why a class day can't be booked, or null when it can: school is closed,
    or a school event runs during class. */
function blockReason(s: MeetingSession): string | null {
  if (s.status === "off") return s.title ?? "No class"
  if (s.conflict) return s.events[0]?.title ?? "School event during class"
  return null
}

const utcDay = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number)
  return new Date(Date.UTC(y, m - 1, d || 1))
}
/** "November 2026" for a "2026-11" key. */
const monthLabel = (key: string) =>
  utcDay(`${key}-01`).toLocaleDateString("en-US", { timeZone: "UTC", month: "long", year: "numeric" })
/** "Thu, Nov 12" */
const dayLabel = (iso: string) =>
  utcDay(iso).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" })
/** The reason in as few words as a dropdown row has room for. */
const shortReason = (s: MeetingSession): string | null =>
  s.status === "off" ? (s.kind === "holiday" ? "Holiday" : s.kind === "break" ? "School break" : "No class") : blockReason(s)

/** The closed face of a dropdown field: the chosen value, a note and a chevron. */
const FIELD_TRIGGER =
  "border-input bg-background dark:bg-input/30 focus-visible:border-ring focus-visible:ring-ring/50 data-[state=open]:border-ring flex h-9 w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg border px-3 text-left text-sm transition-colors outline-none focus-visible:ring-3 disabled:cursor-not-allowed disabled:opacity-50"

/** One choice in a dropdown list: the value, a note on the right, a tick when chosen. */
const FIELD_OPTION =
  "focus-visible:bg-accent flex w-full min-w-0 items-center gap-2 rounded-md py-1.5 pr-2 pl-2.5 text-left text-sm outline-none"

/**
 * The class day as a dropdown: the chosen day on its face, every class day
 * left behind it, month by month. A day that can't be booked stays in the
 * list, struck out, with the reason beside it; so does a day school
 * attendance has the chosen student out for.
 */
function ClassDayField({
  id,
  sessions,
  value,
  onChange,
  meetings,
  away,
  studentFirst,
  disabled,
}: {
  id: string
  sessions: MeetingSession[]
  value: string
  onChange: (date: string) => void
  meetings: ThesisMeeting[]
  /** The days the chosen student is out, by date. */
  away: Map<string, StudentAbsence>
  studentFirst: string
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const chosenRef = useRef<HTMLButtonElement>(null)
  const chosen = sessions.find((s) => s.date === value)

  const months = useMemo(() => {
    const byMonth = new Map<string, MeetingSession[]>()
    for (const s of sessions) {
      const key = s.date.slice(0, 7)
      byMonth.set(key, [...(byMonth.get(key) ?? []), s])
    }
    return [...byMonth.entries()]
  }, [sessions])

  // How many meetings each day already holds.
  const booked = useMemo(() => {
    const count = new Map<string, number>()
    for (const m of meetings) {
      if (m.canceled) continue
      const date = schoolNow(new Date(m.start)).date
      count.set(date, (count.get(date) ?? 0) + 1)
    }
    return count
  }, [meetings])

  return (
    // Modal, so the list scrolls: inside a dialog, a plain popover's wheel
    // events are swallowed by the dialog's scroll lock.
    <Popover open={open} onOpenChange={setOpen} modal>
      <PopoverTrigger asChild>
        <button type="button" id={id} disabled={disabled} className={FIELD_TRIGGER}>
          <span className={cn("min-w-0 flex-1 truncate", !value && "text-muted-foreground")}>
            {value ? dayLabel(value) : "Choose a class day"}
          </span>
          {chosen?.isToday && <span className="text-muted-foreground shrink-0 text-xs">Today</span>}
          <HugeiconsIcon icon={ArrowDown01Icon} strokeWidth={2} className="text-muted-foreground size-4 shrink-0" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-(--radix-popover-trigger-width) min-w-72 gap-0 p-0"
        // Open on the chosen day rather than the top of the list.
        onOpenAutoFocus={(e) => {
          e.preventDefault()
          chosenRef.current?.focus()
        }}
      >
        <div role="radiogroup" aria-label="Class day" className="max-h-72 overflow-y-auto overscroll-contain p-1">
          {months.map(([key, days]) => (
            <div key={key} role="presentation">
              <p className="bg-popover text-muted-foreground sticky -top-1 z-10 px-2.5 pt-2 pb-1 text-[11px] font-medium tracking-wide uppercase">
                {monthLabel(key)}
              </p>
              {days.map((s) => {
                const absence = away.get(s.date)
                const out = absence && !absence.partial ? `${studentFirst} is out` : null
                const reason = blockReason(s) ?? out
                const selected = s.date === value
                const count = booked.get(s.date) ?? 0
                const note =
                  shortReason(s) ??
                  out ??
                  (absence ? "Out part of the day" : s.isToday ? "Today" : count ? `${count} booked` : "")
                return (
                  <button
                    key={s.date}
                    ref={selected ? chosenRef : undefined}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    aria-label={`${formatCalendarDate(s.date)}${reason ? `, can’t be booked: ${reason}` : ""}`}
                    title={reason ? `Can’t be booked: ${reason}` : undefined}
                    disabled={Boolean(reason)}
                    onClick={() => {
                      onChange(s.date)
                      setOpen(false)
                    }}
                    className={cn(
                      FIELD_OPTION,
                      reason ? "text-muted-foreground cursor-not-allowed" : "hover:bg-accent cursor-pointer"
                    )}
                  >
                    <span className={cn("shrink-0 tabular-nums", reason && "line-through", selected && "font-medium")}>
                      {dayLabel(s.date)}
                    </span>
                    <span
                      className={cn(
                        "min-w-0 flex-1 truncate text-right text-xs",
                        (reason && s.conflict) || absence ? "text-amber-800 dark:text-amber-300" : "text-muted-foreground"
                      )}
                    >
                      {note}
                    </span>
                    <HugeiconsIcon
                      icon={Tick02Icon}
                      strokeWidth={2}
                      className={cn("size-4 shrink-0", !selected && "invisible")}
                      aria-hidden
                    />
                  </button>
                )
              })}
            </div>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}

interface TimeOption {
  minutes: number
  /** Already gone by. */
  past: boolean
  /** The student is in another meeting then. */
  taken: boolean
  /** Other meetings booked at the same time. */
  others: number
}

/** The hour as a dropdown: the chosen time on its face, every start time
    behind it with what's already booked then. */
function TimeField({
  id,
  times,
  value,
  onChange,
  disabled,
  studentFirst,
}: {
  id: string
  times: TimeOption[]
  value: number | null
  onChange: (minutes: number) => void
  disabled?: boolean
  studentFirst: string
}) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" id={id} disabled={disabled} className={FIELD_TRIGGER}>
          <span className={cn("min-w-0 flex-1 truncate tabular-nums", value === null && "text-muted-foreground")}>
            {value === null ? "No times open" : formatSlot(value)}
          </span>
          <HugeiconsIcon icon={ArrowDown01Icon} strokeWidth={2} className="text-muted-foreground size-4 shrink-0" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-(--radix-popover-trigger-width) min-w-72 gap-0 p-1">
        <div role="radiogroup" aria-label="Time" className="flex flex-col">
          {times.map((t) => {
            const selected = t.minutes === value
            const unavailable = t.past || t.taken
            const note = t.past
              ? "Already passed"
              : t.taken
                ? `${studentFirst} is booked then`
                : t.others
                  ? `${t.others} other${t.others === 1 ? "" : "s"} booked`
                  : ""
            return (
              <button
                key={t.minutes}
                type="button"
                role="radio"
                aria-checked={selected}
                disabled={unavailable}
                onClick={() => {
                  onChange(t.minutes)
                  setOpen(false)
                }}
                className={cn(
                  FIELD_OPTION,
                  unavailable ? "text-muted-foreground cursor-not-allowed" : "hover:bg-accent cursor-pointer"
                )}
              >
                <span className={cn("shrink-0 tabular-nums", unavailable && "line-through", selected && "font-medium")}>
                  {formatSlot(t.minutes)}
                </span>
                <span className="text-muted-foreground min-w-0 flex-1 truncate text-right text-xs">{note}</span>
                <HugeiconsIcon
                  icon={Tick02Icon}
                  strokeWidth={2}
                  className={cn("size-4 shrink-0", !selected && "invisible")}
                  aria-hidden
                />
              </button>
            )
          })}
        </div>
      </PopoverContent>
    </Popover>
  )
}

/**
 * Adds the shared meetings calendar to the viewer's own: Google Calendar by
 * its link, anything else by the calendar's public iCal address.
 */
function SubscribeButton({ links }: { links: CalendarSubscription }) {
  const [open, setOpen] = useState(false)
  const webcal = links.ical?.replace(/^https?:/, "webcal:")

  async function copy() {
    if (!links.ical) return
    try {
      await navigator.clipboard.writeText(links.ical)
      toast.success("Calendar address copied")
    } catch {
      toast.error("Couldn’t copy. Select the address and copy it by hand.")
    }
  }

  return (
    <>
      <Button variant="outline" className="gap-2" onClick={() => setOpen(true)}>
        <HugeiconsIcon icon={CalendarDownload01Icon} strokeWidth={2} />
        Subscribe
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader className="pr-8">
            <DialogTitle>Add the meetings calendar to yours</DialogTitle>
            <DialogDescription>
              Every thesis meeting then shows alongside your own events, and stays current as meetings are
              booked or canceled.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-4">
            <section className="flex flex-col gap-2 rounded-lg border p-3">
              <p className="text-sm font-medium">Google Calendar</p>
              <p className="text-muted-foreground text-sm">
                Opens Google Calendar and offers to add Senior Thesis Meetings to your list.
              </p>
              <Button asChild className="self-start">
                <a href={links.google} target="_blank" rel="noreferrer">
                  Add to Google Calendar
                </a>
              </Button>
            </section>
            {links.ical && webcal ? (
              <section className="flex flex-col gap-2 rounded-lg border p-3">
                <p className="text-sm font-medium">Apple Calendar, Outlook and others</p>
                <p className="text-muted-foreground text-sm">
                  Open it in the calendar app on this device, or paste the address into any app that can
                  subscribe to a calendar. These apps check for changes every few hours, so a new booking can
                  take a while to appear.
                </p>
                <Button asChild variant="outline" className="self-start">
                  <a href={webcal}>Open in my calendar app</a>
                </Button>
                <div className="flex items-center gap-2">
                  <Input
                    readOnly
                    value={links.ical}
                    aria-label="Calendar address"
                    className="min-w-0 flex-1 text-xs"
                    onFocus={(e) => e.currentTarget.select()}
                  />
                  <Button type="button" variant="outline" className="shrink-0 gap-2" onClick={copy}>
                    <HugeiconsIcon icon={Copy01Icon} strokeWidth={2} />
                    Copy
                  </Button>
                </div>
              </section>
            ) : (
              <p className="text-muted-foreground rounded-lg border border-dashed p-3 text-sm">
                A link for Apple Calendar and Outlook appears here once the calendar is public. In Google
                Calendar, open Senior Thesis Meetings, then Settings and sharing, then Access permissions, and
                turn on &ldquo;Make available to public&rdquo;.
              </p>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}

/** A student's profile photo, or their initials when there isn't one. */
function StudentPhoto({ student, className }: { student: RosterStudent; className?: string }) {
  return (
    <Avatar className={cn("shrink-0", className)}>
      <AvatarImage src={student.profileImage || undefined} alt="" />
      <AvatarFallback className="text-[0.7em] font-medium">{initialsOf(student)}</AvatarFallback>
    </Avatar>
  )
}

function BookingForm({
  request,
  onClose,
  container,
  forAdvisor,
  rows,
  days,
  meetings,
  absences,
}: {
  request: BookingRequest
  onClose: () => void
  /** The dialog's content element, where the student picker's popup mounts. */
  container: RefObject<HTMLDivElement | null>
  forAdvisor: boolean
  rows: StudentRow[]
  days: MeetingSession[]
  meetings: ThesisMeeting[]
  /** Who school attendance has out; undefined until it loads. */
  absences: StudentAbsence[] | undefined
}) {
  const queryClient = useQueryClient()
  const [now] = useState(() => Date.now())
  // An advisor's own student is already chosen, as is a list of one; staff
  // pick from the class.
  const [studentId, setStudentId] = useState(
    () =>
      request.studentId ?? ((forAdvisor || rows.length === 1) && rows[0] ? String(rows[0].student.id) : "")
  )
  // The day asked for, unless it can't be booked; otherwise the next one that
  // can, skipping the days an already chosen student is out.
  const [date, setDate] = useState(() => {
    const asked = request.date ? days.find((d) => d.date === request.date) : undefined
    if (request.date && (!asked || !blockReason(asked))) return request.date
    const open = days.filter((d) => !blockReason(d))
    const isOut = (d: MeetingSession) => {
      const a = absenceOn(absences, studentId, d.date)
      return Boolean(a && !a.partial)
    }
    return (open.find((d) => !isOut(d)) ?? open[0])?.date ?? ""
  })
  const [picked, setPicked] = useState<number | null>(null)
  // Meetings happen during class, at school, so in person comes first.
  const [format, setFormat] = useState<MeetingFormat>("in-person")
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const row = rows.find((r) => String(r.student.id) === studentId) ?? null
  const day = days.find((d) => d.date === date) ?? null
  // A day opened from the schedule may not be in the list (the calendar is
  // still loading); it is still offered.
  const dayOptions = useMemo<MeetingSession[]>(
    () =>
      date && !day
        ? [{ date, session: "", isToday: false, isPast: false, status: "unknown", events: [], conflict: false }, ...days]
        : days,
    [date, day, days]
  )

  const times = useMemo(
    () =>
      bookingStartTimes().map((minutes) => {
        const start = date ? schoolInstant(date, minutes) : 0
        const end = start + MEETING_MINUTES * 60_000
        const live = date ? meetings.filter((m) => !m.canceled) : []
        return {
          minutes,
          past: Boolean(date) && start <= now,
          // One student can't be in two meetings at once, so any overlap rules a time out.
          taken:
            Boolean(row) &&
            live.some((m) => overlaps(m.start, m.end, start, end) && meetingIncludes(m, row!.student.studentEmail)),
          // "Others booked" means booked for this very start time, not merely overlapping it.
          others: live.filter((m) => m.start === start).length,
        }
      }),
    [date, meetings, row, now]
  )
  // The days school attendance has this student out, among the ones offered.
  const away = useMemo(() => {
    const map = new Map<string, StudentAbsence>()
    for (const d of dayOptions) {
      const a = absenceOn(absences, studentId, d.date)
      if (a) map.set(d.date, a)
    }
    return map
  }, [absences, studentId, dayOptions])
  const absence = away.get(date) ?? null
  /** Out for the whole day chosen: it can't be booked. */
  const out = Boolean(absence && !absence.partial)

  const open = times.filter((t) => !t.past && !t.taken)
  const startMinutes = picked !== null && open.some((t) => t.minutes === picked) ? picked : (open[0]?.minutes ?? null)
  const chosen = times.find((t) => t.minutes === startMinutes) ?? null

  const first = row?.student.firstName || "the student"
  const invitation = format === "video" ? "an invitation with a Google Meet link" : "an invitation"
  const guests = !row
    ? null
    : forAdvisor
      ? `Google Calendar emails ${invitation} to ${first}, you and the thesis supervisor.`
      : row.advisors.length
        ? `Google Calendar emails ${invitation} to ${first}, ${row.advisors.map(advisorName).join(" and ")}, the thesis supervisor and you.`
        : `${first} has no thesis advisor yet, so ${invitation} goes to ${first}, the thesis supervisor and you.`

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!row || !date || startMinutes === null || saving || out) return
    setSaving(true)
    setError(null)
    const result = await bookThesisMeeting({ studentId, date, startMinutes, format })
    if (!result.ok) {
      setSaving(false)
      setError(result.error)
      return
    }
    // Show it at once, then let the calendar confirm.
    queryClient.setQueryData<ThesisMeetingsResponse>(["thesis-meetings"], (old) =>
      old?.ok ? { ...old, meetings: [...old.meetings, result.meeting].sort((a, b) => a.start - b.start) } : old
    )
    void queryClient.invalidateQueries({ queryKey: ["thesis-meetings"] })
    const sent = result.emailed ? "Invitations and a confirmation email are on their way" : "Invitations are on their way"
    toast.success(`Booked with ${studentName(row.student)}`, {
      description: `${formatCalendarDate(date)}, ${formatSlot(startMinutes)}, ${
        format === "video" ? "video call" : "in person"
      }. ${
        format === "in-person"
          ? `${sent}.`
          : result.meeting.meetUrl
            ? `${sent}, with a Google Meet link.`
            : `${sent}. Google couldn’t add a Meet link to this one, so add it in Google Calendar before the meeting.`
      }`,
    })
    onClose()
  }

  if (rows.length === 0) {
    return (
      <p className="text-muted-foreground rounded-lg border border-dashed p-4 text-sm">
        {forAdvisor ? "No Business Thesis students are assigned to you yet." : "No seniors on the roster yet."}
      </p>
    )
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <Label htmlFor="booking-student">Student</Label>
        <StudentField
          id="booking-student"
          rows={rows}
          row={row}
          onChange={setStudentId}
          container={container}
          forAdvisor={forAdvisor}
          disabled={saving}
        />
      </div>

      <div className="flex flex-col gap-2">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-2">
            <Label htmlFor="booking-day">Class day</Label>
            {dayOptions.length === 0 ? (
              <p className="text-muted-foreground text-sm">No class days are left this term.</p>
            ) : (
              <ClassDayField
                id="booking-day"
                sessions={dayOptions}
                value={date}
                onChange={(d) => {
                  setDate(d)
                  setPicked(null)
                }}
                meetings={meetings}
                away={away}
                studentFirst={first}
                disabled={saving}
              />
            )}
          </div>
          <div className="flex min-w-0 flex-col gap-2">
            <Label htmlFor="booking-time">Time</Label>
            <TimeField
              id="booking-time"
              times={times}
              value={startMinutes}
              onChange={setPicked}
              disabled={saving || !date}
              studentFirst={first}
            />
          </div>
        </div>
        {absence && (
          <p role="status" className="text-xs font-medium text-amber-800 dark:text-amber-300">
            {absence.partial
              ? `School attendance has ${first} out for part of ${dayLabel(date)}. Check that ${first} will be in class before you book.`
              : `School attendance has ${first} out of school ${absenceWhen(absence)}. Pick another day.`}
          </p>
        )}
        <p className="text-muted-foreground text-xs">
          {open.length === 0 && date
            ? times.some((t) => t.taken)
              ? `${first} is already booked for this class. Pick another day.`
              : "This class has passed. Pick another day."
            : chosen && chosen.others > 0
              ? `${chosen.others} other ${chosen.others === 1 ? "meeting is" : "meetings are"} booked at this time, which is fine.`
              : "Every meeting is an hour."}
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <Label id="booking-format-label">Where</Label>
        <FormatField labelId="booking-format-label" value={format} onChange={setFormat} disabled={saving} />
        <p className="text-muted-foreground text-xs">
          {format === "video"
            ? "The invitation carries a Google Meet link."
            : "At SailFuture Academy, during class. No video link is added."}
        </p>
      </div>

      {guests && <p className="text-muted-foreground text-sm">{guests}</p>}
      {error && (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
          Not now
        </Button>
        <Button type="submit" disabled={!row || !date || startMinutes === null || saving || out}>
          {saving ? "Booking…" : "Book meeting"}
        </Button>
      </DialogFooter>
    </form>
  )
}

/** In person or a video call: one choice, as a segmented control. */
function FormatField({
  labelId,
  value,
  onChange,
  disabled,
}: {
  labelId: string
  value: MeetingFormat
  onChange: (f: MeetingFormat) => void
  disabled?: boolean
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([])
  function move(from: number, step: number) {
    const next = (from + step + MEETING_FORMATS.length) % MEETING_FORMATS.length
    onChange(MEETING_FORMATS[next].value)
    refs.current[next]?.focus()
  }
  return (
    <div
      role="radiogroup"
      aria-labelledby={labelId}
      className="bg-muted inline-flex w-fit rounded-lg p-[3px]"
    >
      {MEETING_FORMATS.map((f, i) => {
        const on = f.value === value
        return (
          <button
            key={f.value}
            ref={(el) => {
              refs.current[i] = el
            }}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            disabled={disabled}
            onClick={() => onChange(f.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowRight" || e.key === "ArrowDown") {
                e.preventDefault()
                move(i, 1)
              } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
                e.preventDefault()
                move(i, -1)
              }
            }}
            className={cn(
              "focus-visible:ring-ring/50 h-8 rounded-md px-3 text-sm font-medium transition-colors outline-none focus-visible:ring-[3px] disabled:pointer-events-none disabled:opacity-50",
              on ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
            )}
          >
            {f.label}
          </button>
        )
      })}
    </div>
  )
}

/**
 * Which student a meeting is with: a searchable list, or just the student
 * when there is only one to choose from.
 */
function StudentField({
  id,
  rows,
  row,
  onChange,
  container,
  forAdvisor,
  disabled,
}: {
  id: string
  rows: StudentRow[]
  row: StudentRow | null
  /** The chosen student's id, or "" when the field is cleared. */
  onChange: (studentId: string) => void
  /** The dialog the list opens inside. */
  container: RefObject<HTMLDivElement | null>
  forAdvisor: boolean
  disabled: boolean
}) {
  const students = useMemo(
    () => rows.map((r) => r.student).sort((a, b) => studentName(a).localeCompare(studentName(b))),
    [rows]
  )
  const advisorsOf = useMemo(() => new Map(rows.map((r) => [String(r.student.id), r.advisors])), [rows])
  const pickerAnchor = useComboboxAnchor()
  if (rows.length === 1 && row) {
    return (
      <div className="flex items-center gap-2.5 rounded-lg border px-3 py-2">
        <StudentPhoto student={row.student} className="size-7" />
        <span className="text-sm font-medium">{studentName(row.student)}</span>
      </div>
    )
  }
  return (
    <Combobox
      items={students}
      value={row?.student ?? null}
      onValueChange={(s) => onChange(s ? String((s as RosterStudent).id) : "")}
      itemToStringLabel={(s: RosterStudent) => studentName(s)}
      disabled={disabled}
    >
      <div ref={pickerAnchor}>
        <ComboboxInput id={id} placeholder="Search students…" className="w-full" disabled={disabled}>
          {/* The chosen student's photo sits in the field. */}
          {row && (
            <InputGroupAddon align="inline-start" className="pl-1.5">
              <StudentPhoto student={row.student} className="size-6" />
            </InputGroupAddon>
          )}
        </ComboboxInput>
      </div>
      <ComboboxContent anchor={pickerAnchor} container={container}>
        <ComboboxEmpty className="py-6">No students found.</ComboboxEmpty>
        <ComboboxList className="max-h-[min(20rem,calc(var(--available-height)-1rem))]">
          {(s: RosterStudent) => {
            const advisors = advisorsOf.get(String(s.id)) ?? []
            return (
              <ComboboxItem key={s.id} value={s} className="cursor-pointer gap-3 py-1.5 pr-9 pl-2">
                <StudentPhoto student={s} className="size-8" />
                <span className="flex min-w-0 flex-1 flex-col leading-tight">
                  <span className="truncate font-medium">{studentName(s)}</span>
                  {!forAdvisor && (
                    <span className="text-muted-foreground truncate text-xs">
                      {advisors.length ? advisors.map(advisorName).join(", ") : "No thesis advisor yet"}
                    </span>
                  )}
                </span>
              </ComboboxItem>
            )
          }}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  )
}

/** "13:05" for a time field, from minutes after midnight, and back. */
const toTimeValue = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`
const fromTimeValue = (value: string): number | null => {
  const m = value.match(/^(\d{2}):(\d{2})/)
  return m ? Number(m[1]) * 60 + Number(m[2]) : null
}

/** How far back a meeting can be logged: what the meetings list reads. */
const LOG_BACK_DAYS = 365

/**
 * Logging a meeting that already happened: one student, the date and the
 * time it started. It goes on the shared calendar as a record, with the
 * student and their thesis advisor on it, and nobody is emailed.
 */
function LogMeetingDialog({
  request,
  onClose,
  forAdvisor,
  rows,
  meetings,
}: {
  /** What to open on; null while closed. */
  request: { studentId?: string } | null
  onClose: () => void
  forAdvisor: boolean
  /** Null while the roster is still loading. */
  rows: StudentRow[] | null
  meetings: ThesisMeeting[]
}) {
  const dialogRef = useRef<HTMLDivElement>(null)
  return (
    <Dialog open={request !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent ref={dialogRef} className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader className="pr-8">
          <DialogTitle>Log a past meeting</DialogTitle>
          <DialogDescription>
            For a thesis meeting that already happened and isn’t on the calendar. It’s added as a record, and no
            one is emailed.
          </DialogDescription>
        </DialogHeader>
        {request &&
          (rows === null ? (
            <p className="text-muted-foreground rounded-lg border border-dashed p-4 text-sm">Loading students…</p>
          ) : rows.length === 0 ? (
            <p className="text-muted-foreground rounded-lg border border-dashed p-4 text-sm">
              {forAdvisor ? "No Business Thesis students are assigned to you yet." : "No seniors on the roster yet."}
            </p>
          ) : (
            <LogMeetingForm
              request={request}
              onClose={onClose}
              container={dialogRef}
              forAdvisor={forAdvisor}
              rows={rows}
              meetings={meetings}
            />
          ))}
      </DialogContent>
    </Dialog>
  )
}

function LogMeetingForm({
  request,
  onClose,
  container,
  forAdvisor,
  rows,
  meetings,
}: {
  request: { studentId?: string }
  onClose: () => void
  container: RefObject<HTMLDivElement | null>
  forAdvisor: boolean
  rows: StudentRow[]
  meetings: ThesisMeeting[]
}) {
  const queryClient = useQueryClient()
  const [now] = useState(() => Date.now())
  const [today] = useState(() => schoolNow().date)
  const [studentId, setStudentId] = useState(
    () => request.studentId ?? (rows.length === 1 ? String(rows[0].student.id) : "")
  )
  const [date, setDate] = useState("")
  // Meetings are held in class, so that is where the time starts.
  const [time, setTime] = useState(() => toTimeValue(CLASS_MEETING.startMinutes))
  const [format, setFormat] = useState<MeetingFormat>("in-person")
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const row = rows.find((r) => String(r.student.id) === studentId) ?? null
  const first = row?.student.firstName || "the student"
  const startMinutes = fromTimeValue(time)
  const earliest = addDays(today, -LOG_BACK_DAYS)
  const start = date && startMinutes !== null ? schoolInstant(date, startMinutes) : null
  const end = start === null ? null : start + MEETING_MINUTES * 60_000

  // What stops this one being saved, said before the server has to.
  const problem =
    start === null || end === null || !date
      ? null
      : date < earliest
        ? "That is more than a year back, further than the meetings list reads."
        : start > now
          ? "That time hasn’t come yet. Use “Book a thesis meeting” for a meeting still to come."
          : startMinutes !== null && startMinutes > 24 * 60 - MEETING_MINUTES
            ? "Pick a start time before 11:00 pm."
            : row &&
                meetings.some(
                  (m) =>
                    !m.canceled && overlaps(m.start, m.end, start, end) && meetingIncludes(m, row.student.studentEmail)
                )
              ? `${first} already has a meeting on the calendar at that time.`
              : null

  const who = !row
    ? null
    : forAdvisor
      ? `It’s saved with ${first} and you on it. No invitations go out.`
      : row.advisors.length
        ? `It’s saved with ${first} and ${row.advisors.map(advisorName).join(" and ")} on it, and counts as a meeting held for both. No invitations go out.`
        : `${first} has no thesis advisor yet, so it’s saved with only ${first} on it. No invitations go out.`

  const ready = Boolean(row && date && startMinutes !== null && !problem)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!row || !date || startMinutes === null || problem || saving) return
    setSaving(true)
    setError(null)
    const result = await bookThesisMeeting({ studentId, date, startMinutes, format, logged: true })
    if (!result.ok) {
      setSaving(false)
      setError(result.error)
      return
    }
    queryClient.setQueryData<ThesisMeetingsResponse>(["thesis-meetings"], (old) =>
      old?.ok ? { ...old, meetings: [...old.meetings, result.meeting].sort((a, b) => a.start - b.start) } : old
    )
    void queryClient.invalidateQueries({ queryKey: ["thesis-meetings"] })
    toast.success(`Logged a meeting with ${studentName(row.student)}`, {
      description: `${formatCalendarDate(date)}, ${formatSlot(startMinutes)}, ${
        format === "video" ? "video call" : "in person"
      }. It’s on the shared calendar, and no one was emailed.`,
    })
    onClose()
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <Label htmlFor="log-student">Student</Label>
        <StudentField
          id="log-student"
          rows={rows}
          row={row}
          onChange={setStudentId}
          container={container}
          forAdvisor={forAdvisor}
          disabled={saving}
        />
      </div>

      <div className="flex flex-col gap-2">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-2">
            <Label htmlFor="log-date">Date</Label>
            <Input
              id="log-date"
              type="date"
              required
              value={date}
              min={earliest}
              max={today}
              onChange={(e) => setDate(e.target.value)}
              disabled={saving}
            />
          </div>
          <div className="flex min-w-0 flex-col gap-2">
            <Label htmlFor="log-time">Started at</Label>
            <Input
              id="log-time"
              type="time"
              required
              step={300}
              value={time}
              onChange={(e) => setTime(e.target.value)}
              disabled={saving}
            />
          </div>
        </div>
        {problem ? (
          <p role="alert" className="text-destructive text-xs font-medium">
            {problem}
          </p>
        ) : (
          <p className="text-muted-foreground text-xs">
            Eastern time. Every meeting is recorded as an hour
            {startMinutes !== null && date ? `: ${formatSlot(startMinutes)}.` : "."}
          </p>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <Label id="log-format-label">Where it happened</Label>
        <FormatField labelId="log-format-label" value={format} onChange={setFormat} disabled={saving} />
      </div>

      {who && <p className="text-muted-foreground text-sm">{who}</p>}
      {error && (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
          Not now
        </Button>
        <Button type="submit" disabled={!ready || saving}>
          {saving ? "Saving…" : "Log meeting"}
        </Button>
      </DialogFooter>
    </form>
  )
}

/** The school's calendar date (YYYY-MM-DD) a meeting falls on. */
const dayKey = (ms: number) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(ms))

const clock = (ms: number) =>
  new Date(ms).toLocaleTimeString("en-US", {
    timeZone: "America/New_York",
    hour: "numeric",
    minute: "2-digit",
  })

/**
 * One class day: what's already booked on it, and a button to book an hour
 * on that day.
 */
function DaySheet({
  day,
  onClose,
  meetings,
  studentsByEmail,
  absences,
  rows,
  loading,
  configured,
  onBook,
}: {
  day: MeetingSession | null
  onClose: () => void
  meetings: ThesisMeeting[]
  studentsByEmail: Map<string, RosterStudent>
  /** Who school attendance has out; undefined until it loads. */
  absences: StudentAbsence[] | undefined
  /** Each senior with their thesis advisors; null while loading. */
  rows: StudentRow[] | null
  loading: boolean
  configured: boolean
  /** Opens booking on this day; undefined until the meetings have loaded. */
  onBook: ((date: string) => void) | undefined
}) {
  const booked = useMemo(
    () =>
      day
        ? meetings.filter((m) => !m.canceled && dayKey(m.start) === day.date).sort((a, b) => a.start - b.start)
        : [],
    [day, meetings]
  )
  const advisorsOf = useMemo(() => new Map((rows ?? []).map((r) => [String(r.student.id), r.advisors])), [rows])
  return (
    <Sheet open={day !== null} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="flex flex-col gap-0 p-0 sm:max-w-xl">
        <SheetHeader className="shrink-0 gap-1 border-b px-6 py-5 pr-12">
          <SheetTitle className="text-lg font-semibold">
            {day ? formatCalendarDate(day.date) : "Class day"}
          </SheetTitle>
          <SheetDescription>
            {day?.session ?? "Class session"}, {CLASS_MEETING.startLabel} – {CLASS_MEETING.endLabel} Eastern.
            {day?.status === "unknown" && " Not on the school calendar yet."}
            {day?.conflict && " A school event runs during class this day."}
          </SheetDescription>
        </SheetHeader>
        <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
          <section>
            <p className="text-muted-foreground text-[11px] font-medium tracking-wide uppercase">
              Booked this day
            </p>
            {!configured ? (
              <p className="text-muted-foreground mt-2 text-sm">
                Bookings show here once the shared meetings calendar is connected.
              </p>
            ) : loading ? (
              <div className="mt-2 space-y-2">
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
              </div>
            ) : booked.length === 0 ? (
              <p className="text-muted-foreground mt-2 rounded-lg border border-dashed p-3 text-sm">
                Nothing booked yet.
              </p>
            ) : (
              <div className="mt-2 overflow-hidden rounded-lg border">
                {/* Fixed columns, so a long name is cut short instead of wrapping the row. */}
                <Table className="table-fixed">
                  <TableHeader>
                    <TableRow className="bg-muted/40 hover:bg-muted/40">
                      <TableHead className="w-[10.5rem] pl-4">Time</TableHead>
                      <TableHead>Student</TableHead>
                      <TableHead className="pr-4">Thesis advisor</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {booked.map((m) => {
                      const who = [...studentsByEmail.entries()]
                        .filter(([email]) => email && meetingIncludes(m, email))
                        .map(([, s]) => s)
                      const names = who.map(studentName).join(", ")
                      const advisors = [
                        ...new Set(who.flatMap((s) => (advisorsOf.get(String(s.id)) ?? []).map(advisorName))),
                      ].join(", ")
                      const outStudent = who.find((s) => absenceOn(absences, s.id, day?.date))
                      const absence = outStudent ? absenceOn(absences, outStudent.id, day?.date) : null
                      return (
                        <TableRow key={m.id} className="hover:bg-transparent">
                          <TableCell className="pl-4 font-medium tabular-nums">
                            {clock(m.start)} – {clock(m.end)}
                          </TableCell>
                          <TableCell>
                            <span className="flex min-w-0 items-center gap-2.5">
                              {who[0] && <StudentPhoto student={who[0]} className="size-7" />}
                              {/* The badge sits under the name: beside it, the column is too narrow for both. */}
                              <span className="flex min-w-0 flex-col items-start gap-1">
                                <span className="max-w-full truncate font-medium" title={names || undefined}>
                                  {names || m.title || "Thesis meeting"}
                                </span>
                                {outStudent && absence && (
                                  <OutBadge absence={absence} name={outStudent.firstName || studentName(outStudent)} />
                                )}
                              </span>
                            </span>
                          </TableCell>
                          <TableCell className="text-muted-foreground pr-4">
                            <span className="block truncate" title={advisors || undefined}>
                              {advisors || (who.length ? "No advisor yet" : "–")}
                            </span>
                          </TableCell>
                        </TableRow>
                      )
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </section>
          {day && day.events.length > 0 && (
            <section>
              <p className="text-muted-foreground text-[11px] font-medium tracking-wide uppercase">
                Event conflict
              </p>
              <ul className="mt-2 divide-y overflow-hidden rounded-lg border">
                {day.events.map((e) => {
                  return (
                    <li key={e.id} className="flex items-start gap-3 bg-amber-50/60 px-4 py-3 dark:bg-amber-500/5">
                      <span className={cn("mt-1.5 size-2 shrink-0 rounded-full", eventCategory(e).dot)} aria-hidden />
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-medium">{e.title}</span>
                        <span className="text-muted-foreground block text-xs">
                          {formatEventTime(e)}
                          {e.location && ` · ${e.location}`}
                          {e.mandatory && " · Mandatory"}
                        </span>
                      </span>
                    </li>
                  )
                })}
              </ul>
            </section>
          )}
          {day && !day.isPast && (
            <section>
              <p className="text-muted-foreground text-[11px] font-medium tracking-wide uppercase">
                Book a time
              </p>
              {blockReason(day) ? (
                <p className="text-muted-foreground mt-1 text-sm">
                  Meetings can&rsquo;t be booked on this day: {blockReason(day)}.
                </p>
              ) : (
                <>
                  <p className="text-muted-foreground mt-1 mb-3 text-sm">
                    An hour with a student during this class. The student, their advisor and the
                    thesis supervisor get a calendar invitation.
                  </p>
                  <BookButton label="Book a time" onBook={onBook && (() => onBook(day.date))} />
                </>
              )}
            </section>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}

/**
 * Today's meetings and every later booking, as a table: when, who and with
 * which advisor. Today's stay listed all day, marked while one is under way
 * and once it's over. A row with a student on it opens that student's
 * meetings.
 */
function UpcomingCard({
  forAdvisor,
  onBook,
  onLog,
  subscribe,
  meetings,
  now,
  today,
  absences,
  rows,
  loading,
  configured,
  failed,
  viewerEmail,
  canCancel,
  onOpenStudent,
}: {
  forAdvisor: boolean
  onBook: (() => void) | undefined
  /** Opens the dialog for a meeting that already happened; undefined until
      the calendar can be written to. */
  onLog: (() => void) | undefined
  /** Links for adding the shared calendar to your own, when there are any. */
  subscribe: CalendarSubscription | undefined
  /** Today's meetings and every later one, soonest first. */
  meetings: ThesisMeeting[]
  now: number
  /** Today's date at school, YYYY-MM-DD. */
  today: string
  /** Who school attendance has out; undefined until it loads. */
  absences: StudentAbsence[] | undefined
  rows: StudentRow[] | null
  loading: boolean
  configured: boolean
  failed: boolean
  /** The advisor looking, who cancels only meetings they are on; null for staff. */
  viewerEmail: string | null
  /** Whether the calendar can be written to at all. */
  canCancel: boolean
  onOpenStudent: (studentId: string) => void
}) {
  // The meeting waiting on the "are you sure" dialog, and who it is with.
  const [canceling, setCanceling] = useState<{ meeting: ThesisMeeting; withWhom: string } | null>(null)
  const cancelable = (m: ThesisMeeting) => canCancel && canRemove(m, now, viewerEmail)
  const anyCancelable = meetings.some(cancelable)

  return (
    <Card>
      <CardHeader className="border-b">
        <div className="flex flex-wrap items-center gap-3">
          <IconTile icon={Calendar03Icon} />
          <div className="min-w-0 flex-1">
            <CardTitle>Today and upcoming meetings</CardTitle>
            <CardDescription>
              From the shared Senior Thesis Meetings calendar: today&rsquo;s meetings, then every later booking,
              each with its Google Meet link. Select a meeting to see that student&rsquo;s meetings
              {anyCancelable ? ", or use the trash can to take one off the calendar" : ""}.
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {subscribe && <SubscribeButton links={subscribe} />}
            {onLog && <LogButton onLog={onLog} />}
            <BookButton onBook={onBook} />
          </div>
        </div>
      </CardHeader>
      <CardContent className="px-0">
        {!configured ? (
          <p className="text-muted-foreground px-6 text-sm">
            {forAdvisor
              ? "Bookings show here once the shared meetings calendar is connected."
              : "Connect the meetings calendar to list bookings here. The steps are under Meetings by student."}
          </p>
        ) : loading ? (
          <div className="space-y-2 px-6">
            {Array.from({ length: 3 }).map((_, i) => (
              <Skeleton key={i} className="h-10 w-full" />
            ))}
          </div>
        ) : failed ? (
          <p className="text-muted-foreground px-6 text-sm">
            The meetings calendar couldn&rsquo;t be read just now.
          </p>
        ) : meetings.length === 0 ? (
          <p className="text-muted-foreground mx-6 rounded-lg border border-dashed p-3 text-sm">
            No meetings today, and nothing booked after.
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-6">Date</TableHead>
                <TableHead>Time</TableHead>
                <TableHead>Student</TableHead>
                {!forAdvisor && <TableHead>Advisor</TableHead>}
                <TableHead className={anyCancelable ? undefined : "pr-6"}>Video call</TableHead>
                {anyCancelable && (
                  <TableHead className="w-0 pr-6">
                    <span className="sr-only">Cancel</span>
                  </TableHead>
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              {meetings.map((m) => {
                const who = (rows ?? []).filter((r) => meetingIncludes(m, r.student.studentEmail))
                const first = who[0]
                const outRow = who.find((r) => absenceOn(absences, r.student.id, dayKey(m.start)))
                const absence = outRow ? absenceOn(absences, outRow.student.id, dayKey(m.start)) : null
                const isToday = dayKey(m.start) === today
                const underWay = m.start <= now && m.end > now
                const over = m.end <= now
                return (
                  <TableRow
                    key={m.id}
                    {...(first ? rowButtonProps(() => onOpenStudent(String(first.student.id))) : {})}
                  >
                    <TableCell className={cn("pl-6 font-medium", over && "text-muted-foreground")}>
                      {isToday ? (
                        <>
                          Today
                          <span className="text-muted-foreground ml-1.5 font-normal">{formatDay(m.start)}</span>
                        </>
                      ) : (
                        formatDay(m.start)
                      )}
                    </TableCell>
                    <TableCell className="text-muted-foreground tabular-nums">
                      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        {clock(m.start)} – {clock(m.end)}
                        {underWay ? (
                          <Badge>Now</Badge>
                        ) : over ? (
                          <Badge variant="outline" className="text-muted-foreground">
                            Ended
                          </Badge>
                        ) : null}
                      </span>
                    </TableCell>
                    <TableCell>
                      {who.length ? (
                        <div className="flex items-center gap-2.5">
                          <Avatar className="size-7">
                            <AvatarImage src={first!.student.profileImage || undefined} alt="" />
                            <AvatarFallback className="text-[10px]">{initialsOf(first!.student)}</AvatarFallback>
                          </Avatar>
                          <span className="font-medium">{who.map((r) => studentName(r.student)).join(", ")}</span>
                          {outRow && absence && (
                            <OutBadge absence={absence} name={outRow.student.firstName || studentName(outRow.student)} />
                          )}
                        </div>
                      ) : (
                        <span className="text-muted-foreground">{m.title || "Thesis meeting"}</span>
                      )}
                    </TableCell>
                    {!forAdvisor && (
                      <TableCell className="text-muted-foreground">
                        {first?.advisors.length ? <AdvisorChips advisors={first.advisors} /> : "–"}
                      </TableCell>
                    )}
                    <TableCell className={anyCancelable ? undefined : "pr-6"}>
                      {m.meetUrl && !over ? (
                        <Button asChild size="sm" variant={underWay ? "default" : "outline"} className="gap-1.5">
                          {/* The row opens the student's meetings; the link only joins the call. */}
                          <a
                            href={m.meetUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={`Join the Google Meet call on ${formatDay(m.start)} at ${clock(m.start)}`}
                            onClick={(e) => e.stopPropagation()}
                            onKeyDown={(e) => e.stopPropagation()}
                          >
                            <HugeiconsIcon icon={Video01Icon} strokeWidth={2} className="size-4" />
                            Join Meet
                          </a>
                        </Button>
                      ) : (
                        <span className="text-muted-foreground">
                          {over ? "–" : m.format === "in-person" ? "In person" : "No link yet"}
                        </span>
                      )}
                    </TableCell>
                    {anyCancelable && (
                      <TableCell className="pr-6 text-right">
                        {cancelable(m) && (
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                            aria-label={`${removalVerb(m, now)} the meeting on ${formatDay(m.start)} at ${clock(m.start)}`}
                            title={`${removalVerb(m, now)} meeting`}
                            // The row opens the student's meetings; the button only cancels.
                            onKeyDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.stopPropagation()
                              setCanceling({
                                meeting: m,
                                withWhom: who.map((r) => studentName(r.student)).join(", "),
                              })
                            }}
                          >
                            <HugeiconsIcon icon={Delete02Icon} strokeWidth={2} />
                          </Button>
                        )}
                      </TableCell>
                    )}
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        )}
      </CardContent>
      <CancelMeetingDialog
        meeting={canceling?.meeting ?? null}
        studentName={canceling?.withWhom ?? ""}
        now={now}
        onClose={() => setCanceling(null)}
      />
    </Card>
  )
}

/** "Thu, Oct 29" in the school's zone. */
const formatDay = (ms: number) =>
  new Date(ms).toLocaleDateString("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    month: "short",
    day: "numeric",
  })

type MeetingState = "Held" | "Now" | "Upcoming" | "Canceled" | "Declined"

/**
 * Whether this viewer may take the meeting off the calendar, as the server
 * also decides it. Staff (no `viewerEmail`) can take off any meeting. An
 * advisor only one of their own, and only before it starts or when it was
 * logged afterward: a meeting that happened is the record of who met.
 */
function canRemove(m: ThesisMeeting, now: number, viewerEmail: string | null): boolean {
  if (m.canceled) return false
  if (viewerEmail === null) return true
  return (m.start > now || m.logged === true) && meetingIncludes(m, viewerEmail)
}

/**
 * What taking a meeting off the calendar is called. One still to come is
 * canceled, and Google tells the guests. One that has started is deleted and
 * one logged afterward is removed, both without telling anyone.
 */
const removalVerb = (m: ThesisMeeting, now: number): "Cancel" | "Delete" | "Remove" =>
  m.logged ? "Remove" : m.start > now ? "Cancel" : "Delete"

function meetingState(m: ThesisMeeting, studentEmail: string, now: number): MeetingState {
  if (m.canceled) return "Canceled"
  if (m.attendees.some((a) => a.email === studentEmail && a.response === "DECLINED")) return "Declined"
  if (m.start > now) return "Upcoming"
  return m.end > now ? "Now" : "Held"
}

/** Marks a meeting written down after it happened, not booked ahead. */
function LoggedNote() {
  return (
    <span className="text-muted-foreground text-xs" title="Added after it happened, not booked ahead of time.">
      Logged afterward
    </span>
  )
}

/** A meeting that can still be joined: to come, or under way. */
const stillOn = (state: MeetingState) => state === "Upcoming" || state === "Now"

/** A meeting's state as a badge: solid navy under way, pale navy to come,
    green held, red declined, gray canceled. */
function MeetingStateBadge({ state }: { state: MeetingState }) {
  if (state === "Declined") return <Badge variant="destructive">Declined</Badge>
  if (state === "Canceled") {
    return (
      <Badge variant="outline" className="text-muted-foreground">
        Canceled
      </Badge>
    )
  }
  if (state === "Now") return <Badge>Now</Badge>
  return (
    <Badge
      variant="secondary"
      className={
        state === "Upcoming"
          ? "bg-primary/10 text-primary"
          : "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300"
      }
    >
      {state}
    </Badge>
  )
}

/**
 * One student's thesis meetings: a row per meeting on the shared calendar,
 * oldest at the top and the latest at the bottom, booking another, and links
 * into their thesis. A row opens that meeting's details.
 */
function StudentMeetingsSheet({
  row,
  meetings,
  people,
  now,
  forAdvisor,
  viewerEmail,
  canCancel,
  onBook,
  onLog,
  onClose,
}: {
  row: StudentRow | null
  meetings: ThesisMeeting[]
  /** Who a meeting's guests are, for its details. */
  people: Map<string, MeetingPerson>
  now: number
  forAdvisor: boolean
  /** An advisor's own email: they cancel only meetings they are on. Null for staff. */
  viewerEmail: string | null
  canCancel: boolean
  onBook: ((studentId: string) => void) | undefined
  /** Logs a meeting with this student that already happened. */
  onLog: ((studentId: string) => void) | undefined
  onClose: () => void
}) {
  const student = row?.student
  const email = (student?.studentEmail ?? "").trim().toLowerCase()
  const list = useMemo(() => {
    if (!email) return []
    const mine = meetings.filter(
      (m) =>
        m.mentions.includes(email) || m.attendees.some((a) => a.email === email)
    )
    // In date order: the oldest at the top, the latest booking at the bottom.
    return mine.sort((a, b) => a.start - b.start)
  }, [meetings, email])
  const id = student ? String(student.id) : ""
  const [canceling, setCanceling] = useState<ThesisMeeting | null>(null)
  // The meeting whose details are open over this sheet.
  const [detailId, setDetailId] = useState<string | null>(null)
  const detail = (row !== null && detailId !== null && list.find((m) => m.id === detailId)) || null
  const cancelable = (m: ThesisMeeting) => canCancel && canRemove(m, now, viewerEmail)
  const anyCancelable = list.some(cancelable)
  // A video link only matters for a meeting to come or under way.
  const joinable = (m: ThesisMeeting, state: MeetingState) => (stillOn(state) && m.meetUrl ? m.meetUrl : null)
  const anyJoinable = list.some((m) => joinable(m, meetingState(m, email, now)))

  return (
    <Sheet
      open={row !== null}
      onOpenChange={(o) => {
        if (o) return
        setDetailId(null)
        onClose()
      }}
    >
      <SheetContent className="flex flex-col gap-0 p-0 sm:max-w-2xl">
        <SheetHeader className="shrink-0 gap-3 border-b px-6 py-5 pr-12">
          <div className="flex items-center gap-3">
            <Avatar className="size-11">
              <AvatarImage src={student?.profileImage || undefined} alt="" />
              <AvatarFallback>{student ? initialsOf(student) : ""}</AvatarFallback>
            </Avatar>
            <div className="min-w-0">
              <SheetTitle className="truncate text-lg font-semibold">
                {student ? studentName(student) : "Student"}
              </SheetTitle>
              <SheetDescription className="truncate">
                {forAdvisor
                  ? "Your thesis meetings with this student"
                  : row?.advisors.length
                    ? `Advisor: ${row.advisors.map(advisorName).join(", ")}`
                    : "No thesis advisor yet"}
              </SheetDescription>
            </div>
          </div>
          {student && (
            <div className="flex flex-wrap gap-2">
              <BookButton size="sm" label="Book a meeting" onBook={onBook && (() => onBook(id))} />
              {onLog && <LogButton size="sm" onLog={() => onLog(id)} />}
              <Button asChild size="sm" variant="outline">
                <Link href={`/admin/business-thesis/${id}`}>Open Business Thesis</Link>
              </Button>
              <Button asChild size="sm" variant="outline">
                <Link href={`/admin/business-thesis/${id}/review`}>Review</Link>
              </Button>
              <Button asChild size="sm" variant="outline">
                <a href={`/public/business-thesis/${id}`} target="_blank" rel="noopener noreferrer">
                  Public page
                </a>
              </Button>
            </div>
          )}
        </SheetHeader>
        <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
          {list.length === 0 ? (
            <p className="text-muted-foreground rounded-lg border border-dashed p-3 text-sm">
              No thesis meetings on the shared calendar yet.
            </p>
          ) : (
            <div className="overflow-hidden rounded-lg border">
              <Table>
                <TableHeader>
                  <TableRow className="bg-muted/40 hover:bg-muted/40">
                    <TableHead className="pl-4">Date</TableHead>
                    <TableHead>Time</TableHead>
                    <TableHead className="pr-4">Status</TableHead>
                    {anyJoinable && <TableHead className="pr-4">Video call</TableHead>}
                    {anyCancelable && <TableHead className="w-0 pr-4" />}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {list.map((mt) => {
                    const state = meetingState(mt, email, now)
                    const meetUrl = joinable(mt, state)
                    // The buttons in a row act on their own, without opening it.
                    const own = {
                      onClick: (e: React.MouseEvent) => e.stopPropagation(),
                      onKeyDown: (e: React.KeyboardEvent) => e.stopPropagation(),
                    }
                    return (
                      <TableRow
                        key={mt.id}
                        {...rowButtonProps(() => setDetailId(mt.id))}
                        aria-haspopup="dialog"
                        aria-label={`Meeting on ${formatDay(mt.start)} at ${clock(mt.start)}: details`}
                      >
                        <TableCell className="pl-4 font-medium">{formatDay(mt.start)}</TableCell>
                        <TableCell className="text-muted-foreground tabular-nums">
                          {clock(mt.start)} – {clock(mt.end)}
                        </TableCell>
                        <TableCell className="pr-4">
                          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <MeetingStateBadge state={state} />
                            {mt.logged && <LoggedNote />}
                          </span>
                        </TableCell>
                        {anyJoinable && (
                          <TableCell className="pr-4">
                            {meetUrl && (
                              <Button asChild size="sm" variant="outline">
                                <a
                                  href={meetUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  aria-label={`Join the Google Meet call on ${formatDay(mt.start)}`}
                                  {...own}
                                >
                                  Join Meet
                                </a>
                              </Button>
                            )}
                          </TableCell>
                        )}
                        {anyCancelable && (
                          <TableCell className="pr-4 text-right">
                            {cancelable(mt) && (
                              <Button
                                size="icon-sm"
                                variant="ghost"
                                className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                                aria-label={`${removalVerb(mt, now)} the meeting on ${formatDay(mt.start)}`}
                                title={`${removalVerb(mt, now)} meeting`}
                                onKeyDown={own.onKeyDown}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  setCanceling(mt)
                                }}
                              >
                                <HugeiconsIcon icon={Delete02Icon} strokeWidth={2} />
                              </Button>
                            )}
                          </TableCell>
                        )}
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </div>
        <CancelMeetingDialog
          meeting={canceling}
          studentName={student ? studentName(student) : "this student"}
          now={now}
          onClose={() => setCanceling(null)}
        />
        <MeetingDetailsSheet
          meeting={detail}
          now={now}
          people={people}
          canDelete={detail !== null && cancelable(detail)}
          onClose={() => setDetailId(null)}
        />
      </SheetContent>
    </Sheet>
  )
}

/** How the warning reads for each way a meeting leaves the calendar. */
const REMOVAL_COPY = {
  Cancel: {
    title: "Cancel this meeting?",
    body: "It comes off the shared calendar and Google emails everyone invited that it’s canceled. This can’t be undone.",
    action: "Cancel meeting",
    working: "Canceling…",
    done: "Meeting canceled",
  },
  Delete: {
    title: "Delete this meeting?",
    body: "It comes off the shared calendar and no longer counts as a meeting held. No one is emailed. This can’t be undone, but you can log it again as a past meeting.",
    action: "Delete meeting",
    working: "Deleting…",
    done: "Meeting deleted",
  },
  Remove: {
    title: "Remove this logged meeting?",
    body: "It comes off the shared calendar and no longer counts as a meeting held. No one is emailed. This can’t be undone, but you can log it again.",
    action: "Remove meeting",
    working: "Removing…",
    done: "Logged meeting removed",
  },
} as const

/**
 * Confirms before a meeting leaves the calendar: a cancellation Google tells
 * the guests about, or the quiet deletion of one that already started.
 */
function CancelMeetingDialog({
  meeting,
  studentName: name,
  now,
  onClose,
  onDone,
}: {
  meeting: ThesisMeeting | null
  /** Who the meeting is with; empty when no student on it is known. */
  studentName: string
  now: number
  onClose: () => void
  /** Runs once the meeting is gone, after `onClose`. */
  onDone?: () => void
}) {
  const queryClient = useQueryClient()
  const [working, setWorking] = useState(false)
  const copy = REMOVAL_COPY[meeting ? removalVerb(meeting, now) : "Cancel"]

  async function confirm(e: React.MouseEvent) {
    e.preventDefault()
    if (!meeting || working) return
    setWorking(true)
    const error = await cancelThesisMeeting(meeting.id)
    setWorking(false)
    if (error) {
      toast.error(error)
      return
    }
    queryClient.setQueryData<ThesisMeetingsResponse>(["thesis-meetings"], (old) =>
      old?.ok ? { ...old, meetings: old.meetings.filter((m) => m.id !== meeting.id) } : old
    )
    void queryClient.invalidateQueries({ queryKey: ["thesis-meetings"] })
    toast.success(copy.done)
    onClose()
    onDone?.()
  }

  return (
    <AlertDialog open={meeting !== null} onOpenChange={(o) => !o && !working && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogMedia className="bg-destructive/10 text-destructive">
            <HugeiconsIcon icon={Alert02Icon} strokeWidth={2} />
          </AlertDialogMedia>
          <AlertDialogTitle>{copy.title}</AlertDialogTitle>
          <AlertDialogDescription>
            {meeting ? (
              <>
                <span className="text-foreground font-medium">
                  {formatDay(meeting.start)}, {clock(meeting.start)} – {clock(meeting.end)}
                  {name ? ` with ${name}` : ""}.
                </span>{" "}
                {copy.body}
              </>
            ) : (
              ""
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={working}>Keep meeting</AlertDialogCancel>
          <AlertDialogAction
            onClick={confirm}
            disabled={working}
            // "!" because the button's own navy background otherwise wins.
            className="bg-destructive! hover:bg-destructive/90! text-white!"
          >
            {working ? copy.working : copy.action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** Someone on a meeting's invitation, as the app knows them. */
export interface MeetingPerson {
  name: string
  /** "Student", "Thesis advisor": what they are to the meeting. */
  role: string
  image?: string | null
  /** Set for a student: the sheet links into their thesis. */
  studentId?: string
}

const RESPONSE_LABEL: Record<string, string> = {
  ACCEPTED: "Accepted",
  DECLINED: "Declined",
  TENTATIVE: "Maybe",
}

const initialsFrom = (name: string) =>
  name
    .split(/[\s@.]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p.charAt(0))
    .join("")
    .toUpperCase() || "?"

const fullDay = (ms: number) =>
  new Date(ms).toLocaleDateString("en-US", {
    timeZone: "America/New_York",
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  })

/**
 * One thesis meeting: when it is, whether it happened, its Google Meet link,
 * and who is on the invitation with how each of them answered. With
 * `canDelete`, it can also be taken off the calendar from here.
 */
export function MeetingDetailsSheet({
  meeting,
  now,
  people,
  canDelete = false,
  onClose,
}: {
  meeting: ThesisMeeting | null
  now: number
  /** Who the guests are, by lowercased email. Anyone else shows under the
      name Google has for them. */
  people: Map<string, MeetingPerson>
  /** Whether the viewer may cancel or delete this meeting. */
  canDelete?: boolean
  onClose: () => void
}) {
  // Keeps the last meeting on screen while the sheet slides shut.
  const [shown, setShown] = useState(meeting)
  if (meeting && meeting !== shown) setShown(meeting)
  const m = meeting ?? shown
  // Whether the "are you sure" dialog is up.
  const [removing, setRemoving] = useState(false)

  const guests = (m?.attendees ?? []).map((a) => {
    const known = people.get(a.email)
    return {
      email: a.email,
      name: known?.name || a.name || a.email,
      role: known?.role ?? "",
      image: known?.image ?? null,
      studentId: known?.studentId,
      response: a.response ?? "",
    }
  })
  // The student first, then everyone else as invited.
  guests.sort((a, b) => Number(Boolean(b.studentId)) - Number(Boolean(a.studentId)))
  const student = guests.find((g) => g.studentId)
  const state = m ? meetingState(m, student?.email ?? "", now) : "Held"
  const upcoming = stillOn(state)

  return (
    <Sheet open={meeting !== null} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="flex flex-col gap-0 p-0 sm:max-w-lg">
        <SheetHeader className="shrink-0 gap-3 border-b px-6 py-5 pr-12">
          <div className="flex items-center gap-3">
            {student && (
              <Avatar className="size-11">
                <AvatarImage src={student.image || undefined} alt="" />
                <AvatarFallback>{initialsFrom(student.name)}</AvatarFallback>
              </Avatar>
            )}
            <div className="min-w-0">
              <SheetTitle className="truncate text-lg font-semibold">
                {student ? `Thesis meeting with ${student.name}` : m?.title || "Thesis meeting"}
              </SheetTitle>
              <SheetDescription className="truncate">
                {m ? `${formatDay(m.start)}, ${clock(m.start)} – ${clock(m.end)} Eastern` : ""}
              </SheetDescription>
            </div>
          </div>
          {(student?.studentId || (upcoming && m?.meetUrl) || (canDelete && m)) && (
            <div className="flex flex-wrap gap-2">
              {upcoming && m?.meetUrl && (
                <Button asChild size="sm">
                  <a href={m.meetUrl} target="_blank" rel="noopener noreferrer">
                    Join Meet
                  </a>
                </Button>
              )}
              {student?.studentId && (
                <>
                  <Button asChild size="sm" variant="outline">
                    <Link href={`/admin/business-thesis/${student.studentId}`}>Open Business Thesis</Link>
                  </Button>
                  <Button asChild size="sm" variant="outline">
                    <Link href={`/admin/business-thesis/${student.studentId}/review`}>Review</Link>
                  </Button>
                </>
              )}
              {canDelete && m && (
                <Button
                  size="sm"
                  variant="outline"
                  className="text-destructive hover:bg-destructive/10 hover:text-destructive gap-1.5"
                  onClick={() => setRemoving(true)}
                >
                  <HugeiconsIcon icon={Delete02Icon} strokeWidth={2} className="size-4" />
                  {removalVerb(m, now)} meeting
                </Button>
              )}
            </div>
          )}
        </SheetHeader>
        <CancelMeetingDialog
          meeting={removing && meeting ? meeting : null}
          studentName={student?.name ?? ""}
          now={now}
          onClose={() => setRemoving(false)}
          onDone={onClose}
        />
        {m && (
          <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
            <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-6 gap-y-3 text-sm">
              <dt className="text-muted-foreground">Date</dt>
              <dd className="font-medium">{fullDay(m.start)}</dd>
              <dt className="text-muted-foreground">Time</dt>
              <dd className="font-medium tabular-nums">
                {clock(m.start)} – {clock(m.end)} <span className="text-muted-foreground font-normal">Eastern</span>
              </dd>
              <dt className="text-muted-foreground">Status</dt>
              <dd className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <MeetingStateBadge state={state} />
                {m.logged && <LoggedNote />}
              </dd>
              <dt className="text-muted-foreground">{m.format === "in-person" ? "Where" : "Video call"}</dt>
              <dd className="min-w-0">
                {m.format === "in-person" && !m.meetUrl ? (
                  <span className="font-medium">In person at SailFuture Academy</span>
                ) : m.logged && m.format === "video" && !m.meetUrl ? (
                  <span className="font-medium">Held as a video call</span>
                ) : m.meetUrl ? (
                  <a
                    href={m.meetUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-primary rounded-sm font-medium break-all underline-offset-4 outline-none hover:underline focus-visible:underline"
                  >
                    {m.meetUrl.replace(/^https:\/\//, "")}
                  </a>
                ) : (
                  <span className="text-muted-foreground">
                    {upcoming ? "No Google Meet link yet" : "No Google Meet link"}
                  </span>
                )}
              </dd>
            </dl>

            <section>
              <h3 className="text-muted-foreground text-[11px] font-semibold tracking-wide uppercase">
                On the invitation
              </h3>
              {guests.length === 0 ? (
                <p className="text-muted-foreground mt-2 text-sm">No one is on this event’s guest list.</p>
              ) : (
                <ul className="mt-1 divide-y">
                  {guests.map((g) => (
                    <li key={g.email} className="flex items-center gap-3 py-2.5">
                      <Avatar className="size-8">
                        <AvatarImage src={g.image || undefined} alt="" />
                        <AvatarFallback className="text-xs">{initialsFrom(g.name)}</AvatarFallback>
                      </Avatar>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{g.name}</span>
                        <span className="text-muted-foreground block truncate text-xs">
                          {g.role || (g.name === g.email ? "Guest" : g.email)}
                        </span>
                      </span>
                      <span
                        className={cn(
                          "shrink-0 text-xs font-medium",
                          g.response === "ACCEPTED"
                            ? "text-emerald-700 dark:text-emerald-300"
                            : g.response === "DECLINED"
                              ? "text-destructive"
                              : "text-muted-foreground"
                        )}
                      >
                        {RESPONSE_LABEL[g.response] ?? "No reply"}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        )}
      </SheetContent>
    </Sheet>
  )
}

/** Shown until the meetings calendar is connected on the server. */
function SetupSteps() {
  return (
    <div className="px-6 text-sm">
      <p className="text-muted-foreground">
        The meetings calendar isn&rsquo;t connected yet. Setting it up takes a few minutes in
        Google Calendar, signed in with a SailFuture account:
      </p>
      <ol className="mt-3 list-decimal space-y-1.5 pl-5">
        <li>Create a calendar named Senior Thesis Meetings.</li>
        <li>
          Share it with teachers and supervisors (make changes) and with each thesis advisor
          (see all event details).
        </li>
        <li>
          Copy the calendar&rsquo;s secret iCal address into THESIS_MEETINGS_ICS_URL in Vercel.
        </li>
        <li>
          Add GOOGLE_CALENDAR_CLIENT_EMAIL, GOOGLE_CALENDAR_PRIVATE_KEY and
          GOOGLE_CALENDAR_IMPERSONATE (the same values the apply portal uses), and make sure the
          impersonated account can make changes to the calendar. Supervisors and advisors then
          book from this page; students don&rsquo;t book.
        </li>
      </ol>
    </div>
  )
}
