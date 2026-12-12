/**
 * Provider throttle — behavioral tests.
 *
 * Runs the compiled Host half (lib/index.js) against a mock context whose
 * `llm` service mimics the real pipeline: `stream(options)` re-enters the
 * throttled waterfall with a fresh downstream, exactly like the live
 * `llm/stream` dispatch, so fallback and cycle behavior are exercised
 * end-to-end against one listener.
 */

import assert from 'node:assert/strict'
import { apply } from '../lib/index.js'

const tick = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function makeCtx({ providers = ['p'], catalog } = {}) {
  let listener = undefined
  const models = new Map(Object.entries(catalog ?? {}))
  const streams = []
  const ctx = {
    logger: { info() {}, warn() {} },
    llm: {
      listProviders: () => providers.map((id) => ({ id, name: id })),
      listModels: async (provider) => (models.get(provider) ?? []).map((id) => ({ id })),
      stream(options) {
        streams.push({ provider: options.provider, model: options.model })
        return listener(options, () => gatedNext(() => ({}), 1)())
      },
    },
    on(name, l) {
      if (name === 'llm/stream') listener = l
    },
  }
  return { ctx, getListener: () => listener, streams }
}

/** Downstream fake: yield once, gap, yield finish; records start/end. */
function gatedNext(onStart, gapMs = 60) {
  return async function* () {
    onStart()
    try {
      yield { type: 'text-delta', text: 'a' }
      await tick(gapMs)
      yield { type: 'finish', reason: { kind: 'complete' } }
    } finally {
      /* noop */
    }
  }
}

async function consume(listener, provider, makeDownstream, signal, model = 'm') {
  const downstream = makeDownstream()
  const out = []
  for await (const chunk of listener({ provider, model, signal }, () => downstream)) {
    out.push(chunk)
  }
  return out
}

// --- Fixture: `a` capped at 1, default policy queue --------------------------
const { ctx, getListener } = makeCtx({ providers: ['a', 'b'], catalog: { a: ['m'], b: ['m'] } })
apply(ctx, { limits: { a: 1 }, defaultLimit: 0, defaultPolicy: 'queue', policies: {}, fallbackOrder: {} })
const limited = getListener()

// --- Test 1: limit 1 serializes; the second stream starts only after the first ends
{
  const log = []
  const p1 = consume(limited, 'a', () => gatedNext(() => log.push('s1'), 60)())
  await tick(10)
  const p2 = consume(limited, 'a', () => gatedNext(() => log.push('s2'), 60)())
  await Promise.all([p1, p2])
  assert.deepEqual(log, ['s1', 's2'], 'queued stream must start after the holder')
}

// --- Test 2: unlimited passthrough; the second stream overlaps the first
{
  const { ctx: u, getListener: gl } = makeCtx({ providers: ['a', 'b'], catalog: { a: ['m'], b: ['m'] } })
  apply(u, { limits: {}, defaultLimit: 0, defaultPolicy: 'queue' })
  const unlimited = gl()
  const started = []
  const p1 = consume(unlimited, 'a', () => gatedNext(() => started.push('s1'), 60)())
  await tick(10)
  const p2 = consume(unlimited, 'a', () => gatedNext(() => started.push('s2'), 60)())
  await Promise.all([p1, p2])
  assert.equal(started.length, 2)
  assert.ok(started[0] === 's1' && started[1] === 's2')
}

// --- Test 3: abort while waiting rejects promptly and does not stall the queue
{
  const controller = new AbortController()
  const holder = consume(limited, 'a', () => gatedNext(() => {}, 60)())
  await tick(10)
  const started = performance.now()
  const waiting = consume(limited, 'a', () => gatedNext(() => {}, 1)(), controller.signal)
  await tick(30)
  controller.abort()
  await assert.rejects(waiting, (error) => error?.name === 'AbortError')
  assert.ok(performance.now() - started < 1000, 'abort did not wake the waiting stream')
  await holder
  await consume(limited, 'a', () => gatedNext(() => {}, 1)())
}

// --- Test 4: FIFO drain order when several streams queue behind one holder
{
  const { ctx: f, getListener: gl } = makeCtx({ providers: ['a', 'b'] })
  apply(f, { limits: { a: 1 }, defaultLimit: 0, defaultPolicy: 'queue' })
  const lim = gl()
  let releaseGate
  const gate = new Promise((resolve) => { releaseGate = resolve })
  const makeGate = () => (async function* () {
    yield { type: 'text-delta', text: 'a' }
    await gate
    yield { type: 'finish', reason: { kind: 'complete' } }
  })()
  const order = []
  const run = async (name) => {
    await consume(lim, 'a', makeGate)
    order.push(name)
  }
  const p1 = run('s1')
  await tick(5)
  const p2 = run('s2')
  await tick(5)
  const p3 = run('s3')
  await tick(5)
  assert.deepEqual(order, [])
  releaseGate()
  await Promise.all([p1, p2, p3])
  assert.deepEqual(order, ['s1', 's2', 's3'])
}

// --- Test 5: per-provider isolation; capping `a` does not queue `b`
{
  const a = consume(limited, 'a', () => gatedNext(() => {}, 80)())
  await tick(10)
  const b = consume(limited, 'b', () => gatedNext(() => {}, 20)())
  await b
  await a
}

// --- Test 6: fallback-same routes to a provider that catalogs the model ------
{
  const { ctx: f, getListener: gl, streams } = makeCtx({ providers: ['a', 'b'], catalog: { a: ['m'], b: ['m'] } })
  apply(f, {
    limits: { a: 1 }, defaultLimit: 0, defaultPolicy: 'queue',
    policies: { a: 'fallback-same' }, fallbackOrder: { a: ['b'] },
  })
  const lim = gl()
  const holder = consume(lim, 'a', () => gatedNext(() => {}, 120)()) // holds a's slot
  await tick(10)
  const startedAt = performance.now()
  const fallback = consume(lim, 'a', () => gatedNext(() => {}, 10)(), undefined, 'm')
  await fallback
  const elapsed = performance.now() - startedAt
  await holder
  assert.ok(streams.some((s) => s.provider === 'b' && s.model === 'm'), 'fallback-same must stream on b with the same model')
  assert.ok(elapsed < 90, `fallback must not wait on a's queue (took ${Math.round(elapsed)}ms)`)
}

// --- Test 7: fallback-same skips providers without the model, then queues -----
{
  const { ctx: f, getListener: gl, streams } = makeCtx({ providers: ['a', 'b'], catalog: { a: ['m'], b: ['other'] } })
  apply(f, {
    limits: { a: 1 }, defaultLimit: 0, defaultPolicy: 'queue',
    policies: { a: 'fallback-same' }, fallbackOrder: { a: ['b'] },
  })
  const lim = gl()
  const holder = consume(lim, 'a', () => gatedNext(() => {}, 80)())
  await tick(10)
  const waited = consume(lim, 'a', () => gatedNext(() => {}, 10)(), undefined, 'm') // b lacks 'm'
  const before = performance.now()
  await waited
  assert.ok(performance.now() - before >= 70, 'no fallback candidate -> must queue on a')
  await holder
  assert.equal(streams.length, 0, 'no streams may be routed to b')
}

// --- Test 8: fallback-any ignores the model ----------------------------------
{
  const { ctx: f, getListener: gl, streams } = makeCtx({ providers: ['a', 'b'], catalog: { a: ['m'], b: [] } })
  apply(f, {
    limits: { a: 1 }, defaultLimit: 0, defaultPolicy: 'queue',
    policies: { a: 'fallback-any' }, fallbackOrder: { a: ['b'] },
  })
  const lim = gl()
  const holder = consume(lim, 'a', () => gatedNext(() => {}, 120)())
  await tick(10)
  await consume(lim, 'a', () => gatedNext(() => {}, 10)())
  await holder
  assert.ok(streams.some((s) => s.provider === 'b'), 'fallback-any must pick b regardless of model')
}

// --- Test 9: provider cycle terminates and the request queues ----------------
{
  const { ctx: f, getListener: gl, streams } = makeCtx({ providers: ['a', 'b'], catalog: { a: ['m'], b: ['m'] } })
  apply(f, {
    limits: { a: 1, b: 1 }, defaultLimit: 0, defaultPolicy: 'queue',
    policies: { a: 'fallback-any', b: 'fallback-any' }, fallbackOrder: { a: ['b'], b: ['a'] },
  })
  const lim = gl()
  const holderA = consume(lim, 'a', () => gatedNext(() => {}, 150)()) // holds a
  await tick(10)
  const holderB = consume(lim, 'b', () => gatedNext(() => {}, 150)()) // holds b
  await tick(10)
  const started = performance.now()
  const waiting = consume(lim, 'a', () => gatedNext(() => {}, 10)()) // saturated -> b -> a (tried) -> queue
  await waiting
  // Must have queued (waited for a or b to free), with a bounded fallback chain.
  assert.ok(performance.now() - started >= 100, 'cycle must end in a queue, not fall through')
  const routed = streams.filter((s) => s.provider === 'b').length
  assert.equal(routed, 1, 'only one fallback routing attempt before the cycle is detected: ' + streams.length + ' streams')
  await holderA
  await holderB
}

console.log('provider-throttle: all behavioral tests passed')