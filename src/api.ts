export class ApiError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}
export const errorMessage = (error: unknown) => error instanceof ApiError && error.status < 500
  ? error.message : 'Sunucuya ulaşılamadı. Tekrar deneyin.'
export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch('/api' + path, options)
  if (response.status === 204) return undefined as T
  const data = await response.json()
  if (!response.ok) throw new ApiError(response.status, data.error.message)
  return data as T
}
export const json = (method: string, body: object): RequestInit => ({
  method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})
