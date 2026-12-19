/**
 * Giờ quy đổi của bài học trực tuyến (LMS – Lát 1, hợp đồng dữ liệu hai app N4).
 * Cùng giới hạn với bảng lms_hours bên API app quản lý: lớn hơn 0, tối đa 8 giờ, nhiều nhất hai chữ số lẻ.
 */
export const MAX_LESSON_HOURS = 8;

export type ParsedHours = { ok: true; hours: number | null } | { ok: false; error: string };

/** Đọc ô "Giờ quy đổi": để trống là chưa đặt; nhận cả dấu phẩy (1,5) và dấu chấm (1.5). */
export function parseRecognizedHours(text: string): ParsedHours {
  const value = text.trim().replace(',', '.');
  if (!value) return { ok: true, hours: null };
  if (!/^\d+(\.\d{1,2})?$/.test(value)) return { ok: false, error: 'Giờ quy đổi là số, nhiều nhất hai chữ số lẻ (ví dụ 1,5).' };
  const hours = Number(value);
  if (!(hours > 0) || hours > MAX_LESSON_HOURS) return { ok: false, error: `Giờ quy đổi phải lớn hơn 0 và không quá ${MAX_LESSON_HOURS} giờ.` };
  return { ok: true, hours };
}

/** Hiện giờ đã lưu trong ô nhập, theo cách viết số của tiếng Việt. */
export function formatRecognizedHours(hours: number | null | undefined): string {
  return hours == null ? '' : String(Number(hours)).replace('.', ',');
}
