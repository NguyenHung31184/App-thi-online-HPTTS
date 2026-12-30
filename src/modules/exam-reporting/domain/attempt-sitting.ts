/** Which sitting of the module an attempt belongs to, and whether staff voided it (migration 20261230160000). */
export type AttemptSource = 'theory' | 'practical';

export interface AttemptSitting {
  used: number;
  limit: number;
  passed: boolean;
  mayVoid: boolean;
  voided: { reason: string; byName: string | null; at: string } | null;
}

export const VOID_REASON_MIN = 10;
export const VOID_REASON_MAX = 180;

export const voidReasonProblem = (reason: string): string | null => {
  const length = reason.trim().length;
  if (length < VOID_REASON_MIN) return `Ghi rõ lý do, ít nhất ${VOID_REASON_MIN} ký tự (ví dụ: mất mạng cả phòng lúc 9 giờ 10).`;
  if (length > VOID_REASON_MAX) return `Lý do dài quá ${VOID_REASON_MAX} ký tự, rút gọn lại.`;
  return null;
};

export function sittingSummary({ used, limit, passed }: AttemptSitting): string {
  const count = `Học viên đã dự thi ${used}/${limit} lần mô đun này`;
  if (passed) return `${count}, đã đạt mô đun.`;
  return used >= limit ? `${count}. Hết lượt, phải học lại mô đun.` : `${count}.`;
}
