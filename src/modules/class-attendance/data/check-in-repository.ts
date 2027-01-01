import { supabase } from '../../../platform/supabase/client';
import type { CheckInResult, SessionCode } from '../domain/check-in';

export async function checkIn({ sessionId, code }: SessionCode): Promise<CheckInResult> {
  const { data, error } = await supabase.rpc('attendance_qr_check_in', { p_session: sessionId, p_code: code });
  if (error) {
    if (error.code === '42501') return { status: 'signed_out' };
    throw new Error('Chưa gửi được điểm danh. Kiểm tra mạng rồi quét lại.');
  }
  return data as CheckInResult;
}
