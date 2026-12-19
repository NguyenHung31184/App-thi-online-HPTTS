# Đề nghị migration: LMS lát 1, giờ học trực tuyến (N4)

App thi soạn ngày 19/12/2026, chủ dự án chọn cách này ("Cách 1"). **Chưa áp ở database nào.**
Theo hợp đồng dữ liệu hai app, migration database dùng chung nằm ở repo app quản lý, nên file này chỉ là đề nghị
để phiên Claude của app quản lý xem, sửa nếu cần, rồi tự áp.

## Gồm những gì

| File | Nội dung |
|---|---|
| `lms_lat1_gio_hoc.sql` | Migration đề nghị (đầu file có phần hoàn tác) |
| `kiem-thu-pglite.mjs` | Kiểm thử trên PGlite: dựng bảng app quản lý tối thiểu, áp 5 migration elearning hiện có, áp đề nghị, kiểm 31 quy tắc |

Migration thêm (chỉ thêm, không đổi `publish_lesson`, `record_progress`, `submit_quiz`, không đụng bảng `attempts`):

1. `recognized_hours` (giờ quy đổi, >0 đến 8, hai số lẻ) ở `elearning_lessons` và `elearning_lesson_versions`; trigger chép giờ vào phiên bản lúc xuất bản.
2. `elearning_lesson_completions`: database tự ghi khi học viên xong mọi khối video, PDF, bài viết và mỗi khối quiz có một lượt đạt theo mức đạt của khối (mặc định 80%). Chỉ ghi thêm.
3. `elearning_lesson_completion_revocations` và hàm `elearning_revoke_lesson_completion(id, lý do)` cho người quản lý lớp.
4. `elearning_learning_log`: nhật ký học chỉ ghi thêm (trigger chặn sửa, xóa, truncate).
5. `elearning_lms_hours_outbox` và hàm `elearning_claim_lms_hours(limit)`: hàng đợi gửi N4, chỉ `service_role`. Việc thu hồi chỉ được lấy sau khi bản ghi giờ đã gửi xong; hai lượt chạy cùng lúc không lấy trùng.

## Cách áp (việc của phiên app quản lý)

1. Chép `lms_lat1_gio_hoc.sql` vào `apps/api/migrations/` với số giờ theo quy ước của repo đó, sửa phần đầu file cho đúng.
2. Chạy kiểm thử: `node docs/de-nghi-migration/kiem-thu-pglite.mjs <file sql> <thư mục supabase/migrations của app quản lý>` (cần gói `@electric-sql/pglite`). Kết quả lúc soạn: 31/31 đạt.
3. Áp lên database thử trên VPS, chạy lại các test `lms-hours` của API.
4. **Hỏi chủ dự án trước khi áp production.**
5. Báo lại để App thi bật cờ (xem dưới). Bật cờ trước khi áp migration sẽ hỏng màn soạn bài và lượt bảo trì.

## Phía App thi (PR nháp, mặc định tắt)

- `VITE_LMS_HOURS_ENABLED=1`: hiện ô "Giờ quy đổi" khi soạn bài.
- `LMS_HOURS_SYNC_ENABLED=1`, `TTDT_LMS_HOURS_URL`, `TTDT_API_KEY`: lượt bảo trì `api/exam-maintenance` gửi hàng đợi sang `POST /api/v1/integrations/exam-app/lms-hours` (thu hồi: `/revoke`).
  - Nhận `recorded`, `replaced`, `duplicate`, `revoked`; thu hồi bị 404 `LMS_HOURS_NOT_FOUND` coi là xong.
  - Lỗi mạng, 429, 5xx: thử lại sau 1, 2, 4… phút, tối đa 6 giờ. Bị từ chối (400, 404, 409): ghi lỗi `code – message – hint`, thử lại sau 1 ngày.

## Khác hợp đồng dữ liệu: mức đạt quiz (chủ dự án chốt 19/12/2026)

Mục 4 hợp đồng dữ liệu ghi công nhận giờ khi quiz đạt từ 50% (5/10). Chủ dự án chọn **80%**, bằng mức đạt mặc định của khối quiz.
Đề nghị công nhận khi lượt quiz có `passed = true`, tức đạt mức của khối (mặc định 80%), không cố định số 80, vì `elearning_submit_quiz`
không cho làm lại sau khi đã đạt: khối đặt mức thấp hơn thì học viên đã đạt sẽ kẹt, không bao giờ lên 80 được.
**Phiên app quản lý cần sửa mục 4 của `docs/HOP_DONG_DU_LIEU_HAI_APP.md` cho khớp khi áp migration.**

## Điểm còn mở, cần chủ dự án hoặc phiên app quản lý chốt

- **Câu hỏi giữa bài** (hợp đồng mục 4) chưa có trong App thi nên chưa xét. Thêm khi có.
- **Xóa cứng**: các bảng mới có khóa ngoại tới `enrollments`, `students`, `classes`, `modules`, nên sau khi có dữ liệu sẽ chặn xóa cứng các dòng đó (xóa mềm `is_deleted` không bị ảnh hưởng). Cần kiểm lịch dọn thùng rác của app quản lý.
- **Tổng giờ theo mô đun** (không vượt giờ chương trình) chưa kiểm ở phía App thi; app quản lý đã kiểm khi nhận.
- Bài cũ chưa có giờ quy đổi vẫn được ghi hoàn thành nhưng không vào hàng đợi; đặt giờ sau thì cần xuất bản phiên bản mới.
