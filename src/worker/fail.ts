// 把各种底层错误归成几类，给人看的话按类别说。真超时、连不上、连上了不说话，三样分开。
import type { Fail, FailKind } from '../protocol.ts'
import { describeError, errorCode, type ErrorInfo } from './log.ts'

/** 自己抛的错，已经知道是哪一类。 */
export class MailError extends Error {
  readonly kind: FailKind
  readonly code: string
  /** 见 protocol.ts 的 Fail。 */
  said?: string | undefined
  cert?: Fail['cert'] | undefined
  constructor(kind: FailKind, code: string, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause })
    this.name = 'MailError'
    this.kind = kind
    this.code = code
  }
}

const BY_CODE: Record<string, FailKind> = {
  ENOTFOUND: 'dns', EAI_AGAIN: 'timeout' /* 域名服务器没答，不是没有这个地址 */, EAI_FAIL: 'dns', EAI_NODATA: 'dns', EAI_NONAME: 'dns',
  ECONNREFUSED: 'refused', ConnectionRefused: 'refused',
  CONNECT_TIMEOUT: 'timeout', ETIMEDOUT: 'timeout', ETIMEOUT: 'timeout', UPGRADE_TIMEOUT: 'timeout', GREETING_TIMEOUT: 'silent',
  ECONNRESET: 'network', EPIPE: 'network', EHOSTUNREACH: 'network', ENETUNREACH: 'network', ENETDOWN: 'network', EHOSTDOWN: 'network', NoConnection: 'network', EConnectionClosed: 'network', ClosedAfterConnectTLS: 'network', ClosedAfterConnectText: 'network', ECONNECTION: 'network', ERR_STREAM_PREMATURE_CLOSE: 'network',
  CERT_HAS_EXPIRED: 'cert-expired', CERT_NOT_YET_VALID: 'cert-expired', ERR_TLS_CERT_ALTNAME_INVALID: 'cert-name',
  DEPTH_ZERO_SELF_SIGNED_CERT: 'cert-untrusted', SELF_SIGNED_CERT_IN_CHAIN: 'cert-untrusted', UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'cert-untrusted', UNABLE_TO_GET_ISSUER_CERT: 'cert-untrusted', UNABLE_TO_GET_ISSUER_CERT_LOCALLY: 'cert-untrusted', CERT_UNTRUSTED: 'cert-untrusted', CERT_REVOKED: 'cert-untrusted', CERT_SIGNATURE_FAILURE: 'cert-untrusted', INVALID_CA: 'cert-untrusted',
  ETLS: 'no-tls', EPROTO: 'no-tls', ERR_SSL_WRONG_VERSION_NUMBER: 'no-tls', ERR_SSL_PACKET_LENGTH_TOO_LONG: 'no-tls',
  EPROXY: 'proxy', EMESSAGE: 'too-big', APPENDLIMIT: 'too-big',
  ENOSPC: 'local', EACCES: 'local', EPERM: 'local', EROFS: 'local', EDQUOT: 'local', EMFILE: 'local', ENOENT: 'local', EISDIR: 'local'
}
const codes = (i: ErrorInfo): string[] => [i.said?.originalCode, i.said?.timeoutType, i.code, ...(i.cause ? codes(i.cause) : []), ...(i.errors ?? []).flatMap(codes)].filter((c): c is string => c !== undefined)
const own = (e: unknown): MailError | null => (e instanceof MailError ? e : typeof e === 'object' && e !== null && 'cause' in e ? own(e.cause) : null)

export function toFail(e: unknown, side: Fail['side']): Fail {
  const mine = own(e)
  if (mine) return { kind: mine.kind, side, code: mine.code, ...(mine.said && { said: mine.said }), ...(mine.cert && { cert: mine.cert }) }
  const info = describeError(e)
  const said = info.said ?? {}
  const all = codes(info)
  const make = (kind: FailKind, code = errorCode(e)): Fail => ({ kind, side, ...(code === undefined ? {} : { code }) })
  if (/proxy/i.test(info.message) && !said.responseCode && !said.authenticationFailed) return make('proxy')
  if (side === 'smtp') {
    if (all.includes('EAUTH')) return make('auth-send', said.responseCode ?? 'EAUTH')
    if (said.responseCode && (all.includes('ETLS') || said.command === 'STARTTLS')) return make('no-tls', 'NO_STARTTLS')
    if (said.responseCode === '552' || said.responseCode === '523') return make('too-big', said.responseCode)
    if (said.responseCode) return make('rejected', said.responseCode)
  }
  // 登录被拒，但说的是服务器暂时有事的，不能当成密码不对
  if (said.authenticationFailed === 'true') return /^(UNAVAILABLE|INUSE|LIMIT|SERVERBUG|CONTACTADMIN)$/.test(said.serverResponseCode ?? '') ? make('server', said.serverResponseCode) : make('auth', said.serverResponseCode ?? 'NO')
  if (said.tlsFailed === 'true' && !all.some((c) => BY_CODE[c])) return make('no-tls', 'NO_STARTTLS')
  const known = all.find((c) => BY_CODE[c])
  if (known) return make(BY_CODE[known]!, known)
  if (said.responseStatus) return make('server', said.serverResponseCode ?? said.responseStatus)
  return make('unknown')
}

/** 再试一次有没有意义。密码不对、证书不对不自动重试，免得把邮箱锁住。 */
export const worthRetry = (f: Fail) => ['dns', 'refused', 'timeout', 'silent', 'network', 'proxy', 'server'].includes(f.kind)
