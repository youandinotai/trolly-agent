# The Locker — handoff notes for the merge lanes

Branch: locker-remake. The Locker is now MOUNTED in the Studio.

## What this branch adds

Original work:

- src/lib/locker.ts — local-first wardrobe data model. Items, slots, outfits,
  totes, schedules, and an append-only hash-chained ledger. Archive is hide,
  never delete; the ledger verifies itself and rejects tampering.
- src/lib/locker-catalog.ts — an original two-color catalog (24 pieces) on an
  original 12-color palette. Nothing borrowed from any store or platform.
- src/lib/locker-preview-gate.ts — fail-closed preview judging for wardrobe
  renders. Clean lane passes through; adult lane REQUIRES a vision judge and
  blocks on any judge error, throw, or absence. Adapter for the existing
  AfterDarkSafetyInspector included.
- src/components/LockerPanel.vue — the panel, with our own layout, header,
  footer, and palette. Now mounted as a Studio tab.
- tests/locker.test.mjs — 8 tests: model, ledger, wear, archive-never-delete,
  outfits, totes, schedules.
- tests/locker-preview-gate.test.mjs — 6 tests: lane behavior and fail-closed
  cases.

## The mount

- **Tab.** "Locker" sits next to "Wardrobe" in the Studio. The parametric
  Wardrobe tab is untouched and still dresses the avatar.
- **Persistence.** electron/main/locker-store.ts keeps one JSON file per
  character under the app's local data directory (`<userData>/data/locker`).
  The store refuses a directory inside the source tree. Every load runs
  parseStore, so the ledger chain is verified; a tampered file is reported
  and left exactly as it is, never overwritten and never deleted.
- **IPC.** `trolly:locker:read`, `trolly:locker:write`, and
  `trolly:locker:judge-preview` (electron/main/locker-ipc.ts), exposed
  through the preload as `window.trolly.locker`.
- **Avatar.** src/lib/locker-avatar.ts maps worn slots onto the existing
  GarmentCategory through slotToGarmentCategory, takes the item's
  primaryColor, and calls the existing AvatarStage applyGarment path. One
  garment per category; the torso outranks the arms and the neck.
- **Judge.** The adult lane renders the look, sends it to the real
  AfterDarkSafetyInspector through judgeFromInspector, and keeps the look on
  the avatar only if the judge clears it. A refused look falls back to the
  last cleared one. The clean lane needs no judge.
- **Digest.** src/lib/locker-hash.ts is a portable SHA-256 so the renderer
  and Electron main produce the same chain. A test pins it byte-for-byte
  against node:crypto.

## What the lanes should check before merging

1. npm run typecheck (full repo — electron config and vue-tsc both).
2. node --test tests/ (the whole suite passes).
3. node scripts/smoke-locker.mjs against a live instance: it wears a piece
   and proves the wardrobe landed on local disk, outside the source tree,
   with an intact ledger, and came back after a reload.

## Doctrine compliance

- Make-it-yours board: 100 percent.
- All colors and previews: 100 percent original palette.
- Header and footer of the panel: our own.
- New features beyond the old wardrobe: 7 (outfits, ledger, local-first
  storage, judge-gated preview, two-color garments, schedules, totes).

## Never on this branch

- No generated media, no user data, no credentials, no force pushes.
- The working tree's untracked panda-router/ folder is untouched.
