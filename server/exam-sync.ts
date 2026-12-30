import type { SupabaseClient } from '@supabase/supabase-js';
import { isExamPassed } from '../src/shared/domain/exam-result.js';

export interface SyncJob { id: string; source: 'theory' | 'practical'; attempt_id: string; lease_token: string }
/** edge: the old Edge Function, which knows nothing about retaken modules. */
export interface SyncConfig { url: string; apiKey: string; edge?: boolean }
export class SyncError extends Error {
  status: number;
  /** Set when a retry cannot help until a person corrects the data. */
  blockedCode: string | null;
  constructor(status: number, message: string, blockedCode: string | null = null) { super(message); this.status = status; this.blockedCode = blockedCode; }
}

/** A delivery TTDT did not accept. `blockedCode` set: stop sending until a person acts; null: retry later. */
export class DeliveryError extends Error {
  blockedCode: string | null;
  constructor(message: string, blockedCode: string | null = null) { super(message); this.blockedCode = blockedCode; }
}

/**
 * Where grades go. QUANLY_API_URL set: the management API (contract N3 v2) with its own key. Unset: the Edge Function, as before.
 * TTDT_API_KEY is also the CCCD check's key, so the two keys stay separate. A half-set or unsafe API configuration returns
 * null instead of falling back: the two targets keep grades in different tables.
 */
export function gradeTarget(env: Record<string, string | undefined> = process.env): SyncConfig | null {
  const base = env.QUANLY_API_URL?.trim().replace(/\/+$/, '');
  if (!base) return env.TTDT_RECEIVE_GRADES_URL && env.TTDT_API_KEY ? { url: env.TTDT_RECEIVE_GRADES_URL, apiKey: env.TTDT_API_KEY, edge: true } : null;
  const apiKey = env.QUANLY_API_KEY?.trim();
  if (!apiKey || !URL.canParse(base)) return null;
  const { protocol, hostname } = new URL(base);
  if (protocol !== 'https:' && hostname !== 'localhost' && hostname !== '127.0.0.1') return null;
  return { url: `${base}/api/v1/integrations/exam-app/results`, apiKey };
}

// The management API answers `status`; the Edge Function answers `success: true`. Both mean the grade was handled.
const ACCEPTED = new Set(['recorded', 'replaced', 'duplicate', 'exempt']);
const REFUSED = new Set(['EXAM_RESULT_INVALID', 'VALIDATION_FAILED', 'EXAM_STUDENT_NOT_IN_CLASS', 'MODULE_NOT_IN_PROGRAM', 'GRADES_LOCKED', 'CLASS_ARCHIVED', 'FINAL_LIMIT', 'FINAL_EXISTS', 'APPEAL_GRADE', 'MODULE_RETAKEN']);
const REFUSED_STATUS = new Set([400, 404, 409, 422]);

export async function prepareSync(admin: SupabaseClient, source: 'theory' | 'practical', attemptId: string) {
  const table = source === 'theory' ? 'attempts' : 'practical_attempts';
  const { data: attempt, error } = await admin.from(table).select('*').eq('id', attemptId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!attempt) throw new SyncError(404, 'Không tìm thấy bài làm.', 'ATTEMPT_NOT_FOUND');
  if (attempt.status !== (source === 'theory' ? 'completed' : 'graded')) throw new SyncError(409, 'Bài thi chưa chấm xong.');
  const { data: profile, error: profileError } = attempt.user_id
    ? await admin.from('profiles').select('student_id').eq('id', attempt.user_id).maybeSingle()
    : { data: null, error: null };
  if (profileError) throw new Error(profileError.message);
  // Field grading in Sổ chuyên cần stores the TTDT student id; its older screens put it in user_id.
  const studentId: string | null = source === 'practical'
    ? attempt.student_id ?? profile?.student_id ?? (profile ? null : attempt.user_id ?? null)
    : profile?.student_id ?? null;
  let moduleId: string | null = null;
  let classId: string | null = null;
  let title: string | null = null;
  let passThreshold = 0.7;
  let passScore = 70;
  let trial = false;
  if (source === 'theory') {
    const [examResult, windowResult] = await Promise.all([
      admin.from('exams').select('module_id,title,pass_threshold').eq('id', attempt.exam_id).single(),
      admin.from('exam_windows').select('class_id,is_trial').eq('id', attempt.window_id).single(),
    ]);
    if (examResult.error || windowResult.error) throw new Error(examResult.error?.message ?? windowResult.error?.message);
    moduleId = examResult.data.module_id; title = examResult.data.title;
    passThreshold = Number(examResult.data.pass_threshold ?? 0.7);
    classId = windowResult.data.class_id; trial = Boolean(windowResult.data.is_trial);
  } else {
    const { data: session, error: sessionError } = await admin.from('practical_exam_sessions').select('class_id,template_id').eq('id', attempt.session_id).single();
    if (sessionError) throw new Error(sessionError.message);
    const { data: template, error: templateError } = await admin.from('practical_exam_templates').select('module_id,pass_score').eq('id', session.template_id).single();
    if (templateError) throw new Error(templateError.message);
    moduleId = template.module_id; classId = session.class_id;
    passScore = Number(template.pass_score ?? 70);
  }
  if (!trial && (!moduleId || !classId || !studentId)) throw new SyncError(422, 'Thiếu mã mô-đun, lớp hoặc học viên để đồng bộ TTDT.', 'MAPPING_MISSING');
  const score = Number(source === 'theory' ? attempt.score ?? 0 : attempt.total_score ?? 0);
  if (!Number.isFinite(score)) throw new SyncError(422, 'Điểm thi không hợp lệ.', 'SCORE_INVALID');
  const disqualified = Boolean(source === 'theory' ? attempt.disqualified : attempt.is_disqualified);
  return {
    table, ownerId: String(attempt.user_id ?? ''), trial,
    targetKey: [source, studentId ?? attempt.user_id, classId, moduleId].filter((x) => x != null).join(':'),
    startedAt: source === 'theory' ? Number(attempt.started_at) : Date.parse(attempt.created_at),
    completedAt: source === 'theory' ? new Date(Number(attempt.completed_at)).toISOString() : attempt.graded_at,
    payload: {
      attempt_id: attemptId, source, enrollment_id: null, student_id: studentId,
      class_id: classId, module_id: moduleId,
      // Theory scores are 0–1, practical totals 0–100; TTDT keeps both on 10.
      final_exam_score: disqualified ? 0 : Number((source === 'theory' ? score * 10 : score / 10).toFixed(1)),
      raw_score: Number(source === 'theory' ? attempt.raw_score ?? 0 : attempt.total_score ?? 0),
      passed: isExamPassed(score, disqualified, source === 'theory' ? passThreshold : passScore), disqualified,
    },
    log: source === 'theory'
      ? { attempt_id: attemptId, module_id: moduleId, exam_title: title, window_id: attempt.window_id, class_id: classId }
      : { practical_attempt_id: attemptId, module_id: moduleId },
  };
}

// What PostgREST and Postgres answer while the management app's module_retakes migration is not applied yet.
const NO_TABLE = new Set(['PGRST205', '42P01']);

/** The management API refuses a sitting from before a decision to retake the module; the Edge Function would file it as new. */
async function refuseRetaken(admin: SupabaseClient, { startedAt, payload }: Awaited<ReturnType<typeof prepareSync>>) {
  const { data: enrollments, error } = await admin.from('enrollments').select('id')
    .eq('student_id', payload.student_id).eq('class_id', payload.class_id).eq('is_deleted', false);
  if (error) throw new Error(error.message);
  const { data: retakes, error: retakeError } = await admin.from('module_retakes').select('created_at')
    .in('enrollment_id', (enrollments ?? []).map((e) => e.id)).eq('module_id', payload.module_id).is('cancelled_at', null);
  if (retakeError) {
    if (NO_TABLE.has(retakeError.code)) return;
    throw new Error(retakeError.message);
  }
  if ((retakes ?? []).some((r) => startedAt < Date.parse(r.created_at))) {
    throw new SyncError(409, 'Bài thuộc lần học trước, học viên đã có quyết định học lại mô-đun.', 'MODULE_RETAKEN');
  }
}

export async function deliverGrade(config: SyncConfig, payload: unknown, send: typeof fetch = fetch): Promise<void> {
  const response = await send(config.url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-api-key': config.apiKey },
    body: JSON.stringify(payload), signal: AbortSignal.timeout(20_000),
  });
  const text = await response.text();
  let body: { success?: boolean; status?: string; code?: string } | null;
  try { body = JSON.parse(text) as typeof body; }
  catch { throw new DeliveryError(`TTDT trả dữ liệu không hợp lệ (HTTP ${response.status}).`); }
  if (response.ok && (body?.success === true || ACCEPTED.has(body?.status ?? ''))) return;
  // A missing route or function also answers 404, so only a refusal TTDT itself worded stops the job.
  const refused = REFUSED_STATUS.has(response.status) && (body?.success === false || REFUSED.has(body?.code ?? ''));
  throw new DeliveryError(`TTDT HTTP ${response.status}: ${text.slice(0, 500)}`, refused ? body?.code ?? 'REFUSED' : null);
}

export async function processSyncJob(admin: SupabaseClient, job: SyncJob, config: SyncConfig) {
  let prepared: Awaited<ReturnType<typeof prepareSync>> | undefined;
  let failure: string | null = null;
  let blockedCode: string | null = null;
  try {
    prepared = await prepareSync(admin, job.source, job.attempt_id);
    if (!prepared.trial) {
      if (config.edge) await refuseRetaken(admin, prepared);
      await deliverGrade(config, prepared.payload);
      const { error } = await admin.from(prepared.table).update({ synced_to_ttdt_at: new Date().toISOString() }).eq('id', job.attempt_id);
      if (error) throw new Error(error.message);
    }
  } catch (error) {
    failure = error instanceof Error ? error.message : 'Không thể đồng bộ TTDT.';
    if (error instanceof SyncError || error instanceof DeliveryError) blockedCode = error.blockedCode;
  }
  const logTable = job.source === 'theory' ? 'exam_sync_log' : 'practical_sync_log';
  const fallbackLog = job.source === 'theory' ? { attempt_id: job.attempt_id } : { practical_attempt_id: job.attempt_id };
  const { error: logError } = await admin.from(logTable).insert({
    ...(prepared?.log ?? fallbackLog), payload: prepared?.payload ?? null,
    status: failure ? 'failed' : 'success', response: failure ?? 'TTDT đã nhận điểm.',
  });
  if (logError) failure ??= `Không ghi được nhật ký: ${logError.message}`;
  const { data: finished, error } = await admin.rpc('finish_exam_sync_job_v2', {
    p_id: job.id, p_lease_token: job.lease_token, p_error: failure, p_error_code: blockedCode,
    p_outcome: failure === null ? 'success' : blockedCode ? 'blocked' : 'retry',
  });
  if (error) throw new Error(error.message);
  if (!finished) throw new Error('Phiên xử lý đồng bộ đã hết hiệu lực.');
  return { success: failure === null, blocked: blockedCode !== null, code: blockedCode ?? undefined, message: failure ?? undefined };
}
