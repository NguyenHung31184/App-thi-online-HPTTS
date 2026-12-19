// Chạy: node docs/de-nghi-migration/kiem-thu-pglite.mjs docs/de-nghi-migration/lms_lat1_gio_hoc.sql <thư mục migrations elearning của app quản lý>
// Dựng database giả bằng PGlite (bảng app quản lý tối thiểu), áp 5 migration elearning hiện có rồi áp đề nghị, kiểm từng quy tắc.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
const db = new PGlite();
const q = async (s, p = []) => (await db.query(s, p)).rows;
const as = async (id) => { await db.exec('RESET ROLE'); await q("select set_config('request.jwt.claim.sub',$1,false)", [id ?? '']); await db.exec(id ? 'SET ROLE authenticated' : 'RESET ROLE'); };
const STAFF = '00000000-0000-0000-0000-0000000000aa', STU = '00000000-0000-0000-0000-0000000000bb';
let ok = 0; const check = (c, m) => { if (!c) { console.error('FAIL', m); process.exitCode = 1; } else { ok++; console.log('ok', m); } };
const expectError = async (fn, m) => { try { await fn(); check(false, m); } catch (e) { check(true, `${m} (${e.message.slice(0, 70)})`); } };
await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
create schema auth; grant usage on schema auth to anon, authenticated, service_role;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create table profiles(id uuid primary key, student_id text, role text, exam_role text, account_kind text);
create table students(id text primary key, name text, student_code text, is_deleted boolean default false);
create table modules(id text primary key, name text, is_deleted boolean default false);
create table classes(id text primary key, name text, course_id text, instructor_id text, theory_instructor_id text, practice_instructor_id text, is_deleted boolean default false);
create table course_modules(course_id text, module_id text, is_deleted boolean default false);
create table enrollments(id text primary key, student_id text references students(id), class_id text references classes(id), is_deleted boolean default false);
create table instructors(id text primary key, auth_user_id uuid, is_deleted boolean default false);
create table class_instructors(class_id text, instructor_id text);
create table question_bank(id uuid primary key, question_type text, stem text, options jsonb, image_url text, points numeric, answer_key text, is_deleted boolean default false);
create function get_my_role() returns text language sql security definer as $$ select role from profiles where id = auth.uid() $$;
grant usage on schema public to anon, authenticated, service_role;`);
const mig = (f) => readFileSync(f, 'utf8');
for (const f of ['20260611000000_elearning_module', '20261005015028_elearning_access_and_versions', '20261013090000_elearning_archive_assignment', '20261015090000_elearning_quiz_and_report', '20261128090000_elearning_close_legacy_lesson_read']) {
  await db.exec(mig(`${process.argv[3] ?? '/tmp/elm'}/${f}.sql`));
}
await db.exec(`grant all on all tables in schema public to authenticated, service_role;`); // as production grants to staff via RLS
await db.exec(mig(process.argv[2]));
check(true, 'migration applied');
// Data
await db.exec(`insert into profiles values ('${STAFF}', null, 'admin', null, 'staff'), ('${STU}', 'hv1', null, null, 'student');
insert into students values ('hv1','An','HV1'); insert into modules values ('m1','Lý thuyết');
insert into classes(id,name,course_id) values ('c1','Lớp 1','k1'); insert into course_modules values ('k1','m1');
insert into enrollments values ('e1','hv1','c1');
insert into question_bank values ('11111111-1111-1111-1111-111111111111','single_choice','1+1?','["1","2"]',null,1,'B'),
  ('22222222-2222-2222-2222-222222222222','single_choice','2+2?','["4","5"]',null,1,'A');`);
await as(STAFF);
const [{ id: lesson }] = await q(`insert into elearning_lessons(module_id,title,recognized_hours,created_by) values ('m1','Bài 1',1.5,$1) returning id`, [STAFF]);
await expectError(() => q(`update elearning_lessons set recognized_hours = 9 where id=$1`, [lesson]), 'giờ > 8 bị chặn');
const [{ id: art }] = await q(`insert into elearning_lesson_blocks(lesson_id,block_type,title,body_richtext,order_index) values ($1,'article','Đọc','x',1) returning id`, [lesson]);
const [{ id: pdf }] = await q(`insert into elearning_lesson_blocks(lesson_id,block_type,title,content_url,order_index) values ($1,'pdf','PDF','https://a/b.pdf',2) returning id`, [lesson]);
const [{ id: quiz }] = await q(`insert into elearning_lesson_blocks(lesson_id,block_type,title,quiz_pass_percent,order_index) values ($1,'quiz','Quiz',80,3) returning id`, [lesson]);
await q(`insert into elearning_quiz_items(block_id,question_bank_id,order_index) values ($1,'11111111-1111-1111-1111-111111111111',1),($1,'22222222-2222-2222-2222-222222222222',2)`, [quiz]);
const [{ v }] = await q(`select elearning_publish_lesson($1) v`, [lesson]);
const [ver] = await q(`select version, recognized_hours from elearning_lesson_versions where id=$1`, [v]);
check(Number(ver.recognized_hours) === 1.5, 'phiên bản chép giờ quy đổi 1.5');
await q(`update elearning_lessons set recognized_hours = 2 where id=$1`, [lesson]);
check(Number((await q(`select recognized_hours from elearning_lesson_versions where id=$1`, [v]))[0].recognized_hours) === 1.5, 'sửa bài sau xuất bản không đổi giờ phiên bản');
const [{ a }] = await q(`select elearning_assign_lesson('c1',$1) a`, [v]);
// Learner
await as(STU);
await q(`select elearning_record_progress('e1',$1,$2,0,null,null,true)`, [a, art]);
await q(`select elearning_record_progress('e1',$1,$2,0,null,null,true)`, [a, pdf]);
check((await q(`select count(*)::int n from elearning_lesson_completions`))[0].n === 0, 'chưa làm quiz thì chưa công nhận');
const r1 = (await q(`select elearning_submit_quiz('e1',$1,$2,'{"11111111-1111-1111-1111-111111111111":"A","22222222-2222-2222-2222-222222222222":"B"}'::jsonb) r`, [a, quiz]))[0].r;
check(r1.score_percent == 0, 'lượt quiz 0%');
check((await q(`select count(*)::int n from elearning_lesson_completions`))[0].n === 0, 'quiz 0% chưa công nhận');
const r2 = (await q(`select elearning_submit_quiz('e1',$1,$2,'{"11111111-1111-1111-1111-111111111111":"B","22222222-2222-2222-2222-222222222222":"B"}'::jsonb) r`, [a, quiz]))[0].r;
check(r2.score_percent == 50 && r2.passed === false, 'quiz 50% (chưa đạt mức 80% của khối)');
check((await q(`select count(*)::int n from elearning_lesson_completions`))[0].n === 0, 'quiz 50% chưa công nhận (chủ dự án chốt 80%)');
const r3 = (await q(`select elearning_submit_quiz('e1',$1,$2,'{"11111111-1111-1111-1111-111111111111":"B","22222222-2222-2222-2222-222222222222":"A"}'::jsonb) r`, [a, quiz]))[0].r;
check(r3.score_percent == 100 && r3.passed === true, 'quiz 100% đạt mức của khối');
const comps = await q(`select * from elearning_lesson_completions`);
check(comps.length === 1 && Number(comps[0].recognized_hours) === 1.5 && comps[0].lesson_version === 1 && comps[0].student_id === 'hv1', 'công nhận hoàn thành khi quiz đạt, giờ 1.5, đúng học viên');
await expectError(() => q(`insert into elearning_lesson_completions(enrollment_id,student_id,class_id,module_id,lesson_id,assignment_id,lesson_version_id,lesson_version) values ('e1','hv1','c1','m1',$1,$2,$3,1)`, [lesson, a, v]), 'học viên không tự ghi công nhận');
await expectError(() => q(`insert into elearning_learning_log(enrollment_id,event) values ('e1','progress')`), 'học viên không tự ghi nhật ký');
const logs = await q(`select event from elearning_learning_log order by id`);
check(logs.map((l) => l.event).join(',') === 'progress,progress,quiz_submitted,quiz_submitted,quiz_submitted,lesson_recognized,progress', `nhật ký đủ: ${logs.map((l) => l.event).join(',')}`);
check((await q(`select count(*)::int n from elearning_lesson_completions`))[0].n === 1, 'học viên đọc được công nhận của mình');
await expectError(() => q(`select * from elearning_lms_hours_outbox`), 'học viên không đọc hàng đợi');
await expectError(() => q(`select elearning_revoke_lesson_completion($1,'thử thu hồi')`, [comps[0].id]), 'học viên không thu hồi được');
// Append-only even for owner
await as(null);
await expectError(() => q(`update elearning_learning_log set detail='{}'`), 'nhật ký không sửa được (kể cả chủ DB)');
await expectError(() => q(`delete from elearning_lesson_completions`), 'công nhận không xóa được');
await expectError(() => q(`truncate elearning_learning_log`), 'nhật ký không truncate được');
const ob = await q(`select action, sent_at from elearning_lms_hours_outbox`);
check(ob.length === 1 && ob[0].action === 'record' && ob[0].sent_at === null, 'hàng đợi có 1 việc record');
// Staff revoke
await as(STAFF);
await expectError(() => q(`select elearning_revoke_lesson_completion($1,'x')`, [comps[0].id]), 'lý do quá ngắn bị chặn');
await q(`select elearning_revoke_lesson_completion($1,'Học hộ, giáo viên xác minh')`, [comps[0].id]);
await as(null);
check((await q(`select count(*)::int n from elearning_lms_hours_outbox where action='revoke'`))[0].n === 1, 'thu hồi vào hàng đợi');
check((await q(`select count(*)::int n from elearning_learning_log where event='recognition_revoked'`))[0].n === 1, 'nhật ký có dòng thu hồi');
// Service role updates outbox
await as(STAFF);
await expectError(() => q(`select * from elearning_claim_lms_hours(5)`), 'người đăng nhập không lấy được việc gửi');
await db.exec('RESET ROLE');
await db.exec('SET ROLE service_role');
const c1 = await q(`select * from elearning_claim_lms_hours(5)`);
check(c1.length === 1 && c1[0].action === 'record' && c1[0].attempts === 1 && c1[0].student_id === 'hv1' && Number(c1[0].recognized_hours) === 1.5 && c1[0].module_id === 'm1', 'lấy việc record, chưa lấy thu hồi khi record chưa gửi');
check((await q(`select * from elearning_claim_lms_hours(5)`)).length === 0, 'việc đang giữ chỗ không bị lấy lần hai');
await q(`update elearning_lms_hours_outbox set sent_at = now() where id = $1`, [c1[0].outbox_id]);
await q(`update elearning_lms_hours_outbox set next_attempt_at = now() where action = 'revoke'`);
const c2 = await q(`select * from elearning_claim_lms_hours(5)`);
check(c2.length === 1 && c2[0].action === 'revoke' && c2[0].reason === 'Học hộ, giáo viên xác minh' && c2[0].lesson_version === 1, 'record gửi xong thì lấy việc thu hồi kèm lý do');
check((await q(`select count(*)::int n from elearning_lms_hours_outbox where sent_at is not null`))[0].n === 1, 'service_role ghi được hàng đợi');
await db.exec('RESET ROLE');
// Lesson without hours: recognized but not queued
await as(STAFF);
const [{ id: l2 }] = await q(`insert into elearning_lessons(module_id,title,created_by) values ('m1','Bài 2',$1) returning id`, [STAFF]);
const [{ id: b2 }] = await q(`insert into elearning_lesson_blocks(lesson_id,block_type,title,body_richtext) values ($1,'article','Đọc','x') returning id`, [l2]);
const [{ v: v2 }] = await q(`select elearning_publish_lesson($1) v`, [l2]);
const [{ a: a2 }] = await q(`select elearning_assign_lesson('c1',$1,1,true,false) a`, [v2]);
await as(STU);
await q(`select elearning_record_progress('e1',$1,$2,0,null,null,true)`, [a2, b2]);
await q(`select elearning_record_progress('e1',$1,$2,0,null,null,true)`, [a2, b2]);
await as(null);
check((await q(`select count(*)::int n from elearning_lesson_completions where lesson_id=$1 and recognized_hours is null`, [l2]))[0].n === 1, 'bài không có giờ vẫn được công nhận');
check((await q(`select count(*)::int n from elearning_lms_hours_outbox o join elearning_lesson_completions c on c.id=o.completion_id where c.lesson_id=$1`, [l2]))[0].n === 0, 'bài không có giờ không vào hàng đợi');
console.log(`\n${ok} checks passed`);
