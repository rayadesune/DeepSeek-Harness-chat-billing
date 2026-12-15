/**
 * Regression: the incremental session-spend cache must equal the single-pass
 * fold at EVERY read boundary. The same `(turn, step)` replacement rule
 * (an `assistant/attempt` stream sample is replaced by the `assistant/message`
 * that assembles from it) applies across reads, so caching the fold STATE —
 * not an additive result — is what keeps a boundary inside a replacement pair
 * from double-billing that step's usage.
 */
import { describe, expect, it } from 'vitest'
import {
  beijingDayRangeOfKey,
  computeSessionSpend,
  DEFAULT_MODEL_PRICING,
  DEFAULT_PEAK_HOURS,
  resolveBilling,
  SessionSpendCache,
} from '../src/billing.ts'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'

/** Test-only branded session id. */
const sid = (value: string): SessionId => value as SessionId

const billing = resolveBilling({ peakHours: [...DEFAULT_PEAK_HOURS], models: [...DEFAULT_MODEL_PRICING] })
const model = DEFAULT_MODEL_PRICING[0]!.model
const catalog = [{ id: model, name: model }]

let seq = 0
const at = Date.UTC(2026, 11, 16, 2, 0, 0) // 2026-12-16 10:00 Beijing
const ev = (type: string, data: unknown): SessionEvent =>
  ({ type, seq: seq += 1, time: at + seq * 1000, data }) as SessionEvent
const usage = (inputTokens: number, outputTokens: number): unknown => ({ inputTokens, outputTokens })

/** Two turns, each an attempt→message replacement pair for one (turn, step). */
function twoTurnLog(): SessionEvent[] {
  seq = 0
  return [
    ev('request/header', { header: { config: { model } } }),
    ev('assistant/attempt', { turn: 1, step: 1, stream: [{ chunk: { type: 'usage', usage: usage(1000, 500) } }] }),
    ev('assistant/message', { turn: 1, step: 1, usage: usage(1000, 500), message: { id: 'm1', source: { model } } }),
    ev('request/header', { header: { config: { model } } }),
    ev('assistant/attempt', { turn: 2, step: 1, stream: [{ chunk: { type: 'usage', usage: usage(2000, 800) } }] }),
    ev('assistant/message', { turn: 2, step: 1, usage: usage(2000, 800), message: { id: 'm2', source: { model } } }),
  ]
}

describe('SessionSpendCache', () => {
  it('matches the single-pass fold at every read boundary', () => {
    const events = twoTurnLog()
    const full = computeSessionSpend(events, billing, catalog).total
    expect(full).toBeGreaterThan(0)
    for (let cut = 1; cut < events.length; cut += 1) {
      // First read prices the prefix (the cache lands mid-log), the second
      // read sees the grown log and must continue from the SAME state.
      const cache = new SessionSpendCache(billing, catalog, 4)
      cache.compute(sid('s'), events.slice(0, cut), 0)
      const merged = cache.compute(sid('s'), events, 0).total
      expect(merged, `cut@${cut} must equal the single-pass total`).toBeCloseTo(full, 12)
    }
  })

  it('prices a fork-inherited prefix only once, in its source session', () => {
    const events = twoTurnLog()
    const own = new SessionSpendCache(billing, catalog, 4).compute(sid('child'), events, 2)
    const full = computeSessionSpend(events, billing, catalog, 2).total
    expect(own.total).toBeCloseTo(full, 12)
  })

  it('restarts from scratch when the log shrinks', () => {
    const events = twoTurnLog()
    const cache = new SessionSpendCache(billing, catalog, 4)
    cache.compute(sid('s'), events, 0)
    const shrunk = cache.compute(sid('s'), events.slice(0, 3), 0).total
    expect(shrunk).toBeCloseTo(computeSessionSpend(events.slice(0, 3), billing, catalog).total, 12)
  })
})

describe('beijingDayRangeOfKey', () => {
  it('reads malformed day keys as unparseable, not as a neighbouring day', () => {
    expect(beijingDayRangeOfKey('2026-02-31')).toBeUndefined()
    expect(beijingDayRangeOfKey('0018-05-06')).toBeUndefined()
    expect(beijingDayRangeOfKey('2026-13-01')).toBeUndefined()
    expect(beijingDayRangeOfKey('2026-12-16')).toBeDefined()
  })
})
