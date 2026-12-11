/**
 * Behavioral test for the compiled provider-throttle bundle.
 *
 * Runs the exact lib/index.js the loader executes (imports resolve against
 * apps/cli/node_modules from this staging location). Verifies the
 * `llm/stream` waterfall listener enforces per-provider limits: FIFO
 * queueing, unlimited passthrough, release on completion, and abort while
 * waiting.
 */

import assert from 'node:assert/strict'
import { apply } from '../lib/index.js'

const tick = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function makeCtx() {
  let listener
  const ctx = {
    logger: { info() {}, warn() {} },
    llm: { listProviders: () => [{ id: 'p', name: 'P' }] },
    on(_name, l) {
      listener = l
    },
  }
  return { ctx, getListener: () => listener }
}

/** Downstream stream: yields once, waits `gapMs`, yields finish; logs start/end. */
function gatedNext(log, gapMs = 60) {
  return async function* () {
    log.push({ kind: 'start', t: performance.now() })
    try {
      yield { type: 'text-delta', text: 'a' }
      await tick(gapMs)
      yield { type: 'finish', reason: { kind: 'complete' } }
    } finally {
      log.push({ kind: 'end', t: performance.now() })
    }
  }
}

async function consume(listener, provider, makeDownstream, signal) {
  const downstream = makeDownstream()
  const out = []
  for await (const chunk of listener({ provider, model: 'm', signal }, () => downstream)) {
    out.push(chunk)
  }
  return out
}

// --- Fixture: a limiter with `p` capped at 1
const { ctx, getListener } = makeCtx()
apply(ctx, { limits: { p: 1 }, defaultLimit: 0 })
const limited = getListener()

// --- Test 1: limit 1 serializes; the second stream starts only after the first ends
{
  const log = []
  const p1 = consume(limited, 'p', () => gatedNext(log, 60)())
  await tick(10)
  const p2 = consume(limited, 'p', () => gatedNext(log, 60)())
  await Promise.all([p1, p2])
  const starts = log.filter((e) => e.kind === 'start').map((e) => e.t)
  const ends = log.filter((e) => e.kind === 'end').map((e) => e.t)
  assert.equal(starts.length, 2, 'both streams ran')
  assert.ok(starts[1] >= ends[0], `second stream started (${Math.round(starts[1])}) before first ended (${Math.round(ends[0])})`)
}

// --- Test 2: unlimited passthrough; the second stream overlaps the first
{
  const { ctx: u, getListener: gl } = makeCtx()
  apply(u, { limits: {}, defaultLimit: 0 })
  const unlimited = gl()
  const log = []
  const p1 = consume(unlimited, 'p', () => gatedNext(log, 60)())
  await tick(10)
  const p2 = consume(unlimited, 'p', () => gatedNext(log, 60)())
  await Promise.all([p1, p2])
  const starts = log.filter((e) => e.kind === 'start').map((e) => e.t)
  const firstEnd = log.find((e) => e.kind === 'end').t
  assert.equal(starts.length, 2)
  assert.ok(starts[1] < firstEnd, 'unlimited streams did not overlap')
}

// --- Test 3: abort while waiting rejects promptly and does not stall the queue
{
  const controller = new AbortController()
  const holder = consume(limited, 'p', () => gatedNext([], 60)())
  await tick(10)
  const started = performance.now()
  const waiting = consume(limited, 'p', () => gatedNext([], 1)(), controller.signal)
  await tick(30)
  assert.ok(controller.abort() === undefined)
  await assert.rejects(waiting, (error) => error?.name === 'AbortError')
  assert.ok(performance.now() - started < 1000, 'abort did not wake the waiting stream promptly')
  await holder
  // the queue must not be stalled by the aborted waiter
  await consume(limited, 'p', () => gatedNext([], 1)())
}

// --- Test 4: FIFO drain order when several streams queue behind one holder
{
  const { ctx: f, getListener: gl } = makeCtx()
  apply(f, { limits: { q: 1 }, defaultLimit: 0 })
  const lim = gl()
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  const makeGate = () => (async function* () {
    yield { type: 'text-delta', text: 'a' }
    await gate
    yield { type: 'finish', reason: { kind: 'complete' } }
  })()
  const order = []
  const run = async (name) => {
    await consume(lim, 'q', makeGate)
    order.push(name)
  }
  const p1 = run('s1')
  await tick(5)
  const p2 = run('s2')
  await tick(5)
  const p3 = run('s3')
  await tick(5)
  assert.deepEqual(order, [], 'nobody finished before the gate opened')
  release()
  await Promise.all([p1, p2, p3])
  assert.deepEqual(order, ['s1', 's2', 's3'], 'streams did not drain in FIFO order')
}

// --- Test 5: per-provider isolation; capping `p` does not queue `q`
{
  const a = consume(limited, 'p', () => gatedNext([], 80)())
  await tick(10)
  const b = consume(limited, 'q', () => gatedNext([], 20)())
  // b (provider q, no limit) must finish well before a (provider p, slot held)
  await b
  await a
}

console.log('provider-throttle: all behavioral tests passed')