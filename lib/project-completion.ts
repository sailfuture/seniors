import { cachedFetch } from "@/lib/cached-fetch"
import { BUSINESSTHESIS_API_CONFIG } from "@/lib/form-api-config"
import { fetchAllProjectLocks } from "@/lib/project-lock-core"

interface TemplateRow {
  id: number
  isArchived?: boolean
  isPublished?: boolean
  question_types_id?: number
  [key: string]: unknown
}

interface StatusRow {
  students_id?: unknown
  isArchived?: boolean
  isComplete?: boolean
  [key: string]: unknown
}

/**
 * The students whose every required section is fully approved: each section
 * with input questions on the live form has all of them marked complete.
 * Question types flagged `noInput` (headers and the like) never count. This
 * is the roster's "All sections complete" rule.
 */
export function fullyCompleteStudents({
  responses,
  templates,
  noInputTypeIds,
  templateIdField,
  sectionIdField,
}: {
  responses: StatusRow[]
  templates: TemplateRow[]
  noInputTypeIds: Set<number>
  templateIdField: string
  sectionIdField: string
}): Set<string> {
  const templateToSection = new Map<number, number>()
  const sectionTotal = new Map<number, number>()
  for (const t of templates) {
    if (t.isArchived || !t.isPublished) continue
    const sec = Number(t[sectionIdField])
    if (!sec) continue
    templateToSection.set(t.id, sec)
    if (t.question_types_id != null && noInputTypeIds.has(t.question_types_id)) continue
    sectionTotal.set(sec, (sectionTotal.get(sec) ?? 0) + 1)
  }

  const completeBySection = new Map<string, Map<number, number>>()
  for (const r of responses) {
    if (r.isArchived || !r.isComplete) continue
    const sec = templateToSection.get(Number(r[templateIdField]))
    if (!sec) continue
    const sid = String(r.students_id)
    let m = completeBySection.get(sid)
    if (!m) {
      m = new Map()
      completeBySection.set(sid, m)
    }
    m.set(sec, (m.get(sec) ?? 0) + 1)
  }

  const done = new Set<string>()
  const required = [...sectionTotal.entries()].filter(([, total]) => total > 0)
  if (required.length === 0) return done
  for (const [sid, bySection] of completeBySection) {
    if (required.every(([sec, total]) => (bySection.get(sec) ?? 0) >= total)) done.add(sid)
  }
  return done
}

/** The ids of question types that take no answer. */
export function noInputTypeIdsOf(types: unknown): Set<number> {
  const ids = new Set<number>()
  if (Array.isArray(types)) {
    for (const t of types as { id: number; noInput?: boolean }[]) if (t?.noInput) ids.add(Number(t.id))
  }
  return ids
}

/**
 * Students whose Business Thesis is finished: locked, or with every section
 * approved (the roster's "Completed & locked" group). A source that can't be
 * read adds no one, so a failure never hides a student.
 */
export async function fetchFinishedThesisStudents(): Promise<Set<string>> {
  const cfg = BUSINESSTHESIS_API_CONFIG
  const [locks, statusRes, templateRes, typesRes] = await Promise.all([
    cfg.lockStatusEndpoint ? fetchAllProjectLocks(cfg.lockStatusEndpoint) : Promise.resolve(new Map()),
    fetch(cfg.responseStatusEndpoint).catch(() => null),
    cachedFetch(cfg.templateEndpoint).catch(() => null),
    cachedFetch(cfg.questionTypesEndpoint).catch(() => null),
  ])
  const finished = new Set<string>(locks.keys())
  if (statusRes?.ok && templateRes?.ok) {
    const [responses, templates, types] = await Promise.all([
      statusRes.json().catch(() => null),
      templateRes.json().catch(() => null),
      typesRes?.ok ? typesRes.json().catch(() => null) : null,
    ])
    if (Array.isArray(responses) && Array.isArray(templates)) {
      const complete = fullyCompleteStudents({
        responses,
        templates,
        noInputTypeIds: noInputTypeIdsOf(types),
        templateIdField: cfg.fields.templateId,
        sectionIdField: cfg.fields.sectionId,
      })
      for (const id of complete) finished.add(id)
    }
  }
  return finished
}
