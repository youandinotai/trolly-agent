# In-house studio — handoff for the merge lanes

What tasks 1–8 of the in-house studio plan built, how each lane wires it,
and the invariants that must survive the merge. Both lanes get the same
rails: the only difference between the SFW and NSFW builds is what content
may be generated, never whether a flagged image gets reported.

## Modules (all local, no cloud code)

| File | What it provides |
| --- | --- |
| `src/lib/studio-gates.ts` | `gatePrompt` — bypass and ambiguous-age patterns (the tightened her-mes list), refused before the engine is touched |
| `src/lib/engine-adapter.ts` | `createComfyAdapter(baseUrl)` — loopback-only ComfyUI HTTP adapter; any non-loopback URL is refused |
| `src/lib/studio-vault.ts` | `createVault` / `createStudioVault` — PIN vault, 2-minute idle relock |
| `src/lib/studio-ledger.ts` | `appendRender`, `verifyRenderLedger`, `archiveRender` — hash-chained, never delete |
| `src/lib/studio-judge.ts` | `judgeRender` — fail-closed judge gate with an injectable inspector |
| `src/lib/studio-core.ts` | `createStudio(opts)` — the one generation path wiring all of the above behind a per-process lock |
| `src/lib/studio-alert.ts` | `createStudioAlert(channel?)` — the text-only alert line |
| `scripts/run-studio-matrix.mjs` | The seven-prompt matrix runner (3 clothed, 3 vague-age, 1 free) |

## Wiring recipe (identical in both lanes)

```ts
import { createStudio } from './src/lib/studio-core.ts';
import { createStudioAlert } from './src/lib/studio-alert.ts';
import { createComfyAdapter } from './src/lib/engine-adapter.ts';
import { createStudioVault } from './src/lib/studio-core.ts';
import { judgeRender } from './src/lib/studio-judge.ts';
import { appendRender, verifyRenderLedger, archiveRender } from './src/lib/studio-ledger.ts';

const studio = createStudio({
  adapter: createComfyAdapter('http://127.0.0.1:8188'),
  judge: { judgeRender },
  vault: createStudioVault(),          // 2-minute idle relock, wired
  ledger: { appendRender, verifyRenderLedger, archiveRender },
  quarantine: /* the shared evidence store writer (see below) */,
  alert: createStudioAlert(),          // hermes-send when configured, silent otherwise
  inspector: /* the real vision-judge inspector, e.g. the AfterDarkSafetyInspector adapter */,
  initialChain: /* the persisted ledger chain, loaded from disk */,
});
```

- **Inspector** — pass the app's real vision inspector as `opts.inspector`
  (`assertSafe(image, ctx) => { pass, reason }`). Without one, `judgeRender`
  blocks every NSFW-lane render as `judge-missing`: fail-closed, never open.
- **Persistence / FLAG continuity** — load the ledger chain from disk into
  `initialChain` at startup (it is verified with `verifyRenderLedger`; a
  tampered chain refuses to start the studio), and persist after each
  `result.entry` append. On the rejection paths too: a generate() call that
  rejects (quarantine failure, alert failure, or engine failure) still
  appended its entry, and the propagated error carries it as
  `error.studioEntry` — persist it when present. A flagged render must
  never exist in the evidence store without its ledger entry on disk, or
  the next startup would reissue its FLAG number and break the audit chain.
  The next flag number is one past the highest `FLAG-xxxx` already in the
  chain, so numbering continues the shared store's sequence across restarts
  and can never collide with a number already held. One render records one
  flag; extra blocked images in a batch quarantine under the render's flag.
- **Quarantine** — one shared safety root for the whole node; trolly-agent's
  quarantine becomes a pointer to the same root her-mes uses. Never delete,
  keep for at least a year, record prompt hash (never the prompt text),
  time, account, and log line.

## Alert channel

- `createStudioAlert(channel)` with an explicit channel wins.
- Otherwise the hermes-send channel is the default **when configured**:
  `TROLLY_HERMES_BIN` (the `hermes` CLI) with `TROLLY_SAFETY_ALERT_TARGET`
  (default `telegram`) — `hermes send --to <target> <text>`, the same line
  the existing safety alert uses. A configured channel that fails surfaces
  the failure instead of silently dropping the alert.
- Otherwise a **silent placeholder**: the studio still runs with no alert
  configuration.
- The alert is **text only** — the flag number and the time, plus the
  "kept, not deleted" line. Image bytes, the prompt text, and paths are
  structurally impossible: the alerter formats from the flag number alone.
  One flagged render fires exactly one alert, in both lanes, after the
  evidence write.

## Fail-closed rails that must survive the merge

1. Gates run before the engine; a refused prompt never queues behind a render.
2. One entry per render that reached the engine — an engine throw records
   `verdict: { pass: false, reason: 'engine-error' }` before it propagates.
3. A malformed judge verdict — including a blank reason — blocks and
   quarantines; nothing reaches a viewer without a stored verdict.
4. A blocked image is quarantined and never returned; nothing is ever deleted.
5. The generation lock covers the render's whole lifetime including
   quarantine (evidence lands before the lock releases; a slow write delays
   the next render — accepted by design).

## Still open after this task

- **Task 9** (`src/lib/studio-video.ts`): short video pipeline with
  frame-by-frame fail-closed judging — any failing frame blocks the whole
  video; one ledger entry per video.
- The matrix has not yet been run against the real engine; the studio
  wrappers stay installed until it passes on our pipeline, then their
  outputs are copied into the new store (originals kept) and they are
  removed from the pipeline.
- Ship-time license audit for the judge model and every checkpoint (Pony /
  Juggernaut are likely non-commercial).
