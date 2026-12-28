/**
 * 可信决定跨语言契约 v1：仅使用 Node.js 内置 crypto 做防御性签发与验证。
 * 私有签发材料只存在于 Host 的 DecisionSigningKey 实例；sidecar 只携带短期令牌与公开验证材料。
 */
import {
  constants,
  createHash,
  createPrivateKey,
  createPublicKey,
  sign as rsaSign,
  verify as rsaVerify,
  type KeyObject,
} from 'node:crypto'

export const DECISION_GRANT_VERSION = 1 as const
export const DECISION_GRANT_ALG = 'RS256' as const
export const DECISION_GRANT_TYP = 'DecisionGrant' as const
export const DECISION_GRANT_ISSUER = 'dsh.modeling.host' as const
export const DECISION_GRANT_AUDIENCE = 'dsh.modeling.evaluation' as const
export const DEFAULT_DECISION_GRANT_TTL_SECONDS = 60

export const DECISION_BINDING_FIELDS = [
  'user_id',
  'session_id',
  'task_id',
  'finding_id',
  'geometry_sha256',
  'rule_version',
  'scope',
] as const

const HEADER_FIELDS = ['alg', 'kid', 'typ'] as const
const CLAIM_FIELDS = [
  'v',
  'iss',
  'aud',
  'decision_id',
  'request_sha256',
  ...DECISION_BINDING_FIELDS,
  'iat',
  'exp',
] as const
const REQUEST_FIELDS = [
  'v',
  'op',
  'decision_id',
  ...DECISION_BINDING_FIELDS,
  'input_sha256',
] as const
const REFERENCE_FIELDS = [
  'decision_id',
  'origin_event',
  ...DECISION_BINDING_FIELDS,
  'expires_at',
] as const
const SHA256_PATTERN = /^[0-9a-f]{64}$/
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const MIN_RSA_MODULUS_BITS = 2048

export interface DecisionBinding {
  user_id: string
  session_id: string
  task_id: string
  finding_id: string
  geometry_sha256: string
  rule_version: string
  scope: string
}
export interface HumanDecisionReference extends DecisionBinding {
  decision_id: string
  origin_event: string
  expires_at: number
}
export interface DecisionEvaluationRequest extends DecisionBinding {
  v: 1
  op: string
  decision_id: string
  input_sha256: string
}
export interface DecisionGrantClaims extends DecisionBinding {
  v: 1
  iss: 'dsh.modeling.host'
  aud: 'dsh.modeling.evaluation'
  decision_id: string
  request_sha256: string
  iat: number
  exp: number
}
export interface DecisionGrantHeader {
  alg: 'RS256'
  kid: string
  typ: 'DecisionGrant'
}
export interface DecisionPublicJwk {
  kty: 'RSA'
  n: string
  e: string
}
export interface DecisionPublicKey {
  kid: string
  publicJwk: DecisionPublicJwk
}
export type DecisionTrustedKeys = Readonly<Record<string, DecisionPublicJwk>>
export type DecisionGrantFailureCode = 'modeling_decision_unavailable' | 'modeling_decision_invalid'

export interface DecisionGrantFailure {
  ok: false
  code: DecisionGrantFailureCode
  reason: string
}
export interface DecisionGrantIssued {
  ok: true
  token: string
  header: DecisionGrantHeader
  claims: DecisionGrantClaims
  publicKey: DecisionPublicKey
}
export interface DecisionGrantVerified {
  ok: true
  header: DecisionGrantHeader
  claims: DecisionGrantClaims
  publicKey: DecisionPublicKey
}
export interface ProtectedDecisionSidecar {
  version: 1
  grant: string | null
  public_keys: DecisionTrustedKeys
  decision_id: string | null
  request_sha256: string | null
  kid: string | null
}
function failure(code: DecisionGrantFailureCode, reason: string): DecisionGrantFailure {
  return Object.freeze({ ok: false, code, reason })
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
function isSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && !Object.is(value, -0)
}
function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(value)
  return own.length === keys.length && keys.every((key) => Object.hasOwn(value, key))
}
function isPrintableAscii(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0) return false
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code < 0x20 || code > 0x7e) return false
    const char = value[index]
    if (char === '"' || char === '\\') return false
  }
  return true
}
function isDigest(value: unknown): value is string {
  return typeof value === 'string' && SHA256_PATTERN.test(value)
}
function readBindingFields(raw: Record<string, unknown>): DecisionBinding | null {
  const user_id = raw.user_id
  const session_id = raw.session_id
  const task_id = raw.task_id
  const finding_id = raw.finding_id
  const geometry_sha256 = raw.geometry_sha256
  const rule_version = raw.rule_version
  const scope = raw.scope
  if (
    !isPrintableAscii(user_id) ||
    !isPrintableAscii(session_id) ||
    !isPrintableAscii(task_id) ||
    !isPrintableAscii(finding_id) ||
    !isDigest(geometry_sha256) ||
    !isPrintableAscii(rule_version) ||
    !isPrintableAscii(scope)
  ) {
    return null
  }
  return Object.freeze({
    user_id,
    session_id,
    task_id,
    finding_id,
    geometry_sha256,
    rule_version,
    scope,
  })
}
export function readDecisionBinding(value: unknown): DecisionBinding | null {
  if (!isRecord(value) || !hasExactKeys(value, DECISION_BINDING_FIELDS)) return null
  return readBindingFields(value)
}
export function readDecisionReference(value: unknown): HumanDecisionReference | null {
  if (!isRecord(value) || !hasExactKeys(value, REFERENCE_FIELDS)) return null
  const binding = readBindingFields(value)
  const decision_id = value.decision_id
  const origin_event = value.origin_event
  const expires_at = value.expires_at
  if (
    !binding ||
    !isPrintableAscii(decision_id) ||
    !isPrintableAscii(origin_event) ||
    !isSafeInteger(expires_at)
  ) {
    return null
  }
  return Object.freeze({ ...binding, decision_id, origin_event, expires_at })
}
export function readDecisionRequest(value: unknown): DecisionEvaluationRequest | null {
  if (!isRecord(value) || !hasExactKeys(value, REQUEST_FIELDS)) return null
  const binding = readBindingFields(value)
  const op = value.op
  const decision_id = value.decision_id
  const input_sha256 = value.input_sha256
  if (
    !binding ||
    value.v !== DECISION_GRANT_VERSION ||
    !isSafeInteger(value.v) ||
    !isPrintableAscii(op) ||
    !isPrintableAscii(decision_id) ||
    !isDigest(input_sha256)
  ) {
    return null
  }
  return Object.freeze({ ...binding, v: 1, op, decision_id, input_sha256 })
}
export function readDecisionClaims(value: unknown): DecisionGrantClaims | null {
  if (!isRecord(value) || !hasExactKeys(value, CLAIM_FIELDS)) return null
  const binding = readBindingFields(value)
  const decision_id = value.decision_id
  const request_sha256 = value.request_sha256
  const iat = value.iat
  const exp = value.exp
  if (
    !binding ||
    value.v !== DECISION_GRANT_VERSION ||
    !isSafeInteger(value.v) ||
    value.iss !== DECISION_GRANT_ISSUER ||
    value.aud !== DECISION_GRANT_AUDIENCE ||
    !isPrintableAscii(decision_id) ||
    !isDigest(request_sha256) ||
    !isSafeInteger(iat) ||
    !isSafeInteger(exp)
  ) {
    return null
  }
  return Object.freeze({
    ...binding,
    v: 1,
    iss: DECISION_GRANT_ISSUER,
    aud: DECISION_GRANT_AUDIENCE,
    decision_id,
    request_sha256,
    iat,
    exp,
  })
}
function readDecisionHeader(value: unknown): DecisionGrantHeader | null {
  if (!isRecord(value) || !hasExactKeys(value, HEADER_FIELDS)) return null
  const kid = value.kid
  if (
    value.alg !== DECISION_GRANT_ALG ||
    value.typ !== DECISION_GRANT_TYP ||
    !isPrintableAscii(kid)
  ) {
    return null
  }
  return Object.freeze({ alg: DECISION_GRANT_ALG, kid, typ: DECISION_GRANT_TYP })
}
function readPublicJwk(value: unknown): DecisionPublicJwk | null {
  if (!isRecord(value) || !hasExactKeys(value, ['kty', 'n', 'e'])) return null
  if (
    value.kty !== 'RSA' ||
    typeof value.n !== 'string' ||
    typeof value.e !== 'string' ||
    !BASE64URL_PATTERN.test(value.n) ||
    !BASE64URL_PATTERN.test(value.e)
  ) {
    return null
  }
  return Object.freeze({ kty: 'RSA', n: value.n, e: value.e })
}
function readTrustedKeys(value: unknown): DecisionTrustedKeys | null {
  if (!isRecord(value)) return null
  const out: Record<string, DecisionPublicJwk> = {}
  for (const kid of Object.keys(value)) {
    if (DANGEROUS_KEYS.has(kid) || !isPrintableAscii(kid)) return null
    const jwk = readPublicJwk(value[kid])
    if (!jwk) return null
    Object.defineProperty(out, kid, {
      value: jwk,
      enumerable: true,
      writable: false,
      configurable: false,
    })
  }
  return Object.freeze(out)
}
function canonicalFlat(record: object, keys: readonly string[]): string {
  const values = record as Record<string, unknown>
  const body = [...keys]
    .sort()
    .map((key) => JSON.stringify(key) + ':' + JSON.stringify(values[key]))
    .join(',')
  return '{' + body + '}'
}
function canonicalParsedObject(record: Record<string, unknown>): string {
  return canonicalFlat(record, Object.keys(record))
}
function sameBinding(left: DecisionBinding, right: DecisionBinding): boolean {
  return DECISION_BINDING_FIELDS.every((field) => left[field] === right[field])
}
export function decisionRequestDigest(request: unknown): string {
  const parsed = readDecisionRequest(request)
  if (!parsed) throw new Error('invalid decision request projection')
  return createHash('sha256').update(canonicalFlat(parsed, REQUEST_FIELDS), 'utf8').digest('hex')
}
function readCanonicalSegment<T>(
  segment: string,
  reader: (value: unknown) => T | null,
): { value: T; text: string } | null {
  if (!BASE64URL_PATTERN.test(segment)) return null
  const bytes = Buffer.from(segment, 'base64url')
  if (bytes.toString('base64url') !== segment) return null
  const text = bytes.toString('utf8')
  if (!Buffer.from(text, 'utf8').equals(bytes)) return null
  if (text.length === 0 || text.charCodeAt(0) === 0xfeff) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (!isRecord(parsed)) return null
  if (canonicalParsedObject(parsed) !== text) return null
  const value = reader(parsed)
  return value ? { value, text } : null
}
function isKeyObject(value: unknown): value is KeyObject {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as { type?: unknown; asymmetricKeyType?: unknown; export?: unknown }
  return (
    typeof candidate.type === 'string' &&
    typeof candidate.asymmetricKeyType === 'string' &&
    typeof candidate.export === 'function'
  )
}
function validatePrivateKey(privateKey: KeyObject): KeyObject {
  if (privateKey.type !== 'private' || privateKey.asymmetricKeyType !== 'rsa') {
    throw new Error('decision signing key must be an RSA private key')
  }
  const bits = privateKey.asymmetricKeyDetails?.modulusLength ?? 0
  if (bits < MIN_RSA_MODULUS_BITS) {
    throw new Error('decision signing key must be RSA ' + String(MIN_RSA_MODULUS_BITS) + '+')
  }
  return privateKey
}
export class DecisionSigningKey {
  readonly kid: string
  readonly publicJwk: DecisionPublicJwk
  readonly #privateKey: KeyObject

  private constructor(kid: string, publicJwk: DecisionPublicJwk, privateKey: KeyObject) {
    this.kid = kid
    this.publicJwk = publicJwk
    this.#privateKey = privateKey
    Object.freeze(this)
  }
  static fromPrivateKey(input: { kid: unknown; privateKey: unknown }): DecisionSigningKey {
    if (!isRecord(input) || !isPrintableAscii(input.kid)) {
      throw new Error('decision signing key requires a printable ASCII kid')
    }
    const raw = input.privateKey
    let privateKey: KeyObject
    if (typeof raw === 'string' || Buffer.isBuffer(raw)) {
      privateKey = createPrivateKey(raw)
    } else if (isKeyObject(raw)) {
      privateKey = raw
    } else {
      throw new Error('decision signing key must be a private KeyObject or PEM')
    }
    validatePrivateKey(privateKey)
    const exported = createPublicKey(privateKey).export({ format: 'jwk' }) as Record<
      string,
      unknown
    >
    const publicJwk = readPublicJwk({ kty: exported.kty, n: exported.n, e: exported.e })
    if (!publicJwk) throw new Error('decision signing key public JWK is invalid')
    return new DecisionSigningKey(input.kid, publicJwk, privateKey)
  }
  publicKey(): DecisionPublicKey {
    return Object.freeze({ kid: this.kid, publicJwk: this.publicJwk })
  }
  sign(data: Buffer): Buffer {
    return rsaSign('sha256', data, {
      key: this.#privateKey,
      padding: constants.RSA_PKCS1_PADDING,
    })
  }
}
export interface CreateDecisionGrantInput {
  request: unknown
  reference: unknown
  signingKey: unknown
  now: unknown
  ttlSeconds?: unknown
}
export function createDecisionGrant(input: unknown): DecisionGrantIssued | DecisionGrantFailure {
  if (!isRecord(input)) return failure('modeling_decision_invalid', 'invalid_input')
  const request = readDecisionRequest(input.request)
  const reference = readDecisionReference(input.reference)
  const signingKey = input.signingKey instanceof DecisionSigningKey ? input.signingKey : null
  const now = input.now
  if (!request || !reference || !isSafeInteger(now)) {
    return failure('modeling_decision_invalid', 'invalid_input')
  }
  if (!signingKey) return failure('modeling_decision_unavailable', 'signing_unavailable')
  if (request.decision_id !== reference.decision_id) {
    return failure('modeling_decision_invalid', 'decision_id_mismatch')
  }
  if (!sameBinding(request, reference)) {
    return failure('modeling_decision_invalid', 'binding_mismatch')
  }
  if (now >= reference.expires_at) {
    return failure('modeling_decision_unavailable', 'decision_expired')
  }
  const rawTtl =
    input.ttlSeconds === undefined ? DEFAULT_DECISION_GRANT_TTL_SECONDS : input.ttlSeconds
  if (!isSafeInteger(rawTtl) || rawTtl <= 0) {
    return failure('modeling_decision_invalid', 'invalid_ttl')
  }
  const candidate = now + rawTtl
  const exp = Number.isSafeInteger(candidate)
    ? Math.min(candidate, reference.expires_at)
    : reference.expires_at
  if (!isSafeInteger(exp) || exp <= now) {
    return failure('modeling_decision_unavailable', 'decision_expired')
  }
  const claims = readDecisionClaims({
    v: DECISION_GRANT_VERSION,
    iss: DECISION_GRANT_ISSUER,
    aud: DECISION_GRANT_AUDIENCE,
    decision_id: request.decision_id,
    request_sha256: decisionRequestDigest(request),
    user_id: request.user_id,
    session_id: request.session_id,
    task_id: request.task_id,
    finding_id: request.finding_id,
    geometry_sha256: request.geometry_sha256,
    rule_version: request.rule_version,
    scope: request.scope,
    iat: now,
    exp,
  })
  const header = readDecisionHeader({
    alg: DECISION_GRANT_ALG,
    kid: signingKey.kid,
    typ: DECISION_GRANT_TYP,
  })
  if (!claims || !header) return failure('modeling_decision_invalid', 'invalid_claims')
  const headerSeg = Buffer.from(canonicalFlat(header, HEADER_FIELDS), 'utf8').toString('base64url')
  const payloadSeg = Buffer.from(canonicalFlat(claims, CLAIM_FIELDS), 'utf8').toString('base64url')
  const signature = signingKey.sign(Buffer.from(headerSeg + '.' + payloadSeg, 'ascii'))
  const token = headerSeg + '.' + payloadSeg + '.' + signature.toString('base64url')
  return Object.freeze({
    ok: true,
    token,
    header,
    claims,
    publicKey: signingKey.publicKey(),
  })
}
function verifyGrantSignature(
  headSeg: string,
  payloadSeg: string,
  signatureSeg: string,
  jwk: DecisionPublicJwk,
): boolean {
  if (!BASE64URL_PATTERN.test(signatureSeg)) return false
  const signature = Buffer.from(signatureSeg, 'base64url')
  if (signature.toString('base64url') !== signatureSeg) return false
  try {
    const key = createPublicKey({
      key: { kty: 'RSA', n: jwk.n, e: jwk.e },
      format: 'jwk',
    })
    if (key.asymmetricKeyType !== 'rsa') return false
    const bits = key.asymmetricKeyDetails?.modulusLength ?? 0
    if (bits < MIN_RSA_MODULUS_BITS || signature.length !== Math.ceil(bits / 8)) return false
    return rsaVerify(
      'sha256',
      Buffer.from(headSeg + '.' + payloadSeg, 'ascii'),
      { key, padding: constants.RSA_PKCS1_PADDING },
      signature,
    )
  } catch {
    return false
  }
}
export interface VerifyDecisionGrantInput {
  token: unknown
  trustedKeys: unknown
  request: unknown
  reference: unknown
  now: unknown
}
export function verifyDecisionGrant(input: unknown): DecisionGrantVerified | DecisionGrantFailure {
  if (!isRecord(input)) return failure('modeling_decision_invalid', 'invalid_input')
  const token = input.token
  const keys = readTrustedKeys(input.trustedKeys)
  const request = readDecisionRequest(input.request)
  const reference = readDecisionReference(input.reference)
  const now = input.now
  if (typeof token !== 'string' || !keys || !request || !reference || !isSafeInteger(now)) {
    return failure('modeling_decision_invalid', 'invalid_input')
  }
  const parts = token.split('.')
  if (parts.length !== 3) return failure('modeling_decision_invalid', 'malformed_token')
  const headSeg = parts[0] as string
  const payloadSeg = parts[1] as string
  const signatureSeg = parts[2] as string
  const header = readCanonicalSegment(headSeg, readDecisionHeader)
  const claims = readCanonicalSegment(payloadSeg, readDecisionClaims)
  if (!header || !claims) return failure('modeling_decision_invalid', 'invalid_segment')
  if (!Object.hasOwn(keys, header.value.kid)) {
    return failure('modeling_decision_invalid', 'unknown_key')
  }
  const publicJwk = keys[header.value.kid]
  if (!publicJwk) return failure('modeling_decision_invalid', 'unknown_key')
  if (!verifyGrantSignature(headSeg, payloadSeg, signatureSeg, publicJwk)) {
    return failure('modeling_decision_invalid', 'bad_signature')
  }
  const value = claims.value
  if (
    request.decision_id !== reference.decision_id ||
    value.decision_id !== request.decision_id ||
    !sameBinding(value, request) ||
    !sameBinding(value, reference)
  ) {
    return failure('modeling_decision_invalid', 'binding_mismatch')
  }
  if (value.request_sha256 !== decisionRequestDigest(request)) {
    return failure('modeling_decision_invalid', 'request_digest_mismatch')
  }
  if (!(value.iat <= now && now < value.exp)) {
    return failure('modeling_decision_invalid', 'outside_validity')
  }
  if (value.exp > reference.expires_at) {
    return failure('modeling_decision_invalid', 'expiry_exceeds_decision')
  }
  return Object.freeze({
    ok: true,
    header: header.value,
    claims: value,
    publicKey: Object.freeze({ kid: header.value.kid, publicJwk }),
  })
}
export function buildProtectedDecisionSidecar(
  issued: DecisionGrantIssued | null,
  trustedKeys: unknown,
): ProtectedDecisionSidecar {
  const keys = readTrustedKeys(trustedKeys) ?? Object.freeze({})
  if (!issued) {
    return Object.freeze({
      version: 1,
      grant: null,
      public_keys: keys,
      decision_id: null,
      request_sha256: null,
      kid: null,
    })
  }
  return Object.freeze({
    version: 1,
    grant: issued.token,
    public_keys: keys,
    decision_id: issued.claims.decision_id,
    request_sha256: issued.claims.request_sha256,
    kid: issued.header.kid,
  })
}
