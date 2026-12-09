// The Locker -> avatar bridge.
//
// The wardrobe engine already knows how to fit a parametric garment to the
// bones. The Locker only has to say WHICH category a worn slot becomes and
// WHICH color it wears. Everything else stays in the existing engine.

import { slotToGarmentCategory, type LockerItem, type LockerSlot } from './locker.ts';
import type { GarmentCategory } from './studio-types.ts';

export interface LockerAvatarGarment {
  /** Stable id so the avatar can remove exactly this piece later. */
  id: string;
  name: string;
  category: GarmentCategory;
  color: string;
  scale: number;
}

/**
 * Slot order decides which piece wins when two slots map to the same
 * geometry. The torso outranks the arms and the neck, so a tee and a scarf
 * do not fight over the same cylinder.
 */
export const LOCKER_SLOT_PRIORITY: LockerSlot[] = [
  'torso', 'arms', 'neck', 'legs', 'head', 'feet', 'back', 'hand',
];

/**
 * Map the worn slots onto the avatar's garment categories.
 *
 * One piece per category: the avatar fits a single garment of each shape, so
 * the highest-priority slot wins. Slots with no geometry (back, hand) are
 * still worn in the Locker; they simply have nothing to render on the body.
 */
export function lockerGarments(
  worn: Partial<Record<LockerSlot, string>>,
  items: Record<string, LockerItem>,
): LockerAvatarGarment[] {
  const chosen = new Map<GarmentCategory, LockerAvatarGarment>();
  for (const slot of LOCKER_SLOT_PRIORITY) {
    const id = worn[slot];
    if (!id) continue;
    const item = items[id];
    if (!item || item.archived) continue;
    const category = slotToGarmentCategory(slot);
    if (!category) continue;
    if (chosen.has(category)) continue;
    chosen.set(category, {
      id: `locker:${item.id}`,
      name: item.name,
      category,
      color: item.primaryColor,
      scale: 1,
    });
  }
  return [...chosen.values()];
}

/** The ids the avatar currently wears from the Locker. */
export function lockerGarmentIds(garments: LockerAvatarGarment[]): string[] {
  return garments.map((garment) => garment.id);
}
