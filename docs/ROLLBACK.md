# ROLLBACK — App thi online HPTTS

Mỗi dòng = 1 điểm khôi phục. Thêm entry MỚI Ở ĐẦU.

---

## 2026-12-30 — Giới hạn dự thi – Lát 2: chặn lúc vào thi (migration `20261230160000`, CHƯA áp production)

- Thứ tự: `202612281900_final_exam_limit.sql` rồi `202612302350_module_retakes.sql` của app quản lý (gói CT1) → migration này → phát hành code App thi → mới đặt `QUANLY_API_URL`.
  Đặt `QUANLY_API_URL` trước thì điểm của các lượt cũ gửi qua API bị đếm từng lần, trái chốt "không áp ngược".
- Code mới lên trước migration: không hỏng việc thi, chỉ không hiện số lần, và màn kết quả báo "Không tải được số lần dự thi".
- Lùi việc chặn (giữ lịch sử bỏ lượt, không mất dữ liệu):
```sql
BEGIN;
DROP TRIGGER guard_practical_sitting ON public.practical_attempts;
CREATE OR REPLACE FUNCTION exam_private.assert_module_sitting_allowed(p_student text,p_class text,p_module text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$ BEGIN RETURN; END $$;
COMMIT;
```
- Điểm trong sổ đã bị hủy vì bỏ lượt thì không tự khôi phục.

## 2026-12-23 — Khóa quyền gọi hàm tính điểm cũ `recompute_attempt_score` (migration `20261223190000`, CHƯA áp production)

- Hàm cộng theo `auto_earned` và bảng `questions` cũ nên ra điểm sai với đề lấy từ ngân hàng câu hỏi. Không màn nào gọi.
  Áp cùng lúc hoặc trước `20261223170000`. Không đổi code app.
- Lùi: `GRANT EXECUTE ON FUNCTION public.recompute_attempt_score(uuid) TO authenticated;`

## 2026-12-23 — Gửi điểm: sửa điểm bài đã gửi thì gửi lại (migration `20261223170000`, CHƯA áp production)

- Cần `20261223090000` và `20261223140000` trước. Không đổi code app; áp trước hay sau khi phát hành code đều được.
- Điểm hoặc trạng thái loại thi của bài đã gửi thay đổi thì việc gửi về `pending` và xóa dấu đã gửi. Bài đã có lần thi mới hơn được gửi thì không gửi đè.
- Bài không có việc trong `exam_sync_jobs` (379 bài lý thuyết gửi trước khi có hàng đợi, đếm 23/12) không được tự gửi lại.
- Lùi: gỡ hai trigger là đủ, phần còn lại để nguyên không ảnh hưởng:
  `DROP TRIGGER resend_changed_theory_grade ON attempts; DROP TRIGGER resend_changed_practical_grade ON practical_attempts;`

## 2026-12-23 — Gửi điểm, Lát 2: danh sách "Cần xử lý"

**Migration:** `20261223140000_exam_sync_problem_list.sql`, cần `20261223090000_exam_sync_blocked.sql` trước. Phải áp TRƯỚC khi phát hành code: code mới gọi `requeue_exam_sync_job` có thêm tham số và `list_exam_sync_problems`.

### Những gì đã thay đổi
- Màn `/admin/sync` có danh sách điểm đã dừng gửi, kèm lý do và cách sửa; quản trị và giáo viên bấm "Gửi lại", chỉ quản trị bấm "Bỏ, không gửi" (bắt buộc lý do). Nhãn đầu trang tách "cần xử lý" và "chờ gửi".
- Trạng thái mới `cancelled` của `exam_sync_jobs`. Học viên chỉ thấy "Nhà trường đang xử lý".

### Cách rollback
Phát hành lại bản trước. Code Lát 1 vẫn chạy với database này (tham số mới có mặc định). Phần thêm ở database để lại; muốn gửi lại điểm đã bỏ:
```sql
UPDATE exam_sync_jobs SET status = 'pending', attempts = 0, next_attempt_at = now() WHERE status = 'cancelled' AND id = '<id>';
```

---

## 2026-12-23 — Gửi điểm: dừng khi cần người xử lý (migration `20261223090000`, CHƯA áp production)

- Thứ tự phát hành: migration → Edge Function `receive-exam-results` (repo app quản lý) → code App thi. Code mới gọi
  `finish_exam_sync_job_v2` nên không được lên trước migration.
- Lùi code: `git revert` commit; code cũ chạy được với database mới. Việc đang `blocked` thì đưa về chờ:
  `UPDATE exam_sync_jobs SET status='pending', attempts=0, next_attempt_at=now() WHERE status='blocked';`
- Lùi database: gỡ trigger `requeue_exam_sync_after_reopen`, chạy lại hai hàm claim/finish trong
  `20260929092000_exam_sync_outbox.sql`; cột mới để lại cũng không ảnh hưởng.

## 2026-11-05 — Xác nhận đọc Quy chế trước lần thi đầu (không có migration ở repo này)

- Database: migration `20261105100000` ở repo app quản lý (đã áp 05/11); cách lùi database ghi ở `docs/ROLLBACK.md` repo đó.
- Lùi code: `git revert <hash>` cả hai commit (module `src/modules/regulation`, khung trong `Layout.tsx`, route
  `/student/regulation`). Code chịu được lúc
  chưa có hoặc đã gỡ hai hàm RPC: lỗi tải trạng thái thì vẫn vào thi bình thường.

## 2026-10-19 — Chấm tự luận theo từ khóa (migration `20261019150000` đã áp 19/10)

- Điểm ổn định trước đó: `d787b65`. Bản `grade_attempt` trước khi sửa: `docs/rollback/2026-10-19-grade-attempt-before.sql`.
- Lùi DB: chạy file đó và khôi phục `exam_private.guard_published_essay` theo `20261006151544_exam_audit_fixes.sql`; các hàm
  `exam_private.essay_*` mới để lại cũng không ảnh hưởng. Đáp án có thêm `keywords`/`approved` vẫn đọc được bằng code cũ.

## 2026-10-16 — Mở khóa nhập sai mã truy cập ở màn giám sát (migration `20261016110000` đã áp 16/10)

- Điểm ổn định trước đó: `5125f0d`. Commit `41944b4`.
- Migration chỉ thêm hai hàm và bảng `exam_access_unlocks`. Lùi theo `docs/rollback/2026-10-16-mo-khoa-nhap-ma.md`.

## 2026-10-13 — E-learning: soạn bài và giao bài trong App thi

**Commit:** `27e21b1`, đã push 13/10 cùng `bd493b4` (công cụ đo kiến trúc) và `a6bd241` (ổn định iOS, rollback riêng ở
`docs/rollback/2026-10-13-ios-reliability.md`). Bản production trước đó: `b9def29`. Migration
`20261013090000_elearning_archive_assignment.sql` (repo app quản lý) đã áp 13/10. Rollback:
`docs/rollback/2026-10-13-elearning-authoring-and-assignment.md`.
**Branch:** main

---

## 2026-10-12 — Hoàn thiện modular monolith và 6 bản sửa sau rà soát (khối làm ngày 06/10)

**Commit:** `e164274` (migration, test database), `849528d` (mã nguồn), `124ce26` (tài liệu). Migration
`20261006151544` đã áp dụng 12/10 và đã push ngay sau đó (không có ai đang thi); Vercel và CI đạt. Rollback:
`docs/rollback/2026-10-06-modular-monolith-completion-and-audit-fixes.md`.
**Branch:** main

---

## 2026-10-06 — Thùng rác giữ lại kết quả thi của lớp thật

**Commit:** `b2f28a0` (App thi). Migration `20261006090000` đã áp dụng 06/10, chỉ sửa tiến. Rollback:
`docs/rollback/2026-10-06-exam-trash-keep-real-results.md`.
**Branch:** main

---

## 2026-10-05 — Thùng rác thi online, kỳ thi lý thuyết xóa mềm

**Commit:** `3106b1f` (App thi), `0a8e7ee` (app quản lý). Migration `20261005090000`, `20261005091000` đã áp dụng, chỉ
sửa tiến: `docs/rollback/2026-10-05-exam-trash.md`.
**Branch:** main

---

## 2026-10-03 — Nút icon thi thực hành, một kỳ chấm chưa xóa cho mỗi lớp và mẫu

**Commit:** `5056c86`, `474dc28` (nút icon), `5065ee1` (migration).
**Branch:** main

Migration `20261003120000` đã áp dụng, chỉ sửa tiến: xem `docs/rollback/2026-10-03-practical-session-unique-live.md`.
Nút icon: `git revert` hoặc Promote bản Vercel `746ba60`; xem `docs/rollback/2026-10-03-practical-icon-actions.md`.

---

## 2026-10-02 — Nhật ký đồng bộ, gửi điểm thực hành chấm tại sân, mẫu đề thực hành

**Commit:** `2a89559` (bỏ nút dọn log), `666e5e2` (module_id text), `0f967f3` (gửi điểm thực hành), `b6dad9e` (mẫu đề), đã push tới `c103b7d`.
**Branch:** main

Ba migration đã áp dụng (`20261002160000`, `20261003090000`, `20261003100000`), chỉ sửa tiến (forward repair). Code:
Promote bản Vercel `7b79aa6` hoặc `git revert` theo thứ tự ngược. Xem `docs/rollback/2026-10-02-exam-sync-log-module-id.md`,
`docs/rollback/2026-10-03-practical-field-grading-sync.md`, `docs/rollback/2026-10-03-practical-field-config.md`.

## 2026-10-02 — `identity-access` và `integrations` (giai đoạn 5)

**Commit:** `5df8605` (domain), `1ee72df` (lõi đăng nhập), `bbbfe50` (trang đăng nhập, CCCD; OCR), `a62467e` (đồng bộ TTDT, nhật ký), `0987c09` (README, tài liệu)
**Branch:** main

Đụng đăng nhập của mọi người dùng. Không đổi database; phiên học viên giữ khóa `sessionStorage` cũ. Rollback: Promote bản Vercel `c040039` trước, rồi `git revert` theo thứ tự ngược; xem `docs/rollback/2026-10-02-phase-5-identity-integrations.md`.

---

## 2026-10-02 — Module `practical-exams` (giai đoạn 3)

**Commit:** `f7b3b72` (domain), `04c5aa5` (data, application, adapter tải ảnh), `252774c` (7 trang), `e08f973` (xóa 3 service thực hành)
**Branch:** main

Không đổi database. Rollback: `git revert` theo thứ tự ngược; xem `docs/rollback/2026-10-02-phase-3-practical-exams-module.md` và `docs/MODULAR_MONOLITH_TIEN_DO.md`.

---

## 2026-10-02 — Báo cáo: tín hiệu giám sát lọc đúng theo đề, kỳ thi

**Commit:** _(commit này)_
**Branch:** main

Không đổi database. Rollback: `git revert`; xem `docs/rollback/2026-10-02-report-signals-filter.md`.

---

## 2026-10-02 — Module `exam-reporting` (giai đoạn 2)

**Commit:** `3db4e2d` (domain), `35c8398` (data, application), `f4d5bec` (trang kết quả một lượt thi), `1f7f11f` (Báo cáo, Dashboard admin), `ec14d4b` (xóa `reportService`, `dashboardService`)
**Branch:** main

Chỉ chuyển code, không đổi database, giao diện giữ nguyên. Rollback: `git revert` theo thứ tự ngược; xem `docs/rollback/2026-10-02-phase-2-exam-reporting-module.md` và `docs/MODULAR_MONOLITH_TIEN_DO.md`.

---

## 2026-10-02 — Module `exam-management` (giai đoạn 1b)

**Commit:** `5578bd7` (bước 1: data, application), `fd9caf5` và `c4832af` (chuẩn bị: `shared/ui`, module `integrations`), `b786e65` (bước 2: 6 trang Đề thi, Kỳ thi, Kiểm tra ngân hàng vào module), bước 3 _(commit này: các trang khác import từ `public.ts`, xóa 4 service trung gian)_
**Branch:** main

Chỉ chuyển code, không đổi database, giao diện giữ nguyên. Rollback: `git revert` theo thứ tự ngược; xem `docs/rollback/2026-10-02-phase-1b-exam-management-module.md`.

---

## 2026-10-02 — Bỏ trang thêm/sửa/nhập câu hỏi theo đề (giai đoạn 1a)

**Commit:** _(commit này)_
**Branch:** main

Không đổi database (bảng `questions` giữ nguyên). Rollback: `git revert`; xem `docs/rollback/2026-10-02-phase-1a-retire-per-exam-questions.md`.

---

## 2026-10-02 — Modular monolith giai đoạn 0 (luật kiến trúc, điểm đo)

**Commit:** _(commit này)_
**Branch:** main

Không đổi giao diện hay database. Rollback: `git revert`; xem `docs/rollback/2026-10-02-architecture-phase-0.md`.

---

## 2026-09-30 — Vào lại kỳ thi thì làm tiếp lượt đang mở

**Commit:** _(commit này)_
**Branch:** main

Migration `20260930160000_resume_in_progress_attempt.sql` thay `start_exam_attempt`. Rollback: migration tiến trả lại thân hàm cũ; xem `docs/rollback/2026-10-01-resume-in-progress-attempt.md`.

---

## 2026-09-28 — Nhập câu hỏi từ file Word (.docx)

**Commit:** _(commit này)_
**Branch:** main

Không có migration. Câu nhập từ Word có `source = 'word_import'`. Rollback: `git revert`; xem
`docs/rollback/2026-09-28-word-import.md`.

---

## 2026-09-28 — Giữ thứ tự phương án kiểu "Đáp án a, b đúng"

**Commit:** _(commit này)_
**Branch:** main

Chỉ sửa màn thi, không có migration. Rollback: `git revert`; xem `docs/rollback/2026-09-28-keep-option-order.md`.

---

## 2026-09-28 — Bỏ biểu đồ "Phân phối điểm số" và "Top đề thi"

**Commit:** _(commit này)_
**Branch:** main

Chỉ sửa giao diện dashboard, không có migration. Rollback: `git revert`; xem `docs/rollback/2026-09-28-remove-dashboard-charts.md`.

---

## 2026-09-28 — Giám sát thi trực tuyến

**Commit:** `8039e86` (+ `8e8f87f` bỏ màn chấm tự luận), push 2026-09-28; migration đã chạy
**Branch:** main

Có migration `20260928120000_live_exam_monitoring.sql`. Rollback: revert code trước, rồi mới DROP hai hàm và cột; chi
tiết ở `docs/rollback/2026-09-28-live-exam-monitoring.md`.

---

## 2026-09-26 — Giao diện app thi theo nhận diện HPTTS

**Commit:** _(commit này)_
**Branch:** main

Chỉ đổi giao diện (theme trong `src/index.css`, khung, trang đăng nhập, thẻ, nút). Rollback: `git revert <sha>`; chi tiết ở
`docs/rollback/2026-09-26-hptts-brand-identity.md`. Chỉnh màu thì sửa tiến ở `src/index.css`.

---

## 2026-09-26 — Chặn route giáo viên: `/admin` chỉ khớp chính nó

**Commit:** `5305972`, push 2026-09-26
**Branch:** main

Chỉ đổi code trình duyệt. Rollback: `git revert <sha>`; chi tiết ở `docs/rollback/2026-09-26-teacher-route-guard.md`.

---

## 2026-09-26 — Vitest và CI GitHub

**Commit:** `d502acc`, push 2026-09-26
**Branch:** main

Thêm dev dependency `vitest`, `vitest.config.ts`, test đầu tiên và `.github/workflows/ci.yml`; không đổi code chạy thật.
Rollback: `git revert <sha>`; chi tiết ở `docs/rollback/2026-09-26-vitest-and-ci.md`.

---

## 2026-09-26 — "Khóa đề thi" kiểm tra ngân hàng câu hỏi mà hàm bốc đề dùng

**Commit:** `e638b88`, push 2026-09-26
**Branch:** main

Chỉ đổi code phía trình duyệt, không đổi DB. Rollback: `git revert <sha>` rồi push; chi tiết ở
`docs/rollback/2026-09-26-lock-exam-checks-question-bank.md`. Đề đã khóa vẫn giữ `locked_at`; mở khóa bằng nút "Mở khóa đề".

---

## 2026-09-24 — Phase C2: một kho câu hỏi (ngân hàng theo mô-đun)

**Commit (push 2026-09-26):** `0e2e7de` gộp kho (migration `20260924111343`), `46fca4f` editor, `750902f` nhập Excel/ZIP, `77a07d7` bỏ màn cũ; cùng lần push: `ce1beb7` quyền từ `exam_role`
**Branch:** main

Mỗi bước có tài liệu rollback riêng trong `docs/rollback/`:
- `2026-09-24-phase-c2-single-question-store.md` (DB, sửa tiến bằng migration mới, không xóa dữ liệu)
- `2026-09-24-c2-question-editor.md`, `2026-09-24-c2-excel-zip-import.md`, `2026-09-24-c2-retire-old-question-store.md` (code: `git revert <sha>`)

Câu nhập từ file có `source = 'spreadsheet_import'`; câu xóa là xóa mềm, khôi phục bằng `is_deleted = false`.

---

## 2026-06-11 — Tính năng Học trực tuyến (E-Learning lát 1)

**Commit:** _(sau khi push)_
**Branch:** main

### Những gì đã thay đổi
- **DB:** bảng `elearning_*` do migration `20260611000000_elearning_module.sql` đặt tại **repo app chính** (QuanlyTTDT-HPTTS) — repo này KHÔNG có migration elearning riêng
- **Mới:** `src/services/elearningStudyService.ts` — đọc bài học/khối theo mô-đun lớp (enrollments → classes → course_modules), ghi `elearning_progress`
- **Mới:** `src/pages/StudentLearnPage.tsx` (danh sách bài, học tuần tự) + `src/pages/LessonPlayerPage.tsx` (player video/pdf/article)
- **Sửa:** `src/App.tsx` (route `/student/learn`, `/student/learn/:lessonId`), `src/pages/Layout.tsx` (nav "Học trực tuyến"), `src/types/index.ts` (types Elearning*)

### Cách rollback
```bash
git revert HEAD   # code app thi
```
```sql
-- DB (chạy ở repo app chính nếu cần gỡ hoàn toàn — mất dữ liệu e-learning):
DROP TABLE elearning_progress, elearning_quiz_items, elearning_lesson_blocks, elearning_lessons;
```

---

## 2026-05-24 — Fix get_my_role() nhận satellite_role, thêm module_id vào đề TH

**Commit:** _(sau khi push)_
**Branch:** main

### Những gì đã thay đổi
- **Migration:** `20260524150000_fix_get_my_role_satellite.sql` — sửa `get_my_role()`:
  - Ưu tiên `satellite_role` nếu là `'teacher'` hoặc `'admin'`
  - Fallback về `profiles.role` nếu `satellite_role` NULL (App thi online native users không bị ảnh hưởng)
  - Giải quyết: GV thực hành trong SCC không vào được `practical_exam_*` vì TTDT CHECK constraint chặn `role='teacher'`
- **Migration đã apply trước:** `20260524090000_practical_template_module_id.sql` — thêm `module_id TEXT` vào `practical_exam_templates`
- **Sửa:** `AdminOccupationQuestionsPage.tsx` + `src/types/index.ts` — thêm hỗ trợ inline-edit cho loại câu hỏi `true_false_multi` và `matching`

### Cách rollback
```sql
-- Khôi phục get_my_role() về bản gốc:
CREATE OR REPLACE FUNCTION get_my_role() RETURNS TEXT
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT role FROM profiles WHERE id = auth.uid();
$$;
```
```bash
git revert HEAD
```

---

## 2026-05-23 — Nhập câu hỏi Excel true_false_multi & matching; essay key grading

**Commit:** `4503d5d`
**Nội dung:** Import Excel hỗ trợ true_false_multi & matching; lọc loại câu hỏi; essay key grading; module_id cho đề thi TH; cải tiến ngân hàng câu hỏi.

---

## 2026-05-21 — Per-student question selection, exam lock soft delete, fix RLS

**Commit:** `24cebbb` (approx)
**Nội dung:** Mỗi thí sinh có bộ câu hỏi riêng; soft delete exam lock; fix question bank RLS.
