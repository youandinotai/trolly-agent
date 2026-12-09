// The Locker catalog — OUR closet. Every color is our own; nothing here
// matches any other platform's palette or store art.

import type { LockerItem, LockerKind, LockerSlot } from './locker.js';

export interface LockerCatalogEntry {
  id: string;
  name: string;
  kind: LockerKind;
  slot: LockerSlot;
  primaryColor: string;
  secondaryColor: string;
  tags: string[];
}

/** The Locker palette. Original hex colors, chosen for this closet alone. */
export const LOCKER_PALETTE = {
  ember: '#ff5a36',
  coal: '#1c1f26',
  frost: '#9fd8ef',
  moss: '#5f8f5b',
  plum: '#7a4b8f',
  sand: '#e7c98f',
  steel: '#5b6b7d',
  cream: '#f2ead8',
  rose: '#e87f9d',
  ink: '#2a2e3a',
  copper: '#c97a3d',
  jade: '#3f8f7f',
} as const;

/** Original closet. Every piece is our own design, two colors each. */
export const LOCKER_CATALOG: LockerCatalogEntry[] = [
  { id: 'locker-beanie', name: 'Ember beanie', kind: 'garment', slot: 'head', primaryColor: LOCKER_PALETTE.ember, secondaryColor: LOCKER_PALETTE.coal, tags: ['warm', 'casual'] },
  { id: 'locker-cap', name: 'Frost cap', kind: 'garment', slot: 'head', primaryColor: LOCKER_PALETTE.frost, secondaryColor: LOCKER_PALETTE.ink, tags: ['sun', 'casual'] },
  { id: 'locker-hood', name: 'Moss hood', kind: 'garment', slot: 'head', primaryColor: LOCKER_PALETTE.moss, secondaryColor: LOCKER_PALETTE.cream, tags: ['rain', 'outdoor'] },
  { id: 'locker-scarf', name: 'Plum scarf', kind: 'accessory', slot: 'neck', primaryColor: LOCKER_PALETTE.plum, secondaryColor: LOCKER_PALETTE.sand, tags: ['warm', 'soft'] },
  { id: 'locker-chain', name: 'Copper chain', kind: 'accessory', slot: 'neck', primaryColor: LOCKER_PALETTE.copper, secondaryColor: LOCKER_PALETTE.coal, tags: ['shine', 'night'] },
  { id: 'locker-tee', name: 'Cream tee', kind: 'garment', slot: 'torso', primaryColor: LOCKER_PALETTE.cream, secondaryColor: LOCKER_PALETTE.moss, tags: ['soft', 'day'] },
  { id: 'locker-hoodie', name: 'Steel hoodie', kind: 'garment', slot: 'torso', primaryColor: LOCKER_PALETTE.steel, secondaryColor: LOCKER_PALETTE.ink, tags: ['warm', 'street'] },
  { id: 'locker-vest', name: 'Jade vest', kind: 'garment', slot: 'torso', primaryColor: LOCKER_PALETTE.jade, secondaryColor: LOCKER_PALETTE.cream, tags: ['layer', 'outdoor'] },
  { id: 'locker-dress', name: 'Rose day dress', kind: 'garment', slot: 'torso', primaryColor: LOCKER_PALETTE.rose, secondaryColor: LOCKER_PALETTE.sand, tags: ['soft', 'day'] },
  { id: 'locker-gloves', name: 'Coal gloves', kind: 'garment', slot: 'arms', primaryColor: LOCKER_PALETTE.coal, secondaryColor: LOCKER_PALETTE.frost, tags: ['warm', 'winter'] },
  { id: 'locker-bracelet', name: 'Ember bracelet', kind: 'accessory', slot: 'hand', primaryColor: LOCKER_PALETTE.ember, secondaryColor: LOCKER_PALETTE.copper, tags: ['shine'] },
  { id: 'locker-pants', name: 'Ink slacks', kind: 'garment', slot: 'legs', primaryColor: LOCKER_PALETTE.ink, secondaryColor: LOCKER_PALETTE.steel, tags: ['sharp', 'day'] },
  { id: 'locker-shorts', name: 'Sand shorts', kind: 'garment', slot: 'legs', primaryColor: LOCKER_PALETTE.sand, secondaryColor: LOCKER_PALETTE.cream, tags: ['sun', 'casual'] },
  { id: 'locker-boots', name: 'Coal boots', kind: 'garment', slot: 'feet', primaryColor: LOCKER_PALETTE.coal, secondaryColor: LOCKER_PALETTE.copper, tags: ['winter', 'street'] },
  { id: 'locker-sneakers', name: 'Frost sneakers', kind: 'garment', slot: 'feet', primaryColor: LOCKER_PALETTE.frost, secondaryColor: LOCKER_PALETTE.cream, tags: ['sun', 'street'] },
  { id: 'locker-satchel', name: 'Moss satchel', kind: 'carried', slot: 'back', primaryColor: LOCKER_PALETTE.moss, secondaryColor: LOCKER_PALETTE.coal, tags: ['travel', 'day'] },
  { id: 'locker-lantern', name: 'Copper lantern', kind: 'carried', slot: 'hand', primaryColor: LOCKER_PALETTE.copper, secondaryColor: LOCKER_PALETTE.ember, tags: ['night', 'travel'] },
  { id: 'locker-coat', name: 'Plum long coat', kind: 'garment', slot: 'torso', primaryColor: LOCKER_PALETTE.plum, secondaryColor: LOCKER_PALETTE.coal, tags: ['winter', 'sharp'] },
  { id: 'locker-beret', name: 'Rose beret', kind: 'garment', slot: 'head', primaryColor: LOCKER_PALETTE.rose, secondaryColor: LOCKER_PALETTE.cream, tags: ['soft', 'day'] },
  { id: 'locker-shawl', name: 'Frost shawl', kind: 'accessory', slot: 'neck', primaryColor: LOCKER_PALETTE.frost, secondaryColor: LOCKER_PALETTE.sand, tags: ['layer', 'soft'] },
  { id: 'locker-mitts', name: 'Ember mitts', kind: 'garment', slot: 'arms', primaryColor: LOCKER_PALETTE.ember, secondaryColor: LOCKER_PALETTE.coal, tags: ['winter', 'warm'] },
  { id: 'locker-skirt', name: 'Jade skirt', kind: 'garment', slot: 'legs', primaryColor: LOCKER_PALETTE.jade, secondaryColor: LOCKER_PALETTE.ink, tags: ['day', 'soft'] },
  { id: 'locker-sandals', name: 'Sand sandals', kind: 'garment', slot: 'feet', primaryColor: LOCKER_PALETTE.sand, secondaryColor: LOCKER_PALETTE.copper, tags: ['sun', 'light'] },
  { id: 'locker-pack', name: 'Steel day pack', kind: 'carried', slot: 'back', primaryColor: LOCKER_PALETTE.steel, secondaryColor: LOCKER_PALETTE.ember, tags: ['travel', 'street'] },
];

export function catalogItem(entry: LockerCatalogEntry): LockerItem {
  return {
    id: entry.id,
    name: entry.name,
    kind: entry.kind,
    slot: entry.slot,
    primaryColor: entry.primaryColor,
    secondaryColor: entry.secondaryColor,
    condition: 'new',
    tags: [...entry.tags],
    notes: '',
    source: 'original',
    archived: false,
  };
}

export function lockerCatalogItems(): LockerItem[] {
  return LOCKER_CATALOG.map(catalogItem);
}
