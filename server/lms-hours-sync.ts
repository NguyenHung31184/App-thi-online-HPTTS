import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Gửi giờ học trực tuyến đã công nhận sang app quản lý (hợp đồng dữ liệu N4).
 * Đọc hàng đợi elearning_lms_hours_outbox qua hàm elearning_claim_lms_hours (đề nghị migration LMS lát 1).
 * Tắt mặc định: chỉ chạy khi LMS_HOURS_SYNC_ENABLED=1 và có TTDT_LMS_HOURS_URL, TTDT_API_KEY.
 */
export interface LmsHoursConfig { url: string; apiKey: string }

export interface LmsHoursJob {
  outbox_id: string;
  action: 'record' | 'revoke';
  attempts: number;
  completion_id: string;
  student_id: string;
  class_id: string;
  module_id: string;
  lesson_id: string;
  lesson_version: number;
  recognized_hours: number | string | null;
  completed_at: string;
  reason: string | null;
}

export type LmsDelivery =
  | { kind: 'sent'; message: string }
  | { kind: 'retry'; message: string }
  | { kind: 'rejected'; message: string };

const ACCEPTED = { record: ['recorded', 'replaced', 'duplicate'], revoke: ['revoked'] } as const;
const MINUTE = 60_000;

export function lmsHoursConfigFromEnv(env: Record<string, string | undefined> = process.env): LmsHoursConfig | null {
  if (env.LMS_HOURS_SYNC_ENABLED !== '1') return null;
  const url = env.TTDT_LMS_HOURS_URL?.trim() ?? '';
  const apiKey = env.TTDT_API_KEY ?? '';
  if (!url || !apiKey) return null;
  return { url: url.replace(/\/+$/, ''), apiKey };
}

export function buildLmsRequest(job: LmsHoursJob, config: LmsHoursConfig): { url: string; body: Record<string, unknown> } {
  const key = { student_id: job.student_id, class_id: job.class_id, lesson_id: job.lesson_id, lesson_version: job.lesson_version };
  if (job.action === 'revoke') {
    return { url: `${config.url}/revoke`, body: { ...key, reason: (job.reason ?? '').trim() } };
  }
  return {
    url: config.url,
    body: {
      ...key,
      module_id: job.module_id,
      recognized_hours: Number(job.recognized_hours),
      completed_at: new Date(job.completed_at).toISOString(),
      evidence_ref: `lms-completion:${job.completion_id}`,
    },
  };
}

/** Lần thử thứ n hỏng vì mạng hay máy chủ bận: chờ 2^(n-1) phút, tối đa 6 giờ. */
export function retryDelayMs(attempts: number): number {
  return Math.min(2 ** Math.max(attempts - 1, 0), 360) * MINUTE;
}

export async function deliverLmsHours(job: LmsHoursJob, config: LmsHoursConfig, send: typeof fetch = fetch): Promise<LmsDelivery> {
  const { url, body } = buildLmsRequest(job, config);
  let response: Response;
  try {
    response = await send(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': config.apiKey, Authorization: `Bearer ${config.apiKey}` },
      body: JSON.stringify(body), signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    return { kind: 'retry', message: `Không gọi được app quản lý: ${error instanceof Error ? error.message : 'lỗi mạng'}` };
  }
  const text = await response.text();
  let parsed: { status?: string; code?: string; message?: string; hint?: string } = {};
  try { parsed = JSON.parse(text) as typeof parsed; } catch { /* để thông báo bên dưới */ }
  if (response.ok) {
    if ((ACCEPTED[job.action] as readonly string[]).includes(parsed.status ?? '')) {
      return { kind: 'sent', message: `App quản lý trả ${parsed.status}.` };
    }
    return { kind: 'retry', message: `App quản lý trả kết quả lạ (HTTP ${response.status}): ${text.slice(0, 300)}` };
  }
  const detail = [parsed.code, parsed.message, parsed.hint].filter(Boolean).join(' – ') || text.slice(0, 300);
  // Thu hồi mà bên kia không còn giờ hiệu lực: coi là xong, không có gì để thu hồi.
  if (job.action === 'revoke' && response.status === 404 && parsed.code === 'LMS_HOURS_NOT_FOUND') {
    return { kind: 'sent', message: 'App quản lý không còn giờ của bài này, coi như đã thu hồi.' };
  }
  if (response.status === 429 || response.status >= 500) {
    return { kind: 'retry', message: `App quản lý HTTP ${response.status}: ${detail}` };
  }
  return { kind: 'rejected', message: `App quản lý từ chối (HTTP ${response.status}): ${detail}` };
}

export async function processLmsHoursJob(admin: SupabaseClient, job: LmsHoursJob, config: LmsHoursConfig,
  send: typeof fetch = fetch, now: () => number = Date.now): Promise<LmsDelivery> {
  const result = await deliverLmsHours(job, config, send);
  const patch = result.kind === 'sent'
    ? { sent_at: new Date(now()).toISOString(), last_error: null }
    // Bị từ chối thì cần người sửa dữ liệu (lớp, mô đun, giờ…), nên thử lại mỗi ngày một lần thay vì dồn dập.
    : { last_error: result.message.slice(0, 1000),
      next_attempt_at: new Date(now() + (result.kind === 'rejected' ? 24 * 60 * MINUTE : retryDelayMs(job.attempts))).toISOString() };
  const { error } = await admin.from('elearning_lms_hours_outbox').update(patch).eq('id', job.outbox_id);
  if (error) throw new Error(`Không ghi được hàng đợi giờ học: ${error.message}`);
  return result;
}

export async function syncLmsHours(admin: SupabaseClient, config: LmsHoursConfig, limit = 10, send: typeof fetch = fetch) {
  const { data, error } = await admin.rpc('elearning_claim_lms_hours', { p_limit: limit });
  if (error) throw new Error(error.message);
  const jobs = (data as LmsHoursJob[] | null) ?? [];
  const results = await Promise.allSettled(jobs.map((job) => processLmsHoursJob(admin, job, config, send)));
  const sent = results.filter((r) => r.status === 'fulfilled' && r.value.kind === 'sent').length;
  return { claimed: jobs.length, sent, failed: jobs.length - sent };
}
