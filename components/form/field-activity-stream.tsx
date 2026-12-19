"use client"

import { useEffect, useRef, useState } from "react"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Marker, MarkerContent, MarkerIcon } from "@/components/ui/marker"
import { Bubble, BubbleContent } from "@/components/ui/bubble"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  AlertCircleIcon,
  CheckmarkCircle02Icon,
  CircleIcon,
  Delete02Icon,
  PencilEdit02Icon,
  SentIcon,
} from "@hugeicons/core-free-icons"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { Linkify } from "@/components/linkify"
import type { Comment } from "@/lib/form-types"
import type { ResponseEvent } from "@/lib/response-events"
import { advisorName } from "@/lib/advisors"
import { commentStaffName, loggedCommentAuthor } from "@/lib/comment-author"
import { useAdvisors } from "@/lib/queries"

function parseTimestamp(ts: string | number | undefined | null): number {
  if (!ts) return 0
  if (typeof ts === "number") return ts
  if (/^\d+$/.test(ts)) return Number(ts)
  return new Date(ts).getTime()
}

function getRelativeTime(ms: number): string {
  const diff = Math.floor((Date.now() - ms) / 1000)
  if (diff < 5) return "just now"
  if (diff < 60) return `${diff}s ago`
  const mins = Math.floor(diff / 60)
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  const days = Math.floor(hrs / 24)
  if (days < 7) return `${days}d ago`
  return new Date(ms).toLocaleDateString()
}

function dayLabel(ms: number): string {
  const d = new Date(ms)
  const today = new Date()
  const yesterday = new Date(today)
  yesterday.setDate(today.getDate() - 1)
  if (d.toDateString() === today.toDateString()) return "Today"
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday"
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
}

interface ResponseStatus {
  isComplete?: boolean
  revisionNeeded?: boolean
  readyReview?: boolean
}

/**
 * Chat-style activity stream for one input: teacher comments and student
 * replies as bubbles, revision requests as inline markers, date separators,
 * and the response's current submission state pinned at the end.
 *
 * The response tables only store the *current* state (no event log), so past
 * submissions/approvals appear indirectly via revision-feedback comments; the
 * terminal marker always reflects where the input stands right now.
 */
/** A resolved inline-comment thread, folded into the activity timeline. */
export interface ResolvedThreadEntry {
  threadId: string
  /** The passage the thread was anchored to, if it was captured. */
  quote?: string | null
  comments: Comment[]
  /** When it was last active — where it sits in the timeline. */
  lastAt: number
}

/**
 * Groups inline-thread comments (those carrying a thread_id) into resolved
 * thread entries for the timeline. Open threads are skipped — they still live
 * on their highlight in the document.
 */
export function groupResolvedThreads(threadComments: Comment[]): ResolvedThreadEntry[] {
  const byThread = new Map<string, Comment[]>()
  for (const c of threadComments) {
    if (!c.thread_id) continue
    byThread.set(c.thread_id, [...(byThread.get(c.thread_id) ?? []), c])
  }
  const out: ResolvedThreadEntry[] = []
  for (const [threadId, list] of byThread) {
    if (!list.some((c) => c.isComplete)) continue
    const sorted = [...list].sort(
      (a, b) => parseTimestamp(a.created_at) - parseTimestamp(b.created_at)
    )
    out.push({
      threadId,
      quote: sorted.find((c) => c.quote)?.quote ?? null,
      comments: sorted,
      lastAt: sorted.reduce((m, c) => Math.max(m, parseTimestamp(c.created_at)), 0),
    })
  }
  return out
}

type TimelineItem =
  | { kind: "comment"; ts: number; c: Comment }
  | { kind: "event"; ts: number; e: ResponseEvent }
  | { kind: "thread"; ts: number; t: ResolvedThreadEntry }

const EVENT_META: Record<string, { icon: typeof SentIcon; iconClass: string; label: string; labelClass: string }> = {
  submitted: { icon: SentIcon, iconClass: "text-blue-500", label: "Submitted for review", labelClass: "text-blue-600" },
  revision_requested: { icon: AlertCircleIcon, iconClass: "text-red-500", label: "Revision requested", labelClass: "text-red-600" },
  completed: { icon: CheckmarkCircle02Icon, iconClass: "text-green-600", label: "Marked complete", labelClass: "text-green-700" },
  reopened: { icon: CircleIcon, iconClass: "text-muted-foreground/60", label: "Reopened for review", labelClass: "text-muted-foreground" },
}

export function FieldActivityStream({
  comments,
  events = [],
  resolvedThreads = [],
  viewer,
  responseStatus,
  lastEdited,
  onDelete,
  canEdit,
  onEdit,
  authorColorFor,
  onMarkRead,
  autoMarkRead = false,
  scrollToLatest = false,
  fieldLabelFor,
  className,
}: {
  /** Comments already scoped to this field. */
  comments: Comment[]
  /** Review-state transitions for this field, shown as timeline markers. */
  events?: ResponseEvent[]
  /** Resolved inline threads, shown as expandable entries in the timeline. */
  resolvedThreads?: ResolvedThreadEntry[]
  viewer: "teacher" | "student"
  /** Pass to pin the current submission state at the end; omit to hide it. */
  responseStatus?: ResponseStatus | null
  lastEdited?: string | number | null
  /** Teacher-side: delete a comment (confirmation handled here). */
  onDelete?: (commentId: number) => Promise<void>
  /** Whether the viewer wrote this comment and may change its text. */
  canEdit?: (c: Comment) => boolean
  /** Save a new text for one comment; resolves false when the save failed. */
  onEdit?: (commentId: number, note: string) => Promise<boolean>
  /** The author's highlight color (an RGB triple), shown as a dot by their name. */
  authorColorFor?: (c: Comment) => string | undefined
  /** Student-side: mark an unread teacher comment as read. */
  onMarkRead?: (commentId: number) => void
  /**
   * Student-side: viewing the thread IS reading it — mark every unread
   * teacher comment read automatically and hide the manual button.
   */
  autoMarkRead?: boolean
  /** Scroll the newest comment into view on open and when one is added. */
  scrollToLatest?: boolean
  /**
   * Group-stream mode: resolve a field_name to its question label so each
   * bubble and marker says which question it belongs to. Omit for the normal
   * single-field thread.
   */
  fieldLabelFor?: (fieldName: string) => string | undefined
  className?: string
}) {
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null)
  const [deleting, setDeleting] = useState(false)
  // One comment at a time can be in edit mode.
  const [editingId, setEditingId] = useState<number | null>(null)
  const [editText, setEditText] = useState("")
  const [savingEdit, setSavingEdit] = useState(false)

  const startEdit = (c: Comment) => {
    if (c.id == null) return
    setEditingId(c.id)
    setEditText(c.note ?? "")
  }
  const cancelEdit = () => {
    setEditingId(null)
    setEditText("")
  }
  const saveEdit = async () => {
    if (editingId == null || !onEdit || !editText.trim() || savingEdit) return
    setSavingEdit(true)
    const ok = await onEdit(editingId, editText.trim())
    setSavingEdit(false)
    if (ok) cancelEdit()
  }

  // Who wrote each reviewer comment: the staff row it links to, else the
  // review log's entry for the same moment, else the advisor it carries. The
  // advisor directory is read only when a comment here needs it.
  const namedWithoutDirectory = (c: Comment) =>
    commentStaffName(c) ?? loggedCommentAuthor(c, events, { keepAdvisorTag: true })
  const needsDirectory = comments.some(
    (c) => c.isStudentReply !== true && Number(c.advisors_id ?? 0) > 0 && !namedWithoutDirectory(c)
  )
  const advisors = useAdvisors({ enabled: needsDirectory }).data
  const reviewerName = (c: Comment): string => {
    const known = namedWithoutDirectory(c)
    if (known) return known
    const advisorId = Number(c.advisors_id ?? 0)
    const advisor = advisorId ? advisors?.find((a) => Number(a.id) === advisorId) : undefined
    if (advisor) return advisorName(advisor)
    return advisorId ? "Thesis advisor" : "Teacher"
  }

  // Opening the thread counts as reading it: flag each unread teacher comment
  // once (the ref survives parent-state churn, so a comment isn't re-marked
  // while the parent's PATCH is still in flight).
  const autoMarkedRef = useRef<Set<number>>(new Set())
  useEffect(() => {
    if (!autoMarkRead || !onMarkRead || viewer !== "student") return
    for (const c of comments) {
      if (c.isOld || c.isStudentReply === true || c.id == null) continue
      if (autoMarkedRef.current.has(c.id)) continue
      autoMarkedRef.current.add(c.id)
      onMarkRead(c.id)
    }
  }, [autoMarkRead, onMarkRead, viewer, comments])

  // A revision-feedback comment already renders its own red marker, so drop
  // the revision event fired by the same action to avoid a double marker.
  const revisionCommentTimes = comments
    .filter((c) => c.isRevisionFeedback)
    .map((c) => parseTimestamp(c.created_at))
  const timeline: TimelineItem[] = [
    ...comments.map((c): TimelineItem => ({ kind: "comment", ts: parseTimestamp(c.created_at), c })),
    ...events
      .filter(
        (e) =>
          e.event_type !== "revision_requested" ||
          !revisionCommentTimes.some((t) => Math.abs(t - parseTimestamp(e.created_at)) < 90_000)
      )
      .map((e): TimelineItem => ({ kind: "event", ts: parseTimestamp(e.created_at), e })),
    ...resolvedThreads.map((t): TimelineItem => ({ kind: "thread", ts: t.lastAt, t })),
  ].sort((a, b) => a.ts - b.ts)

  const sorted = timeline.filter((i) => i.kind === "comment").map((i) => (i as { c: Comment }).c)

  // Land on the most recent comment when the thread opens (and follow new ones).
  const bottomRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (scrollToLatest && sorted.length > 0) {
      bottomRef.current?.scrollIntoView({ block: "end" })
    }
  }, [scrollToLatest, sorted.length])

  const handleConfirmDelete = async () => {
    if (confirmDeleteId == null || !onDelete) return
    setDeleting(true)
    try {
      await onDelete(confirmDeleteId)
    } finally {
      setDeleting(false)
      setConfirmDeleteId(null)
    }
  }

  let lastDay = ""

  return (
    <div className={cn("flex flex-col gap-3", className)}>
      {timeline.length === 0 && (
        <p className="text-muted-foreground py-4 text-center text-sm">No activity yet.</p>
      )}

      {timeline.map((item) => {
        const ts = item.ts
        const day = ts ? dayLabel(ts) : ""
        const showDay = day && day !== lastDay
        if (showDay) lastDay = day

        if (item.kind === "thread") {
          return (
            <div key={`th-${item.t.threadId}`} className="flex flex-col gap-1">
              {showDay && (
                <Marker variant="separator" className="my-1">
                  <MarkerContent>{day}</MarkerContent>
                </Marker>
              )}
              <ResolvedThreadEntryView entry={item.t} viewer={viewer} ts={ts} />
            </div>
          )
        }

        if (item.kind === "event") {
          const meta = EVENT_META[item.e.event_type] ?? EVENT_META.reopened
          return (
            <div key={`ev-${item.e.id ?? ts}`} className="flex flex-col gap-1">
              {showDay && (
                <Marker variant="separator" className="my-1">
                  <MarkerContent>{day}</MarkerContent>
                </Marker>
              )}
              <Marker variant="separator">
                <MarkerIcon>
                  <HugeiconsIcon icon={meta.icon} strokeWidth={2} className={meta.iconClass} />
                </MarkerIcon>
                <MarkerContent>
                  <span className={cn("font-medium", meta.labelClass)}>{meta.label}</span>
                  {fieldLabelFor?.(item.e.field_name) && (
                    <span className="text-muted-foreground"> &middot; {fieldLabelFor(item.e.field_name)}</span>
                  )}
                  {item.e.actor_name && <span className="text-muted-foreground"> &middot; {item.e.actor_name}</span>}
                  {ts > 0 && <span className="text-muted-foreground"> &middot; {getRelativeTime(ts)}</span>}
                </MarkerContent>
              </Marker>
            </div>
          )
        }

        const c = item.c
        const isStudentAuthored = c.isStudentReply === true
        // "Own" messages sit on the right, like any chat app.
        const own = viewer === "teacher" ? !isStudentAuthored : isStudentAuthored
        // All comments read as light-gray bubbles with dark text; a revision
        // is a light bubble with red text and a thin red border, not a solid
        // red block. Alignment + author name distinguish sender.
        const isRevision = c.isRevisionFeedback === true
        const variant = isRevision ? "outline" : own ? "secondary" : "muted"
        const align = own ? "end" : "start"
        const authorName = isStudentAuthored ? c.teacher_name || "Student" : reviewerName(c)
        const unreadForStudent = viewer === "student" && !isStudentAuthored && !c.isOld
        const readTime = c.isRead
          ? getRelativeTime(
              typeof c.isRead === "number" ? c.isRead : new Date(c.isRead as string).getTime()
            )
          : null

        return (
          <div key={c.id ?? `${c.field_name}-${ts}`} className="flex flex-col gap-1">
            {showDay && (
              <Marker variant="separator" className="my-1">
                <MarkerContent>{day}</MarkerContent>
              </Marker>
            )}

            {c.isRevisionFeedback && (
              <Marker className={cn(align === "end" && "justify-end")}>
                <MarkerIcon>
                  <HugeiconsIcon icon={AlertCircleIcon} strokeWidth={2} className="text-red-500" />
                </MarkerIcon>
                <MarkerContent className="font-medium text-red-600">Revision requested</MarkerContent>
              </Marker>
            )}

            <Bubble variant={variant} align={align} className="group/bubble">
              {fieldLabelFor && (
                <div
                  className={cn(
                    "text-muted-foreground mb-0.5 text-[10px] font-medium",
                    align === "end" && "text-right"
                  )}
                >
                  {c.field_name === "_section_comment"
                    ? "Group comment"
                    : fieldLabelFor(c.field_name) ?? c.field_name}
                </div>
              )}
              {editingId != null && editingId === c.id ? (
                <div className="w-full min-w-[16rem] space-y-1.5">
                  <Textarea
                    autoFocus
                    value={editText}
                    onChange={(e) => setEditText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault()
                        saveEdit()
                      } else if (e.key === "Escape") {
                        cancelEdit()
                      }
                    }}
                    rows={3}
                    className="text-sm"
                  />
                  <div className={cn("flex gap-1.5", align === "end" && "justify-end")}>
                    <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={cancelEdit} disabled={savingEdit}>
                      Cancel
                    </Button>
                    <Button
                      size="sm"
                      className="h-7 text-xs"
                      onClick={saveEdit}
                      disabled={!editText.trim() || savingEdit || editText.trim() === (c.note ?? "").trim()}
                    >
                      {savingEdit ? "Saving…" : "Save"}
                    </Button>
                  </div>
                </div>
              ) : (
                <BubbleContent
                  className={cn(
                    // Revision reads as a light bubble with a red border only —
                    // the text stays black like every other comment.
                    isRevision && "border-red-300 bg-gray-50 dark:border-red-400/40 dark:bg-muted/40"
                  )}
                >
                  <Linkify text={c.note} />
                </BubbleContent>
              )}
              <div
                className={cn(
                  "text-muted-foreground mt-1 flex items-center gap-1.5 text-[11px]",
                  align === "end" && "flex-row-reverse"
                )}
              >
                {authorColorFor?.(c) && (
                  <span
                    className="size-2 shrink-0 rounded-full"
                    style={{ backgroundColor: `rgb(${authorColorFor(c)})` }}
                    aria-hidden
                  />
                )}
                <span className="font-medium">{authorName}</span>
                {ts > 0 && (
                  <>
                    <span>&middot;</span>
                    <span>{getRelativeTime(ts)}</span>
                  </>
                )}
                {viewer === "teacher" && readTime && (
                  <>
                    <span>&middot;</span>
                    <span>Read {readTime}</span>
                  </>
                )}
                {onEdit && c.id != null && editingId !== c.id && canEdit?.(c) && (
                  <button
                    type="button"
                    onClick={() => startEdit(c)}
                    className="text-muted-foreground/40 hover:bg-muted hover:text-foreground inline-flex size-4 items-center justify-center rounded transition-colors md:opacity-0 md:group-hover/bubble:opacity-100"
                    title="Edit"
                    aria-label="Edit comment"
                  >
                    <HugeiconsIcon icon={PencilEdit02Icon} strokeWidth={2} className="size-3" />
                  </button>
                )}
                {viewer === "teacher" && onDelete && c.id != null && (
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteId(c.id!)}
                    className="text-muted-foreground/40 inline-flex size-4 items-center justify-center rounded transition-colors hover:bg-red-50 hover:text-red-500 md:opacity-0 md:group-hover/bubble:opacity-100"
                    title="Delete"
                  >
                    <HugeiconsIcon icon={Delete02Icon} strokeWidth={2} className="size-3" />
                  </button>
                )}
                {unreadForStudent && onMarkRead && !autoMarkRead && c.id != null && (
                  <>
                    <span className="size-1.5 rounded-full bg-blue-500" aria-hidden />
                    <button
                      type="button"
                      onClick={() => onMarkRead(c.id!)}
                      className="font-medium text-blue-600 transition-colors hover:text-blue-700"
                    >
                      Mark read
                    </button>
                  </>
                )}
              </div>
            </Bubble>
          </div>
        )
      })}

      {responseStatus && <CurrentStatusMarker status={responseStatus} lastEdited={lastEdited} />}

      {/* Scroll target for "jump to the newest comment on open". */}
      <div ref={bottomRef} aria-hidden />

      <AlertDialog
        open={confirmDeleteId != null}
        onOpenChange={(open) => {
          if (!open) setConfirmDeleteId(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete comment?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently delete this comment. This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleConfirmDelete}
              disabled={deleting}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {deleting ? "Deleting..." : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

/**
 * A resolved inline thread in the timeline: collapsed to its quoted passage,
 * expanding in place to the whole exchange. Its highlight is gone from the
 * document, so this is the only place the conversation still surfaces.
 */
function ResolvedThreadEntryView({
  entry,
  viewer,
  ts,
}: {
  entry: ResolvedThreadEntry
  viewer: "teacher" | "student"
  ts: number
}) {
  const [expanded, setExpanded] = useState(false)
  const preview = entry.quote?.trim() || entry.comments[0]?.note || "Inline comment"

  return (
    <div className="rounded-lg border border-dashed px-3 py-2">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-start gap-2 text-left"
      >
        <HugeiconsIcon
          icon={CheckmarkCircle02Icon}
          strokeWidth={2}
          className="mt-0.5 size-3.5 shrink-0 text-green-600"
        />
        <span className="min-w-0 flex-1">
          <span className="block text-xs font-medium text-green-700">
            Resolved inline comment
            {ts > 0 && (
              <span className="text-muted-foreground font-normal">
                {" "}&middot; {getRelativeTime(ts)}
              </span>
            )}
          </span>
          <span
            className={cn(
              "text-muted-foreground mt-0.5 block text-xs",
              !expanded && "truncate"
            )}
          >
            &ldquo;{preview}&rdquo;
          </span>
        </span>
        <span className="text-muted-foreground/60 shrink-0 text-[10px]">
          {expanded ? "Hide" : `${entry.comments.length}`}
        </span>
      </button>
      {expanded && (
        <div className="mt-2 border-t pt-2">
          <FieldActivityStream comments={entry.comments} viewer={viewer} />
        </div>
      )}
    </div>
  )
}

function CurrentStatusMarker({
  status,
  lastEdited,
}: {
  status: ResponseStatus
  lastEdited?: string | number | null
}) {
  const editedMs = parseTimestamp(lastEdited)
  const editedRel = editedMs > 0 ? getRelativeTime(editedMs) : null

  let icon = CircleIcon
  let iconClass = "text-muted-foreground/50"
  let label = "Not submitted"
  let labelClass = ""

  if (status.isComplete) {
    icon = CheckmarkCircle02Icon
    iconClass = "text-green-600"
    label = "Approved"
    labelClass = "font-medium text-green-700"
  } else if (status.revisionNeeded) {
    icon = AlertCircleIcon
    iconClass = "text-red-500"
    label = "Awaiting resubmission"
    labelClass = "font-medium text-red-600"
  } else if (status.readyReview) {
    icon = SentIcon
    iconClass = "text-blue-500"
    label = editedRel ? `Submitted for review · ${editedRel}` : "Submitted for review"
    labelClass = "font-medium text-blue-600"
  }

  return (
    <Marker variant="separator" className="mt-1" role="status">
      <MarkerIcon>
        <HugeiconsIcon icon={icon} strokeWidth={2} className={iconClass} />
      </MarkerIcon>
      <MarkerContent className={labelClass}>{label}</MarkerContent>
    </Marker>
  )
}
