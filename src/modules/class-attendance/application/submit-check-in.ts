import { checkIn } from '../data/check-in-repository';
import { checkInMessage, type CheckInMessage, type SessionCode } from '../domain/check-in';

/** Sends a scanned code and says what happened; a network failure is a message too. */
export async function submitCheckIn(code: SessionCode): Promise<CheckInMessage> {
  try {
    return checkInMessage(await checkIn(code));
  } catch (error) {
    return { done: false, title: 'Chưa điểm danh được', detail: error instanceof Error ? error.message : 'Kiểm tra mạng rồi quét lại.' };
  }
}
