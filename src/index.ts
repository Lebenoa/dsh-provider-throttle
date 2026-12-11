/**
 * Provider connection throttle
 *
 * Limits how many model streams may be in flight at once per provider route.
 * Every model call — agent steps, session titles, compaction summaries —
 * streams through `ctx.llm.stream()`, which dispatches the `llm/stream`
 * waterfall. This plugin wraps that waterfall in a per-provider semaphore:
 * a stream beyond its provider's limit waits (FIFO) until an earlier stream
 * ends, and a wait observes the request's AbortSignal, so cancellation does
 * not stall the queue.
 *
 * Providers without an explicit `limits` entry use `defaultLimit`; 0 (for a
 * provider or as the default) leaves that provider unlimited.
 */

import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'

/** Cordis function-plugin name; matches the patch row id. */
export const name = 'provider-throttle'

/** Host services required by this plugin. */
export const inject = ['llm']

/** A config value that may be live (`{ get(): T }`) when the field is volatile. */
type VolatileLike<T> = T | { readonly get: () => T } | undefined

export interface Config {
  /** Per-provider maximum concurrent streams, keyed by provider route id. */
  limits: VolatileLike<Record<string, number>>
  /** Concurrent streams allowed for a provider without an explicit limit; 0 = unlimited. */
  defaultLimit: VolatileLike<number>
}

export const Config: Schema<Config> = Schema.object({
  limits: Schema.dict(
    Schema.natural().description('Maximum concurrent streams; 0 leaves the provider unlimited'),
  ).default({}).volatile().description(
    'Per-provider concurrent connection limits, keyed by provider route id (the activation log lists the routes)',
  ),
  defaultLimit: Schema.natural().default(0).volatile()
    .description('Concurrent streams allowed for a provider without an explicit limit; 0 = unlimited'),
}) as unknown as Schema<Config>

/** One stream waiting for a free connection slot. */
interface Waiter {
  resolve: () => void
  signal?: AbortSignal
  onAbort?: () => void
}

/** Per-provider counting semaphore that grants slots FIFO and wakes on abort. */
function createSemaphore(max: number): {
  acquire(signal?: AbortSignal): Promise<() => void>
} {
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

/** Resolves a stream to a per-provider slot, or `undefined` when unlimited. */
export interface Limiter {
  acquire(provider: string, signal?: AbortSignal): Promise<(() => void) | undefined>
}

/** Unwrap a volatile config value read at call time; a plain value passes through. */
function volatileValue<T>(value: T | { readonly get: () => T } | undefined): T | undefined {
  if (value === undefined || value === null) return value as T | undefined
  const asVolatile = value as { readonly get?: () => T }
  return typeof asVolatile.get === 'function' ? asVolatile.get() : (value as T)
}

/**
 * Build the limiter over the resolved configuration. Limits and the default
 * are volatile, so each acquire reads the current values and a limit change
 * applies to the next stream without a plugin restart; per-provider
 * semaphores are rebuilt when their limit changes.
 */
function createLimiter(config: Config): Limiter {
  const semaphores = new Map<string, { readonly limit: number; readonly semaphore: ReturnType<typeof createSemaphore> }>()
  return {
    async acquire(provider, signal) {
      const limits = volatileValue(config.limits) ?? {}
      const limit = limits[provider] ?? volatileValue(config.defaultLimit) ?? 0
      if (limit <= 0) return undefined
      let entry = semaphores.get(provider)
      if (entry === undefined || entry.limit !== limit) {
        entry = { limit, semaphore: createSemaphore(limit) }
        semaphores.set(provider, entry)
      }
      return entry.semaphore.acquire(signal)
    },
  }
}

/**
 * The `llm/stream` waterfall listener: holds one connection slot for the
 * stream's whole lifetime, releasing it when the stream ends, errors, or is
 * cancelled. Returns the downstream stream untouched otherwise.
 */
function throttledStream(limiter: Limiter) {
  return async function* throttle(options: GenerateOptions, next: () => AsyncIterable<StreamChunk>) {
    const release = await limiter.acquire(options.provider, options.signal)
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

  const providers = ctx.llm.listProviders()
  const routes = providers.map((provider) => provider.id)
  ctx.logger.info(
    routes.length === 0
      ? 'no provider routes registered yet; limits apply as routes appear'
      : `provider routes (use these ids in limits): ${routes.join(', ')}`,
  )

  ctx.on('llm/stream', throttledStream(limiter))
}