export const requestLabels = { draft:'Taslak',open:'Açık',completed:'Tamamlandı' }
const itemLabels: Record<string, string> = { accepted:'Kabul edildi',in_review:'İncelemede',revision_requested:'Revizyon istendi' }
export const itemLabel = (status: string | null) => itemLabels[status ?? ''] ?? 'Bekliyor'
