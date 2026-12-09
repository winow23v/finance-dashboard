import { resetMemberCaches } from './requestCache'

let token: string | undefined
let identity: string | undefined
let epoch = 0
let owner = false // set from the verified /session answer; the API still enforces it on every request

export function setMemberSession(accessToken?: string, userId?: string) {
  if (identity !== userId) { epoch++; owner = false; resetMemberCaches() }
  identity = userId
  token = accessToken
}

export function invalidateMemberData() { epoch++; owner = false; resetMemberCaches() }
export function setMemberOwner(value: boolean) { owner = value }
export function memberDataEpoch() { return epoch }

export function fetchForMember(userId: string, path: string, options: RequestInit) {
  if (!token || identity !== userId) throw new DOMException('Membership changed', 'AbortError')
  return fetchMemberApi(path, options)
}

export function requestUrl(path: string): string {
  const configured = import.meta.env.VITE_API_BASE_URL?.trim()
  if (import.meta.env.DEV && !configured) return path
  if (!configured) throw new Error('VITE_API_BASE_URL is required in production API mode')

  const base = new URL(configured)
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) {
    throw new Error('VITE_API_BASE_URL must be an HTTPS base URL')
  }
  return base.href.replace(/\/+$/, '') + path
}

export async function fetchMemberApi(path: string, options: RequestInit = {}, checkAccess = true) {
  if (import.meta.env.VITE_DATA_MODE === 'sample') {
    const { sampleResponse } = await import('../mocks/sampleApi')
    return sampleResponse(path, options.method ?? 'GET') ?? new Response(JSON.stringify({ code: 'SAMPLE_NOT_PROVIDED' }), { status: 404 })
  }
  // Every /api/v1/toss/* route is owner-only. A member who is not the owner would only cost the server a token check
  // and a member lookup per call, so the refusal the API would give is produced here without a request.
  if (path.startsWith('/api/v1/toss/') && !owner) {
    return new Response(JSON.stringify({ code: 'ADMIN_REQUIRED' }), { status: 403, headers: { 'Content-Type': 'application/json' } })
  }
  const currentToken = token
  const currentEpoch = epoch
  const headers = new Headers(options.headers)
  headers.set('Accept', 'application/json')
  if (currentToken) headers.set('Authorization', 'Bearer ' + currentToken)
  const response = await fetch(requestUrl(path), {
    ...options, headers, redirect: 'error', cache: 'no-store', credentials: 'omit',
  })
  if (checkAccess && currentToken && epoch === currentEpoch && [401, 403].includes(response.status)) {
    const body: unknown = await response.clone().json().catch(() => null)
    if (response.status === 401 || (body && typeof body === 'object' && 'code' in body && body.code === 'MEMBER_NOT_APPROVED')) {
      window.dispatchEvent(new Event('finance:membership-changed'))
    }
  }
  if (epoch !== currentEpoch) {
    throw new DOMException('Membership changed', 'AbortError')
  }
  return response
}
