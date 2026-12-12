/**
 * Provider connection throttle
 *
 * Limits how many model streams may be in flight at once per provider route.
 * Every model call — agent steps, session titles, compaction summaries —
 * streams through `ctx.llm.stream()`, which dispatches the `llm/stream`
 * waterfall. This plugin wraps that waterfall in a per-provider semaphore
 * with a per-provider policy for what happens at the limit:
 *
 * - `queue` (default): streams beyond the limit wait FIFO until an earlier
 *   stream on the same provider ends; a wait observes the request's
 *   AbortSignal, so cancellation does not stall the queue.
 * - `fallback-same`: instead of waiting, start the request on the first
 *   other provider whose catalog offers the same model id.
 * - `fallback-any`: instead of waiting, start the request on the first other
 *   provider, whatever models it catalogs.
 *
 * Fallback candidates come from `fallbackOrder[provider]` when set, else the
 * registration order of `ctx.llm.listProviders()`. A fallback stream goes
 * through this same waterfall, so the target provider applies its own
 * limit and policy; a per-request visited set stops provider cycles
 * (a → b → a …). When no candidate remains, the request queues on its
 * original provider.
 *
 * Providers without an explicit `limits` entry use `defaultLimit`; 0 (for a
 * provider or as the default) leaves that provider unlimited. All config
 * fields are volatile, so every read happens at request time and changes
 * apply without restarting the plugin.
 */

import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'

/** Cordis function-plugin name; matches the patch row id. */
export const name = 'provider-throttle'

/** Host services required by this plugin. */
export const inject = ['llm']

/** What a saturated provider does with the next stream. */
export type ProviderPolicy = 'queue' | 'fallback-same' | 'fallback-any'

/** A config value that may be live (`{ get(): T }`) when the field is volatile. */
type VolatileLike<T> = T | { readonly get: () => T } | undefined

export interface Config {
  /** Per-provider maximum concurrent streams, keyed by provider route id. */
  limits: VolatileLike<Record<string, number>>
  /** Concurrent streams allowed for a provider without an explicit limit; 0 = unlimited. */
  defaultLimit: VolatileLike<number>
  /** Saturation policy applied to providers without an explicit `policies` entry. */
  defaultPolicy: VolatileLike<ProviderPolicy>
  /** Per-provider saturation policy, keyed by provider route id. */
  policies: VolatileLike<Record<string, ProviderPolicy>>
  /** Per-provider fallback candidate order; unlisted providers use registration order. */
  fallbackOrder: VolatileLike<Record<string, readonly string[]>>
}

export const Config: Schema<Config> = Schema.object({
  limits: Schema.dict(
    Schema.natural().description('Maximum concurrent streams; 0 leaves the provider unlimited'),
  ).default({}).volatile().description(
    'Per-provider concurrent connection limits, keyed by provider route id (the activation log lists the routes)',
  ),
  defaultLimit: Schema.natural().default(0).volatile()
    .description('Concurrent streams allowed for a provider without an explicit limit; 0 = unlimited'),
  defaultPolicy: Schema.union(['queue', 'fallback-same', 'fallback-any']).default('queue').volatile()
    .description('Saturation policy for providers without an explicit policy: queue, or fall back to another provider'),
  policies: Schema.dict(
    Schema.union(['queue', 'fallback-same', 'fallback-any'])
      .description('queue, fallback-same, or fallback-any'),
  ).default({}).volatile().description(
    'Per-provider saturation policy, keyed by provider route id; absent entries use defaultPolicy',
  ),
  fallbackOrder: Schema.dict(
    Schema.array(Schema.string()).description('Provider route ids tried in order when this provider is saturated'),
  ).default({}).volatile().description(
    'Per-provider fallback candidate order; unlisted providers fall back in registration order',
  ),
}) as unknown as Schema<Config>

/** One stream waiting for a free connection slot. */
interface Waiter {
  resolve: () => void
  signal?: AbortSignal
  onAbort?: () => void
}

/** Per-provider counting semaphore that grants slots FIFO and wakes on abort. */
interface Semaphore {
  tryAcquire(): (() => void) | undefined
  acquire(signal?: AbortSignal): Promise<() => void>
}

function createSemaphore(max: number): Semaphore {
  let current = 0
  const waiters: Waiter[] = []

  const release = (): void => {
    current -= 1
    while (current < max && waiters.length > 0) {
      const next = waiters.shift()
      if (next === undefined) break
      if (next.signal !== undefined && next.onAbort !== undefined) {
        next.signal.removeEventListener('abort', next.onAbort)
      }
      current += 1
      next.resolve()
    }
  }

  return {
    tryAcquire(): (() => void) | undefined {
      if (current < max) {
        current += 1
        return release
      }
      return undefined
    },
    acquire(signal?: AbortSignal): Promise<() => void> {
      if (current < max) {
        current += 1
        return Promise.resolve(release)
      }
      return new Promise<() => void>((resolve, reject) => {
        if (signal?.aborted) {
          reject(createAbortError())
          return
        }
        let waiter: Waiter
        if (signal === undefined) {
          waiter = { resolve: () => resolve(release) }
        } else {
          const onAbort = (): void => {
            const index = waiters.indexOf(waiter)
            if (index >= 0) waiters.splice(index, 1)
            reject(createAbortError())
          }
          waiter = { resolve: () => resolve(release), signal, onAbort }
          signal.addEventListener('abort', onAbort, { once: true })
        }
        waiters.push(waiter)
      })
    },
  }
}

/** Error thrown when a queued stream is cancelled before it gets a slot. */
function createAbortError(): Error {
  const error = new Error('provider throttle: cancelled while waiting for a free provider connection')
  error.name = 'AbortError'
  return error
}

/** Unwrap a volatile config value read at call time; a plain value passes through. */
function volatileValue<T>(value: T | { readonly get: () => T } | undefined): T | undefined {
  if (value === undefined || value === null) return value as T | undefined
  const asVolatile = value as { readonly get?: () => T }
  return typeof asVolatile.get === 'function' ? asVolatile.get() : (value as T)
}

/**
 * Per-provider limiter over the resolved configuration. Every read happens
 * at request time, so a change to a volatile field applies to the next
 * stream without a plugin restart; per-provider semaphores are rebuilt when
 * their limit changes.
 */
export interface Limiter {
  /** Maximum concurrent streams for one provider; 0 = unlimited. */
  limitOf(provider: string): number
  /** Consume a slot when one is free; `undefined` when saturated or unlimited. */
  tryAcquire(provider: string): (() => void) | undefined
  /** Queue for a slot; `undefined` when unlimited. Rejects on abort while waiting. */
  acquire(provider: string, signal?: AbortSignal): Promise<(() => void) | undefined>
}

function createLimiter(config: Config): Limiter {
  const semaphores = new Map<string, { readonly limit: number; readonly semaphore: Semaphore }>()
  const limitOf = (provider: string): number => {
    const limits = volatileValue(config.limits) ?? {}
    return limits[provider] ?? volatileValue(config.defaultLimit) ?? 0
  }
  const entryOf = (provider: string): { readonly limit: number; readonly semaphore: Semaphore } => {
    const limit = limitOf(provider)
    if (limit <= 0) throw new Error(`provider throttle: ${provider} has no limit`)
    let entry = semaphores.get(provider)
    if (entry === undefined || entry.limit !== limit) {
      entry = { limit, semaphore: createSemaphore(limit) }
      semaphores.set(provider, entry)
    }
    return entry
  }
  return {
    limitOf,
    tryAcquire(provider) {
      const limit = limitOf(provider)
      if (limit <= 0) return undefined
      return entryOf(provider).semaphore.tryAcquire()
    },
    async acquire(provider, signal) {
      const limit = limitOf(provider)
      if (limit <= 0) return undefined
      return entryOf(provider).semaphore.acquire(signal)
    },
  }
}

/** The `llm/stream` waterfall listener with per-provider saturation policies. */
function createThrottleListener(ctx: Context, config: Config, limiter: Limiter) {
  const readPolicy = (provider: string): ProviderPolicy => {
    const policies = volatileValue(config.policies) ?? {}
    return policies[provider] ?? volatileValue(config.defaultPolicy) ?? 'queue'
  }
  const fallbackOrderOf = (provider: string): readonly string[] | undefined => {
    const order = volatileValue(config.fallbackOrder) ?? {}
    return order[provider]
  }

  // Provider model catalogs, invalidated by the llm service when they change.
  const modelCache = new Map<string, Promise<ReadonlySet<string>>>()
  const modelIdsOf = (provider: string): Promise<ReadonlySet<string>> => {
    let pending = modelCache.get(provider)
    if (pending === undefined) {
      pending = ctx.llm.listModels(provider)
        .then((infos) => new Set(infos.map((info) => info.id)), () => new Set<string>())
      modelCache.set(provider, pending)
    }
    return pending
  }
  ctx.on('llm/models-updated', (provider) => {
    modelCache.delete(provider)
  })

  // Per-request visited providers: one Set shared across the original options
  // and every fallback copy, so provider cycles terminate.
  const visited = new WeakMap<GenerateOptions, Set<string>>()
  const triedOf = (options: GenerateOptions): Set<string> => {
    let tried = visited.get(options)
    if (tried === undefined) {
      tried = new Set([options.provider])
      visited.set(options, tried)
    }
    return tried
  }

  const pickFallback = async (options: GenerateOptions): Promise<string | undefined> => {
    const policy = readPolicy(options.provider)
    const tried = triedOf(options)
    const candidates = fallbackOrderOf(options.provider) ?? ctx.llm.listProviders().map((provider) => provider.id)
    for (const candidate of candidates) {
      if (tried.has(candidate)) continue
      if (policy === 'fallback-same' && (await modelIdsOf(candidate)).has(options.model)) {
        return candidate
      }
      if (policy === 'fallback-any') return candidate
    }
    return undefined
  }

  return async function* throttle(options: GenerateOptions, next: () => AsyncIterable<StreamChunk>) {
    const provider = options.provider
    if (limiter.limitOf(provider) <= 0) {
      yield* next()
      return
    }
    const slot = limiter.tryAcquire(provider)
    if (slot !== undefined) {
      try {
        yield* next()
      } finally {
        slot()
      }
      return
    }
    if (readPolicy(provider) !== 'queue') {
      const fallback = await pickFallback(options)
      if (fallback !== undefined) {
        const replayed: GenerateOptions = { ...options, provider: fallback }
        const tried = triedOf(options)
        tried.add(fallback)
        visited.set(replayed, tried)
        yield* ctx.llm.stream(replayed)
        return
      }
    }
    const release = await limiter.acquire(provider, options.signal)
    if (release === undefined) {
      yield* next()
      return
    }
    try {
      yield* next()
    } finally {
      release()
    }
  }
}

export function apply(ctx: Context, config: Config): void {
  const limiter = createLimiter(config)

  const limits = volatileValue(config.limits) ?? {}
  const defaultLimit = volatileValue(config.defaultLimit) ?? 0
  const summary = [
    defaultLimit > 0 ? `default=${defaultLimit}` : 'default=unlimited',
    ...Object.entries(limits).map(([provider, limit]) => `${provider}=${limit}`),
  ]
  ctx.logger.info(`provider connection limits: ${summary.join(', ')}`)

  const policies = volatileValue(config.policies) ?? {}
  const defaultPolicy = volatileValue(config.defaultPolicy) ?? 'queue'
  if (Object.keys(policies).length > 0 || defaultPolicy !== 'queue') {
    const policySummary = [
      defaultPolicy !== 'queue' ? `default=${defaultPolicy}` : 'default=queue',
      ...Object.entries(policies).map(([provider, policy]) => `${provider}=${policy}`),
    ]
    ctx.logger.info(`provider policies: ${policySummary.join(', ')}`)
  }

  const providers = ctx.llm.listProviders()
  const routes = providers.map((provider) => provider.id)
  ctx.logger.info(
    routes.length === 0
      ? 'no provider routes registered yet; limits apply as routes appear'
      : `provider routes (use these ids in limits): ${routes.join(', ')}`,
  )

  ctx.on('llm/stream', createThrottleListener(ctx, config, limiter))
}