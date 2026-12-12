# Provider connection throttle

Per-provider concurrent connection limits for LLM model streams in the Enoa Harness (DSH).

[![TypeScript](https://img.shields.io/badge/lang-TypeScript-3178c6)](https://www.typescriptlang.org/)

Install the bundle through the Harness: **Plugins → Add plugin** and choose this directory
(`dsh-provider-throttle`), or install it with `install_bundle` targeting the absolute package
directory.

## Quick start

Give one provider a cap in your profile's `cordis.patch.yml` (`provider-throttle` row), or set it
from the UI — the two are the same config:

```yaml
- id: provider-throttle
  name: '@local/dsh-provider-throttle'
  config:
    defaultLimit: 0          # applied to providers without an explicit limit; 0 = unlimited
    limits:
      deepseek-official: 2
      lebenoa: 1
```

Limit keys are the exact provider route ids passed as `options.provider` to `ctx.llm.stream()`.
At activation the plugin logs the routes currently registered:

```text
provider routes (use these ids in limits): deepseek-official, lebenoa, basalt, freeinference
```

In the web UI (**Settings → Models**), every provider card gains a
**Provider connection throttle** accordion above the API key section once
you expand the card with **Edit**. The accordion starts collapsed; open
it to reach the **Concurrent connections** stepper (`0` means unlimited;
**+**/**−** commit immediately, typing commits on Enter or blur), the
**When at the limit** policy select, and the **Fallback order** editor —
reorder candidates with **↑/↓**, remove with **✕**, and add through the
dropdown; **Reset** clears a custom order back to registration order.
The page footer carries the **Default when other providers are at the
limit** select for providers without their own policy. Every control
writes the same volatile config the profile patch holds, so it applies to
the next request without a restart. When you cancel the card's edit, the
whole accordion is removed again.

## What you can do

- Cap how many model streams a provider may run at once — agent steps, session titles, and
  compaction summaries all count toward the same provider's limit.
- Streams beyond a provider's limit wait in a FIFO queue — or, with a fallback policy, start on
  another provider (same model, or any model) instead of waiting; cancelling a waiting stream
  ends the wait without stalling the queue.
- Change limits in place from the Models page: no plugin restart, the next request uses the new
  value.
- Leave providers unconfigured and they stay unlimited — behavior is unchanged until you opt in.

## Configuration

| Field | Type | Default | Meaning |
|---|---|---|---|
| `limits` | `{ [route id]: number }` | `{}` | Max concurrent model streams per provider; `0`/absent = unlimited for that provider |
| `defaultLimit` | `number` | `0` | Applied to providers with no `limits` entry; `0` = unlimited |
| `defaultPolicy` | `'queue' \| 'fallback-same' \| 'fallback-any'` | `'queue'` | Saturation policy for providers without a `policies` entry |
| `policies` | `{ [route id]: policy }` | `{}` | Per-provider saturation policy; absent entries use `defaultPolicy` |
| `fallbackOrder` | `{ [route id]: string[] }` | `{}` | Fallback candidates in order of preference; unlisted providers fall back in `ctx.llm.listProviders()` order |

All fields are volatile, so edits apply to the running plugin immediately and persist to the
profile patch. There is no other public surface: the host half wraps only the `llm/stream`
waterfall, and the browser half renders only the Models-page control.

### Saturation policies

When a provider is at its `limits` cap, the next stream either waits or moves:

- `queue` — wait FIFO until an earlier stream on the same provider ends (the default).
- `fallback-same` — instead of waiting, start the request on the first other provider whose
  catalog contains the same model id (`ctx.llm.listModels()`).
- `fallback-any` — instead of waiting, start the request on the first other provider, whatever
  models it catalogs.

A fallback stream goes through this plugin's own throttle, so the target provider applies its
own limit and policy. Fallback starts with `fallbackOrder[provider]` when set, else registration
order; providers already tried for the same request are skipped, so a → b → a chains terminate
and the request finally queues on the provider it reached. Fallback candidates only matter when
the provider has a limit — without one nothing ever saturates.

## Compatibility

- Enoa Harness (DSH) `0.2.3-alpha.4` or newer (`engines.dsh`).
- The Models-page control needs the web profile; the host-side limiting works in any profile that
  streams through `ctx.llm`.

## Limitations

- Limits cover LLM model streams only (`llm/stream`); MCP and subprocess connections are not
  throttled.
- A fallback stream is logged under the provider the agent requested — the session log does not
  record that the wire call went to the fallback provider.
- `fallback-same` matches the exact model id as listed by the target's catalog; a provider
  without a catalog is never a `fallback-same` candidate.
- The UI control appears inside a provider card only when you expand it with **Edit** (the Models
  page does not expose its expanded state to plugins).
- This is a personal bundle: the build commands below point at the enoa source checkout that
  `tsconfig*.json` resolves its type packages from.

## Development

Build both halves (compiled output lives in `lib/`):

```sh
# from the enoa source checkout named by tsconfig paths
/home/lebenoa/Projects/enoa-harness/node_modules/.bin/tsc -p tsconfig.json         # host half → lib/index.js
/home/lebenoa/Projects/enoa-harness/node_modules/.bin/tsc -p tsconfig.client.json  # browser half → lib/client.js
```

Test the compiled host half (staged inside the enoa checkout so `@deepseek-ai/*` imports resolve):

```sh
cp -r lib test /home/lebenoa/Projects/enoa-harness/apps/cli/.throttle-stage/
node /home/lebenoa/Projects/enoa-harness/apps/cli/.throttle-stage/test/throttle.test.mjs
rm -rf /home/lebenoa/Projects/enoa-harness/apps/cli/.throttle-stage
```

After rebuilding, recompose the profile (Plugins → toggle the row, or `set_plugin`) so the loader
picks up the new `lib/`.

## License

Private bundle (`private: true`, `@local` scope) — not published; no license granted.