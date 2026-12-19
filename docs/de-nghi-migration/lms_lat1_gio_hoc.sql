-- ĐỀ NGHỊ MIGRATION (App thi soạn 19/12/2026, chưa áp ở đâu). Phiên app quản lý chép vào apps/api/migrations với số giờ
-- của mình, kiểm trên database thử, rồi hỏi chủ dự án trước khi áp production. Chủ dự án chọn cách làm này 19/12/2026.
--
-- LMS – Lát 1 (hợp đồng dữ liệu hai app, mục 4 và mục 6 bước 3): phía App thi cần để gửi giờ học trực tuyến (N4).
-- 1. Giờ quy đổi của bài: elearning_lessons.recognized_hours (người soạn đặt), chép cố định vào phiên bản khi xuất bản.
-- 2. Công nhận hoàn thành bài: bảng elearning_lesson_completions, database tự ghi khi học viên đủ điều kiện:
--    mọi khối video, PDF, bài viết của phiên bản đã hoàn thành, và mỗi khối quiz có một lượt đạt theo mức đạt của khối
--    (mặc định 80%). Chủ dự án chốt 80% ngày 19/12/2026, khác mục 4 hợp đồng dữ liệu (50%): cần sửa hợp đồng khi áp.
--    Câu hỏi giữa bài chưa có trong App thi nên chưa xét (thêm khi có). Thu hồi công nhận là ghi thêm một dòng, không xóa.
-- 3. Nhật ký học chỉ ghi thêm: elearning_learning_log; trigger chặn sửa, xóa.
-- 4. Hàng đợi gửi N4: elearning_lms_hours_outbox, chỉ máy chủ App thi (service_role) đọc, ghi.
--
-- Tương thích ngược: chỉ thêm cột cho phép trống, bảng, trigger. Không đổi hàm publish_lesson, record_progress, submit_quiz,
-- không đổi bảng attempts. Màn App thi đang chạy không gửi cột mới nên không đổi gì cho tới khi bật cờ VITE_LMS_HOURS_ENABLED.
-- Bài cũ chưa có giờ quy đổi vẫn được công nhận hoàn thành, nhưng không vào hàng đợi N4 (không có giờ để gửi).
--
-- Hoàn tác (theo thứ tự): drop trigger el_lesson_versions_hours on public.elearning_lesson_versions;
--   drop trigger el_progress_log_recognize on public.elearning_enrollment_progress;
--   drop trigger el_quiz_attempt_log_recognize on public.elearning_quiz_attempts;
--   drop table public.elearning_lms_hours_outbox, public.elearning_lesson_completion_revocations,
--     public.elearning_lesson_completions, public.elearning_learning_log;
--   drop function public.elearning_revoke_lesson_completion(uuid, text), public.elearning_claim_lms_hours(integer);
--   drop function elearning_private.revoke_lesson_completion(uuid, text), elearning_private.try_recognize_lesson(text, uuid),
--     elearning_private.after_progress(), elearning_private.after_quiz_attempt(), elearning_private.copy_lesson_hours(),
--     elearning_private.forbid_change();
--   alter table public.elearning_lesson_versions drop column recognized_hours;
--   alter table public.elearning_lessons drop column recognized_hours;

-- ── 1. Giờ quy đổi ────────────────────────────────────────────────────────────────────────────────────────────────
alter table public.elearning_lessons add column recognized_hours numeric(4, 2)
  check (recognized_hours is null or (recognized_hours > 0 and recognized_hours <= 8));
alter table public.elearning_lesson_versions add column recognized_hours numeric(4, 2)
  check (recognized_hours is null or (recognized_hours > 0 and recognized_hours <= 8));
comment on column public.elearning_lessons.recognized_hours is
  'Giờ quy đổi của bài (LMS – Lát 1): người soạn đặt; 0 < giờ <= 8, hai chữ số lẻ như lms_hours bên API. Trống = chưa đặt.';
comment on column public.elearning_lesson_versions.recognized_hours is
  'Giờ quy đổi chép từ bài lúc xuất bản; phiên bản đã xuất bản không đổi giờ.';

-- Chép giờ vào phiên bản lúc xuất bản bằng trigger, để không phải viết lại publish_lesson.
create or replace function elearning_private.copy_lesson_hours() returns trigger
  language plpgsql security definer set search_path = '' as $$
begin
  if new.recognized_hours is null then
    select l.recognized_hours into new.recognized_hours from public.elearning_lessons l where l.id = new.lesson_id;
  end if;
  return new;
end $$;
create trigger el_lesson_versions_hours before insert on public.elearning_lesson_versions
  for each row execute function elearning_private.copy_lesson_hours();

-- ── 3. Nhật ký học chỉ ghi thêm ───────────────────────────────────────────────────────────────────────────────────
create table public.elearning_learning_log (
  id bigint generated always as identity primary key,
  logged_at timestamptz not null default clock_timestamp(),
  user_id uuid,
  enrollment_id text not null references public.enrollments (id),
  assignment_id uuid references public.elearning_class_assignments (id),
  block_id uuid,
  event text not null check (event in ('progress', 'quiz_submitted', 'lesson_recognized', 'recognition_revoked')),
  detail jsonb not null default '{}'::jsonb
);
create index el_learning_log_enrollment on public.elearning_learning_log (enrollment_id, logged_at);
create index el_learning_log_assignment on public.elearning_learning_log (assignment_id, logged_at);
comment on table public.elearning_learning_log is
  'Nhật ký học trực tuyến (LMS – Lát 1, TT79): chỉ ghi thêm qua trigger; không sửa, không xóa; xuất cho thanh tra qua App thi.';

create or replace function elearning_private.forbid_change() returns trigger
  language plpgsql set search_path = '' as $$
begin
  raise exception 'Bảng % chỉ ghi thêm, không sửa hoặc xóa.', tg_table_name using errcode = '42501';
end $$;
create trigger el_learning_log_append_only before update or delete on public.elearning_learning_log
  for each row execute function elearning_private.forbid_change();
create trigger el_learning_log_no_truncate before truncate on public.elearning_learning_log
  for each statement execute function elearning_private.forbid_change();

-- ── 2. Công nhận hoàn thành bài ───────────────────────────────────────────────────────────────────────────────────
create table public.elearning_lesson_completions (
  id uuid primary key default gen_random_uuid(),
  enrollment_id text not null references public.enrollments (id),
  student_id text not null references public.students (id),
  class_id text not null references public.classes (id),
  module_id text not null references public.modules (id),
  lesson_id uuid not null references public.elearning_lessons (id),
  assignment_id uuid not null references public.elearning_class_assignments (id),
  lesson_version_id uuid not null references public.elearning_lesson_versions (id),
  lesson_version integer not null check (lesson_version > 0),
  recognized_hours numeric(4, 2) check (recognized_hours is null or (recognized_hours > 0 and recognized_hours <= 8)),
  completed_at timestamptz not null default clock_timestamp(),
  evidence jsonb not null default '{}'::jsonb,
  unique (enrollment_id, lesson_version_id)
);
create index el_completions_class on public.elearning_lesson_completions (class_id, completed_at);
comment on table public.elearning_lesson_completions is
  'Bài LMS học viên đã hoàn thành theo quy tắc mục 4 hợp đồng dữ liệu; chỉ ghi thêm. Nguồn gửi giờ N4 sang app quản lý.';
create trigger el_completions_append_only before update or delete on public.elearning_lesson_completions
  for each row execute function elearning_private.forbid_change();

create table public.elearning_lesson_completion_revocations (
  completion_id uuid primary key references public.elearning_lesson_completions (id),
  reason text not null check (length(btrim(reason)) between 3 and 200),
  revoked_by uuid not null references public.profiles (id),
  revoked_at timestamptz not null default clock_timestamp()
);
comment on table public.elearning_lesson_completion_revocations is
  'Thu hồi công nhận hoàn thành bài: một dòng có lý do, không xóa dòng công nhận. Chỉ ghi qua elearning_revoke_lesson_completion.';
create trigger el_revocations_append_only before update or delete on public.elearning_lesson_completion_revocations
  for each row execute function elearning_private.forbid_change();

-- ── 4. Hàng đợi gửi N4 (máy chủ App thi đọc, ghi bằng service_role) ─────────────────────────────────────────────────
create table public.elearning_lms_hours_outbox (
  id uuid primary key default gen_random_uuid(),
  completion_id uuid not null references public.elearning_lesson_completions (id),
  action text not null check (action in ('record', 'revoke')),
  created_at timestamptz not null default clock_timestamp(),
  next_attempt_at timestamptz not null default clock_timestamp(),
  attempts integer not null default 0,
  sent_at timestamptz,
  last_error text,
  unique (completion_id, action)
);
create index el_lms_outbox_pending on public.elearning_lms_hours_outbox (next_attempt_at) where sent_at is null;

-- Ghi công nhận nếu lượt học đã đủ điều kiện với bài được giao. Gọi từ trigger, nên không kiểm quyền người gọi.
create or replace function elearning_private.try_recognize_lesson(p_enrollment_id text, p_assignment_id uuid) returns void
  language plpgsql security definer set search_path = '' as $$
declare v_a public.elearning_class_assignments; v_v public.elearning_lesson_versions; v_student text;
  v_missing integer; v_best numeric; v_quiz_count integer; v_id uuid;
begin
  select * into v_a from public.elearning_class_assignments where id = p_assignment_id;
  if not found then return; end if;
  select * into v_v from public.elearning_lesson_versions where id = v_a.lesson_version_id;
  select e.student_id into v_student from public.enrollments e
    where e.id = p_enrollment_id and e.class_id = v_a.class_id and not coalesce(e.is_deleted, false);
  if v_student is null then return; end if;
  if exists (select 1 from public.elearning_lesson_completions c
             where c.enrollment_id = p_enrollment_id and c.lesson_version_id = v_v.id) then return; end if;
  -- Khối xem, đọc: phải hoàn thành theo record_progress (video 90%, PDF, bài viết xác nhận đã đọc).
  select count(*) into v_missing from jsonb_array_elements(v_v.blocks) b
   where b->>'block_type' in ('video', 'pdf', 'article') and not exists (
     select 1 from public.elearning_enrollment_progress ep where ep.enrollment_id = p_enrollment_id
       and ep.assignment_id = p_assignment_id and ep.block_id = (b->>'id')::uuid and ep.status = 'completed');
  if v_missing > 0 then return; end if;
  -- Khối quiz: mỗi khối có một lượt đạt (passed) theo mức đạt của khối, mặc định 80% (chủ dự án chốt 19/12/2026).
  -- Dùng cờ passed chứ không cố định 80, vì submit_quiz không cho làm lại khi đã đạt: khối đặt mức thấp hơn 80 thì học viên
  -- đã đạt sẽ không bao giờ làm lại được để lên 80.
  select count(*) into v_quiz_count from jsonb_array_elements(v_v.blocks) b where b->>'block_type' = 'quiz';
  select count(*) into v_missing from jsonb_array_elements(v_v.blocks) b
   where b->>'block_type' = 'quiz' and not exists (
     select 1 from public.elearning_quiz_attempts qa where qa.enrollment_id = p_enrollment_id
       and qa.assignment_id = p_assignment_id and qa.block_id = (b->>'id')::uuid and qa.passed);
  if v_missing > 0 then return; end if;
  select max(qa.score_percent) into v_best from public.elearning_quiz_attempts qa
   where qa.enrollment_id = p_enrollment_id and qa.assignment_id = p_assignment_id;
  insert into public.elearning_lesson_completions (enrollment_id, student_id, class_id, module_id, lesson_id, assignment_id,
      lesson_version_id, lesson_version, recognized_hours, evidence)
    values (p_enrollment_id, v_student, v_a.class_id, v_v.module_id, v_v.lesson_id, v_a.id, v_v.id, v_v.version,
      v_v.recognized_hours, jsonb_build_object('blocks', jsonb_array_length(v_v.blocks), 'quiz_blocks', v_quiz_count,
      'best_quiz_percent', v_best, 'rule', 'lat1: xem du khoi bat buoc + quiz dat muc cua khoi'))
    on conflict (enrollment_id, lesson_version_id) do nothing
    returning id into v_id;
  if v_id is null then return; end if;
  insert into public.elearning_learning_log (user_id, enrollment_id, assignment_id, event, detail)
    values (auth.uid(), p_enrollment_id, p_assignment_id, 'lesson_recognized',
      jsonb_build_object('completion_id', v_id, 'lesson_version', v_v.version, 'recognized_hours', v_v.recognized_hours));
  if v_v.recognized_hours is not null then
    insert into public.elearning_lms_hours_outbox (completion_id, action) values (v_id, 'record');
  end if;
end $$;

create or replace function elearning_private.after_progress() returns trigger
  language plpgsql security definer set search_path = '' as $$
declare v_watched integer;
begin
  if tg_op = 'UPDATE' and new.status = old.status and new.resume_seconds = old.resume_seconds
     and new.watched_ranges = old.watched_ranges then
    return null;
  end if;
  select coalesce(sum(upper(r) - lower(r)), 0) into v_watched from unnest(new.watched_ranges) r;
  insert into public.elearning_learning_log (user_id, enrollment_id, assignment_id, block_id, event, detail)
    values (new.user_id, new.enrollment_id, new.assignment_id, new.block_id, 'progress',
      jsonb_build_object('status', new.status, 'source', new.source, 'resume_seconds', new.resume_seconds,
        'watched_seconds', v_watched));
  if new.status = 'completed' and (tg_op = 'INSERT' or old.status <> 'completed') then
    perform elearning_private.try_recognize_lesson(new.enrollment_id, new.assignment_id);
  end if;
  return null;
end $$;
create trigger el_progress_log_recognize after insert or update on public.elearning_enrollment_progress
  for each row execute function elearning_private.after_progress();

create or replace function elearning_private.after_quiz_attempt() returns trigger
  language plpgsql security definer set search_path = '' as $$
begin
  insert into public.elearning_learning_log (user_id, enrollment_id, assignment_id, block_id, event, detail)
    values (new.user_id, new.enrollment_id, new.assignment_id, new.block_id, 'quiz_submitted',
      jsonb_build_object('attempt_no', new.attempt_no, 'score_percent', new.score_percent, 'passed', new.passed));
  if new.passed then perform elearning_private.try_recognize_lesson(new.enrollment_id, new.assignment_id); end if;
  return null;
end $$;
create trigger el_quiz_attempt_log_recognize after insert on public.elearning_quiz_attempts
  for each row execute function elearning_private.after_quiz_attempt();

-- Thu hồi công nhận: người quản lý lớp, có lý do. Gửi bản thu hồi sang app quản lý nếu giờ đã vào hàng đợi.
create or replace function elearning_private.revoke_lesson_completion(p_completion_id uuid, p_reason text) returns void
  language plpgsql security definer set search_path = '' as $$
declare v_c public.elearning_lesson_completions;
begin
  select * into v_c from public.elearning_lesson_completions where id = p_completion_id;
  if not found or not elearning_private.can_manage_class(v_c.class_id) then
    raise exception 'Cannot revoke this completion' using errcode = '42501';
  end if;
  if p_reason is null or length(btrim(p_reason)) not between 3 and 200 then
    raise exception 'Lý do thu hồi cần từ 3 đến 200 ký tự.' using errcode = '22023';
  end if;
  insert into public.elearning_lesson_completion_revocations (completion_id, reason, revoked_by)
    values (p_completion_id, btrim(p_reason), auth.uid());
  insert into public.elearning_learning_log (user_id, enrollment_id, assignment_id, event, detail)
    values (auth.uid(), v_c.enrollment_id, v_c.assignment_id, 'recognition_revoked',
      jsonb_build_object('completion_id', p_completion_id, 'reason', btrim(p_reason)));
  if exists (select 1 from public.elearning_lms_hours_outbox where completion_id = p_completion_id and action = 'record') then
    insert into public.elearning_lms_hours_outbox (completion_id, action) values (p_completion_id, 'revoke')
      on conflict do nothing;
  end if;
end $$;
create or replace function public.elearning_revoke_lesson_completion(p_completion_id uuid, p_reason text) returns void
  language sql security invoker set search_path = '' as $$
  select elearning_private.revoke_lesson_completion(p_completion_id, p_reason);
$$;

-- Máy chủ App thi lấy việc cần gửi: khóa dòng (skip locked) và lùi next_attempt_at 10 phút làm hạn giữ chỗ, nên hai lượt
-- chạy cùng lúc không gửi trùng. Việc thu hồi chỉ lấy khi bản ghi giờ của cùng công nhận đã gửi xong.
create or replace function public.elearning_claim_lms_hours(p_limit integer default 20)
  returns table (outbox_id uuid, action text, attempts integer, completion_id uuid, student_id text, class_id text,
    module_id text, lesson_id uuid, lesson_version integer, recognized_hours numeric, completed_at timestamptz, reason text)
  language plpgsql security definer set search_path = '' as $$
begin
  return query
  with picked as (
    select o.id from public.elearning_lms_hours_outbox o
    where o.sent_at is null and o.next_attempt_at <= clock_timestamp()
      and (o.action = 'record' or exists (select 1 from public.elearning_lms_hours_outbox r
        where r.completion_id = o.completion_id and r.action = 'record' and r.sent_at is not null))
    order by o.next_attempt_at
    limit least(greatest(coalesce(p_limit, 20), 1), 100)
    for update of o skip locked
  ), bumped as (
    update public.elearning_lms_hours_outbox o
      set attempts = o.attempts + 1, next_attempt_at = clock_timestamp() + interval '10 minutes'
      from picked where o.id = picked.id
      returning o.id, o.action, o.attempts, o.completion_id
  )
  select b.id, b.action, b.attempts, c.id, c.student_id, c.class_id, c.module_id, c.lesson_id, c.lesson_version,
    c.recognized_hours, c.completed_at, rv.reason
  from bumped b join public.elearning_lesson_completions c on c.id = b.completion_id
  left join public.elearning_lesson_completion_revocations rv on rv.completion_id = c.id;
end $$;

-- ── Quyền ─────────────────────────────────────────────────────────────────────────────────────────────────────────
alter table public.elearning_learning_log enable row level security;
alter table public.elearning_lesson_completions enable row level security;
alter table public.elearning_lesson_completion_revocations enable row level security;
alter table public.elearning_lms_hours_outbox enable row level security;
revoke all on public.elearning_learning_log, public.elearning_lesson_completions,
  public.elearning_lesson_completion_revocations, public.elearning_lms_hours_outbox from public, anon, authenticated;
grant select on public.elearning_learning_log, public.elearning_lesson_completions,
  public.elearning_lesson_completion_revocations to authenticated;
grant select, insert, update on public.elearning_lms_hours_outbox to service_role;
grant select on public.elearning_learning_log, public.elearning_lesson_completions,
  public.elearning_lesson_completion_revocations to service_role;

create policy el_log_read on public.elearning_learning_log for select to authenticated using (
  elearning_private.owns_enrollment(enrollment_id) or exists (select 1 from public.enrollments e
    where e.id = elearning_learning_log.enrollment_id and elearning_private.can_manage_class(e.class_id)));
create policy el_completions_read on public.elearning_lesson_completions for select to authenticated using (
  elearning_private.owns_enrollment(enrollment_id) or elearning_private.can_manage_class(class_id));
create policy el_revocations_read on public.elearning_lesson_completion_revocations for select to authenticated using (
  exists (select 1 from public.elearning_lesson_completions c where c.id = completion_id
    and (elearning_private.owns_enrollment(c.enrollment_id) or elearning_private.can_manage_class(c.class_id))));

revoke all on function elearning_private.copy_lesson_hours(), elearning_private.forbid_change(),
  elearning_private.try_recognize_lesson(text, uuid), elearning_private.after_progress(),
  elearning_private.after_quiz_attempt() from public, anon, authenticated;
revoke all on function elearning_private.revoke_lesson_completion(uuid, text) from public, anon;
grant execute on function elearning_private.revoke_lesson_completion(uuid, text) to authenticated, service_role;
revoke all on function public.elearning_revoke_lesson_completion(uuid, text) from public, anon;
grant execute on function public.elearning_revoke_lesson_completion(uuid, text) to authenticated, service_role;
revoke all on function public.elearning_claim_lms_hours(integer) from public, anon, authenticated;
grant execute on function public.elearning_claim_lms_hours(integer) to service_role;
