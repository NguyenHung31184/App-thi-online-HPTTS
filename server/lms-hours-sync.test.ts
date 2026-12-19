import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';
import {
  buildLmsRequest, deliverLmsHours, lmsHoursConfigFromEnv, processLmsHoursJob, retryDelayMs, syncLmsHours, type LmsHoursJob,
} from './lms-hours-sync';

const config = { url: 'https://api.example/api/v1/integrations/exam-app/lms-hours', apiKey: 'test-key' };
const record: LmsHoursJob = {
  outbox_id: 'ob1', action: 'record', attempts: 1, completion_id: 'c1', student_id: 'hv1', class_id: 'l1', module_id: 'm1',
  lesson_id: '00000000-0000-0000-0000-000000000001', lesson_version: 2, recognized_hours: '1.50',
  completed_at: '2026-12-19T03:00:00+00:00', reason: null,
};
const revoke: LmsHoursJob = { ...record, outbox_id: 'ob2', action: 'revoke', reason: '  Học hộ  ' };

const reply = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

function fakeAdmin(jobs: LmsHoursJob[] = []) {
  const eq = vi.fn(async () => ({ error: null }));
  const update = vi.fn(() => ({ eq }));
  const rpc = vi.fn(async () => ({ data: jobs, error: null }));
  const admin = { from: vi.fn(() => ({ update })), rpc } as unknown as SupabaseClient;
  return { admin, update, eq, rpc };
}

describe('LMS hours config', () => {
  it('stays off unless switched on with a URL and key', () => {
    expect(lmsHoursConfigFromEnv({})).toBeNull();
    expect(lmsHoursConfigFromEnv({ LMS_HOURS_SYNC_ENABLED: '1', TTDT_API_KEY: 'k' })).toBeNull();
    expect(lmsHoursConfigFromEnv({ TTDT_LMS_HOURS_URL: config.url, TTDT_API_KEY: 'k' })).toBeNull();
    expect(lmsHoursConfigFromEnv({ LMS_HOURS_SYNC_ENABLED: '1', TTDT_LMS_HOURS_URL: `${config.url}/`, TTDT_API_KEY: 'k' }))
      .toEqual({ url: config.url, apiKey: 'k' });
  });
});

describe('LMS hours payload', () => {
  it('builds the N4 record body', () => {
    expect(buildLmsRequest(record, config)).toEqual({
      url: config.url,
      body: {
        student_id: 'hv1', class_id: 'l1', module_id: 'm1', lesson_id: record.lesson_id, lesson_version: 2,
        recognized_hours: 1.5, completed_at: '2026-12-19T03:00:00.000Z', evidence_ref: 'lms-completion:c1',
      },
    });
  });
  it('builds the N4 revoke body', () => {
    expect(buildLmsRequest(revoke, config)).toEqual({
      url: `${config.url}/revoke`,
      body: { student_id: 'hv1', class_id: 'l1', lesson_id: record.lesson_id, lesson_version: 2, reason: 'Học hộ' },
    });
  });
});

describe('LMS hours delivery', () => {
  it('sends both key headers and accepts recorded, replaced, duplicate', async () => {
    for (const status of ['recorded', 'replaced', 'duplicate']) {
      const send = reply(200, { status, id: 'x' });
      expect((await deliverLmsHours(record, config, send)).kind).toBe('sent');
      const init = (send as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1] as RequestInit;
      expect(init.headers).toMatchObject({ 'x-api-key': 'test-key', Authorization: 'Bearer test-key' });
    }
  });
  it('treats a revoke with nothing left to revoke as done', async () => {
    expect((await deliverLmsHours(revoke, config, reply(404, { code: 'LMS_HOURS_NOT_FOUND', message: 'Không có' }))).kind).toBe('sent');
    expect((await deliverLmsHours(revoke, config, reply(200, { status: 'revoked', id: 'x' }))).kind).toBe('sent');
  });
  it('retries on server trouble and network errors', async () => {
    expect((await deliverLmsHours(record, config, reply(503, { code: 'DOWN', message: 'bận' }))).kind).toBe('retry');
    expect((await deliverLmsHours(record, config, reply(429, {}))).kind).toBe('retry');
    const broken = vi.fn(async () => { throw new Error('ECONNRESET'); }) as unknown as typeof fetch;
    expect((await deliverLmsHours(record, config, broken)).kind).toBe('retry');
    expect((await deliverLmsHours(record, config, reply(200, { status: 'weird' }))).kind).toBe('retry');
  });
  it('reports a refusal with code, message and hint', async () => {
    const result = await deliverLmsHours(record, config,
      reply(409, { code: 'MODULE_NOT_IN_PROGRAM', message: 'Mô đun này không thuộc chương trình của lớp.', hint: 'Giáo vụ kiểm lại.' }));
    expect(result).toEqual({ kind: 'rejected',
      message: 'App quản lý từ chối (HTTP 409): MODULE_NOT_IN_PROGRAM – Mô đun này không thuộc chương trình của lớp. – Giáo vụ kiểm lại.' });
  });
  it('backs off exponentially up to six hours', () => {
    expect(retryDelayMs(1)).toBe(60_000);
    expect(retryDelayMs(4)).toBe(8 * 60_000);
    expect(retryDelayMs(30)).toBe(360 * 60_000);
  });
});

describe('LMS hours queue', () => {
  const now = () => Date.parse('2026-12-19T03:00:00Z');
  it('marks a delivered job as sent', async () => {
    const { admin, update, eq } = fakeAdmin();
    await processLmsHoursJob(admin, record, config, reply(200, { status: 'recorded', id: 'x' }), now);
    expect(update).toHaveBeenCalledWith({ sent_at: '2026-12-19T03:00:00.000Z', last_error: null });
    expect(eq).toHaveBeenCalledWith('id', 'ob1');
  });
  it('waits a day before retrying a refused job', async () => {
    const { admin, update } = fakeAdmin();
    await processLmsHoursJob(admin, record, config, reply(400, { code: 'LMS_HOURS_INVALID', message: 'sai' }), now);
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ next_attempt_at: '2026-12-20T03:00:00.000Z' }));
  });
  it('claims a batch and counts results', async () => {
    const { admin, rpc } = fakeAdmin([record, revoke]);
    const send = vi.fn(async (url: string) => new Response(JSON.stringify(
      url.endsWith('/revoke') ? { code: 'DOWN' } : { status: 'recorded', id: 'x' }), { status: url.endsWith('/revoke') ? 500 : 200 })) as unknown as typeof fetch;
    expect(await syncLmsHours(admin, config, 10, send)).toEqual({ claimed: 2, sent: 1, failed: 1 });
    expect(rpc).toHaveBeenCalledWith('elearning_claim_lms_hours', { p_limit: 10 });
  });
});
