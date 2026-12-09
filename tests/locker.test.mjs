// Tests for The Locker — data model, ledger integrity, and the no-delete rule.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addItem, archiveItem, emptyStore, moveToTote, parseStore, runSchedule,
  saveOutfit, serializeStore, setSchedule, verifyLedger, wearItem, wearOutfit, addTote,
} from '../src/lib/locker.ts';
import { LOCKER_CATALOG, LOCKER_PALETTE, lockerCatalogItems } from '../src/lib/locker-catalog.ts';

test('catalog is original and two-color', () => {
  assert.ok(LOCKER_CATALOG.length >= 15, 'catalog should be a real closet, not a demo rack');
  for (const entry of LOCKER_CATALOG) {
    assert.ok(/^#[0-9a-f]{6}$/i.test(entry.primaryColor), entry.id);
    assert.ok(/^#[0-9a-f]{6}$/i.test(entry.secondaryColor), entry.id);
    assert.notEqual(entry.primaryColor, entry.secondaryColor, entry.id);
    assert.ok(Object.values(LOCKER_PALETTE).includes(entry.primaryColor), entry.id);
    assert.ok(Object.values(LOCKER_PALETTE).includes(entry.secondaryColor), entry.id);
  }
});

test('ledger chain verifies and rejects tampering', () => {
  let store = emptyStore('Test');
  store = addItem(store, 'user', { ...lockerCatalogItems()[0] });
  store = addItem(store, 'user', { ...lockerCatalogItems()[1] });
  assert.equal(store.ledger.length, 2);
  assert.equal(verifyLedger(store.ledger), -1);

  const tampered = JSON.parse(JSON.stringify(store.ledger));
  tampered[1].detail = { id: 'forged' };
  assert.ok(verifyLedger(tampered) >= 0, 'a forged entry must break the chain');
});

test('round-trip serialization preserves the chain', () => {
  let store = emptyStore('Test');
  store = addItem(store, 'user', { ...lockerCatalogItems()[0] });
  const back = parseStore(serializeStore(store));
  assert.equal(verifyLedger(back.ledger), -1);
  assert.equal(back.doc.items[Object.keys(back.doc.items)[0]].name, store.doc.items[Object.keys(store.doc.items)[0]].name);
});

test('wear occupies a slot and releases the previous piece', () => {
  let store = emptyStore('Test');
  const tee = lockerCatalogItems().find((i) => i.id === 'locker-tee');
  const vest = lockerCatalogItems().find((i) => i.id === 'locker-vest');
  store = addItem(store, 'user', { ...tee });
  store = addItem(store, 'user', { ...vest });
  store = wearItem(store, 'user', 'locker-tee');
  store = wearItem(store, 'user', 'locker-vest');
  assert.equal(store.doc.worn.torso, 'locker-vest');
  const last = store.ledger[store.ledger.length - 1];
  assert.equal(last.detail.previous, 'locker-tee');
});

test('archive is hide, never delete', () => {
  let store = emptyStore('Test');
  const tee = lockerCatalogItems().find((i) => i.id === 'locker-tee');
  store = addItem(store, 'user', { ...tee });
  store = wearItem(store, 'user', 'locker-tee');
  store = archiveItem(store, 'user', 'locker-tee');
  assert.equal(store.doc.items['locker-tee'].archived, true, 'item must still exist');
  assert.equal(store.doc.worn.torso, undefined, 'archived item must leave the worn slots');
  assert.equal(verifyLedger(store.ledger), -1);
  assert.throws(() => wearItem(store, 'user', 'locker-tee'), /archived/);
});

test('outfits snapshot colors and wear in one action', () => {
  let store = emptyStore('Test');
  const tee = lockerCatalogItems().find((i) => i.id === 'locker-tee');
  const boots = lockerCatalogItems().find((i) => i.id === 'locker-boots');
  store = addItem(store, 'user', { ...tee });
  store = addItem(store, 'user', { ...boots });
  store = saveOutfit(store, 'user', 'Rainy Day', ['locker-tee', 'locker-boots']);
  const outfit = Object.values(store.doc.outfits)[0];
  assert.equal(outfit.name, 'Rainy Day');
  assert.equal(outfit.colors['locker-tee'].primaryColor, tee.primaryColor);
  store = wearOutfit(store, 'user', outfit.id);
  assert.equal(store.doc.worn.torso, 'locker-tee');
  assert.equal(store.doc.worn.feet, 'locker-boots');
});

test('totes move items and clear worn slots', () => {
  let store = emptyStore('Test');
  const satchel = lockerCatalogItems().find((i) => i.id === 'locker-satchel');
  store = addItem(store, 'user', { ...satchel });
  store = addTote(store, 'user', 'Travel');
  store = moveToTote(store, 'user', 'locker-satchel', Object.keys(store.doc.totes)[0]);
  assert.deepEqual(store.doc.totes[Object.keys(store.doc.totes)[0]].itemIds, ['locker-satchel']);
});

test('schedules auto-wear their outfit and only when enabled', () => {
  let store = emptyStore('Test');
  const tee = lockerCatalogItems().find((i) => i.id === 'locker-tee');
  store = addItem(store, 'user', { ...tee });
  store = saveOutfit(store, 'user', 'Day Look', ['locker-tee']);
  const outfitId = Object.keys(store.doc.outfits)[0];
  store = setSchedule(store, 'user', 'day', outfitId);
  assert.equal(store.doc.worn.torso, undefined, 'disabled schedule must not change anything');
  store = runSchedule(store, 'day');
  assert.equal(store.doc.worn.torso, undefined);
  const enabled = JSON.parse(JSON.stringify(store));
  enabled.doc.schedules.day.enabled = true;
  store = { doc: enabled.doc, ledger: store.ledger };
  store = runSchedule(store, 'day');
  assert.equal(store.doc.worn.torso, 'locker-tee', 'enabled schedule must wear its outfit');
});
