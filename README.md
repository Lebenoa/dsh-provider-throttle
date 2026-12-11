# Provider connection throttle

A DSH host plugin that lets you choose how many concurrent connections
(model streams) each LLM provider may have in flight. Different providers
allow different concurrency, so the limit is configurable per provider.

## How it works

Every model call — agent steps, session-title generation, compaction
summaries — streams through `ctx.llm.stream()`, which dispatches the
`llm/stream` waterfall event. This plugin wraps that waterfall with a
per-provider semaphore:

- a stream that fits under its provider's limit opens immediately;
- a stream beyond the limit waits in a FIFO queue until an earlier stream
  on the **same provider** ends;
- a wait observes the request's `AbortSignal`: cancelling it removes the
  wait instead of stalling the queue.

`0` (as a provider limit or as `defaultLimit`) leaves a provider unlimited —
the plugin does not change behavior for providers you did not configure.

## Configuration

Edit the `provider-throttle` plugin row in the profile's
`cordis.patch.yml` (or via the Settings UI):

```yaml
- id: provider-throttle
  name: '@local/dsh-provider-throttle'
  config:
    defaultLimit: 0      # applied to providers without an explicit limit; 0 = unlimited
    limits:
      deepseek-official: 2
      lebenoa: 1
```

Limits are keyed by **provider route id** — the exact strings passed as
`options.provider` to `ctx.llm.stream()`. At activation the plugin logs
the routes currently registered, for example:

```
provider routes (use these ids in limits): deepseek-official, lebenoa, basalt, freeinference
```

### Settings → Models

The bundle's browser half adds a **Concurrent connections** control to
every provider card on the Models settings page. The control sits right
above the API key section and appears when you expand a provider's card
with **Edit** (hidden while the card is collapsed). It shows the
provider's effective limit (its stored value, or `defaultLimit` when
none) in a segmented **− / number / +** stepper styled after the Models
page's own controls; **+**/**−** commit immediately, typing commits on
Enter or blur, **0** means unlimited, and a **Custom** chip with a
**Reset** action marks providers that have an explicit limit. Changes
land in the profile patch through the settings Remote and apply in place
via the volatile config fields, so the Host picks them up on the next
request without a plugin restart.

## Build

The bundle ships compiled output in `lib/`, built from TypeScript in
`src/` (the Host half `lib/index.js` plus the browser half
`lib/client.js`). It is a personal local bundle, so compilation resolves
the DSH type packages through the absolute `paths` in `tsconfig.json`
(pointing at the enoa source checkout used to build it). To rebuild:

```sh
/home/lebenoa/Projects/enoa-harness/node_modules/.bin/tsc -p tsconfig.json
/home/lebenoa/Projects/enoa-harness/node_modules/.bin/tsc -p tsconfig.client.json
```

After rebuilding, recompose the profile (Plugins → toggle the row, or
`set_plugin` enabled) so the loader picks up the new `lib/index.js`.

## Test

`test/throttle.test.mjs` drives the **compiled** bundle against a mock
`llm/stream` waterfall and asserts the semantics:

- a provider capped at 1 serializes streams — the second starts only when
  the first ends;
- unlimited providers pass through with no queueing;
- cancelling a waiting stream rejects promptly and does not stall the
  queue;
- queued streams drain in FIFO order;
- limits apply per provider route, not globally.

The test imports only `lib/index.js` plus its runtime dependency
`@deepseek-ai/schemastery`, which resolves from the enoa install. Running
it therefore stages a copy inside the source checkout used to build the
bundle:

```sh
cp -r lib test /home/lebenoa/Projects/enoa-harness/apps/cli/.throttle-stage/
node /home/lebenoa/Projects/enoa-harness/apps/cli/.throttle-stage/test/throttle.test.mjs
rm -rf /home/lebenoa/Projects/enoa-harness/apps/cli/.throttle-stage
```

## Install

In the Harness GUI: **Plugins** → **Add plugin** and choose this
directory, or install it with `install_bundle` targeting the absolute
package directory.

## Files

- `src/index.ts` — Host half source; exports `apply`, `inject`, and `Config`.
- `src/client.ts` — browser half source (module-loader script); registers the
  Models-page control through the `settings.models.provider-card` seat.
- `lib/` — compiled output (what the loader runs).
- `cordis.patch.yml` — inserts the `provider-throttle` plugin row.
- `locale/en.json`, `locale/th.json` — display metadata.
- `icon.svg` — plugin icon.