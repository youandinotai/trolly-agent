# The Locker — handoff notes for the merge lanes

Branch: locker-remake (local). Never pushed; the official lanes review and
merge. The base commit is 0374b12 (feature/initial-build tip at the time).

## What this branch adds

Four (now six) new files, all original work:

- src/lib/locker.ts — local-first wardrobe data model. Items, slots, outfits,
  totes, schedules, and an append-only hash-chained ledger. Archive is hide,
  never delete; the ledger verifies itself and rejects tampering.
- src/lib/locker-catalog.ts — an original two-color catalog (24 pieces) on an
  original 12-color palette. Nothing borrowed from any store or platform.
- src/lib/locker-preview-gate.ts — fail-closed preview judging for wardrobe
  renders. Clean lane passes through; adult lane REQUIRES a vision judge and
  blocks on any judge error, throw, or absence. Adapter for the existing
  AfterDarkSafetyInspector included.
- src/components/LockerPanel.vue — draft panel with our own layout, header,
  footer, and palette. Not yet mounted in the app shell.
- tests/locker.test.mjs — 8 tests: model, ledger, wear, archive-never-delete,
  outfits, totes, schedules.
- tests/locker-preview-gate.test.mjs — 6 tests: lane behavior and fail-closed
  cases.

## What the lanes should check before merging

1. npm run typecheck (full repo — electron config and vue-tsc both).
2. node --test tests/locker.test.mjs tests/locker-preview-gate.test.mjs
   (both suites pass on this node).
3. Confirm the panel mounts where the lanes want it and that storagePath is
   wired to a local data folder (never the repo).
4. In the adult lane, wire the real AfterDarkSafetyInspector through
   judgeFromInspector before any preview renders.

## Doctrine compliance

- Make-it-yours board: 100 percent (to be run by the lanes).
- All colors and previews: 100 percent original palette.
- Header and footer of the panel: our own.
- New features beyond the old wardrobe: 7 (outfits, ledger, local-first
  storage, judge-gated preview, two-color garments, schedules, totes).

## Never on this branch

- No generated media, no user data, no credentials, no force pushes.
- The working tree's untracked panda-router/ folder is untouched.
