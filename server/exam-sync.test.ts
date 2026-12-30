import type { SupabaseClient } from '@supabase/supabase-js';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { afterEach, describe, expect, it, vi } from 'vitest';
import maintenance from '../api/exam-maintenance';
import { deliverGrade, gradeTarget, processSyncJob, type DeliveryError, type SyncJob } from './exam-sync';

const config = { url: 'https://ttdt.example/grades', apiKey: 'test-key' };
const job: SyncJob = { id: 'job', source: 'theory', attempt_id: 'attempt', lease_token: 'lease' };

function fakeDatabase(overrides: Record<string, unknown> = {}) {
  const log = vi.fn(async () => ({ error: null }));
  const update = vi.fn(() => ({ eq: async () => ({ error: null }) }));
  const rpc = vi.fn(async () => ({ data: true, error: null }));
  const rows: Record<string, unknown> = {
    attempts: { id:'attempt',user_id:'student',status:'completed',score:0.8,raw_score:8,completed_at:1000,exam_id:'exam',window_id:'window' },
    profiles: { student_id:'student-code' },
    exams: { module_id:'module',title:'Exam',pass_threshold:0.7 },
    exam_windows: { class_id:'class',is_trial:false },
    practical_attempts: { id:'field',user_id:null,student_id:'ttdt-student',status:'graded',total_score:82,is_disqualified:false,session_id:'session',graded_at:'2026-10-09T03:00:00Z' },
    practical_exam_sessions: { class_id:'class',template_id:'template' },
    practical_exam_templates: { module_id:'module',pass_score:70 },
    ...overrides,
  };
  const admin = {
    from: (table: string) => {
      const query = {
        select: () => query, eq: () => query,
        single: async () => ({ data: rows[table],error:null }),
        maybeSingle: async () => ({ data: rows[table],error:null }),
        insert: log, update,
      };
      return query;
    }, rpc,
  } as unknown as SupabaseClient;
  return { admin,log,update,rpc };
}

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe('TTDT delivery', () => {
  it('requires application acknowledgment, not just HTTP 200', async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response('{"success":false}',{status:200}));
    await expect(deliverGrade(config,{},send)).rejects.toThrow('TTDT HTTP 200');
  });
  it('rejects an HTML error page even if a proxy returns HTTP 200', async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response('<html>Error</html>'));
    await expect(deliverGrade(config,{},send)).rejects.toThrow('dữ liệu không hợp lệ');
  });
  it('logs a timeout and releases the job for retry instead of losing it', async () => {
    const { admin,log,update,rpc } = fakeDatabase();
    vi.stubGlobal('fetch',vi.fn().mockRejectedValue(new Error('timeout')));
    expect(await processSyncJob(admin,job,config)).toEqual({ success:false,blocked:false,message:'timeout' });
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ status:'failed',response:'timeout',attempt_id:'attempt' }));
    expect(update).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledWith('finish_exam_sync_job_v2',expect.objectContaining({p_outcome:'retry',p_error_code:null,p_error:'timeout',p_lease_token:'lease'}));
  });
  it('records success only after TTDT acknowledges the server-built score', async () => {
    const { admin,log,rpc } = fakeDatabase();
    const send = vi.fn().mockResolvedValue(new Response('{"success":true}'));
    vi.stubGlobal('fetch',send);
    expect((await processSyncJob(admin,job,config)).success).toBe(true);
    expect(JSON.parse(send.mock.calls[0][1].body)).toMatchObject({final_exam_score:8,student_id:'student-code'});
    expect(log).toHaveBeenCalledWith(expect.objectContaining({status:'success'}));
    expect(rpc).toHaveBeenCalledWith('finish_exam_sync_job_v2',expect.objectContaining({p_outcome:'success'}));
  });
  it('sends a field-graded practical total on 10 under the TTDT student id', async () => {
    const { admin } = fakeDatabase();
    const send = vi.fn().mockResolvedValue(new Response('{"success":true}'));
    vi.stubGlobal('fetch',send);
    expect((await processSyncJob(admin,{ ...job,source:'practical',attempt_id:'field' },config)).success).toBe(true);
    expect(JSON.parse(send.mock.calls[0][1].body)).toMatchObject({ source:'practical',student_id:'ttdt-student',final_exam_score:8.2,passed:true,disqualified:false });
  });
  it('sends 0 and not passed for a disqualified practical attempt', async () => {
    const { admin } = fakeDatabase({ practical_attempts: { id:'field',user_id:null,student_id:'s',status:'graded',total_score:75,is_disqualified:true,session_id:'session' } });
    const send = vi.fn().mockResolvedValue(new Response('{"success":true}'));
    vi.stubGlobal('fetch',send);
    await processSyncJob(admin,{ ...job,source:'practical',attempt_id:'field' },config);
    expect(JSON.parse(send.mock.calls[0][1].body)).toMatchObject({ final_exam_score:0,passed:false,disqualified:true });
  });
  // The attempt started at 1970-01-01T00:16:40Z (1 000 000 ms).
  it.each([
    ['an earlier round', [{ created_at:'1970-01-01T00:16:41Z' }], null, 'MODULE_RETAKEN'],
    ['the round after the decision', [{ created_at:'1970-01-01T00:16:39Z' }], null, undefined],
    ['a student with no decision', [], null, undefined],
    ['a database without the table yet', null, { code:'PGRST205',message:'no table' }, undefined],
  ])('on the old path, checks for a retaken module: %s', async (_case,retakes,error,code) => {
    const { admin } = fakeDatabase({ attempts: { id:'attempt',user_id:'student',status:'completed',score:0.8,started_at:1_000_000,completed_at:2_000_000,exam_id:'exam',window_id:'window' } });
    const from = admin.from.bind(admin);
    const list = (data: unknown,problem: unknown = null) => { const q: Record<string,unknown> = { then: (done: (v: unknown) => void) => done({ data,error:problem }) }; for (const m of ['select','eq','in','is']) q[m] = () => q; return q; };
    admin.from = ((table: string) => table === 'enrollments' ? list([{ id:'e' }]) : table === 'module_retakes' ? list(retakes,error) : from(table)) as unknown as typeof admin.from;
    const send = vi.fn().mockImplementation(async () => new Response('{"success":true}'));
    vi.stubGlobal('fetch',send);
    expect((await processSyncJob(admin,job,{ ...config,edge:true })).code).toBe(code);
    expect(send).toHaveBeenCalledTimes(code ? 0 : 1);
  });
  it('reports an expired lease instead of declaring delivery complete', async () => {
    const { admin,rpc } = fakeDatabase();
    rpc.mockResolvedValue({data:false,error:null});
    vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response('{"success":true}')));
    await expect(processSyncJob(admin,job,config)).rejects.toThrow('hết hiệu lực');
  });
});

describe('where grades are sent', () => {
  const old = { TTDT_RECEIVE_GRADES_URL:'https://old.example/receive-exam-results',TTDT_API_KEY:'old-key' };
  const oldTarget = { url:'https://old.example/receive-exam-results',apiKey:'old-key',edge:true };
  it('keeps the Edge Function until the management API is configured', () => {
    expect(gradeTarget(old)).toEqual(oldTarget);
    expect(gradeTarget({ ...old,QUANLY_API_URL:' ',QUANLY_API_KEY:'new-key' })).toEqual(oldTarget);
    expect(gradeTarget({ TTDT_RECEIVE_GRADES_URL:old.TTDT_RECEIVE_GRADES_URL })).toBeNull();
  });
  it('sends to the management API with its own key', () => {
    expect(gradeTarget({ ...old,QUANLY_API_URL:'https://quanly.example/',QUANLY_API_KEY:' new-key ' }))
      .toEqual({ url:'https://quanly.example/api/v1/integrations/exam-app/results',apiKey:'new-key' });
    expect(gradeTarget({ QUANLY_API_URL:'http://127.0.0.1:3300',QUANLY_API_KEY:'k' })?.url).toBe('http://127.0.0.1:3300/api/v1/integrations/exam-app/results');
  });
  it.each([
    { QUANLY_API_URL:'https://quanly.example' },
    { QUANLY_API_URL:'http://quanly.example',QUANLY_API_KEY:'new-key' },
    { QUANLY_API_URL:'quanly.example',QUANLY_API_KEY:'new-key' },
  ])('refuses a wrong API configuration instead of using the old target (%o)', (env) => { expect(gradeTarget({ ...old,...env })).toBeNull(); });
  it('uses the API target in the scheduled run', async () => {
    vi.stubEnv('CRON_SECRET','s'); vi.stubEnv('SUPABASE_URL','https://db.example'); vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY','service');
    vi.stubEnv('TTDT_RECEIVE_GRADES_URL',old.TTDT_RECEIVE_GRADES_URL); vi.stubEnv('TTDT_API_KEY',old.TTDT_API_KEY);
    vi.stubEnv('QUANLY_API_URL','https://quanly.example'); vi.stubEnv('QUANLY_API_KEY','');
    const response = { setHeader:vi.fn(),status:vi.fn(),json:vi.fn(),end:vi.fn() };
    response.status.mockReturnValue(response);
    await maintenance({method:'GET',headers:{authorization:'Bearer s'}} as VercelRequest,response as unknown as VercelResponse);
    expect(response.status).toHaveBeenCalledWith(503);
  });
});

describe('when to stop sending', () => {
  const deliver = (status: number, body: string) =>
    deliverGrade(config,{},vi.fn<typeof fetch>().mockResolvedValue(new Response(body,{status}))).then(() => 'accepted',(error: DeliveryError) => error.blockedCode);
  // Bodies copied from the management API (apps/api, contract N3 v2) and the receive-exam-results function.
  it.each(['recorded','replaced','duplicate','exempt'])('accepts the management API answer %s', async (status) => {
    expect(await deliver(200,JSON.stringify({ status,entryId:'e',classId:'c' }))).toBe('accepted');
  });
  it.each([
    [409,'{"code":"GRADES_LOCKED","message":"Sổ điểm của lớp này đã chốt nên không nhận thêm điểm."}','GRADES_LOCKED'],
    [409,'{"success":false,"code":"GRADES_LOCKED","error":"Ghi điểm thất bại"}','GRADES_LOCKED'],
    [409,'{"code":"FINAL_LIMIT","message":"Học viên đã dự thi đủ 3 lần mô đun này nên không nhận thêm bài thi."}','FINAL_LIMIT'],
    [409,'{"code":"APPEAL_GRADE","message":"Bài thi này đã phúc khảo, điểm hội đồng duyệt được giữ."}','APPEAL_GRADE'],
    [409,'{"code":"MODULE_RETAKEN","message":"Bài thi này thuộc lần học trước; học viên đã có quyết định học lại mô đun."}','MODULE_RETAKEN'],
    [409,'{"code":"FINAL_EXISTS","message":"Học viên đã đạt mô đun này nên không nhận thêm bài thi."}','FINAL_EXISTS'],
    [404,'{"code":"EXAM_STUDENT_NOT_IN_CLASS","message":"Học viên không có trong lớp này"}','EXAM_STUDENT_NOT_IN_CLASS'],
    [400,'{"success":false,"error":"module_id là bắt buộc"}','REFUSED'],
  ])('stops on a refusal a person must resolve (%i %s)', async (status,body,code) => { expect(await deliver(status,body)).toBe(code); });
  it.each([
    [404,'{"code":"NOT_FOUND","message":"Requested function was not found"}'],
    [404,'{"code":"ROUTE_NOT_FOUND","message":"Không có API này."}'],
    [401,'{"success":false,"error":"Unauthorized: Invalid API Key"}'],
    [503,'{"code":"EXAM_APP_NOT_CONFIGURED"}'],
    [500,'{"success":false,"error":"Lỗi tra cứu"}'],
    [429,'{"code":"RATE_LIMITED"}'],
    [502,'<html>Bad gateway</html>'],
    [200,'null'],
  ])('keeps retrying what may recover by itself (%i %s)', async (status,body) => { expect(await deliver(status,body)).toBeNull(); });
  it('reports a closed grade book as blocked and a lost connection as retry', async () => {
    const { admin,rpc } = fakeDatabase();
    vi.stubGlobal('fetch',vi.fn().mockResolvedValueOnce(new Response('{"code":"GRADES_LOCKED"}',{status:409})).mockRejectedValueOnce(new Error('timeout')));
    expect(await processSyncJob(admin,job,config)).toMatchObject({ success:false,blocked:true });
    expect(rpc).toHaveBeenLastCalledWith('finish_exam_sync_job_v2',expect.objectContaining({ p_outcome:'blocked',p_error_code:'GRADES_LOCKED' }));
    expect(await processSyncJob(admin,job,config)).toMatchObject({ success:false,blocked:false });
    expect(rpc).toHaveBeenLastCalledWith('finish_exam_sync_job_v2',expect.objectContaining({ p_outcome:'retry',p_error_code:null }));
  });
  it('stops when the attempt has no class or student, but waits for one being graded again', async () => {
    vi.stubGlobal('fetch',vi.fn());
    const unmapped = fakeDatabase({ profiles: { student_id:null } });
    await processSyncJob(unmapped.admin,job,config);
    expect(unmapped.rpc).toHaveBeenCalledWith('finish_exam_sync_job_v2',expect.objectContaining({ p_outcome:'blocked',p_error_code:'MAPPING_MISSING' }));
    const regrading = fakeDatabase({ practical_attempts: { id:'field',status:'grading' } });
    await processSyncJob(regrading.admin,{ ...job,source:'practical',attempt_id:'field' },config);
    expect(regrading.rpc).toHaveBeenCalledWith('finish_exam_sync_job_v2',expect.objectContaining({ p_outcome:'retry' }));
  });
});

describe('maintenance authentication', () => {
  it.each([undefined, 'wrong'])('rejects absent or invalid cron credentials (%s)', async (header) => {
    vi.stubEnv('CRON_SECRET','expected-secret');
    const response = { setHeader:vi.fn(),status:vi.fn(),end:vi.fn() };
    response.status.mockReturnValue(response);
    await maintenance({method:'GET',headers:{authorization:header}} as VercelRequest,response as unknown as VercelResponse);
    expect(response.status).toHaveBeenCalledWith(401);
  });
});
