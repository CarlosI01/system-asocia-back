import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
} from 'node:crypto'
import { env } from '../config/env'

// La BD guarda PII cifrada (`bytea`) y columnas `*_hmac` para búsquedas ciegas.
// La clave se deriva de PII_ENCRYPTION_KEY o, en su defecto, del JWT_SECRET.

const ENCRYPTION_VERSION = 1
const IV_LENGTH = 12
const TAG_LENGTH = 16

function encryptionKey(): Buffer {
  const material = env.PII_ENCRYPTION_KEY ?? env.JWT_SECRET
  return createHash('sha256').update(`asocia:pii:${material}`).digest()
}

function hmacKey(): Buffer {
  const material = env.PII_HMAC_KEY ?? env.JWT_SECRET
  return createHash('sha256').update(`asocia:hmac:${material}`).digest()
}

/**
 * Cifra un valor PII con AES-256-GCM.
 * Formato: [version:1][iv:12][tag:16][ciphertext:n]
 */
export function encryptPii(value: string): Buffer {
  const iv = randomBytes(IV_LENGTH)
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv)
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()

  return Buffer.concat([Buffer.from([ENCRYPTION_VERSION]), iv, tag, ciphertext])
}

export function decryptPii(payload: Buffer): string {
  if (payload.length <= 1 + IV_LENGTH + TAG_LENGTH || payload[0] !== ENCRYPTION_VERSION) {
    throw new Error('PII_ENCRYPTED_PAYLOAD_INVALID')
  }

  const iv = payload.subarray(1, 1 + IV_LENGTH)
  const tag = payload.subarray(1 + IV_LENGTH, 1 + IV_LENGTH + TAG_LENGTH)
  const ciphertext = payload.subarray(1 + IV_LENGTH + TAG_LENGTH)

  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), iv)
  decipher.setAuthTag(tag)

  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
}

/** HMAC-SHA256 en hex (64 chars) para columnas `char(64)` de búsqueda ciega. */
export function hmacHex(value: string): string {
  return createHmac('sha256', hmacKey()).update(value).digest('hex')
}

/** SHA-256 en hex (64 chars) para huellas no reversibles (user-agent, etc.). */
export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}
