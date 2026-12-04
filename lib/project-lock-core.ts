/**
 * The hook-free half of project locks: the types, and reading every lock's
 * status. Server code (route handlers) imports this file, never
 * lib/project-lock.ts, which holds React hooks and can't load on the server.
 */

/**
 * Snapshot-on-lock: a finished project is frozen by capturing the exact four
 * datasets every renderer joins — sections, template questions, custom
 * groups, and the student's responses — as one JSON blob. The public page
 * and print route render from the snapshot when a lock exists, so later
 * template edits can never reach a locked document.
 */
export interface ProjectSnapshot {
  sections: unknown[]
  questions: unknown[]
  groups: unknown[]
  responses: unknown[]
  meta: { product: string; lockedBy: string; lockedAt: number; version: 1 }
}

export interface ProjectLock {
  id: number
  students_id: string
  snapshot: ProjectSnapshot
  locked_by: string
  locked_time?: number | string | null
  created_at?: number | string | null
}

/** A lock row without its snapshot — all a badge or view-only check needs. */
export type ProjectLockStatus = Omit<ProjectLock, "snapshot">

export function lockTime(l: ProjectLockStatus): number {
  const t = l.locked_time ?? l.created_at
  if (typeof t === "number") return t
  const p = Date.parse(String(t ?? ""))
  return isNaN(p) ? 0 : p
}

/** All locks, keyed by student — for the roster's badges. Reads the
    snapshot-free status endpoint, which only lists rows that have one. */
export async function fetchAllProjectLocks(
  lockStatusEndpoint: string
): Promise<Map<string, ProjectLockStatus>> {
  const map = new Map<string, ProjectLockStatus>()
  try {
    const res = await fetch(lockStatusEndpoint)
    if (!res.ok) return map
    const rows = (await res.json()) as ProjectLockStatus[]
    if (!Array.isArray(rows)) return map
    for (const l of rows) {
      const sid = String(l.students_id ?? "")
      const prev = map.get(sid)
      if (!prev || lockTime(l) > lockTime(prev) || (lockTime(l) === lockTime(prev) && l.id > prev.id)) {
        map.set(sid, l)
      }
    }
  } catch {
    /* empty map = nothing locked */
  }
  return map
}
