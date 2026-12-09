// The Locker — our own wardrobe system for the avatar.
// Local-first data model with an append-only hash-chained ledger.
// Nothing here is ever deleted: archive means hidden from active use, kept forever.

import { newId, sha256 as sha256Hex } from './locker-hash.ts';

export type LockerKind = 'garment' | 'accessory' | 'carried';
export type LockerSlot = 'head' | 'neck' | 'torso' | 'arms' | 'legs' | 'feet' | 'back' | 'hand';
export type LockerCondition = 'new' | 'good' | 'worn';
export type LockerSource = 'original' | 'made' | 'added';
export type LockerActor = 'user' | 'schedule';

export interface LockerItem {
  id: string;
  name: string;
  kind: LockerKind;
  slot: LockerSlot;
  /** Every item carries two of OUR colors — never another platform's palette. */
  primaryColor: string;
  secondaryColor: string;
  condition: LockerCondition;
  tags: string[];
  notes: string;
  source: LockerSource;
  archived: boolean;
}

export interface LockerOutfit {
  id: string;
  name: string;
  itemIds: string[];
  /** Snapshot of the colors at save time, so a look never silently changes. */
  colors: Record<string, { primaryColor: string; secondaryColor: string }>;
}

export interface LockerTote {
  id: string;
  name: string;
  itemIds: string[];
  archived: boolean;
}

export interface LockerSchedule {
  id: string;
  name: 'morning' | 'day' | 'evening' | 'rest';
  outfitId: string | null;
  enabled: boolean;
}

export interface LockerDoc {
  version: 1;
  characterName: string;
  items: Record<string, LockerItem>;
  outfits: Record<string, LockerOutfit>;
  totes: Record<string, LockerTote>;
  schedules: Record<string, LockerSchedule>;
  /** Currently worn slots. Slot name to item id. Empty slots are absent. */
  worn: Record<LockerSlot, string>;
}

export interface LedgerEntry {
  index: number;
  at: string;
  actor: LockerActor;
  action: string;
  detail: Record<string, unknown>;
  prevHash: string;
  hash: string;
}

export const LOCKER_SLOTS: LockerSlot[] = ['head', 'neck', 'torso', 'arms', 'legs', 'feet', 'back', 'hand'];
export const LOCKER_SCHEDULE_NAMES: LockerSchedule['name'][] = ['morning', 'day', 'evening', 'rest'];

/** Rendering bridge: our slots onto the existing geometry categories. */
export function slotToGarmentCategory(slot: LockerSlot): 'hat' | 'top' | 'dress' | 'bikini' | 'underwear' | 'shoes' | null {
  switch (slot) {
    case 'head': return 'hat';
    case 'neck': return 'top';
    case 'torso': return 'top';
    case 'arms': return 'top';
    case 'legs': return 'dress';
    case 'feet': return 'shoes';
    case 'back': return null;
    case 'hand': return null;
  }
}

export function emptyLocker(characterName: string): LockerDoc {
  return {
    version: 1,
    characterName,
    items: {},
    outfits: {},
    totes: {},
    schedules: Object.fromEntries(LOCKER_SCHEDULE_NAMES.map((name) => [name, { id: `schedule-${name}`, name, outfitId: null, enabled: false }])),
    worn: {} as Record<LockerSlot, string>,
  };
}

/**
 * The ledger digest. Byte-identical to Node's crypto digest, but portable:
 * the renderer and Electron main must produce the same chain.
 */
export function sha256(text: string): string {
  return sha256Hex(text);
}

function entryBody(entry: Omit<LedgerEntry, 'hash'>): string {
  return JSON.stringify([entry.index, entry.at, entry.actor, entry.action, entry.detail, entry.prevHash]);
}

export function appendLedger(chain: LedgerEntry[], entry: { actor: LockerActor; action: string; detail: Record<string, unknown> }, at = new Date().toISOString()): LedgerEntry[] {
  const prev = chain.length > 0 ? chain[chain.length - 1] : null;
  const prevHash = prev?.hash ?? 'genesis';
  const next: LedgerEntry = {
    index: chain.length,
    at,
    actor: entry.actor,
    action: entry.action,
    detail: entry.detail,
    prevHash,
    hash: '',
  };
  next.hash = sha256(entryBody(next));
  return [...chain, next];
}

/** Recomputes every hash. Returns the index of the first broken link, or -1 when intact. */
export function verifyLedger(chain: LedgerEntry[]): number {
  for (let i = 0; i < chain.length; i++) {
    const expectedPrev = i === 0 ? 'genesis' : chain[i - 1].hash;
    if (chain[i].prevHash !== expectedPrev) return i;
    if (chain[i].hash !== sha256(entryBody(chain[i]))) return i;
  }
  return -1;
}

export interface LockerStore {
  doc: LockerDoc;
  ledger: LedgerEntry[];
}

export function emptyStore(characterName: string): LockerStore {
  return { doc: emptyLocker(characterName), ledger: [] };
}

function cloneDoc(doc: LockerDoc): LockerDoc {
  return JSON.parse(JSON.stringify(doc)) as LockerDoc;
}

export interface NewLockerItem {
  /** Stable id when the closet defines it (catalog entries); generated when absent. */
  id?: string;
  name: string;
  kind: LockerKind;
  slot: LockerSlot;
  primaryColor: string;
  secondaryColor: string;
  condition: LockerCondition;
  tags: string[];
  notes: string;
  source: LockerSource;
}

function validItemId(store: LockerStore, id: string): boolean {
  return typeof store.doc.items[id] !== 'undefined' && store.doc.items[id] !== null;
}

function mutate(store: LockerStore, actor: LockerActor, action: string, detail: Record<string, unknown>, apply: (doc: LockerDoc) => void): LockerStore {
  const doc = cloneDoc(store.doc);
  apply(doc);
  return { doc, ledger: appendLedger(store.ledger, { actor, action, detail }) };
}

export function addItem(store: LockerStore, actor: LockerActor, item: NewLockerItem): LockerStore {
  const id = item.id ?? newId();
  const { id: _omit, ...rest } = item;
  return mutate(store, actor, 'item_add', { id, name: item.name, slot: item.slot }, (doc) => {
    doc.items[id] = { id, ...rest, archived: false };
  });
}

export function editItem(store: LockerStore, actor: LockerActor, id: string, patch: Partial<Omit<LockerItem, 'id'>>): LockerStore {
  if (!validItemId(store, id)) throw new Error(`unknown item: ${id}`);
  return mutate(store, actor, 'item_edit', { id, patch }, (doc) => {
    doc.items[id] = { ...doc.items[id], ...patch, id };
  });
}

/** Archive never deletes: the item leaves the active closet but stays in the doc and the ledger. */
export function archiveItem(store: LockerStore, actor: LockerActor, id: string): LockerStore {
  if (!validItemId(store, id)) throw new Error(`unknown item: ${id}`);
  return mutate(store, actor, 'item_archive', { id }, (doc) => {
    doc.items[id].archived = true;
    for (const slot of Object.keys(doc.worn) as LockerSlot[]) {
      if (doc.worn[slot] === id) delete doc.worn[slot];
    }
  });
}

/** Wear one item into its slot. A slot that is already occupied releases the old piece first. */
export function wearItem(store: LockerStore, actor: LockerActor, id: string): LockerStore {
  const item = store.doc.items[id];
  if (!item) throw new Error(`unknown item: ${id}`);
  if (item.archived) throw new Error(`item is archived: ${id}`);
  const previous = store.doc.worn[item.slot] ?? null;
  return mutate(store, actor, 'item_wear', { id, slot: item.slot, previous }, (doc) => {
    doc.worn[item.slot] = id;
  });
}

export function unwearSlot(store: LockerStore, actor: LockerActor, slot: LockerSlot): LockerStore {
  const previous = store.doc.worn[slot] ?? null;
  return mutate(store, actor, 'item_unwear', { slot, previous }, (doc) => {
    delete doc.worn[slot];
  });
}

export function saveOutfit(store: LockerStore, actor: LockerActor, name: string, itemIds: string[]): LockerStore {
  for (const id of itemIds) if (!validItemId(store, id)) throw new Error(`unknown item: ${id}`);
  const colors: LockerOutfit['colors'] = {};
  for (const id of itemIds) {
    colors[id] = { primaryColor: store.doc.items[id].primaryColor, secondaryColor: store.doc.items[id].secondaryColor };
  }
  const id = newId();
  return mutate(store, actor, 'outfit_save', { id, name }, (doc) => {
    doc.outfits[id] = { id, name, itemIds: [...itemIds], colors };
  });
}

export function wearOutfit(store: LockerStore, actor: LockerActor, outfitId: string): LockerStore {
  const outfit = store.doc.outfits[outfitId];
  if (!outfit) throw new Error(`unknown outfit: ${outfitId}`);
  return mutate(store, actor, 'outfit_wear', { outfitId, wornBefore: { ...store.doc.worn } }, (doc) => {
    doc.worn = {} as Record<LockerSlot, string>;
    for (const id of outfit.itemIds) {
      const item = doc.items[id];
      if (item && !item.archived) doc.worn[item.slot] = id;
    }
  });
}

export function addTote(store: LockerStore, actor: LockerActor, name: string): LockerStore {
  const id = newId();
  return mutate(store, actor, 'tote_add', { id, name }, (doc) => {
    doc.totes[id] = { id, name, itemIds: [], archived: false };
  });
}

export function moveToTote(store: LockerStore, actor: LockerActor, itemId: string, toteId: string): LockerStore {
  if (!validItemId(store, itemId)) throw new Error(`unknown item: ${itemId}`);
  const tote = store.doc.totes[toteId];
  if (!tote || tote.archived) throw new Error(`unknown tote: ${toteId}`);
  return mutate(store, actor, 'tote_move', { itemId, toteId }, (doc) => {
    for (const other of Object.values(doc.totes)) {
      other.itemIds = other.itemIds.filter((id) => id !== itemId);
    }
    doc.totes[toteId].itemIds.push(itemId);
    for (const slot of Object.keys(doc.worn) as LockerSlot[]) {
      if (doc.worn[slot] === itemId) delete doc.worn[slot];
    }
  });
}

export function setSchedule(store: LockerStore, actor: LockerActor, name: LockerSchedule['name'], outfitId: string | null): LockerStore {
  const schedule = store.doc.schedules[name];
  if (!schedule) throw new Error(`unknown schedule: ${name}`);
  if (outfitId !== null && !store.doc.outfits[outfitId]) throw new Error(`unknown outfit: ${outfitId}`);
  return mutate(store, actor, 'schedule_set', { name, outfitId, previous: schedule.outfitId }, (doc) => {
    doc.schedules[name].outfitId = outfitId;
  });
}

export function runSchedule(store: LockerStore, name: LockerSchedule['name']): LockerStore {
  const schedule = store.doc.schedules[name];
  if (!schedule) throw new Error(`unknown schedule: ${name}`);
  if (!schedule.enabled || !schedule.outfitId) return store;
  return wearOutfit(store, 'schedule', schedule.outfitId);
}

export function serializeStore(store: LockerStore): string {
  return JSON.stringify({ doc: store.doc, ledger: store.ledger }, null, 2);
}

export function parseStore(text: string): LockerStore {
  const parsed = JSON.parse(text) as { doc: LockerDoc; ledger: LedgerEntry[] };
  const broken = verifyLedger(parsed.ledger);
  if (broken >= 0) throw new Error(`ledger chain broken at entry ${broken}`);
  return parsed;
}
