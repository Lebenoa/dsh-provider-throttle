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
  | { readonly op: 'set'; readonly path: readonly string[]; readonly value: number | string | readonly string[] }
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
    llm: {
      listProviders(): Promise<RemoteCall<readonly { readonly id: string }[]>>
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
    defaultPolicyLabel: 'Default when other providers are at the limit',
    defaultPolicyHint: 'Applies to providers without a policy of their own',
    sectionTitle: 'Provider connection throttle',
    shortQueue: 'queue',
    shortFallback: 'fallback',
    atOnceShort: 'at once',
    unlimitedShort: 'unlimited',
    fallbackOrderLabel: 'Fallback order',
    fallbackOrderHint: 'Order of providers to try when this one is at the limit',
    moveUpLabel: 'Move up',
    moveDownLabel: 'Move down',
    removeLabel: 'Remove',
    addFallbackLabel: 'Add provider',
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
    defaultPolicyLabel: 'ค่าเริ่มต้นเมื่อผู้ให้บริการอื่นถึงขีดจำกัด',
    defaultPolicyHint: 'ใช้กับผู้ให้บริการที่ไม่ได้ตั้งค่านโยบายของตัวเอง',
    sectionTitle: 'การจำกัดการเชื่อมต่อของผู้ให้บริการ',
    shortQueue: 'คิว',
    shortFallback: 'สำรอง',
    atOnceShort: 'พร้อมกัน',
    unlimitedShort: 'ไม่จำกัด',
    fallbackOrderLabel: 'ลำดับการสำรอง',
    fallbackOrderHint: 'ลำดับของผู้ให้บริการที่จะลองเมื่อรายนี้ถึงขีดจำกัด',
    moveUpLabel: 'เลื่อนขึ้น',
    moveDownLabel: 'เลื่อนลง',
    removeLabel: 'ลบ',
    addFallbackLabel: 'เพิ่มผู้ให้บริการ',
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
  /** Provider route ids in registration order; undefined until loaded. */
  readonly providers: readonly string[] | undefined
}

function createThrottleStore(ctx: ThrottleClientContext): {
  readonly subscribe: (listener: () => void) => () => void
  readonly getSnapshot: () => ThrottleSnapshot
  readonly write: (provider: string, value: number) => Promise<string | undefined>
  readonly writePolicy: (provider: string, policy: string, defaultPolicy: string) => Promise<string | undefined>
  readonly writeDefaultPolicy: (policy: string) => Promise<string | undefined>
  readonly writeFallbackOrder: (provider: string, order: readonly string[]) => Promise<string | undefined>
  readonly clearFallbackOrder: (provider: string) => Promise<string | undefined>
} {
  let snapshot: ThrottleSnapshot = {
    status: 'loading', view: undefined, message: undefined, providers: undefined,
  }
  const listeners = new Set<() => void>()
  const emit = (): void => {
    for (const listener of [...listeners]) listener()
  }
  const set = (patch: Partial<ThrottleSnapshot>): void => {
    snapshot = { ...snapshot, ...patch }
    emit()
  }

  const fetch = async (): Promise<void> => {
    let next: Partial<ThrottleSnapshot>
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

  const loadProviders = async (): Promise<void> => {
    try {
      const response = await ctx.remote.llm.listProviders()
      set({ providers: response.ok ? response.value.map((provider) => provider.id) : undefined })
    } catch {
      set({ providers: undefined })
    }
  }

  // Fresh facts on every settings invalidation, but only while a card is on
  // screen; the Models page publishes `settings/document-updated` on the
  // same remote event bus. Provider routes refresh on adapter changes.
  ctx.effect(() => {
    const offDocument = ctx.remote.$on('settings/document-updated', () => {
      if (listeners.size > 0) void fetch()
    })
    const offAdapters = ctx.remote.$on('llm/adapters-updated', () => {
      if (listeners.size > 0) void loadProviders()
    })
    return () => {
      offDocument()
      offAdapters()
    }
  }, 'provider-throttle: settings mirror')

  const mutate = async (ops: readonly SettingsPathOp[]): Promise<string | undefined> => {
    const view = snapshot.view
    if (view === undefined) return 'provider-throttle settings row is not available'
    const response = await ctx.remote.settings.mutate(THROTTLE_ROW, ops, view.revision)
    await fetch() // a conflict or restart moved the revision; re-sync
    return response.ok ? undefined : response.error.message
  }

  return {
    subscribe(listener: () => void): () => void {
      const first = listeners.size === 0
      listeners.add(listener)
      if (first) {
        if (snapshot.status === 'loading') void fetch()
        if (snapshot.providers === undefined) void loadProviders()
      }
      return () => { listeners.delete(listener) }
    },
    getSnapshot(): ThrottleSnapshot {
      return snapshot
    },
    async write(provider, value) {
      const ops: readonly SettingsPathOp[] = value > 0
        ? [{ op: 'set', path: ['limits', provider], value }]
        : [{ op: 'unset', path: ['limits', provider] }]
      return mutate(ops)
    },
    async writePolicy(provider, policy, defaultPolicy) {
      const ops: readonly SettingsPathOp[] = policy === defaultPolicy
        ? [{ op: 'unset', path: ['policies', provider] }]
        : [{ op: 'set', path: ['policies', provider], value: policy }]
      return mutate(ops)
    },
    async writeDefaultPolicy(policy) {
      const ops: readonly SettingsPathOp[] = policy === 'queue'
        ? [{ op: 'unset', path: ['defaultPolicy'] }]
        : [{ op: 'set', path: ['defaultPolicy'], value: policy }]
      return mutate(ops)
    },
    async writeFallbackOrder(provider, order) {
      return mutate([{ op: 'set', path: ['fallbackOrder', provider], value: [...order] }])
    },
    async clearFallbackOrder(provider) {
      return mutate([{ op: 'unset', path: ['fallbackOrder', provider] }])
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
     * shows real form fields (the API key input, model rows) or an explicit
     * Cancel action, while a collapsed card has neither. Fields are judged
     * by visibility, so an editor the host hides instead of unmounting
     * still reads as collapsed, and this plugin's own inputs are excluded.
     */
    function cardIsOpen(card: Element | null): boolean {
      if (card === null) return false
      const visible = (el: Element): boolean => {
        const rect = el.getClientRects()
        return rect.length > 0 && rect[0]!.width > 0 && rect[0]!.height > 0
      }
      const editField = [...card.querySelectorAll('input, select, textarea')]
        .some((el) => !el.closest('.dshpt-acc') && visible(el))
      if (editField) return true
      return [...card.querySelectorAll('button')]
        .some((button) => visible(button) && (button.innerText || '').trim() === 'Cancel')
    }

    function ThrottleControl(props: ThrottleControlProps): unknown {
      const { provider } = props
      const routeId = provider.provider
      const providerName = provider.displayName

      const rootRef = React.useRef<unknown>(null)
      const [open, setOpen] = React.useState(false)
      // The plugin section inside an expanded card is an accordion that
      // starts collapsed on every Edit.
      const [sectionOpen, setSectionOpen] = React.useState(false)

      // Observe the owning card for the expanded editor's form fields.
      // The card node can be replaced wholesale while the editor toggle runs
      // (React remounts the row), so every check re-derives the current
      // `li` and re-targets the observer; a slow interval backs up the
      // observer so a missed mutation can never strand the section open.
      React.useEffect(() => {
        let card: Element | null = null
        let observer: MutationObserver | undefined
        const refresh = (): void => {
          const root = rootRef.current as HTMLElement | null | undefined
          const next = root?.closest?.('li') ?? null
          if (next !== card) {
            observer?.disconnect()
            card = next
            if (card !== null) {
              observer = new MutationObserver(refresh)
              observer.observe(card, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] })
            }
          }
          setOpen(cardIsOpen(card))
        }
        const timer = window.setInterval(refresh, 1000)
        refresh()
        return () => {
          observer?.disconnect()
          window.clearInterval(timer)
        }
      }, [])

      // Collapse the accordion again each time the card is opened afresh.
      React.useEffect(() => {
        if (open) setSectionOpen(false)
      }, [open])

      const snapshot = React.useSyncExternalStore(
        store?.subscribe ?? (() => () => {}),
        store?.getSnapshot ??
          (() => ({ status: 'loading' as const, view: undefined, message: undefined, providers: undefined })),
      )
      const view = snapshot.view
      const composedAll = (view?.value ?? {}) as {
        limits?: Record<string, number>
        defaultLimit?: number
        policies?: Record<string, string>
        defaultPolicy?: string
        fallbackOrder?: Record<string, readonly string[]>
      }
      const storedAll = (view?.user ?? {}) as {
        limits?: Record<string, number>
        policies?: Record<string, string>
        fallbackOrder?: Record<string, readonly string[]>
      }
      const defaultLimit = typeof composedAll.defaultLimit === 'number' ? composedAll.defaultLimit : 0
      const explicit = storedAll.limits?.[routeId] ?? composedAll.limits?.[routeId]
      const effective = typeof explicit === 'number' ? explicit : defaultLimit
      const defaultPolicy = composedAll.defaultPolicy ?? 'queue'
      const policy = storedAll.policies?.[routeId] ?? composedAll.policies?.[routeId] ?? defaultPolicy
      const explicitOrder = storedAll.fallbackOrder?.[routeId] ?? composedAll.fallbackOrder?.[routeId]
      const providers = snapshot.providers ?? []
      const effectiveOrder = explicitOrder ?? providers.filter((id) => id !== routeId)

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

      const commitOrder = async (next: readonly string[]): Promise<void> => {
        if (saving) return
        setSaving(true)
        setError(undefined)
        const message = await store?.writeFallbackOrder(routeId, next)
        setSaving(false)
        if (message !== undefined) setError(t?.('saveFailed', { message }))
      }

      const moveOrder = (index: number, delta: number): void => {
        const next = [...effectiveOrder]
        const targetIndex = index + delta
        if (targetIndex < 0 || targetIndex >= next.length) return
        const moved = next[index]
        if (moved === undefined) return
        next[index] = next[targetIndex] ?? moved
        next[targetIndex] = moved
        void commitOrder(next)
      }

      const removeOrder = (index: number): void => {
        void commitOrder(effectiveOrder.filter((_, i) => i !== index))
      }

      const addOrder = (id: string): void => {
        if (id === '' || effectiveOrder.includes(id)) return
        void commitOrder([...effectiveOrder, id])
      }

      const resetOrder = async (): Promise<void> => {
        if (saving) return
        setSaving(true)
        setError(undefined)
        const message = await store?.clearFallbackOrder(routeId)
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
      const tr = t

      const disabled = saving

      const sanitized = routeId.replace(/[^a-zA-Z0-9_-]/g, '-')
      const inputId = `throttle-${sanitized}`
      const policyId = `throttle-policy-${sanitized}`
      const accId = `throttle-acc-${sanitized}`
      const policySummary = policy === 'fallback-same' || policy === 'fallback-any'
        ? t('shortFallback')
        : t('shortQueue')
      const limitSummary = effective === 0
        ? t('unlimitedShort')
        : `${effective} ${t('atOnceShort')}`

      return h(
        'div',
        { ref: rootRef, className: 'dshpt-acc' },
        h(
          'button',
          {
            type: 'button',
            className: 'dshpt-accHead',
            'aria-expanded': sectionOpen ? 'true' : 'false',
            'aria-controls': accId,
            onClick: () => { setSectionOpen(!sectionOpen) },
          },
          h('span', { className: 'dshpt-accTitle' }, t('sectionTitle')),
          h('span', { className: 'dshpt-accSummary' }, `${providerName} · ${limitSummary} · ${policySummary}`),
          h('span', { className: 'dshpt-accChevron' }, sectionOpen ? '\u25BC' : '\u25B6'),
        ),
        sectionOpen
          ? h(
            'div',
            { id: accId, className: 'dshpt-accBody' },
            h(
              'div',
              { className: 'dshpt-field', 'data-disabled': disabled ? 'true' : 'false' },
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
        h(
          'div',
          { className: 'dshpt-fallback' },
          h(
            'div',
            { className: 'dshpt-fallbackHead' },
            h('span', { className: 'dshpt-policyLabel' }, t('fallbackOrderLabel')),
            explicitOrder !== undefined
              ? h(
                'button',
                {
                  type: 'button',
                  className: 'dshpt-reset',
                  disabled,
                  onClick: () => { void resetOrder() },
                },
                t('resetLabel'),
              )
              : null,
          ),
          effectiveOrder.length === 0
            ? h('p', { className: 'dshpt-hint' }, t('fallbackOrderHint'))
            : effectiveOrder.map((candidate, index) => h(
              'div',
              { key: candidate, className: 'dshpt-fallbackRow' },
              h('span', { className: 'dshpt-fallbackIndex' }, String(index + 1)),
              h('span', { className: 'dshpt-fallbackId' }, candidate),
              h(
                'span',
                { className: 'dshpt-fallbackActions' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dshpt-step',
                    disabled: disabled || index === 0,
                    'aria-label': tr('moveUpLabel'),
                    onClick: () => { moveOrder(index, -1) },
                  },
                  '\u2191',
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dshpt-step',
                    disabled: disabled || index === effectiveOrder.length - 1,
                    'aria-label': tr('moveDownLabel'),
                    onClick: () => { moveOrder(index, 1) },
                  },
                  '\u2193',
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dshpt-step dshpt-fallbackRemove',
                    disabled,
                    'aria-label': `${tr('removeLabel')} ${candidate}`,
                    onClick: () => { removeOrder(index) },
                  },
                  '\u2715',
                ),
              ),
            )),
          h(
            'div',
            { className: 'dshpt-addWrap' },
            h('span', { className: 'dshpt-addPlus' }, '+'),
            h(
              'select',
              {
                id: `throttle-add-${sanitized}`,
                className: 'dshpt-select',
                disabled,
                value: '',
                'aria-label': t('addFallbackLabel'),
                onChange: (event: { target: HTMLSelectElement }) => {
                  const picked = event.target.value
                  event.target.value = ''
                  if (picked !== '') addOrder(picked)
                },
              },
              h('option', { value: '', disabled: true }, t('addFallbackLabel')),
              ...providers
                .filter((id) => id !== routeId && !effectiveOrder.includes(id))
                .map((id) => h('option', { key: id, value: id }, id)),
            ),
          ),
          h('p', { className: 'dshpt-hint' }, t('fallbackOrderHint')),
        ),
        error !== undefined
          ? h('p', { className: 'dshpt-error' }, error)
          : h('p', { className: 'dshpt-hint' }, t('unlimitedHint', { n: saving ? '\u2026' : String(defaultLimit) })),
            ),
          )
          : null,
      )
    }

    /** Footer control for the provider-wide default saturation policy. */
    function DefaultPolicyControl(): unknown {
      const snapshot = React.useSyncExternalStore(
        store?.subscribe ?? (() => () => {}),
        store?.getSnapshot ?? (() => ({ status: 'loading' as const, view: undefined, message: undefined, providers: undefined })),
      )
      const [saving, setSaving] = React.useState(false)
      const [error, setError] = React.useState<string | undefined>(undefined)
      const st = store
      const tr = t
      if (snapshot.status !== 'ready' || st === undefined || tr === undefined) return null
      const view = snapshot.view
      const composed = (view?.value ?? {}) as { defaultPolicy?: string }
      const stored = (view?.user ?? {}) as { defaultPolicy?: string }
      const defaultPolicy = stored.defaultPolicy ?? composed.defaultPolicy ?? 'queue'
      const save = async (value: string): Promise<void> => {
        if (saving) return
        setSaving(true)
        setError(undefined)
        const message = await st.writeDefaultPolicy(value)
        setSaving(false)
        if (message !== undefined) setError(tr?.('saveFailed', { message }))
      }
      return h(
        'div',
        { className: 'dshpt-footer' },
        h(
          'div',
          { className: 'dshpt-footerRow' },
          h('label', { htmlFor: 'dshpt-default-policy', className: 'dshpt-policyLabel' }, tr('defaultPolicyLabel')),
          h(
            'select',
            {
              id: 'dshpt-default-policy',
              className: 'dshpt-select',
              value: defaultPolicy,
              disabled: saving,
              onChange: (event: { target: HTMLSelectElement }) => { void save(event.target.value) },
            },
            h('option', { value: 'queue' }, tr('policyQueue')),
            h('option', { value: 'fallback-same' }, tr('policyFallbackSame')),
            h('option', { value: 'fallback-any' }, tr('policyFallbackAny')),
          ),
        ),
        error !== undefined
          ? h('p', { className: 'dshpt-error' }, error)
          : h('p', { className: 'dshpt-hint' }, tr('defaultPolicyHint')),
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
      ctx.slots.inject('settings.models.footer', () => ctx.slots.register({
        name: 'settings.models.footer',
        id: 'provider-throttle-default-policy',
        order: 10,
        locale: NS,
      }, DefaultPolicyControl))
    }

    return {
      inject: ['slots', 'locale', 'remote', 'remote.settings', 'remote.llm'] as const,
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
.dshpt-acc {
  display: flex;
  flex-direction: column;
  gap: 0;
}
.dshpt-accHead {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  box-sizing: border-box;
  padding: 8px 4px;
  border: none;
  border-radius: var(--dsw-radius-md);
  background: transparent;
  font: inherit;
  color: var(--dsw-alias-label-primary);
  text-align: left;
  cursor: pointer;
  transition: background-color 120ms ease;
}
@media (hover: hover) {
  .dshpt-accHead:hover {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}
.dshpt-accTitle {
  font-size: 13px;
  line-height: 20px;
  font-weight: 600;
}
.dshpt-accSummary {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
}
.dshpt-accChevron {
  flex: none;
  width: 16px;
  font-size: 11px;
  line-height: 16px;
  text-align: center;
  color: var(--dsw-alias-label-secondary);
}
.dshpt-accBody {
  border-top: 0.5px solid var(--dsw-alias-border-l2);
  margin-top: 2px;
  padding: 10px 4px 4px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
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
.dshpt-footer {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  padding: 14px 0 4px;
  margin-top: 8px;
  border-top: 0.5px solid var(--dsw-alias-border-l2);
}
.dshpt-footerRow {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.dshpt-fallback {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.dshpt-fallbackHead {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.dshpt-fallbackRow {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 3px 6px;
  border-radius: var(--dsw-radius-sm);
  transition: background-color 120ms ease;
}
@media (hover: hover) {
  .dshpt-fallbackRow:hover {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}
.dshpt-fallbackIndex {
  width: 18px;
  flex: none;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
  text-align: right;
}
.dshpt-fallbackId {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-primary);
}
.dshpt-fallbackActions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin-left: auto;
  flex: none;
}
.dshpt-fallbackRow .dshpt-step {
  width: 24px;
  height: 24px;
  border-radius: var(--dsw-radius-sm);
  font-size: 13px;
}
.dshpt-fallbackRemove:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover-danger);
  color: var(--dsw-alias-state-error-primary);
}
.dshpt-addWrap {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.dshpt-addPlus {
  width: 18px;
  flex: none;
  font-size: 14px;
  line-height: 20px;
  text-align: center;
  color: var(--dsw-alias-label-tertiary);
}
.dshpt-fallback .dshpt-select {
  width: max-content;
  max-width: 260px;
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