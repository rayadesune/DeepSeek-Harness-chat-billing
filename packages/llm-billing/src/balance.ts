/**
 * DeepSeek account-balance capability: the `GET /user/balance` transport and
 * the Remote gateway that exposes one snapshot to trusted clients. The fetch
 * takes an already-resolved endpoint and bearer token so the registering
 * plugin stays the one owner of credential policy; the gateway carries only a
 * `fetchBalance` thunk for the same reason.
 * @module @rayadesu/dsh-llm-billing/balance
 */

import type { Context } from '@deepseek-ai/cordis'
import { LlmError, type BuiltinLlmFailureCode } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
// Typert-generated ./typert and ./remote artifacts import Zod at runtime.
import type {} from 'zod'
import type { DeepSeekBalance, DeepSeekBalanceLine, DeepSeekDelegatedSpend, DeepSeekSessionSpend, DeepSeekSessionTurnSpends, DeepSeekTodaySessionsSpend, DeepSeekTodaySpend, DeepSeekTurnSpend } from './types.ts'

/** Map a balance HTTP status to a stable LlmError code. */
function httpErrorCode(status: number): BuiltinLlmFailureCode {
  if (status === 401 || status === 403) return 'AUTH'
  if (status === 429) return 'RATE_LIMIT'
  if (status >= 500) return 'SERVER'
  return `HTTP_${status}`
}

/**
 * Parse and validate the DeepSeek balance response at the wire boundary.
 * @param body - decoded JSON response body.
 * @returns the validated, detached balance snapshot.
 * @throws {@link LlmError} with code `TRANSPORT` when the body is malformed.
 */
export function parseDeepSeekBalance(body: unknown): DeepSeekBalance {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new LlmError('DeepSeek balance response was not a JSON object', 'TRANSPORT')
  }
  const response = body as Record<string, unknown>
  const isAvailable = response['is_available']
  const infos = response['balance_infos']
  if (typeof isAvailable !== 'boolean' || !Array.isArray(infos)) {
    throw new LlmError('DeepSeek balance response is missing is_available or balance_infos', 'TRANSPORT')
  }
  const lines: DeepSeekBalanceLine[] = infos.map((info, index) => {
    if (typeof info !== 'object' || info === null || Array.isArray(info)) {
      throw new LlmError(`DeepSeek balance line ${index} is malformed`, 'TRANSPORT')
    }
    const line = info as Record<string, unknown>
    const currency = line['currency']
    const total = line['total_balance']
    const granted = line['granted_balance']
    const toppedUp = line['topped_up_balance']
    if (typeof currency !== 'string' || currency.length === 0
      || typeof total !== 'string'
      || typeof granted !== 'string'
      || typeof toppedUp !== 'string') {
      throw new LlmError(`DeepSeek balance line ${index} has missing or invalid fields`, 'TRANSPORT')
    }
    return { currency, total, granted, toppedUp }
  })
  return { isAvailable, lines }
}

/** Attempts one balance fetch makes before giving up on a transient fault. */
export const BALANCE_FETCH_ATTEMPTS = 3
/** The first retry's delay in milliseconds; doubled for each further attempt. */
export const BALANCE_RETRY_BASE_MS = 150

/**
 * One attempt's outcome: the parsed snapshot, or the failure that ended the
 * attempt together with the HTTP status explaining it (`undefined` when the
 * attempt never got an answer at all).
 */
type BalanceAttempt =
  | { readonly ok: true, readonly value: DeepSeekBalance }
  | { readonly ok: false, readonly status: number | undefined, readonly error: unknown }

/**
 * Whether another attempt can plausibly succeed. Only faults transient BY
 * NATURE qualify: a dropped socket (no status), a rate limit, or a server-side
 * error. A settled 4xx is final — retrying a bad key three times only reports
 * the truth three times later.
 */
function isRetryableStatus(status: number | undefined): boolean {
  if (status === undefined) return true
  return status === 429 || status >= 500
}

/** Wait `ms` before the next attempt, abandoning the wait if the caller aborts. */
function waitBalanceRetry(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(signal.reason)
      return
    }
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(signal?.reason)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** One balance request attempt, REPORTED rather than thrown so the caller decides. */
async function requestBalanceOnce(
  baseURL: string,
  apiKey: string,
  signal?: AbortSignal,
): Promise<BalanceAttempt> {
  let response: Response
  try {
    response = await fetch(`${baseURL}/user/balance`, {
      method: 'GET',
      headers: {
        'authorization': `Bearer ${apiKey}`,
        'accept': 'application/json',
      },
      ...(signal === undefined ? {} : { signal }),
    })
  } catch (error: unknown) {
    const wrapped = signal?.aborted === true
      ? new LlmError('DeepSeek balance request aborted by caller', 'ABORTED', { cause: error })
      : new LlmError(`DeepSeek balance request to ${baseURL} failed`, 'TRANSPORT', { cause: error })
    return { ok: false, status: undefined, error: wrapped }
  }
  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      error: new LlmError(
        `DeepSeek balance request failed (HTTP ${response.status})`,
        httpErrorCode(response.status),
        { status: response.status },
      ),
    }
  }
  let body: unknown
  try {
    body = await response.json()
  } catch (error: unknown) {
    // A malformed body is never transient, hence `status` rather than
    // `undefined`: no retry, just the failure.
    return { ok: false, status: response.status, error: new LlmError('DeepSeek balance response was not valid JSON', 'TRANSPORT', { cause: error }) }
  }
  return { ok: true, value: parseDeepSeekBalance(body) }
}

/**
 * Fetch one account-balance snapshot from `{baseURL}/user/balance`.
 *
 * Retries the faults that can plausibly clear — a dropped socket, a 429, a 5xx
 * — up to {@link BALANCE_FETCH_ATTEMPTS} attempts, because the badge polls
 * every few minutes and one lost packet would otherwise blank the balance
 * until the next interval. Permanent answers (including a rejected key) fail
 * on the first attempt.
 * @param baseURL - resolved endpoint base; `/user/balance` is appended.
 * @param apiKey - resolved bearer token for this endpoint.
 * @param signal - optional cancellation.
 * @returns the validated balance snapshot.
 * @throws {@link LlmError} for transport, HTTP, or malformed-response failures.
 */
export async function fetchDeepSeekBalance(
  baseURL: string,
  apiKey: string,
  signal?: AbortSignal,
): Promise<DeepSeekBalance> {
  for (let attempt = 1; ; attempt += 1) {
    const outcome = await requestBalanceOnce(baseURL, apiKey, signal)
    if (outcome.ok) return outcome.value
    const exhausted = attempt >= BALANCE_FETCH_ATTEMPTS
    const aborted = signal?.aborted === true
    if (!exhausted && !aborted && isRetryableStatus(outcome.status)) {
      await waitBalanceRetry(BALANCE_RETRY_BASE_MS * 2 ** (attempt - 1), signal)
      continue
    }
    // A rejected credential is the one failure a user can act on, and retrying
    // never fixes it: name what to check, not just the status code.
    if (outcome.status === 401 || outcome.status === 403) {
      throw new LlmError(
        `DeepSeek balance request was rejected (HTTP ${outcome.status}) — the API key in effect for ${baseURL} is missing or unauthorized (check DEEPSEEK_API_KEY)`,
        httpErrorCode(outcome.status),
        { status: outcome.status },
      )
    }
    throw outcome.error
  }
}

/** Thunks the plugin binds to its own resolution and history access. */
export interface DeepSeekBalanceGatewayOptions {
  /**
   * Fetch one balance snapshot through the plugin's resolved facts.
   * `force` bypasses the host-side TTL (the manual refresh path).
   */
  fetchBalance: (force?: boolean) => Promise<DeepSeekBalance>
  /** Compute one session's billed spend through the plugin's resolved facts. */
  fetchSessionSpend: (sessionId: SessionId) => Promise<DeepSeekSessionSpend>
  /**
   * Compute today's billed spend across every session through the plugin's
   * resolved facts. `force` bypasses the host-side time window (the manual
   * refresh path); a `force` miss still reuses revision-gated increments.
   */
  fetchTodaySpend: (force?: boolean) => Promise<DeepSeekTodaySpend>
  /**
   * Compute today's billed spend per session through the plugin's resolved
   * facts, sorted by cost descending. `force` bypasses the host-side time
   * window like {@link fetchTodaySpend}.
   */
  fetchTodaySessionsSpend: (force?: boolean) => Promise<DeepSeekTodaySessionsSpend>
  /**
   * Compute the subagent part of one conversation's billed spend through the
   * plugin's resolved facts: every subagent session that session delegated,
   * transitively, across every day. Served from the same cached pass as
   * {@link fetchTodaySpend}; `force` bypasses the time window like it does.
   */
  fetchDelegatedSpend: (sessionId: SessionId, force?: boolean) => Promise<DeepSeekDelegatedSpend>
  /**
   * Compute one completed Turn's billed spend through the plugin's resolved
   * facts, identified by its closing assistant message id.
   */
  fetchTurnSpend: (sessionId: SessionId, messageId: string) => Promise<DeepSeekTurnSpend>
  /**
   * Compute every completed Turn's billed spend in one session through the
   * plugin's resolved facts, in one pass over the log.
   */
  fetchTurnSpends: (sessionId: SessionId) => Promise<DeepSeekSessionTurnSpends>
}

/**
 * Remote-only service exposing the DeepSeek account balance and session spend.
 * The plugin that owns connection, credential, and session-history resolution
 * constructs it with the matching thunks, so the Remote boundary never sees an
 * endpoint, key, or the session store.
 */
export class DeepSeekBalanceGateway extends TypertRemoteService {
  private readonly options: DeepSeekBalanceGatewayOptions

  /**
   * Register the balance Remote under the `billing` namespace.
   * @param ctx - owning plugin context.
   * @param options - balance and spend thunks bound to the plugin's facts.
   */
  constructor(ctx: Context, options: DeepSeekBalanceGatewayOptions) {
    super(ctx, 'billing')
    this.options = options
  }

  /**
   * Read the current DeepSeek account balance. A snapshot younger than the
   * host-side TTL is reused, so several badge mounts share one provider call;
   * `force` bypasses the TTL for the manual refresh.
   * @param force - bypass the host-side TTL; omitted means a cached read.
   * @returns the validated balance snapshot.
   */
  @Remote('getBalance')
  getBalance(force?: boolean): Promise<DeepSeekBalance> {
    return this.options.fetchBalance(force ?? false)
  }

  /**
   * Read one session's billed spend (same per-event pricing as
   * {@link priceEvent}).
   * @param sessionId - the session whose spend to compute.
   * @returns the session's total cost plus one row per priced model.
   */
  @Remote('getSessionSpend')
  getSessionSpend(sessionId: SessionId): Promise<DeepSeekSessionSpend> {
    return this.options.fetchSessionSpend(sessionId)
  }

  /**
   * Read today's billed spend across every session: the same per-event
   * pricing as {@link priceEvent}, restricted to the queried Beijing day.
   * @param force - bypass the host-side 60s cache (manual refresh); omitted
   *   means a cached read. Remote parameters cannot carry default values, so
   *   the thunk receives `undefined` for an omitted argument.
   * @returns today's total cost plus one row per priced model.
   */
  @Remote('getTodaySpend')
  getTodaySpend(force?: boolean): Promise<DeepSeekTodaySpend> {
    return this.options.fetchTodaySpend(force ?? false)
  }

  /**
   * Read today's billed spend per session, restricted to the queried Beijing
   * day. Rows carry the session's durable title and sort by cost descending;
   * sessions with no priced usage on the day are omitted, and every subagent
   * session is merged into the row of the top-level session that delegated it,
   * so the ranking lists conversations rather than delegations.
   * @param force - bypass the host-side 60s cache (manual refresh); omitted
   *   means a cached read.
   * @returns today's per-session rows, highest first.
   */
  @Remote('getTodaySessionsSpend')
  getTodaySessionsSpend(force?: boolean): Promise<DeepSeekTodaySessionsSpend> {
    return this.options.fetchTodaySessionsSpend(force ?? false)
  }

  /**
   * Read the subagent part of one conversation's billed spend: every subagent
   * session the given session delegated, transitively, across every day (a
   * session's own log cannot price its delegation children). `isSubagent`
   * reports whether the queried session is itself a delegated child.
   * @param sessionId - the session whose delegated subtree to sum.
   * @param force - bypass the host-side 60s cache (manual refresh); omitted
   *   means a cached read.
   * @returns the delegated subtotal plus its per-model rows.
   */
  @Remote('getDelegatedSpend')
  getDelegatedSpend(sessionId: SessionId, force?: boolean): Promise<DeepSeekDelegatedSpend> {
    return this.options.fetchDelegatedSpend(sessionId, force ?? false)
  }

  /**
   * Read one completed Turn's billed spend (same per-event pricing as
   * {@link priceEvent}).
   * @param sessionId - the session owning the Turn.
   * @param messageId - the closing assistant message's durable id, which
   *   locates the Turn in the session log.
   * @returns the Turn's total cost in CNY.
   */
  @Remote('getTurnSpend')
  getTurnSpend(sessionId: SessionId, messageId: string): Promise<DeepSeekTurnSpend> {
    return this.options.fetchTurnSpend(sessionId, messageId)
  }

  /**
   * Read every completed Turn's billed spend in one session (same per-event
   * pricing as {@link priceEvent}). One call replaces the per-message
   * `getTurnSpend` fan-out for a rendered transcript.
   * @param sessionId - the session whose Turn costs to compute.
   * @returns one row per assistant message inside a completed Turn, in log order.
   */
  @Remote('getSessionTurnSpends')
  getSessionTurnSpends(sessionId: SessionId): Promise<DeepSeekSessionTurnSpends> {
    return this.options.fetchTurnSpends(sessionId)
  }
}

export default DeepSeekBalanceGateway
