# class-attendance

Học viên điểm danh bằng mã QR của buổi học (chủ dự án duyệt 01/01/2027). Giáo viên chiếu mã ở HPTTS Class Log (Sổ chuyên cần), mã đổi mỗi
phút; học viên bấm **Điểm danh** (`/student/attendance`) rồi quét, hoặc mở đường dẫn bằng camera điện thoại.

- Mã do database dùng chung tạo và kiểm: RPC `attendance_qr_check_in` (migration `202701011500_attendance_qr.sql`, repo app quản lý).
  App này không biết khóa bí mật, không ghi thẳng bảng điểm danh.
- Quét xong chưa phải là có mặt: giáo viên soát danh sách và lưu buổi thì mới tính giờ.
- Cần tài khoản học viên (`<mã học viên>@hptts.vn`); phiên chỉ xác thực CCCD không điểm danh được.
