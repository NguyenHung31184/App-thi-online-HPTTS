import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const student = '00000000-0000-0000-0000-000000000001';
const other = '00000000-0000-0000-0000-000000000002';
const teacher = '00000000-0000-0000-0000-000000000003';
const exam = '10000000-0000-0000-0000-000000000001';
const windowId = '20000000-0000-0000-0000-000000000001';
const question = '30000000-0000-0000-0000-000000000001';
const sessionId = '40000000-0000-0000-0000-000000000001';
const classId = '50000000-0000-0000-0000-000000000001';
const moduleId = '60000000-0000-0000-0000-000000000001';
const staff = '00000000-0000-0000-0000-000000000004';
let db: PGlite;

async function sql<T = Record<string, unknown>>(query: string, params: unknown[] = []) {
  return (await db.query<T>(query, params)).rows;
}
async function login(id: string, role = 'authenticated') {
  await db.exec('RESET ROLE');
  await sql("SELECT set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claim.role',$2,false)", [id, role]);
  await db.exec(`SET ROLE ${role}`);
}
async function attempt(expired = false, trial = false) {
  await db.exec('RESET ROLE');
  if (trial) await sql('UPDATE exam_windows SET is_trial = true WHERE id=$1', [windowId]);
  const [row] = await sql<{ id: string }>(`INSERT INTO attempts(user_id,exam_id,window_id,started_at,question_ids,answers)
    VALUES($1,$2,$3,(extract(epoch from clock_timestamp())*1000)::bigint - $4,ARRAY[$5::uuid],$6::jsonb) RETURNING id`,
  [student, exam, windowId, expired ? 120000 : 0, question, JSON.stringify({ [question]: 'A' })]);
  await login(student);
  return row.id;
}
async function finalize(id: string, answer = 'A', disqualify = false) {
  const [row] = await sql<{ result: { ok: boolean; score: number; total_max: number } }>(
    'SELECT finalize_exam_attempt($1,$2::jsonb,$3) result', [id, JSON.stringify({ [question]: answer }), disqualify]);
  return row.result;
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth TO anon,authenticated,service_role;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT current_setting('request.jwt.claim.role',true) $$;
    CREATE TABLE profiles(id uuid PRIMARY KEY,student_id uuid,role text,exam_role text);
    CREATE TABLE enrollments(student_id uuid,class_id uuid,is_deleted boolean DEFAULT false);
    CREATE FUNCTION get_my_role() RETURNS text LANGUAGE sql SECURITY DEFINER AS $$ SELECT role FROM profiles WHERE id=auth.uid() $$;
    CREATE FUNCTION get_my_exam_role() RETURNS text LANGUAGE sql SECURITY DEFINER AS $$ SELECT exam_role FROM profiles WHERE id=auth.uid() $$;
    CREATE FUNCTION get_my_student_id() RETURNS uuid LANGUAGE sql SECURITY DEFINER AS $$ SELECT student_id FROM profiles WHERE id=auth.uid() $$;`);
  const migration = (name: string) => readFile(new URL(`../supabase/migrations/${name}`, import.meta.url), 'utf8');
  await db.exec((await migration('001_mvp_tables.sql')).split('-- Policy tạm:')[0]);
  await db.exec((await migration('008_occupations_and_question_bank.sql')).split('-- Seed')[0]);
  await db.exec(await migration('007_practical_exam_tables.sql'));
  await db.exec(`ALTER TABLE attempts ADD question_ids uuid[], ADD total_max numeric;
    ALTER TABLE question_bank ADD is_deleted boolean DEFAULT false;
    ALTER TABLE exam_windows ADD is_trial boolean DEFAULT false;
    ALTER TABLE practical_exam_templates ADD module_id uuid;
    CREATE TABLE attempt_question_scores(attempt_id uuid,question_id uuid,score numeric,max_points numeric,PRIMARY KEY(attempt_id,question_id));
    GRANT USAGE ON SCHEMA public TO anon,authenticated,service_role;
    GRANT ALL ON ALL TABLES IN SCHEMA public TO authenticated,service_role;
    CREATE POLICY attempts_own ON attempts FOR SELECT TO authenticated USING(user_id=auth.uid());`);
  for (const file of ['20260929090000_atomic_exam_submission.sql','20260929091000_secure_practical_submission.sql','20260929092000_exam_sync_outbox.sql']) await db.exec(await migration(file));
  // Columns and tables start_exam_attempt reads in production (class ids are text there).
  await db.exec(`ALTER TABLE exam_windows ALTER class_id TYPE text, ADD exam_ids uuid[], ADD max_attempts int;
    ALTER TABLE exams ADD locked_at timestamptz, ADD is_deleted boolean DEFAULT false;
    ALTER TABLE question_bank ADD module_id uuid, ADD status text DEFAULT 'published';
    CREATE TABLE exam_access_failures(user_id uuid,window_id uuid,failure_count int,last_failed_at timestamptz,PRIMARY KEY(user_id,window_id));`);
  await db.exec(await migration('20260930160000_resume_in_progress_attempt.sql'));
  await db.exec(await migration('20260930160140_ai_proctoring_policy.sql'));
  await db.exec(await migration('20261003090000_practical_field_grading_sync.sql'));
  await db.exec(await migration('20261003100000_practical_field_config.sql'));
  // The TTDT app's tables and staff check the trash functions read.
  await db.exec(`CREATE TABLE classes(id text PRIMARY KEY,name text);
    ALTER TABLE profiles ADD account_kind text;
    ALTER TABLE exams ADD deleted_at timestamptz;
    ALTER TABLE practical_exam_sessions ADD mode text NOT NULL DEFAULT 'student_upload';
    ALTER TABLE practical_attempts ADD is_disqualified boolean DEFAULT false;
    CREATE FUNCTION is_staff() RETURNS boolean LANGUAGE sql SECURITY DEFINER AS $$ SELECT EXISTS (SELECT 1 FROM profiles WHERE id=auth.uid() AND account_kind='staff') $$;`);
  await db.exec(await migration('20261003120000_practical_session_unique_live.sql'));
  const p0 = await migration('20260920100000_p0_secure_exam_attempts.sql');
  await db.exec(p0.slice(p0.indexOf('CREATE OR REPLACE FUNCTION public.get_available_exam_windows()'),
    p0.indexOf('CREATE OR REPLACE FUNCTION public.start_exam_attempt(')));
  await db.exec(await migration('20261005090000_exam_window_soft_delete.sql'));
  await db.exec(await migration('20261005091000_exam_trash.sql'));
  await db.exec('ALTER TABLE classes ADD code text');
  await db.exec(await migration('20261006090000_exam_trash_keep_real_results.sql'));
  await db.exec(await migration('20261006151544_exam_audit_fixes.sql'));
  await db.exec(`CREATE TABLE class_grade_locks(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),class_id text NOT NULL,unlocked_at timestamptz);
    CREATE FUNCTION is_class_grades_locked(p_class_id text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
      SELECT EXISTS (SELECT 1 FROM class_grade_locks WHERE class_id=p_class_id AND unlocked_at IS NULL) $$;`);
  await db.exec(await migration('20261223090000_exam_sync_blocked.sql'));
  await db.exec(`ALTER TABLE profiles ADD name text;
    CREATE TABLE IF NOT EXISTS students(id text PRIMARY KEY,student_code text,name text);
    CREATE TABLE IF NOT EXISTS modules(id text PRIMARY KEY,name text);`);
  await db.exec(await migration('20261223140000_exam_sync_problem_list.sql'));
  await db.exec(await migration('20261223170000_exam_sync_resend_changed_grade.sql'));
  const legacy = await migration('006_essay_recompute.sql');
  await db.exec(legacy.slice(legacy.indexOf('CREATE OR REPLACE FUNCTION recompute_attempt_score(')));
  await db.exec(await migration('20261223190000_lock_legacy_score_recompute.sql'));
  // The management app's grade book, reduced to what the module exam limit reads (its migrations 202612121000 … 202612281900).
  await db.exec(`ALTER TABLE enrollments ADD id text DEFAULT gen_random_uuid()::text;
    CREATE TABLE grade_entries(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),enrollment_id text,module_id text,kind text,score numeric(3,1),source text,
      source_ref text,recorded_at timestamptz DEFAULT clock_timestamp(),voided_at timestamptz,voided_by uuid,voided_by_name text,void_reason text,
      supersedes_legacy boolean NOT NULL DEFAULT false);
    CREATE TABLE grade_details(enrollment_id text,module_id text,regular_score numeric,midterm_score numeric,final_exam_score numeric,
      practical_exam_score numeric,is_deleted boolean DEFAULT false);
    CREATE TABLE complaint_appeals(old_entry_id uuid,new_entry_id uuid);
    CREATE TABLE module_retakes(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),enrollment_id text,module_id text,created_at timestamptz,cancelled_at timestamptz);
    CREATE FUNCTION final_exam_limit() RETURNS integer LANGUAGE sql IMMUTABLE AS $$ SELECT 3 $$;
    CREATE FUNCTION final_exam_count(p_enrollment_id text,p_module_id text) RETURNS integer LANGUAGE sql STABLE AS $$
      SELECT count(*)::integer FROM grade_entries WHERE enrollment_id=p_enrollment_id AND module_id=p_module_id AND kind='final' AND voided_at IS NULL $$;
    CREATE FUNCTION grade_entry_attempt_at(p_entry uuid) RETURNS timestamptz LANGUAGE sql STABLE AS $$ SELECT recorded_at FROM grade_entries WHERE id=p_entry $$;`);
  await db.exec(await migration('20261230160000_module_exam_limit.sql'));
  await sql('INSERT INTO profiles VALUES($1,$1,\'student\',NULL),($2,$2,\'student\',NULL),($3,NULL,\'teacher\',\'teacher\')',[student,other,teacher]);
  await sql("INSERT INTO profiles(id,role,account_kind) VALUES($1,'admin','staff')",[staff]);
  await sql("INSERT INTO classes VALUES($1,'Lớp thử')",[classId]);
  await sql('INSERT INTO enrollments(student_id,class_id) VALUES($1,$2)',[student,classId]);
  await sql("INSERT INTO exams(id,title,duration_minutes,module_id) VALUES($1,'Exam',1,$2)",[exam,moduleId]);
  await sql("INSERT INTO exam_windows(id,exam_id,class_id,start_at,end_at,access_code) VALUES($1,$2,$3,0,9999999999999,'123')",[windowId,exam,classId]);
  await sql("INSERT INTO occupations(id,name) VALUES($1,'Course')",[moduleId]);
  await sql("INSERT INTO question_bank(id,occupation_id,stem,answer_key) VALUES($1,$2,'Original','A')",[question,moduleId]);
  await sql("INSERT INTO practical_exam_templates(id,title,module_id) VALUES($1,'Practical',$2)",[exam,moduleId]);
  await sql("INSERT INTO practical_exam_sessions(id,template_id,class_id,start_at,end_at,access_code) VALUES($1,$2,$3,0,9999999999999,'123')",[sessionId,exam,classId]);
}, 30000);
beforeEach(async () => { await db.exec('RESET ROLE; BEGIN'); });
afterEach(async () => { await db.exec('ROLLBACK; RESET ROLE'); });
afterAll(async () => { await db.close(); });

describe('theory submission and immutable papers', () => {
  it('reviews the issued snapshot after bank edits, with staff authorization only after submission', async () => {
    const id = await attempt();
    await db.exec('RESET ROLE');
    await sql("UPDATE question_bank SET stem='Changed',answer_key='B',points=10 WHERE id=$1", [question]);
    await login(teacher);
    await db.exec('SAVEPOINT review');
    await expect(sql('SELECT * FROM get_attempt_review_questions($1)', [id])).rejects.toThrow('attempt_not_completed');
    await db.exec('ROLLBACK TO review');
    await login(student);
    await finalize(id);
    await db.exec('SAVEPOINT denied_review');
    await expect(sql('SELECT * FROM get_attempt_review_questions($1)', [id])).rejects.toThrow('review_forbidden');
    await db.exec('ROLLBACK TO denied_review');
    await login(teacher);
    expect(await sql('SELECT * FROM get_attempt_review_questions($1)', [id])).toMatchObject([{ stem:'Original',answer_key:'A',points:1 }]);
  });
  it('prevents publishing an essay without a valid marking key but permits drafting it', async () => {
    await db.exec('SAVEPOINT essay');
    await expect(sql("UPDATE question_bank SET question_type='main_idea',answer_key='' WHERE id=$1", [question])).rejects.toThrow('essay_requires_marking_key');
    await db.exec('ROLLBACK TO essay');
    await sql("UPDATE question_bank SET question_type='main_idea',answer_key='',status='draft' WHERE id=$1", [question]);
    await db.exec('SAVEPOINT bad_paper');
    await expect(attempt()).rejects.toThrow('essay_requires_marking_key');
    await db.exec('ROLLBACK TO bad_paper');
    await sql("UPDATE question_bank SET answer_key=$2,status='published' WHERE id=$1", [question, JSON.stringify([{text:'valid',points:1}])]);
    expect(await attempt()).toBeTruthy();
  });
  it('saves and grades an early submission atomically', async () => {
    const id = await attempt();
    expect(await finalize(id,'B')).toMatchObject({ ok:true,score:0 });
  });
  it('grades saved answers after expiry and rejects late replacement answers', async () => {
    const id = await attempt(true);
    expect(await finalize(id,'B')).toMatchObject({ ok:true,score:1 });
  });
  it('returns the same result after a lost response / duplicate submission', async () => {
    const id = await attempt();
    const first = await finalize(id);
    expect(await finalize(id,'B')).toEqual(first);
    await db.exec('RESET ROLE');
    expect((await sql('SELECT * FROM exam_sync_jobs WHERE attempt_id=$1',[id])).length).toBe(1);
  });
  it('does not let another student submit the paper', async () => {
    const id = await attempt(); await login(other);
    await expect(finalize(id)).rejects.toThrow('forbidden');
  });
  it('retains the question, key and points after editing or retiring its bank row', async () => {
    const id = await attempt(); await db.exec('RESET ROLE');
    await sql("UPDATE question_bank SET stem='Changed',answer_key='B',points=10,is_deleted=true WHERE id=$1",[question]);
    await login(student);
    const [q] = await sql('SELECT * FROM get_questions_for_attempt($1)',[id]);
    expect(q).toMatchObject({ stem:'Original',points:1 });
    expect(q).not.toHaveProperty('answer_key');
    expect(await finalize(id)).toMatchObject({ score:1,total_max:1 });
  });
  it('does not expose another student paper', async () => {
    const id = await attempt(); await login(other);
    expect(await sql('SELECT * FROM get_questions_for_attempt($1)',[id])).toEqual([]);
  });
  it('keeps the issued deadline when the exam settings change', async () => {
    const id = await attempt();
    const [before] = await sql('SELECT * FROM get_attempt_window_context($1)',[id]);
    await db.exec('RESET ROLE');
    await sql('UPDATE exams SET duration_minutes=120 WHERE id=$1',[exam]);
    await login(student);
    expect(await sql('SELECT * FROM get_attempt_window_context($1)',[id])).toEqual([before]);
  });
  it('denies direct access to private answer snapshots', async () => {
    await attempt();
    await expect(sql('SELECT * FROM exam_private.attempt_papers')).rejects.toThrow('permission denied');
  });
  it('rolls back invalid question answers without completing the attempt', async () => {
    const id = await attempt();
    await db.exec('SAVEPOINT bad_answer');
    await expect(sql('SELECT finalize_exam_attempt($1,$2::jsonb)',[id,JSON.stringify({[other]:'A'})])).rejects.toThrow('invalid_question_answer');
    await db.exec('ROLLBACK TO bad_answer');
    expect((await sql('SELECT status FROM attempts WHERE id=$1',[id]))[0].status).toBe('in_progress');
  });
  it('finalizes a violation after expiry without saving late answers', async () => {
    const id = await attempt(true);
    expect(await finalize(id,'B',true)).toMatchObject({ ok:true,score:0,total_max:1 });
  });
  it('finishes abandoned expired papers through the server worker', async () => {
    const id = await attempt(true); await login('', 'service_role');
    expect((await sql('SELECT finalize_expired_exam_attempts() count'))[0].count).toBe(1);
    expect((await sql('SELECT status FROM attempts WHERE id=$1',[id]))[0].status).toBe('completed');
  });
  it('does not queue trial grades', async () => {
    const id = await attempt(false,true); await finalize(id); await db.exec('RESET ROLE');
    expect(await sql('SELECT * FROM exam_sync_jobs')).toEqual([]);
  });
});

describe('durable browser violations', () => {
  it('bundles simultaneous signals across tabs and returns the persisted count after reconnect', async () => {
    const id = await attempt();
    const record = (event: string) => sql('SELECT * FROM record_browser_violation($1,$2)', [id,event]);
    expect(await record('focus_lost')).toMatchObject([{accepted:true,violation_count:1}]);
    expect(await record('visibility_hidden')).toMatchObject([{accepted:false,violation_count:1}]);
    await login(student);
    expect(await sql('SELECT * FROM get_browser_proctoring_state($1)',[id])).toMatchObject([{violation_count:1,violation_limit:5}]);
  });
  it('finishes on the fifth independent signal on the server even if the page closes', async () => {
    const id = await attempt();
    for (let index=0;index<5;index++) {
      await db.exec('RESET ROLE');
      await sql("UPDATE exam_private.browser_proctoring SET last_violation_at=now()-interval '10 seconds' WHERE attempt_id=$1",[id]);
      await login(student);
      const rows = await sql('SELECT * FROM record_browser_violation($1,$2)',[id,'focus_lost']);
      expect(rows).toMatchObject([{violation_count:index+1,attempt_completed:index===4}]);
    }
    const [completed] = await sql<{status:string;disqualified:boolean;score:string}>('SELECT status,disqualified,score FROM attempts WHERE id=$1',[id]);
    expect(completed).toMatchObject({status:'completed',disqualified:true});
    expect(Number(completed.score)).toBe(0);
    expect(await sql('SELECT * FROM record_browser_violation($1,$2)',[id,'focus_lost'])).toMatchObject([{accepted:false,violation_count:5}]);
  });
  it('does not let a different learner record violations or attach evidence', async () => {
    const id = await attempt();
    const [row] = await sql<{audit_id:string}>('SELECT * FROM record_browser_violation($1,$2)',[id,'focus_lost']);
    await login(other);
    await db.exec('SAVEPOINT other_record');
    await expect(sql('SELECT * FROM record_browser_violation($1,$2)',[id,'focus_lost'])).rejects.toThrow('forbidden');
    await db.exec('ROLLBACK TO other_record');
    await db.exec('SAVEPOINT other_evidence');
    await expect(sql('SELECT attach_browser_violation_evidence($1,$2::jsonb)',[row.audit_id,'{}'])).rejects.toThrow('forbidden');
    await db.exec('ROLLBACK TO other_evidence');
    await login(student);
    await expect(sql("INSERT INTO attempt_audit_logs(attempt_id,event) VALUES($1,'focus_lost')",[id])).rejects.toThrow('row-level security');
  });
});

describe('practical authorization', () => {
  it('blocks direct student score edits even on their own attempt', async () => {
    await login(student);
    const [a] = await sql<{id:string}>('SELECT * FROM start_practical_attempt($1,$2)',[sessionId,'123']);
    expect(await sql("UPDATE practical_attempts SET total_score=10,status='graded' WHERE id=$1 RETURNING id",[a.id])).toEqual([]);
    expect((await sql('SELECT status,total_score FROM practical_attempts WHERE id=$1',[a.id]))[0]).toEqual({status:'pending_upload',total_score:null});
  });
  it('checks enrollment at the database boundary', async () => {
    await login(other);
    await expect(sql('SELECT * FROM start_practical_attempt($1,$2)',[sessionId,'123'])).rejects.toThrow('session_not_allowed');
  });
  it('checks the code on the server', async () => {
    await login(student);
    await expect(sql('SELECT * FROM start_practical_attempt($1,$2)',[sessionId,'wrong'])).rejects.toThrow('invalid_access_code');
  });
  it('requires evidence at submission, even when bypassing the browser', async () => {
    await login(student);
    const [a] = await sql<{id:string}>('SELECT * FROM start_practical_attempt($1,$2)',[sessionId,'123']);
    await expect(sql('SELECT * FROM submit_practical_attempt($1)',[a.id])).rejects.toThrow('evidence_required');
  });
  it('blocks direct insertion of a pre-graded student attempt', async () => {
    await login(student);
    await expect(sql("INSERT INTO practical_attempts(session_id,user_id,status,total_score) VALUES($1,$2,'graded',10)",[sessionId,student])).rejects.toThrow('row-level security');
  });
  it('allows submission once, locks evidence after submission, preserves SCC grading', async () => {
    await login(student);
    const [a] = await sql<{id:string}>('SELECT * FROM start_practical_attempt($1,$2)',[sessionId,'123']);
    await sql("INSERT INTO practical_attempt_photos(attempt_id,file_url) VALUES($1,'evidence.jpg')",[a.id]);
    expect((await sql('SELECT * FROM submit_practical_attempt($1)',[a.id]))[0].status).toBe('submitted');
    expect(await sql('DELETE FROM practical_attempt_photos WHERE attempt_id=$1 RETURNING id',[a.id])).toEqual([]);
    await login(teacher);
    expect((await sql("UPDATE practical_attempts SET total_score=8,status='graded' WHERE id=$1 RETURNING total_score",[a.id]))[0].total_score).toBe('8');
  });
});

describe('durable sync queue', () => {
  it('leases each job once and retries failures with a delay', async () => {
    const id = await attempt(); await finalize(id); await login('', 'service_role');
    const [job] = await sql<{id:string;lease_token:string}>('SELECT * FROM claim_exam_sync_job()');
    expect(await sql('SELECT * FROM claim_exam_sync_job()')).toEqual([]);
    await sql('SELECT finish_exam_sync_job($1,$2,false,$3)',[job.id,job.lease_token,'timeout']);
    expect(await sql('SELECT * FROM claim_exam_sync_job()')).toEqual([]);
    expect((await sql('SELECT status,last_error FROM exam_sync_jobs'))[0]).toEqual({status:'pending',last_error:'timeout'});
  });
  it('recovers an abandoned lease and rejects the old worker completion', async () => {
    const id = await attempt(); await finalize(id); await login('', 'service_role');
    const [job] = await sql<{id:string;lease_token:string}>('SELECT * FROM claim_exam_sync_job()');
    await sql("UPDATE exam_sync_jobs SET lease_until=now()-interval '1 second' WHERE id=$1",[job.id]);
    const [retry] = await sql<{lease_token:string}>('SELECT * FROM claim_exam_sync_job()');
    expect(retry.lease_token).not.toBe(job.lease_token);
    expect((await sql('SELECT finish_exam_sync_job($1,$2,true) finished',[job.id,job.lease_token]))[0].finished).toBe(false);
  });
  it('never retries an older result over a newer successful result', async () => {
    const id = await attempt(); await finalize(id); await login('', 'service_role');
    await sql("INSERT INTO exam_sync_jobs(source,attempt_id,target_key,completed_at,status) SELECT source,$1,target_key,completed_at+interval '1 second','success' FROM exam_sync_jobs",[other]);
    expect(await sql('SELECT * FROM claim_exam_sync_job()')).toEqual([]);
    expect((await sql('SELECT status FROM exam_sync_jobs WHERE attempt_id=$1',[id]))[0].status).toBe('superseded');
  });
  it('queues a field-graded practical attempt under its TTDT student id', async () => {
    const [a] = await sql<{id:string}>("INSERT INTO practical_attempts(session_id,student_id,status) VALUES($1,'ttdt-student','grading') RETURNING id",[sessionId]);
    await sql("UPDATE practical_attempts SET status='graded',total_score=82,graded_at=now() WHERE id=$1",[a.id]);
    expect((await sql('SELECT source,target_key FROM exam_sync_jobs WHERE attempt_id=$1',[a.id]))[0])
      .toEqual({source:'practical',target_key:`practical:ttdt-student:${classId}:${moduleId}`});
  });
  it('does not queue a student who was not eligible to sit', async () => {
    const [a] = await sql<{id:string}>("INSERT INTO practical_attempts(session_id,student_id,status) VALUES($1,'ttdt-student','not_eligible') RETURNING id",[sessionId]);
    expect(await sql('SELECT 1 FROM exam_sync_jobs WHERE attempt_id=$1',[a.id])).toEqual([]);
    await expect(sql("INSERT INTO practical_attempts(session_id,status) VALUES($1,'grading')",[sessionId])).rejects.toThrow('owner_check');
  });
  it('keeps field grading set-up as an object and deductions as lists', async () => {
    const [t] = await sql<{config:unknown;is_deleted:boolean;pass_score:string}>('SELECT config,is_deleted,pass_score FROM practical_exam_templates WHERE id=$1',[exam]);
    expect(t).toEqual({config:{},is_deleted:false,pass_score:'70'});
    await expect(sql("UPDATE practical_exam_templates SET config='[]'::jsonb WHERE id=$1",[exam])).rejects.toThrow('check constraint');
  });
  describe('blocked deliveries', () => {
    type Job = { id:string;lease_token:string };
    const state = async () => (await sql('SELECT status,attempts,error_code,blocked_at IS NOT NULL blocked FROM exam_sync_jobs'))[0];
    const finish = (job: Job,outcome: string,code: string | null = null) =>
      sql('SELECT finish_exam_sync_job_v2($1,$2,$3,$4,$5)',[job.id,job.lease_token,outcome,'reason',code]);
    async function claimed(closed: boolean) {
      const id = await attempt(); await finalize(id); await db.exec('RESET ROLE');
      if (closed) await sql('INSERT INTO class_grade_locks(class_id) VALUES($1)',[classId]);
      return { id,job:(await sql<Job>('SELECT * FROM claim_exam_sync_job()'))[0] };
    }
    const makeDue = () => sql("UPDATE exam_sync_jobs SET next_attempt_at=now()-interval '1 second'");

    it('stops at the first refusal and sends again by itself once the grade book is reopened', async () => {
      const { job } = await claimed(true);
      await finish(job,'blocked','GRADES_LOCKED');
      expect(await state()).toEqual({ status:'blocked',attempts:1,error_code:'GRADES_LOCKED',blocked:true });
      await makeDue();
      expect(await sql('SELECT * FROM claim_exam_sync_job()')).toEqual([]);
      await sql('UPDATE class_grade_locks SET unlocked_at=now()');
      const [again] = await sql<Job>('SELECT * FROM claim_exam_sync_job()');
      await finish(again,'success');
      expect(await state()).toEqual({ status:'success',attempts:1,error_code:null,blocked:false });
    });
    it('does not send another class or another kind of refusal when a grade book is reopened', async () => {
      const { job } = await claimed(true);
      await sql("INSERT INTO class_grade_locks(class_id) VALUES('other-class')");
      await finish(job,'blocked','GRADES_LOCKED');
      await sql("UPDATE class_grade_locks SET unlocked_at=now() WHERE class_id='other-class'");
      expect((await state()).status).toBe('blocked');
      await sql("UPDATE exam_sync_jobs SET error_code='EXAM_STUDENT_NOT_IN_CLASS'");
      await sql('UPDATE class_grade_locks SET unlocked_at=now() WHERE class_id=$1',[classId]);
      expect((await state()).status).toBe('blocked');
    });
    it('retries when the grade book was reopened while the refusal was on its way back', async () => {
      const { job } = await claimed(false);
      await finish(job,'blocked','GRADES_LOCKED');
      expect((await state()).status).toBe('pending');
    });
    it('gives up on temporary errors at attempt 75, also for code that calls the old function', async () => {
      const { job } = await claimed(false);
      await sql('UPDATE exam_sync_jobs SET attempts=74');
      await sql('SELECT finish_exam_sync_job($1,$2,false,$3)',[job.id,job.lease_token,'timeout']);
      expect((await state()).status).toBe('pending');
      await makeDue();
      const [last] = await sql<Job>('SELECT * FROM claim_exam_sync_job()');
      await sql('SELECT finish_exam_sync_job($1,$2,false,$3)',[last.id,last.lease_token,'timeout']);
      expect(await state()).toEqual({ status:'blocked',attempts:75,error_code:'RETRY_LIMIT',blocked:true });
    });
    it('blocks a job whose worker keeps dying', async () => {
      await claimed(false);
      await sql("UPDATE exam_sync_jobs SET attempts=75,lease_until=now()-interval '1 second'");
      expect(await sql('SELECT * FROM claim_exam_sync_job()')).toEqual([]);
      expect(await state()).toMatchObject({ status:'blocked',error_code:'RETRY_LIMIT' });
    });
    it('sends again from zero on request, but never a delivered grade', async () => {
      const { id,job } = await claimed(false);
      await finish(job,'blocked','REFUSED');
      expect((await sql("SELECT requeue_exam_sync_job('theory',$1) ok",[id]))[0].ok).toBe(true);
      expect(await state()).toEqual({ status:'pending',attempts:0,error_code:null,blocked:false });
      const [again] = await sql<Job>('SELECT * FROM claim_exam_sync_job()');
      await finish(again,'success');
      expect((await sql("SELECT requeue_exam_sync_job('theory',$1) ok",[id]))[0].ok).toBe(false);
    });
    it('drops a blocked grade once a newer one was delivered', async () => {
      const { job } = await claimed(false);
      await finish(job,'blocked','REFUSED');
      await sql("INSERT INTO exam_sync_jobs(source,attempt_id,target_key,completed_at,status) SELECT source,$1,target_key,completed_at+interval '1 second','success' FROM exam_sync_jobs",[other]);
      await sql('SELECT * FROM claim_exam_sync_job()');
      expect((await sql('SELECT status FROM exam_sync_jobs WHERE id=$1',[job.id]))[0].status).toBe('superseded');
    });
    it('lists what needs a person with class, learner and module, for exam staff only', async () => {
      await sql("INSERT INTO students VALUES($1,'HV01','Học viên thử')",[student]);
      await sql("INSERT INTO modules VALUES($1,'Mô-đun thử')",[moduleId]);
      const { id,job } = await claimed(true);
      await finish(job,'blocked','GRADES_LOCKED');
      await login(teacher);
      expect(await sql('SELECT * FROM list_exam_sync_problems()')).toMatchObject([{ attempt_id:id,source:'theory',status:'blocked',error_code:'GRADES_LOCKED',
        class_name:'Lớp thử',student_code:'HV01',student_name:'Học viên thử',module_name:'Mô-đun thử',exam_title:'Exam' }]);
      await login(student);
      await expect(sql('SELECT * FROM list_exam_sync_problems()')).rejects.toThrow('Chỉ quản trị và giáo viên');
    });
    it('lists a practical grade by the learner of the attempt', async () => {
      await sql("INSERT INTO students VALUES($1,'HV02','Học viên thực hành')",[student]);
      const [a] = await sql<{id:string}>("INSERT INTO practical_attempts(session_id,user_id,status) VALUES($1,$2,'grading') RETURNING id",[sessionId,student]);
      await sql("INSERT INTO exam_sync_jobs(source,attempt_id,target_key,completed_at,status,error_code,blocked_at) VALUES('practical',$1,'k',now(),'blocked','REFUSED',now())",[a.id]);
      await login(teacher);
      expect(await sql('SELECT * FROM list_exam_sync_problems()')).toMatchObject([{ attempt_id:a.id,source:'practical',class_name:'Lớp thử',student_code:'HV02',exam_title:'Practical' }]);
    });
    it('lets only an admin drop a grade, with a reason, and only an admin bring it back', async () => {
      const { id,job } = await claimed(true);
      await finish(job,'blocked','GRADES_LOCKED');
      await sql("UPDATE profiles SET exam_role='admin',name='Quản trị thử' WHERE id=$1",[staff]);
      const drop = (reason: string) => sql<{ok:boolean}>('SELECT dismiss_exam_sync_job($1,$2) ok',[job.id,reason]);
      await db.exec('SAVEPOINT s');
      await login(teacher);
      await expect(drop('bài chấm thử, không tính')).rejects.toThrow('Chỉ quản trị');
      await db.exec('ROLLBACK TO s');
      await login(staff);
      await expect(drop('   thử    ')).rejects.toThrow('ít nhất 10 ký tự');
      await db.exec('ROLLBACK TO s');
      await login(staff);
      expect((await drop('bài chấm thử, không tính'))[0].ok).toBe(true);
      expect((await drop('bấm lần thứ hai nhé'))[0].ok).toBe(false);
      expect(await sql('SELECT status,dismissed_by_name,dismiss_reason FROM list_exam_sync_problems()'))
        .toEqual([{ status:'cancelled',dismissed_by_name:'Quản trị thử',dismiss_reason:'bài chấm thử, không tính' }]);
      await db.exec('RESET ROLE');
      await sql('UPDATE class_grade_locks SET unlocked_at=now()');
      await makeDue();
      expect(await sql('SELECT * FROM claim_exam_sync_job()')).toEqual([]);
      expect((await sql("SELECT requeue_exam_sync_job('theory',$1) ok",[id]))[0].ok).toBe(false);
      expect((await sql("SELECT requeue_exam_sync_job('theory',$1,true) ok",[id]))[0].ok).toBe(true);
      expect((await sql('SELECT * FROM claim_exam_sync_job()')).length).toBe(1);
    });
    it('is not callable by signed-in users', async () => {
      await login(teacher);
      await db.exec('SAVEPOINT denied');
      await expect(sql("SELECT requeue_exam_sync_job('theory',$1)",[other])).rejects.toThrow('permission denied');
      await db.exec('ROLLBACK TO denied');
      await expect(sql("SELECT finish_exam_sync_job_v2($1,$1,'success')",[other])).rejects.toThrow('permission denied');
    });
  });
  describe('grades changed after delivery', () => {
    type Job = { id:string;lease_token:string;attempt_id:string };
    const claim = async () => (await sql<Job>('SELECT * FROM claim_exam_sync_job()'))[0];
    const finish = (job: Job,outcome = 'success',code: string | null = null) =>
      sql('SELECT finish_exam_sync_job_v2($1,$2,$3,$4,$5)',[job.id,job.lease_token,outcome,'reason',code]);
    const jobOf = async (id: string) => (await sql<{status:string;attempts:number;error_code:string | null}>(
      'SELECT status,attempts,error_code FROM exam_sync_jobs WHERE attempt_id=$1',[id]))[0];
    const markSent = (table: string,id: string) => sql(`UPDATE ${table} SET synced_to_ttdt_at=now() WHERE id=$1`,[id]);
    const sentMark = async (table: string,id: string) => (await sql<{at:unknown}>(`SELECT synced_to_ttdt_at at FROM ${table} WHERE id=$1`,[id]))[0].at;
    async function theorySent() {
      const id = await attempt(); await finalize(id); await db.exec('RESET ROLE');
      const job = await claim(); await markSent('attempts',id); await finish(job);
      expect((await jobOf(id)).status).toBe('success');
      return id;
    }
    async function practicalSent() {
      const [a] = await sql<{id:string}>("INSERT INTO practical_attempts(session_id,student_id,status,total_score,graded_at) VALUES($1,'ttdt-student','graded',80,now()) RETURNING id",[sessionId]);
      const job = await claim(); await markSent('practical_attempts',a.id); await finish(job);
      expect((await jobOf(a.id)).status).toBe('success');
      return a.id;
    }

    it.each([['score','score=0.5'],['disqualification','disqualified=true']])('sends a theory grade again after its %s changes', async (_,change) => {
      const id = await theorySent();
      await sql(`UPDATE attempts SET ${change} WHERE id=$1`,[id]);
      expect(await jobOf(id)).toEqual({status:'pending',attempts:0,error_code:null});
      expect(await sentMark('attempts',id)).toBeNull();
      expect((await claim()).attempt_id).toBe(id);
    });
    it('sends a practical grade again after a teacher reopens and grades it, or edits the total', async () => {
      const id = await practicalSent();
      await login(teacher);
      await sql("UPDATE practical_attempts SET status='grading' WHERE id=$1",[id]);
      await db.exec('RESET ROLE');
      expect((await jobOf(id)).status).toBe('success');
      await login(teacher);
      await sql("UPDATE practical_attempts SET status='graded',total_score=60 WHERE id=$1",[id]);
      await db.exec('RESET ROLE');
      expect((await jobOf(id)).status).toBe('pending');
      expect(await sentMark('practical_attempts',id)).toBeNull();
      const again = await claim(); await markSent('practical_attempts',id); await finish(again);
      await sql('UPDATE practical_attempts SET total_score=70 WHERE id=$1',[id]);
      expect((await jobOf(id)).status).toBe('pending');
    });
    it('does not send again when the grade stays the same', async () => {
      const id = await theorySent();
      await sql('UPDATE attempts SET score=score,status=status,updated_at=now() WHERE id=$1',[id]);
      expect((await jobOf(id)).status).toBe('success');
      expect(await sentMark('attempts',id)).not.toBeNull();
    });
    it('does not let an older attempt overwrite a newer delivered one', async () => {
      const id = await practicalSent();
      await sql("INSERT INTO exam_sync_jobs(source,attempt_id,target_key,completed_at,status) SELECT source,$1,target_key,completed_at+interval '1 second','success' FROM exam_sync_jobs",[other]);
      await sql('UPDATE practical_attempts SET total_score=60 WHERE id=$1',[id]);
      expect((await jobOf(id)).status).toBe('success');
      expect(await claim()).toBeUndefined();
    });
    it.each([['success',null],['blocked','GRADES_LOCKED'],['retry',null]])('sends once more when the grade changes during a delivery that ends in %s', async (outcome,code) => {
      const id = await attempt(); await finalize(id); await db.exec('RESET ROLE');
      if (code) await sql('INSERT INTO class_grade_locks(class_id) VALUES($1)',[classId]);
      const first = await claim();
      await sql('UPDATE attempts SET score=0.5 WHERE id=$1',[id]);
      expect(await claim()).toBeUndefined();
      await markSent('attempts',id); await finish(first,outcome,code);
      expect(await jobOf(id)).toEqual({status:'pending',attempts:0,error_code:null});
      expect(await sentMark('attempts',id)).toBeNull();
      const second = await claim(); await finish(second);
      expect((await jobOf(id)).status).toBe('success');
    });
    it('waits under "needs a person" when the grade book is closed, then goes out on reopening', async () => {
      const id = await practicalSent();
      await sql('INSERT INTO class_grade_locks(class_id) VALUES($1)',[classId]);
      await sql('UPDATE practical_attempts SET total_score=60 WHERE id=$1',[id]);
      await finish(await claim(),'blocked','GRADES_LOCKED');
      expect(await jobOf(id)).toMatchObject({status:'blocked',error_code:'GRADES_LOCKED'});
      await sql('UPDATE class_grade_locks SET unlocked_at=now()');
      expect((await claim()).attempt_id).toBe(id);
    });
    it('keeps a grade an admin dropped, and never queues a trial', async () => {
      const id = await practicalSent();
      await sql("UPDATE exam_sync_jobs SET status='cancelled' WHERE attempt_id=$1",[id]);
      await sql('UPDATE practical_attempts SET total_score=60 WHERE id=$1',[id]);
      expect((await jobOf(id)).status).toBe('cancelled');
      const trial = await attempt(false,true); await finalize(trial); await db.exec('RESET ROLE');
      await sql('UPDATE attempts SET score=0.5 WHERE id=$1',[trial]);
      expect(await jobOf(trial)).toBeUndefined();
    });
  });
  it.each([['teacher',teacher],['admin',staff],['student',student]])('does not let a %s run the legacy score recompute', async (_,id) => {
    await login(id);
    await expect(sql('SELECT recompute_attempt_score($1)',[question])).rejects.toThrow('permission denied');
  });
  it('does not expose claims to student callers', async () => {
    await login(student);
    await expect(sql('SELECT * FROM claim_exam_sync_job()')).rejects.toThrow('permission denied');
  });
});

describe('entering an exam window again', () => {
  async function start(code = '123') {
    const [row] = await sql<{ id: string | null }>('SELECT (start_exam_attempt($1,$2)).id id', [windowId, code]);
    return row.id;
  }
  async function ready(maxAttempts = 2) {
    await db.exec('RESET ROLE');
    await sql(`UPDATE exams SET locked_at=now(), blueprint='[{"count":1,"topic":"*","difficulty":"*"}]' WHERE id=$1`, [exam]);
    await sql('UPDATE question_bank SET module_id=$2 WHERE id=$1', [question, moduleId]);
    await sql('UPDATE exam_windows SET max_attempts=$2 WHERE id=$1', [windowId, maxAttempts]);
    await login(student);
  }

  it('returns the open attempt with its paper and saved answers', async () => {
    await ready();
    const first = await start();
    await sql('SELECT save_attempt_answers($1,$2::jsonb)', [first, JSON.stringify({ [question]: 'B' })]);
    expect(await start()).toBe(first);
    await db.exec('RESET ROLE');
    expect(await sql('SELECT count(*)::int n FROM attempts WHERE user_id=$1', [student])).toEqual([{ n: 1 }]);
    expect(await sql('SELECT count(*)::int n FROM exam_private.attempt_papers WHERE attempt_id=$1', [first])).toEqual([{ n: 1 }]);
    expect(await sql('SELECT answers FROM attempts WHERE id=$1', [first])).toEqual([{ answers: { [question]: 'B' } }]);
  });

  it('grades an open attempt past its deadline, then starts a new one', async () => {
    const old = await attempt(true);
    await ready();
    const next = await start();
    expect(next).not.toBe(old);
    await db.exec('RESET ROLE');
    expect(await sql('SELECT status, score::float FROM attempts WHERE id=$1', [old])).toEqual([{ status: 'completed', score: 1 }]);
  });

  it('still applies the attempt limit after grading an expired attempt', async () => {
    await attempt(true);
    await ready(1);
    await expect(start()).rejects.toThrow('attempt_limit_reached');
  });

  it('refuses a wrong access code even with an open attempt', async () => {
    await ready();
    const first = await start();
    expect(first).toBeTruthy();
    expect(await start('999')).toBeNull();
  });
});

describe('durable AI proctoring policy', () => {
  async function record(id: string, event: string) {
    return (await sql<{ should_auto_submit: boolean; risk_score: number; incident_count: number }>(
      'SELECT should_auto_submit,risk_score,incident_count FROM record_ai_proctoring_incident($1,$2,$3::jsonb)',
      [id, event, JSON.stringify({ evidence_path: `${event}.jpg` })],
    ))[0];
  }

  it('keeps AI incidents review-only in standard mode', async () => {
    const id = await attempt();
    expect(await record(id, 'ai_cell_phone')).toMatchObject({
      risk_score: 3,
      incident_count: 1,
      should_auto_submit: false,
    });
  });

  it('auto-submits strict mode only after the threshold and two independent incidents', async () => {
    const id = await attempt();
    await db.exec('RESET ROLE');
    await sql("UPDATE exam_windows SET proctoring_mode='strict',ai_risk_threshold=6 WHERE id=$1", [windowId]);
    await login(student);
    expect(await record(id, 'ai_cell_phone')).toMatchObject({ risk_score: 3, should_auto_submit: false });
    expect(await record(id, 'ai_multiple_face')).toMatchObject({ risk_score: 5, should_auto_submit: false });
    expect(await record(id, 'ai_no_face')).toMatchObject({
      risk_score: 6,
      incident_count: 3,
      should_auto_submit: true,
    });
  });

  it('rejects incidents submitted for another student attempt', async () => {
    const id = await attempt();
    await login(other);
    await expect(record(id, 'ai_no_face')).rejects.toThrow('attempt_not_in_progress_or_forbidden');
  });

  it('blocks direct client insertion of AI incidents', async () => {
    const id = await attempt();
    await expect(sql(
      "INSERT INTO attempt_audit_logs(attempt_id,event,metadata) VALUES($1,'ai_no_face',$2::jsonb)",
      [id, JSON.stringify({ machine_confirmed: true, risk_points: 999 })],
    )).rejects.toThrow('row-level security');
  });

  it('removes a rejected AI incident from the risk score', async () => {
    const id = await attempt();
    await record(id, 'ai_cell_phone');
    await db.exec('RESET ROLE');
    const [log] = await sql<{ id: string }>("SELECT id FROM attempt_audit_logs WHERE attempt_id=$1 AND event='ai_cell_phone'", [id]);
    await login(teacher);
    await sql("SELECT review_ai_proctoring_incident($1,'rejected')", [log.id]);
    const [state] = await sql<{ risk_score: number; incident_count: number }>('SELECT risk_score,incident_count FROM get_ai_proctoring_state($1)', [id]);
    expect(state).toEqual({ risk_score: 0, incident_count: 0 });
  });

  it('ignores malformed audit metadata instead of breaking the policy RPC', async () => {
    const id = await attempt();
    await db.exec('RESET ROLE');
    await sql(
      "INSERT INTO attempt_audit_logs(attempt_id,event,metadata) VALUES($1,'ai_no_face',$2::jsonb)",
      [id, JSON.stringify({ machine_confirmed: 'invalid', risk_points: 'invalid' })],
    );
    await login(student);
    const [state] = await sql<{ risk_score: number; incident_count: number }>(
      'SELECT risk_score,incident_count FROM get_ai_proctoring_state($1)',
      [id],
    );
    expect(state).toEqual({ risk_score: 0, incident_count: 0 });
  });
});

describe('exam trash (TTDT app)', () => {
  const trash = async () => sql<{ kind: string; id: string; attempts: number; finished: number }>('SELECT kind,id,attempts,finished FROM exam_trash_list()');
  // A refused call aborts the transaction; the savepoint lets the test go on.
  const refuses = async (query: string, params: unknown[], message: string) => {
    await db.exec('SAVEPOINT refused');
    await expect(sql(query, params)).rejects.toThrow(message);
    await db.exec('ROLLBACK TO SAVEPOINT refused');
  };

  it('hides a soft-deleted window from students', async () => {
    await sql('UPDATE exam_windows SET is_deleted=true,deleted_at=now() WHERE id=$1', [windowId]);
    await login(student);
    await expect(sql("SELECT * FROM start_exam_attempt($1,'123')", [windowId])).rejects.toThrow('exam_window_not_found');
  });

  it('is for staff accounts only', async () => {
    await login(teacher);
    await refuses('SELECT * FROM exam_trash_list()', [], 'Chỉ nhân viên');
    await refuses("SELECT exam_trash_hard_delete('exam_window',$1)", [windowId], 'Chỉ nhân viên');
  });

  it('lists deleted items with what a hard delete would remove, and restores in a safe order', async () => {
    const id = await attempt();
    await finalize(id);
    await db.exec('RESET ROLE');
    await sql('UPDATE exams SET is_deleted=true,deleted_at=now() WHERE id=$1', [exam]);
    await sql('UPDATE exam_windows SET is_deleted=true,deleted_at=now() WHERE id=$1', [windowId]);
    await login(staff);
    expect(await trash()).toEqual([
      { kind: 'exam', id: exam, attempts: 1, finished: 1 },
      { kind: 'exam_window', id: windowId, attempts: 1, finished: 1 },
    ]);
    await refuses("SELECT exam_trash_restore('exam_window',$1)", [windowId], 'Khôi phục đề thi trước');
    await sql("SELECT exam_trash_restore('exam',$1)", [exam]);
    await sql("SELECT exam_trash_restore('exam_window',$1)", [windowId]);
    expect(await trash()).toEqual([]);
    await refuses("SELECT exam_trash_restore('exam',$1)", [exam], 'Không tìm thấy mục này trong thùng rác');
  });

  it('refuses to restore a practical session over a live one of the same class and template', async () => {
    await sql('UPDATE practical_exam_sessions SET is_deleted=true WHERE id=$1', [sessionId]);
    await sql("INSERT INTO practical_exam_sessions(template_id,class_id,start_at,end_at,access_code) VALUES($1,$2,0,1,'x')", [exam, classId]);
    await login(staff);
    await refuses("SELECT exam_trash_restore('practical_session',$1)", [sessionId], 'đã có ca chấm khác');
  });

  it('hard-deletes only trashed items, with their attempts and queued sends', async () => {
    await sql("UPDATE classes SET code='TEST-1' WHERE id=$1", [classId]);
    const id = await attempt();
    await finalize(id);
    await db.exec('RESET ROLE');
    const [practical] = await sql<{ id: string }>("INSERT INTO practical_attempts(session_id,student_id,status) VALUES($1,'ttdt-student','graded') RETURNING id", [sessionId]);
    await login(staff);
    await refuses("SELECT exam_trash_hard_delete('exam_window',$1)", [windowId], 'Không tìm thấy mục này trong thùng rác');
    await db.exec('RESET ROLE');
    await sql('UPDATE exam_windows SET is_deleted=true WHERE id=$1', [windowId]);
    await sql('UPDATE practical_exam_templates SET is_deleted=true WHERE id=$1', [exam]);
    await login(staff);
    expect((await sql<{ n: number }>("SELECT exam_trash_hard_delete('exam_window',$1) n", [windowId]))[0].n).toBe(1);
    expect((await sql<{ n: number }>("SELECT exam_trash_hard_delete('practical_template',$1) n", [exam]))[0].n).toBe(1);
    await db.exec('RESET ROLE');
    expect(await sql('SELECT id FROM attempts WHERE id=$1', [id])).toEqual([]);
    expect(await sql('SELECT id FROM exam_sync_jobs WHERE attempt_id=$1', [id])).toEqual([]);
    expect(await sql('SELECT id FROM practical_exam_sessions WHERE id=$1', [sessionId])).toEqual([]);
    expect(await sql('SELECT id FROM practical_attempts WHERE id=$1', [practical.id])).toEqual([]);
    expect((await sql('SELECT id FROM exams WHERE id=$1', [exam])).length).toBe(1);
  });

  it('keeps real results: no hard delete unless the window is a trial or the class is a test class', async () => {
    const id = await attempt();
    await finalize(id);
    await db.exec('RESET ROLE');
    await sql("INSERT INTO practical_attempts(session_id,student_id,status) VALUES($1,'ttdt-student','graded')", [sessionId]);
    await sql('UPDATE exam_windows SET is_deleted=true WHERE id=$1', [windowId]);
    await sql('UPDATE practical_exam_sessions SET is_deleted=true WHERE id=$1', [sessionId]);
    await login(staff);
    const real = async () => sql<{ kind: string; real_results: number }>('SELECT kind,real_results FROM exam_trash_list() ORDER BY kind');
    expect(await real()).toEqual([{ kind: 'exam_window', real_results: 1 }, { kind: 'practical_session', real_results: 1 }]);
    await refuses("SELECT exam_trash_hard_delete('exam_window',$1)", [windowId], 'có 1 bài đã có kết quả của lớp thật');
    await refuses("SELECT exam_trash_hard_delete('practical_session',$1)", [sessionId], 'có 1 bài đã có kết quả của lớp thật');
    await db.exec('RESET ROLE');
    expect((await sql('SELECT id FROM attempts WHERE id=$1', [id])).length).toBe(1);
    await sql('UPDATE exam_windows SET is_trial=true WHERE id=$1', [windowId]);
    await login(staff);
    expect(await real()).toEqual([{ kind: 'exam_window', real_results: 0 }, { kind: 'practical_session', real_results: 1 }]);
    expect((await sql<{ n: number }>("SELECT exam_trash_hard_delete('exam_window',$1) n", [windowId]))[0].n).toBe(1);
  });

  it('lets an item with only unfinished attempts of a real class go', async () => {
    await attempt();
    await db.exec('RESET ROLE');
    await sql('UPDATE exam_windows SET is_deleted=true WHERE id=$1', [windowId]);
    await login(staff);
    expect((await sql<{ n: number }>("SELECT exam_trash_hard_delete('exam_window',$1) n", [windowId]))[0].n).toBe(1);
  });
});

describe('module exam limit over every window of a class', () => {
  const academic = '00000000-0000-0000-0000-000000000005';
  const window2 = '20000000-0000-0000-0000-000000000002';
  const reason = 'Mất mạng cả phòng thi lúc 9 giờ';
  let enrollment = '';

  beforeEach(async () => {
    await sql(`UPDATE exams SET locked_at=now(), blueprint='[{"count":1,"topic":"*","difficulty":"*"}]' WHERE id=$1`, [exam]);
    await sql('UPDATE question_bank SET module_id=$2 WHERE id=$1', [question, moduleId]);
    await sql('UPDATE exam_windows SET max_attempts=0 WHERE id=$1', [windowId]);
    await sql("INSERT INTO exam_windows(id,exam_id,class_id,start_at,end_at,access_code,max_attempts) VALUES($1,$2,$3,0,9999999999999,'123',0)", [window2, exam, classId]);
    await sql("INSERT INTO profiles(id,role,exam_role,account_kind,name) VALUES($1,'academic_affairs','teacher','staff','Cô Giáo vụ')", [academic]);
    enrollment = (await sql<{ id: string }>('SELECT id FROM enrollments WHERE student_id=$1', [student]))[0].id;
  });

  const enter = async (id = windowId) => {
    await login(student);
    return (await sql<{ id: string }>("SELECT (start_exam_attempt($1,'123')).id id", [id]))[0].id;
  };
  const sit = async (id = windowId) => { const a = await enter(id); await finalize(a, 'B'); return a; };
  const refuses = async (run: () => Promise<unknown>, message: string) => {
    await db.exec('SAVEPOINT refused');
    await expect(run()).rejects.toThrow(message);
    await db.exec('ROLLBACK TO SAVEPOINT refused');
  };
  const admin = async <T,>(query: string, params: unknown[] = []) => { await db.exec('RESET ROLE'); return sql<T>(query, params); };
  const voidAs = async (who: string, id: string, why = reason, source = 'theory') => {
    await login(who);
    return sql('SELECT void_exam_attempt($1,$2,$3)', [source, id, why]);
  };
  const score = (kind: string, value: number, extra: { source?: string; ref?: string } = {}) => admin(
    'INSERT INTO grade_entries(enrollment_id,module_id,kind,score,source,source_ref) VALUES($1,$2,$3,$4,$5,$6)',
    [enrollment, moduleId, kind, value, extra.source ?? 'manual', extra.ref ?? null]);
  const early = async (n: number) => {
    for (let i = 0; i < n; i += 1) await admin(`INSERT INTO attempts(user_id,exam_id,window_id,started_at,question_ids,status)
      VALUES($1,$2,$3,(extract(epoch from now() - interval '30 days')*1000)::bigint,ARRAY[$4::uuid],'completed')`, [student, exam, windowId, question]);
  };

  it('refuses the fourth sitting even when it is in another window, and also in an unlimited one', async () => {
    await sit(); await sit(window2); await sit();
    await refuses(() => enter(window2), 'module_exam_limit_reached');
    await refuses(() => enter(), 'module_exam_limit_reached');
  });

  it('counts an abandoned sitting, but lets the student back into the open one', async () => {
    await sit(); await sit();
    const open = await enter();
    expect(await enter()).toBe(open);
    await refuses(() => enter(window2), 'module_exam_limit_reached');
  });

  it('leaves trials alone, both as sittings and at the door', async () => {
    await admin('UPDATE exam_windows SET is_trial=true WHERE id=$1', [window2]);
    for (let i = 0; i < 4; i += 1) await sit(window2);
    await sit(); await sit(); await sit();
    await refuses(() => enter(), 'module_exam_limit_reached');
    expect(await enter(window2)).toBeTruthy();
  });

  it('counts all sittings before the rule started as one', async () => {
    await early(5);
    await sit(); await sit();
    await refuses(() => enter(), 'module_exam_limit_reached');
  });

  it('adds finals typed into the grade book from paper', async () => {
    await score('final', 3, { ref: 'BB-01' });
    await sit(); await sit();
    await refuses(() => enter(), 'module_exam_limit_reached');
  });

  // Worked by hand: tests (6 + 2×6)/3 = 6.0; 6.0×0.4 + final×0.6.
  // 4.3 → 4.98 → 5.0 passes; 4.2 → 4.92 → 4.9 does not. With tests at 10, a final of 0.9 is under the 1.0 floor whatever the average.
  it.each([[6, 4.3, true], [6, 4.2, false], [10, 1.6, true], [10, 0.9, false]])('tests at %s and final %s: passed is %s', async (tests, final, passed) => {
    await score('regular', tests); await score('periodic', tests); await score('final', final);
    if (passed) await refuses(() => enter(), 'module_already_passed');
    else expect(await enter()).toBeTruthy();
  });

  it('uses the latest final, and needs both kinds of tests before it calls a module passed', async () => {
    await score('regular', 8); await score('final', 9);
    expect(await enter()).toBeTruthy();
    await score('periodic', 8); await score('final', 2);
    await admin("UPDATE attempts SET status='completed'");
    await refuses(async () => { await enter(); throw new Error('entered'); }, 'module_exam_limit_reached');
    await admin("UPDATE grade_entries SET voided_at=now() WHERE score=2");
    await refuses(() => enter(), 'module_already_passed');
  });

  it('starts again from zero after a decision to retake the module, and counts to three again', async () => {
    await early(4);
    const [first] = [await sit()]; await sit();
    await refuses(() => enter(), 'module_exam_limit_reached');
    await admin("UPDATE attempts SET started_at=(extract(epoch from now() - interval '1 hour')*1000)::bigint WHERE started_at>(extract(epoch from now() - interval '1 day')*1000)::bigint");
    await admin("UPDATE exam_private.module_exam_limit_start SET starts_at=now() - interval '1 day'");
    await refuses(() => enter(), 'module_exam_limit_reached');
    await admin("INSERT INTO module_retakes(enrollment_id,module_id,created_at) VALUES($1,'another-module',now() - interval '1 minute')", [enrollment]);
    await refuses(() => enter(), 'module_exam_limit_reached');
    await admin("INSERT INTO module_retakes(enrollment_id,module_id,created_at) VALUES($1,$2,now() - interval '1 minute')", [enrollment, moduleId]);
    await refuses(() => voidAs(academic, first), 'lần học trước');
    const pending = async () => (await admin<{ n: number }>('SELECT exam_private.module_sittings_pending($1,$2,$3) n', [student, classId, moduleId]))[0].n;
    expect(await pending()).toBe(0);
    const open = await enter();
    expect(await pending()).toBe(1);
    await login(student); await finalize(open, 'B');
    expect(await pending()).toBe(1);
    await admin("UPDATE exam_sync_jobs SET status='success' WHERE attempt_id=$1", [open]);
    expect(await pending()).toBe(0);
    await sit(window2); await sit();
    await refuses(() => enter(), 'module_exam_limit_reached');
    await admin('UPDATE module_retakes SET cancelled_at=now() WHERE module_id=$1', [moduleId]);
    expect(await admin('SELECT exam_private.module_sitting_count($1,$2,$3) n', [student, classId, moduleId])).toEqual([{ n: 6 }]);
  });

  it('lets Giáo vụ void a broken sitting, which gives the sitting back and stops its grade', async () => {
    const broken = await sit(); await sit(); await sit();
    await refuses(() => enter(), 'module_exam_limit_reached');
    await voidAs(academic, broken);
    expect(await admin('SELECT status FROM exam_sync_jobs WHERE attempt_id=$1', [broken])).toEqual([{ status: 'cancelled' }]);
    await login(academic);
    expect(await sql('SELECT used,max_sittings,passed,may_void,void_reason,voided_by_name FROM get_attempt_sitting($1,$2)', ['theory', broken]))
      .toEqual([{ used: 2, max_sittings: 3, passed: false, may_void: false, void_reason: reason, voided_by_name: 'Cô Giáo vụ' }]);
    expect(await enter()).toBeTruthy();
  });

  it('gives the window its attempt back too', async () => {
    await admin('UPDATE exam_windows SET max_attempts=1 WHERE id=$1', [windowId]);
    const broken = await sit();
    await refuses(() => enter(), 'attempt_limit_reached');
    await voidAs(academic, broken);
    expect(await enter()).toBeTruthy();
  });

  it('voids the grade already in the book, and refuses while the book is closed', async () => {
    const broken = await sit();
    await score('final', 0, { source: 'exam_app', ref: broken });
    await admin("UPDATE exam_sync_jobs SET status='success' WHERE attempt_id=$1", [broken]);
    await admin('UPDATE attempts SET synced_to_ttdt_at=now() WHERE id=$1', [broken]);
    await admin('INSERT INTO class_grade_locks(class_id) VALUES($1)', [classId]);
    await refuses(() => voidAs(academic, broken), 'Sổ điểm của lớp đã chốt');
    await admin('UPDATE class_grade_locks SET unlocked_at=now()');
    await voidAs(academic, broken);
    expect(await admin('SELECT voided_at IS NOT NULL AS voided,voided_by,void_reason FROM grade_entries WHERE source_ref=$1', [broken])).toEqual([{ voided: true, voided_by: academic, void_reason: `Bỏ lượt thi: ${reason}` }]);
    expect(await admin('SELECT synced_to_ttdt_at FROM attempts WHERE id=$1', [broken])).toEqual([{ synced_to_ttdt_at: null }]);
  });

  it('refuses to void what it cannot undo safely', async () => {
    const id = await enter();
    await refuses(() => voidAs(academic, id), 'Bài đang làm');
    await login(student); await finalize(id, 'B');
    await refuses(() => voidAs(academic, id, 'hỏng máy'), 'từ 10 đến 180');
    for (const who of [student, teacher]) await refuses(() => voidAs(who, id), 'Chỉ Giáo vụ và quản trị');
    await admin("UPDATE exam_sync_jobs SET status='processing',lease_until=now()+interval '1 minute' WHERE attempt_id=$1", [id]);
    await refuses(() => voidAs(academic, id), 'đang được gửi');
    await admin("UPDATE exam_sync_jobs SET status='success',lease_until=NULL WHERE attempt_id=$1", [id]);
    await admin('UPDATE attempts SET synced_to_ttdt_at=now() WHERE id=$1', [id]);
    await refuses(() => voidAs(academic, id), 'sổ điểm cũ');
    await score('final', 3, { source: 'exam_app', ref: id });
    await admin('INSERT INTO complaint_appeals(old_entry_id) SELECT id FROM grade_entries WHERE source_ref=$1', [id]);
    await refuses(() => voidAs(academic, id), 'phúc khảo');
    await early(1);
    const [old] = await admin<{ id: string }>('SELECT id FROM attempts WHERE id<>$1', [id]);
    await refuses(() => voidAs(academic, old.id), 'tính chung một lần');
  });

  it('keeps a voided attempt out of regrading and sending', async () => {
    const id = await sit();
    await voidAs(academic, id);
    await db.exec('RESET ROLE');
    await refuses(() => sql('UPDATE attempts SET score=1 WHERE id=$1', [id]), 'không chấm lại được');
    await refuses(() => sql("SELECT requeue_exam_sync_job('theory',$1,true)", [id]), 'không gửi điểm');
    await refuses(() => voidAs(academic, id), 'đã bỏ trước đó');
  });

  it('applies to practical sittings, except students not allowed to start', async () => {
    const start = async (status = 'grading') => (await admin<{ id: string }>(
      'INSERT INTO practical_attempts(session_id,student_id,status) VALUES($1,$2,$3) RETURNING id', [sessionId, student, status]))[0].id;
    const waiting = await start('not_eligible');
    const first = await start(); await start(); await start();
    await refuses(() => start(), 'đã dự thi đủ 3 lần');
    await refuses(() => admin("UPDATE practical_attempts SET status='grading' WHERE id=$1", [waiting]), 'đã dự thi đủ 3 lần');
    await refuses(() => voidAs(academic, first, reason, 'practical'), 'Chỉ bỏ được lượt thi lý thuyết');
    await login(academic);
    expect(await sql('SELECT used,may_void FROM get_attempt_sitting($1,$2)', ['practical', first])).toEqual([{ used: 3, may_void: false }]);
  });

  it('does not count a sitting twice when the old path writes its grade to grade_details', async () => {
    await sit();
    await admin('INSERT INTO grade_details(enrollment_id,module_id,final_exam_score) VALUES($1,$2,3)', [enrollment, moduleId]);
    await login(student);
    expect(await sql('SELECT used FROM get_my_module_sitting($1)', [windowId])).toEqual([{ used: 1 }]);
  });

  it('counts a final that was in the old grade book before the rule as one sitting', async () => {
    await admin('INSERT INTO exam_private.module_finals_before_limit VALUES($1,$2)', [enrollment, moduleId]);
    await sit(); await sit();
    await refuses(() => enter(), 'module_exam_limit_reached');
  });

  it('voids a sitting whose grade was already cancelled in the grade book', async () => {
    const id = await sit();
    await score('final', 0, { source: 'exam_app', ref: id });
    await admin('UPDATE grade_entries SET voided_at=now() WHERE source_ref=$1', [id]);
    await admin('UPDATE attempts SET synced_to_ttdt_at=now() WHERE id=$1', [id]);
    await voidAs(academic, id);
    await login(student);
    expect(await sql('SELECT used FROM get_my_module_sitting($1)', [windowId])).toEqual([{ used: 0 }]);
  });

  it('tells a student their own count and hides everything else', async () => {
    await sit();
    expect(await sql('SELECT * FROM get_my_module_sitting($1)', [windowId])).toEqual([{ used: 1, max_sittings: 3, passed: false }]);
    await refuses(() => sql("SELECT * FROM get_attempt_sitting('theory',$1)", [question]), 'Chỉ nhân viên');
    await refuses(() => sql('SELECT exam_private.module_sitting_count($1,$2,$3)', [student, classId, moduleId]), 'permission denied');
    await refuses(() => sql("INSERT INTO exam_attempt_voids(source,attempt_id,reason,voided_by) VALUES('theory',$1,$2,$3)", [question, reason, student]), 'permission denied');
  });
});
