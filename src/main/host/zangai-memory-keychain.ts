import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { runProcess } from '@orca/process-host'

export const ZANGAI_MEMORY_KEYCHAIN_SERVICE = 'com.scccy.orca.zangai.memory'

export type ZangaiMemoryKeychainErrorCode =
  | 'ZANGAI_KEYCHAIN_KEY_MISSING'
  | 'ZANGAI_KEYCHAIN_ACCESS_DENIED'
  | 'ZANGAI_KEYCHAIN_UNANSWERED'
  | 'ZANGAI_KEYCHAIN_COMMAND_FAILED'
  | 'ZANGAI_KEYCHAIN_INVALID_KEY'
  | 'ZANGAI_KEYCHAIN_UNAVAILABLE'
  | 'ZANGAI_KEYCHAIN_VAULT_UNREADABLE'
  | 'ZANGAI_KEYCHAIN_DECRYPT_FAILED'

export class ZangaiMemoryKeychainError extends Error {
  constructor(
    readonly code: ZangaiMemoryKeychainErrorCode,
    message: string
  ) {
    super(message)
    this.name = 'ZangaiMemoryKeychainError'
  }
}

export function isZangaiMemoryKeychainError(error: unknown): error is ZangaiMemoryKeychainError {
  return error instanceof ZangaiMemoryKeychainError
}

export function zangaiMemoryAccountForProfile(userDataPath: string): string {
  const normalized = resolve(userDataPath).replaceAll('\\', '/')
  return `profile-${createHash('sha256').update(normalized).digest('hex').slice(0, 16)}`
}

export type ZangaiMemoryKeychainClient = {
  readGenericPassword(service: string, account: string): Promise<string | null>
  createGenericPassword(service: string, account: string, value: string): Promise<void>
}

type SecurityRunResult = {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
}

export type ZangaiSecurityRunner = (spec: {
  args: string[]
  input?: string
  timeoutMs: number
}) => Promise<SecurityRunResult>

const KEYCHAIN_WAIT_MS = 60_000
const KEYCHAIN_OUTPUT_LIMIT = 64 * 1024
const ITEM_NOT_FOUND = 44
const DUPLICATE_ITEM = 45
const NO_DIALOG = 36
const ACCESS_REFUSED = new Set([51, 128])

const accessDeniedMessage =
  '[ZANGAI_KEYCHAIN_ACCESS_DENIED] 无法访问葬爱版记忆钥匙串（系统拒绝或已取消授权）。未写入任何凭据，也没有调用远端记忆服务。请在系统提示中允许“orca葬爱版”访问，并在确认后重试。'
const unansweredMessage =
  '[ZANGAI_KEYCHAIN_UNANSWERED] 未获得葬爱版记忆钥匙串授权（等待超时或钥匙串被锁定）。未写入任何凭据，也没有调用远端记忆服务。请解锁登录钥匙串并在系统提示中允许“orca葬爱版”访问后重试。'
const commandFailedMessage =
  '[ZANGAI_KEYCHAIN_COMMAND_FAILED] 无法访问系统钥匙串。未写入明文凭据；请确认登录钥匙串可用后重试。'

export const runZangaiSecurityCommand: ZangaiSecurityRunner = async (spec) => {
  try {
    return await runProcess({
      program: '/usr/bin/security',
      args: spec.args,
      input: spec.input,
      timeoutMs: spec.timeoutMs,
      maxOutputBytes: KEYCHAIN_OUTPUT_LIMIT
    })
  } catch {
    // Child-process errors may embed command output; never surface it.
    throw new ZangaiMemoryKeychainError('ZANGAI_KEYCHAIN_COMMAND_FAILED', commandFailedMessage)
  }
}

function assertSafeTarget(service: string, account: string): void {
  for (const value of [service, account]) {
    if (!value || !/^[A-Za-z0-9._:@-]+$/.test(value)) {
      throw new ZangaiMemoryKeychainError('ZANGAI_KEYCHAIN_INVALID_KEY', commandFailedMessage)
    }
  }
}

function assertKeyMaterial(value: string): void {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw new ZangaiMemoryKeychainError('ZANGAI_KEYCHAIN_INVALID_KEY', commandFailedMessage)
  }
}

function classifyFailure(result: SecurityRunResult): ZangaiMemoryKeychainError | null {
  if (result.timedOut || result.code === NO_DIALOG) {
    return new ZangaiMemoryKeychainError('ZANGAI_KEYCHAIN_UNANSWERED', unansweredMessage)
  }
  if (result.code !== null && ACCESS_REFUSED.has(result.code)) {
    return new ZangaiMemoryKeychainError('ZANGAI_KEYCHAIN_ACCESS_DENIED', accessDeniedMessage)
  }
  if (result.code !== 0) {
    return new ZangaiMemoryKeychainError('ZANGAI_KEYCHAIN_COMMAND_FAILED', commandFailedMessage)
  }
  return null
}

export class CliZangaiMemoryKeychainClient implements ZangaiMemoryKeychainClient {
  constructor(
    private readonly run: ZangaiSecurityRunner = runZangaiSecurityCommand,
    private readonly timeoutMs = KEYCHAIN_WAIT_MS
  ) {}

  async readGenericPassword(service: string, account: string): Promise<string | null> {
    assertSafeTarget(service, account)
    const result = await this.run({
      args: ['find-generic-password', '-s', service, '-a', account, '-w'],
      timeoutMs: this.timeoutMs
    })
    if (!result.timedOut && result.code === ITEM_NOT_FOUND) {
      return null
    }
    const failure = classifyFailure(result)
    if (failure) {
      throw failure
    }
    const value = result.stdout.replace(/\r?\n$/, '').trim()
    if (!value) {
      throw new ZangaiMemoryKeychainError('ZANGAI_KEYCHAIN_INVALID_KEY', commandFailedMessage)
    }
    return value
  }

  async createGenericPassword(service: string, account: string, value: string): Promise<void> {
    assertSafeTarget(service, account)
    assertKeyMaterial(value)
    const command = `add-generic-password -s "${service}" -a "${account}" -w ${value}\n`
    const result = await this.run({
      args: ['-i'],
      input: command,
      timeoutMs: this.timeoutMs
    })
    if (!result.timedOut && result.code === DUPLICATE_ITEM) {
      const existing = await this.readGenericPassword(service, account)
      if (existing === value) {
        return
      }
      throw new ZangaiMemoryKeychainError('ZANGAI_KEYCHAIN_COMMAND_FAILED', commandFailedMessage)
    }
    const failure = classifyFailure(result)
    if (failure) {
      throw failure
    }
    const readBack = await this.readGenericPassword(service, account)
    if (readBack !== value) {
      throw new ZangaiMemoryKeychainError('ZANGAI_KEYCHAIN_COMMAND_FAILED', commandFailedMessage)
    }
  }
}

export function createDefaultZangaiMemoryKeychainClient(): ZangaiMemoryKeychainClient {
  return new CliZangaiMemoryKeychainClient()
}
