export const requestLabels = { draft:'Taslak',open:'Açık',completed:'Tamamlandı' }
const itemLabels: Record<string, string> = { accepted:'Kabul edildi',in_review:'İncelemede',revision_requested:'Revizyon istendi' }
export const itemLabel = (status: string | null) => itemLabels[status ?? ''] ?? 'Bekliyor'
export type RequestRow = { id:string; customer:string; facility:string; facilityId:string; period:string; dueDate:string;
  status:'draft'|'open'|'completed'; archived:boolean; overdue:boolean; accepted:number; itemCount:number;
  pendingReview:boolean; readyForDelivery:boolean }
