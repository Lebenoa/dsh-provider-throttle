/**
 * Provider connection throttle — browser half.
 *
 * Renders a per-provider concurrency control in Settings → Models, inside
 * each provider card's expanded (Edit) state, right above the API key
 * section. Placement uses the `settings.models.provider-card` seat declared
 * by `@deepseek-ai/dsh-client-ui-settings-models` (keyed by the serving
 * adapter's namespace: `llm-pi-ai`, `llm-deepseek-api-key`,
 * `llm-deepseek-account`); the seat renders on every saved card, and the
 * page does not expose its editing state to the seat, so the control hides
 * itself while the card is collapsed by observing the card's own expansion:
 * an expanded card mounts the editor with its form fields (API key input,
 * model rows), which a collapsed card never contains.
 *
 * The Host half of this bundle limits how many model streams may run at once
 * per provider route; its `provider-throttle` Config row (`limits` dict +
 * `defaultLimit`, both volatile) is the source of truth. This half reads that
 * row through the settings Remote (`remote.settings.describe`) and writes it
 * with path-addressed ops (`remote.settings.mutate`), so every change lands
 * in the profile's patch layer and applies in place through the volatile
 * fields.
 *
 * Authoring constraints: this file compiles to a classic module-loader
 * script — the factory body may only use `require(...)` for runtime imports,
 * so React comes from `require('react')`, and the emitted file must contain
 * no import/export statements.
 */

/** Locale namespace owned by this bundle's browser half. */
const NS = 'provider-throttle'

/** Config row id the Host plugin mounts under (patch id). */
const THROTTLE_ROW = 'provider-throttle'

/** Adapter namespaces whose provider cards receive the control. */
const ADAPTER_KEYS = ['llm-pi-ai', 'llm-deepseek-api-key', 'llm-deepseek-account'] as const

// --- Mirror the live contracts this half consumes ---------------------------
// (types stay local on purpose: the built client packages that declare them
// are not resolvable from this bundle's compile site.)

/** Remote-call result envelope used by every generated Remote method. */
type RemoteCall<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } }

/** One path-addressed edit against a settings namespace's user section. */
type SettingsPathOp =
  | { readonly op: 'set'; readonly path: readonly string[]; readonly value: number | string }
  | { readonly op: 'unset'; readonly path: readonly string[] }

/** Redacted layered view of one settings namespace (settings describe). */
interface SettingsNamespaceView {
  readonly ns: string
  readonly schema: unknown
  readonly value: unknown
  readonly base?: unknown
  readonly user?: unknown
  readonly applies: string
  readonly revision: number
}

interface SettingsDescribeResult {
  readonly writable: boolean
  readonly hasDocument: boolean
  readonly namespaces: readonly SettingsNamespaceView[]
}

/** The slices of the client context this half uses. */
interface ThrottleClientContext {
  effect(fn: () => void | (() => void), label?: string): void
  slots: {
    inject(name: string, register: () => unknown): unknown
    register(options: Record<string, unknown>, component: unknown): unknown
  }
  locale: {
    register(namespace: string, dictionary: Readonly<Record<string, Readonly<Record<string, string>>>>): unknown
    bind(namespace: string): Translate
  }
  remote: {
    settings: {
      describe(): Promise<RemoteCall<SettingsDescribeResult>>
      mutate(
        ns: string,
        ops: readonly SettingsPathOp[],
        expectedRevision: number | undefined,
      ): Promise<RemoteCall<SettingsNamespaceView>>
    }
    $on(name: string, listener: () => void): () => void
  }
}

type Translate = (key: string, params?: Readonly<Record<string, string | number>>) => string

/** Minimal React surface this half uses (structural; avoids a runtime import). */
interface ReactLike {
  createElement(type: unknown, props: Record<string, unknown> | null, ...children: unknown[]): unknown
  useState<S>(initial: S | (() => S)): [S, (next: S | ((prev: S) => S)) => void]
  useEffect(effect: () => void | (() => void), deps: readonly unknown[]): void
  useRef<T>(initial: T): { readonly current: T }
  useSyncExternalStore<S>(
    subscribe: (listener: () => void) => () => void,
    getSnapshot: () => S,
  ): S
}

/** Component-local styles (theme tokens only, per the UI rules). */
type Style = Readonly<Record<string, string>>

/** Copy for the control, English and Thai. */
const dictionaries: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  en: {
    limitLabel: 'Concurrent connections',
    unlimitedHint: '0 = unlimited (default {n})',
    policyLabel: 'When at the limit',
    policyQueue: 'Wait (FIFO)',
    policyFallbackSame: 'Switch to another provider with the same model',
    policyFallbackAny: 'Switch to another provider (any model)',
    customChip: 'Custom',
    decreaseLabel: 'Decrease concurrent connections',
    increaseLabel: 'Increase concurrent connections',
    resetLabel: 'Reset',
    savingLabel: 'Saving…',
    invalidValue: 'Enter a whole number of 0 or more',
    saveFailed: "Couldn't save: {message}",
  },
  th: {
    limitLabel: 'การเชื่อมต่อพร้อมกัน',
    unlimitedHint: '0 = ไม่จำกัด (ค่าเริ่มต้น {n})',
    policyLabel: 'เมื่อถึงขีดจำกัด',
    policyQueue: 'รอคิว (FIFO)',
    policyFallbackSame: 'สลับไปผู้ให้บริการอื่นที่มีโมเดลเดียวกัน',
    policyFallbackAny: 'สลับไปผู้ให้บริการอื่น (โมเดลใดก็ได้)',
    customChip: 'กำหนดเอง',
    decreaseLabel: 'ลดการเชื่อมต่อพร้อมกัน',
    increaseLabel: 'เพิ่มการเชื่อมต่อพร้อมกัน',
    resetLabel: 'รีเซ็ต',
    savingLabel: 'กำลังบันทึก…',
    invalidValue: 'กรอกจำนวนเต็มตั้งแต่ 0 ขึ้นไป',
    saveFailed: 'บันทึกไม่ได้: {message}',
  },
}

/** Shared snapshot + write store for all provider cards. */
interface ThrottleSnapshot {
  readonly status: 'loading' | 'ready' | 'unsupported'
  readonly view: SettingsNamespaceView | undefined
  readonly message: string | undefined
}

function createThrottleStore(ctx: ThrottleClientContext): {
  readonly subscribe: (listener: () => void) => () => void
  readonly getSnapshot: () => ThrottleSnapshot
  readonly write: (provider: string, value: number) => Promise<string | undefined>
  readonly writePolicy: (provider: string, policy: string, defaultPolicy: string) => Promise<string | undefined>
} {
  let snapshot: ThrottleSnapshot = { status: 'loading', view: undefined, message: undefined }
  const listeners = new Set<() => void>()
  const emit = (): void => {
    for (const listener of [...listeners]) listener()
  }
  const set = (next: ThrottleSnapshot): void => {
    snapshot = next
    emit()
  }

  const fetch = async (): Promise<void> => {
    let next: ThrottleSnapshot
    try {
      const response = await ctx.remote.settings.describe()
      if (!response.ok) {
        next = { status: 'unsupported', view: undefined, message: response.error.message }
      } else {
        const view = response.value.namespaces.find((entry) => entry.ns === THROTTLE_ROW)
        next = view === undefined
          ? { status: 'unsupported', view: undefined, message: undefined }
          : { status: 'ready', view, message: undefined }
      }
    } catch (error) {
      next = { status: 'unsupported', view: undefined, message: String(error) }
    }
    set(next)
  }

  // Fresh facts on every settings invalidation, but only while a card is on
  // screen; the Models page publishes `settings/document-updated` on the
  // same remote event bus.
  ctx.effect(() => {
    const off = ctx.remote.$on('settings/document-updated', () => { if (listeners.size > 0) void fetch() })
    return off
  }, 'provider-throttle: settings mirror')

  return {
    subscribe(listener: () => void): () => void {
      const first = listeners.size === 0
      listeners.add(listener)
      if (first && snapshot.status === 'loading') void fetch()
      return () => { listeners.delete(listener) }
    },
    getSnapshot(): ThrottleSnapshot {
      return snapshot
    },
    async write(provider, value) {
      const view = snapshot.view
      if (view === undefined) return 'provider-throttle settings row is not available'
      const ops: readonly SettingsPathOp[] = value > 0
        ? [{ op: 'set', path: ['limits', provider], value }]
        : [{ op: 'unset', path: ['limits', provider] }]
      const response = await ctx.remote.settings.mutate(THROTTLE_ROW, ops, view.revision)
      await fetch() // a conflict or restart moved the revision; re-sync
      return response.ok ? undefined : response.error.message
    },
    async writePolicy(provider, policy, defaultPolicy) {
      const view = snapshot.view
      if (view === undefined) return 'provider-throttle settings row is not available'
      const ops: readonly SettingsPathOp[] = policy === defaultPolicy
        ? [{ op: 'unset', path: ['policies', provider] }]
        : [{ op: 'set', path: ['policies', provider], value: policy }]
      const response = await ctx.remote.settings.mutate(THROTTLE_ROW, ops, view.revision)
      await fetch()
      return response.ok ? undefined : response.error.message
    },
  }
}

/** Module-loader registration (the bundle halves invoke this script). */
const moduleLoader = (window as unknown as {
  __ModuleLoader__?: {
    load(registration: {
      id: string
      factory(require: (specifier: string) => unknown): {
        inject?: readonly string[]
        apply(ctx: ThrottleClientContext): void
      }
    }): void
  }
})

moduleLoader.__ModuleLoader__?.load({
  id: '@local/dsh-provider-throttle',
  factory(require) {
    // React 19 is the browser module table's baseline; this is the only
    // runtime import the factory performs.
    const React = require('react') as ReactLike
    const h = React.createElement

    /** One provider card's directory row (structural slice of ProviderDirectoryEntry). */
    interface ProviderDirectoryEntry {
      readonly provider: string
      readonly displayName: string
    }

    /** Owner props the provider-card seat renders with. */
    interface ThrottleControlProps {
      provider: ProviderDirectoryEntry
      configured: boolean
      keyConfigured: boolean
    }

    /** Factory-scope bindings assigned on activation; the component reads them via closure. */
    let store: ReturnType<typeof createThrottleStore> | undefined
    let t: Translate | undefined

    /**
     * Whether the card this control sits in is expanded: the open editor
     * mounts real form fields (the API key input, model rows), which a
     * collapsed card never contains. Excludes this plugin's own input.
     */
    function cardIsOpen(card: Element): boolean {
      return card.querySelector('input:not([id^="throttle-"]), select, textarea') !== null
    }

    function ThrottleControl(props: ThrottleControlProps): unknown {
      const { provider } = props
      const routeId = provider.provider
      const providerName = provider.displayName

      const rootRef = React.useRef<unknown>(null)
      const [open, setOpen] = React.useState(false)

      // Observe the owning card for the expanded editor's form fields.
      React.useEffect(() => {
        const root = rootRef.current as HTMLElement | null | undefined
        const card = root?.closest?.('li') ?? null
        if (card === null) return undefined
        const refresh = (): void => { setOpen(cardIsOpen(card)) }
        refresh()
        const observer = new MutationObserver(refresh)
        observer.observe(card, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] })
        return () => { observer.disconnect() }
      }, [])

      const snapshot = React.useSyncExternalStore(
        store?.subscribe ?? (() => () => {}),
        store?.getSnapshot ?? (() => ({ status: 'loading' as const, view: undefined, message: undefined })),
      )
      const view = snapshot.view
      const composedAll = (view?.value ?? {}) as {
        limits?: Record<string, number>
        defaultLimit?: number
        policies?: Record<string, string>
        defaultPolicy?: string
      }
      const storedAll = (view?.user ?? {}) as { limits?: Record<string, number>; policies?: Record<string, string> }
      const defaultLimit = typeof composedAll.defaultLimit === 'number' ? composedAll.defaultLimit : 0
      const explicit = storedAll.limits?.[routeId] ?? composedAll.limits?.[routeId]
      const effective = typeof explicit === 'number' ? explicit : defaultLimit
      const defaultPolicy = composedAll.defaultPolicy ?? 'queue'
      const policy = storedAll.policies?.[routeId] ?? composedAll.policies?.[routeId] ?? defaultPolicy

      const [draft, setDraft] = React.useState<string | undefined>(undefined)
      const [saving, setSaving] = React.useState(false)
      const [error, setError] = React.useState<string | undefined>(undefined)

      const commit = async (raw: string): Promise<void> => {
        const trimmed = raw.trim()
        if (trimmed === '') {
          setDraft(undefined)
          return
        }
        const parsed = Number(trimmed)
        if (!Number.isInteger(parsed) || parsed < 0) {
          setError(t?.('invalidValue'))
          setDraft(undefined)
          return
        }
        setSaving(true)
        setError(undefined)
        const message = await store?.write(routeId, parsed)
        setSaving(false)
        setDraft(undefined)
        if (message !== undefined) setError(t?.('saveFailed', { message }))
      }

      const reset = async (): Promise<void> => {
        if (saving) return
        setSaving(true)
        setError(undefined)
        const message = await store?.write(routeId, 0)
        setSaving(false)
        if (message !== undefined) setError(t?.('saveFailed', { message }))
      }

      const commitPolicy = async (value: string): Promise<void> => {
        if (saving) return
        setSaving(true)
        setError(undefined)
        const message = await store?.writePolicy(routeId, value, defaultPolicy)
        setSaving(false)
        if (message !== undefined) setError(t?.('saveFailed', { message }))
      }

      const step = async (delta: number): Promise<void> => {
        if (saving) return
        const base = draft !== undefined ? Number(draft) : effective
        const next = Number.isFinite(base) && Number.isInteger(base)
          ? Math.max(0, base + delta)
          : Math.max(0, effective + delta)
        if (draft === undefined && next === effective) return
        await commit(String(next))
      }

      // Hidden while the card is collapsed or while the throttle row loads.
      if (!open || snapshot.status !== 'ready' || view === undefined || store === undefined || t === undefined) {
        return h('div', { ref: rootRef, style: hiddenStyle })
      }

      const inputId = `throttle-${routeId.replace(/[^a-zA-Z0-9_-]/g, '-')}`
      const policyId = `throttle-policy-${routeId.replace(/[^a-zA-Z0-9_-]/g, '-')}`
      const disabled = saving

      return h(
        'div',
        { ref: rootRef, className: 'dshpt-field', 'data-disabled': disabled ? 'true' : 'false' },
        h(
          'div',
          { className: 'dshpt-labelRow' },
          h('label', { htmlFor: inputId, className: 'dshpt-label' }, t('limitLabel')),
          explicit !== undefined
            ? h(
              'span',
              { className: 'dshpt-side' },
              h('span', { className: 'dshpt-chip' }, t('customChip')),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dshpt-reset',
                  disabled,
                  onMouseDown: (event: MouseEvent) => { event.preventDefault() },
                  onClick: () => { void reset() },
                },
                t('resetLabel'),
              ),
            )
            : null,
        ),
        h(
          'div',
          { className: 'dshpt-control' },
          h(
            'button',
            {
              type: 'button',
              className: 'dshpt-step',
              disabled,
              'aria-label': t('decreaseLabel'),
              onClick: () => { void step(-1) },
            },
            '\u2212',
          ),
          h('input', {
            id: inputId,
            className: 'dshpt-input',
            type: 'number',
            min: 0,
            step: 1,
            inputMode: 'numeric',
            value: draft ?? String(effective),
            disabled,
            onChange: (event: { target: HTMLInputElement }) => { setDraft(event.target.value) },
            onBlur: (event: { target: HTMLInputElement }) => { void commit(event.target.value) },
            onKeyDown: (event: KeyboardEvent) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                const target = event.currentTarget as HTMLInputElement
                void commit(target.value)
                target.blur()
              }
            },
            'aria-label': `${t('limitLabel')} ${providerName}`,
          }),
          h(
            'button',
            {
              type: 'button',
              className: 'dshpt-step',
              disabled,
              'aria-label': t('increaseLabel'),
              onClick: () => { void step(1) },
            },
            '+',
          ),
        ),
        h(
          'div',
          { className: 'dshpt-policy' },
          h('label', { htmlFor: policyId, className: 'dshpt-policyLabel' }, t('policyLabel')),
          h(
            'select',
            {
              id: policyId,
              className: 'dshpt-select',
              value: policy,
              disabled,
              onChange: (event: { target: HTMLSelectElement }) => { void commitPolicy(event.target.value) },
            },
            h('option', { value: 'queue' }, t('policyQueue')),
            h('option', { value: 'fallback-same' }, t('policyFallbackSame')),
            h('option', { value: 'fallback-any' }, t('policyFallbackAny')),
          ),
        ),
        error !== undefined
          ? h('p', { className: 'dshpt-error' }, error)
          : h('p', { className: 'dshpt-hint' }, t('unlimitedHint', { n: saving ? '\u2026' : String(defaultLimit) })),
      )
    }

    /** Register the control into every adapter family's provider-card seat. */
    function activate(ctx: ThrottleClientContext): void {
      ctx.effect(() => { ctx.locale.register(NS, dictionaries) }, 'provider-throttle: dictionaries')
      // Component styles, scoped by the `.dshpt-` prefix and unmounted with the plugin.
      const styles = document.createElement('style')
      styles.dataset.dshpt = 'provider-throttle'
      styles.textContent = CONTROL_CSS
      document.head.append(styles)
      ctx.effect(() => () => { styles.remove() }, 'provider-throttle: styles')
      t = ctx.locale.bind(NS)
      store = createThrottleStore(ctx)
      for (const key of ADAPTER_KEYS) {
        ctx.slots.inject('settings.models.provider-card', () => ctx.slots.register({
          name: 'settings.models.provider-card',
          key,
          locale: NS,
        }, ThrottleControl))
      }
    }

    return {
      inject: ['slots', 'locale', 'remote', 'remote.settings'] as const,
      apply: activate,
    }
  },
})

/** Zero-size mount while the card is collapsed; the observer still sees the card. */
const hiddenStyle: Style = { display: 'none' }

/**
 * Component styles in the host vocabulary: every color and radius resolves
 * through `--dsw-alias-*` / `--dsw-radius-*` tokens, and the recipe (32px
 * outlined control, `bg-layer-1` fill, 12px tertiary hints, underlined
 * text action, focus ring) mirrors the Models page's own controls.
 */
const CONTROL_CSS = `
.dshpt-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 2px 0 4px;
  width: 100%;
}
.dshpt-labelRow {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.dshpt-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  line-height: 18px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
}
.dshpt-side {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}
.dshpt-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 20px;
  padding: 0 8px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: 999px;
  font-size: 11px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
}
.dshpt-chip::before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--dsw-alias-state-business-primary);
}
.dshpt-reset {
  padding: 0 2px;
  border: none;
  border-radius: var(--dsw-radius-xs);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  text-decoration: underline;
  text-underline-offset: 2px;
  cursor: pointer;
}
@media (hover: hover) {
  .dshpt-reset:hover:not(:disabled) {
    color: var(--dsw-alias-label-primary);
  }
}
.dshpt-control {
  display: inline-flex;
  align-items: stretch;
  width: max-content;
  height: 32px;
  border: 0.5px solid var(--dsw-alias-border-l4);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
  overflow: hidden;
  box-sizing: border-box;
  transition: border-color 120ms ease, box-shadow 120ms ease;
}
.dshpt-control:focus-within {
  outline: none;
  border-color: var(--dsw-alias-state-business-primary);
  box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
}
.dshpt-step {
  width: 32px;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  box-sizing: border-box;
  transition: background-color 120ms ease, color 120ms ease;
}
@media (hover: hover) {
  .dshpt-step:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover-solid);
    color: var(--dsw-alias-label-primary);
  }
}
.dshpt-step:active:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}
.dshpt-input {
  box-sizing: border-box;
  width: 60px;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 14px;
  line-height: 22px;
  text-align: center;
  outline: none;
  padding: 0 2px;
  -moz-appearance: textfield;
  appearance: textfield;
}
.dshpt-input::-webkit-outer-spin-button,
.dshpt-input::-webkit-inner-spin-button {
  -webkit-appearance: none;
  margin: 0;
}
.dshpt-input::placeholder {
  color: var(--dsw-alias-label-tertiary);
}
.dshpt-input:disabled {
  cursor: default;
}
.dshpt-field[data-disabled='true'] .dshpt-control {
  opacity: 0.4;
  pointer-events: none;
}
.dshpt-policy {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.dshpt-policyLabel {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
}
.dshpt-select {
  box-sizing: border-box;
  height: 28px;
  max-width: 300px;
  padding: 0 8px;
  border: 0.5px solid var(--dsw-alias-border-l4);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
  transition: border-color 120ms ease;
}
.dshpt-select:focus {
  outline: none;
  border-color: var(--dsw-alias-state-business-primary);
}
.dshpt-hint {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
}
.dshpt-error {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-state-error-primary);
}
`