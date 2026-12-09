<script setup lang="ts">
// The Locker — our wardrobe panel. Our own layout, our own palette,
// our own header and footer. Nothing here borrows another app's look.
//
// Persistence goes through the Electron bridge: the store lives on this
// machine, outside the source tree, and never in git. The ledger is verified
// on every load, and nothing is ever deleted.
import { computed, reactive, ref, watch } from 'vue';
import {
  addItem, addTote, archiveItem, emptyStore, moveToTote, saveOutfit,
  setSchedule, unwearSlot, verifyLedger, wearItem, wearOutfit,
  LOCKER_SCHEDULE_NAMES, LOCKER_SLOTS,
  type LockerItem, type LockerSchedule, type LockerSlot, type LockerStore,
} from '../lib/locker';
import { LOCKER_CATALOG, catalogItem } from '../lib/locker-catalog';
import { gatePreview, type PreviewJudge } from '../lib/locker-preview-gate';

const props = withDefaults(defineProps<{
  /** Whose closet this is. One store file per character. */
  characterName?: string;
  /** The lane the app is in. The adult lane requires a passing judge. */
  lane?: 'sfw' | 'nsfw';
  /** Optional file name inside the Locker folder. Defaults to the character. */
  storagePath?: string;
  /** Vision judge for adult-lane previews. Wire the real inspector at mount time. */
  previewJudge?: PreviewJudge | null;
  /** The render to judge. The host supplies the avatar preview bytes. */
  previewImage?: Uint8Array | null;
}>(), {
  characterName: 'Avatar',
  lane: 'sfw',
  storagePath: '',
  previewJudge: null,
  previewImage: null,
});

const emit = defineEmits<{
  /** The worn slots changed. The host dresses the avatar from this. */
  (event: 'worn-change', payload: { worn: Record<LockerSlot, string>; items: Record<string, LockerItem> }): void;
  /** The adult-lane judge cleared or refused the preview. */
  (event: 'preview-verdict', payload: { pass: boolean; reason: string }): void;
}>();

const store = reactive<LockerStore>(emptyStore(props.characterName));
const ledgerOpen = ref(false);
const outfitName = ref('');
const toteName = ref('');
const activeSchedule = ref<LockerSchedule['name']>(LOCKER_SCHEDULE_NAMES[0]);
const message = ref('');
const previewGate = ref(props.lane === 'nsfw'
  ? 'the local judge must clear this preview before it is shown'
  : 'clean lane: no visual judge required');
/** In the adult lane nothing is shown until the judge clears it. */
const previewApproved = ref(props.lane !== 'nsfw');
const storagePath = ref(props.storagePath);
const busy = ref(false);
/** Only the newest verdict counts. */
let gateToken = 0;

/** A plain, structured-cloneable copy. Reactive proxies cannot cross IPC. */
function plainStore(): LockerStore {
  return {
    doc: JSON.parse(JSON.stringify(store.doc)),
    ledger: JSON.parse(JSON.stringify(store.ledger)),
  };
}

async function loadFromDisk() {
  if (busy.value) return;
  busy.value = true;
  try {
    const result = await window.trolly.locker.read(props.characterName, props.storagePath || undefined);
    storagePath.value = result.path;
    if (result.error) {
      message.value = result.error;
      return;
    }
    if (!result.store) {
      message.value = 'A fresh closet. Nothing here yet.';
      return;
    }
    Object.assign(store, result.store);
    message.value = 'Wardrobe loaded.';
    emitWorn();
  } catch (error) {
    message.value = `Could not load wardrobe: ${String(error)}`;
  } finally {
    busy.value = false;
  }
}

async function saveToDisk() {
  try {
    const result = await window.trolly.locker.write(props.characterName, plainStore(), props.storagePath || undefined);
    storagePath.value = result.path;
    message.value = 'Wardrobe saved locally.';
  } catch (error) {
    message.value = `Could not save wardrobe: ${String(error)}`;
  }
}

function statusLine(): string {
  const broken = verifyLedger(store.ledger);
  return broken >= 0
    ? `Ledger broken at entry ${broken}.`
    : `Ledger intact: ${store.ledger.length} entries. Nothing is ever deleted.`;
}

const catalog = LOCKER_CATALOG;
const owned = computed(() => Object.values(store.doc.items).filter((item) => !item.archived));
const archivedCount = computed(() => Object.values(store.doc.items).filter((item) => item.archived).length);
const wornSlots = computed(() => Object.fromEntries(
  Object.entries(store.doc.worn).map(([slot, id]) => [slot, store.doc.items[id] ?? null]),
));
const outfits = computed(() => Object.values(store.doc.outfits));
const totes = computed(() => Object.values(store.doc.totes).filter((tote) => !tote.archived));

function itemsBySlot(slot: LockerSlot): LockerItem[] {
  return owned.value.filter((item) => item.slot === slot);
}

function addFromCatalog(id: string) {
  const entry = catalog.find((c) => c.id === id);
  if (!entry) return;
  Object.assign(store, addItem(store, 'user', catalogItem(entry)));
  void saveToDisk();
}

/**
 * Judge the current preview. The clean lane needs no judge; the adult lane
 * fails closed when no judge is wired or the judge refuses.
 */
async function runPreviewGate() {
  const token = ++gateToken;
  if (props.lane !== 'nsfw') {
    previewApproved.value = true;
    previewGate.value = 'clean lane: no visual judge required';
    emit('preview-verdict', { pass: true, reason: 'clean lane: no visual judge required' });
    return;
  }
  if (!props.previewImage) {
    previewApproved.value = false;
    previewGate.value = 'preview blocked (no render to judge)';
    emit('preview-verdict', { pass: false, reason: 'no-render' });
    return;
  }
  const result = await gatePreview({
    lane: 'nsfw',
    image: props.previewImage,
    judge: props.previewJudge,
    prompt: `Locker preview for ${store.doc.characterName}`,
  });
  if (token !== gateToken) return;
  previewApproved.value = result.pass;
  previewGate.value = result.pass
    ? `judge cleared the preview (${result.reason})`
    : `preview blocked (${result.reason})`;
  emit('preview-verdict', result);
}

function wear(id: string) {
  Object.assign(store, wearItem(store, 'user', id));
  void saveToDisk();
  emitWorn();
}

function unwear(slot: LockerSlot) {
  Object.assign(store, unwearSlot(store, 'user', slot));
  void saveToDisk();
  emitWorn();
}

function archive(id: string) {
  Object.assign(store, archiveItem(store, 'user', id));
  void saveToDisk();
  emitWorn();
}

function saveOutfitNow() {
  const name = outfitName.value.trim();
  if (!name) {
    message.value = 'Name the outfit first.';
    return;
  }
  Object.assign(store, saveOutfit(store, 'user', name, Object.values(store.doc.worn)));
  outfitName.value = '';
  void saveToDisk();
}

function wearOutfitNow(id: string) {
  Object.assign(store, wearOutfit(store, 'user', id));
  void saveToDisk();
  emitWorn();
}

function addToteNow() {
  const name = toteName.value.trim();
  if (!name) {
    message.value = 'Name the tote first.';
    return;
  }
  Object.assign(store, addTote(store, 'user', name));
  toteName.value = '';
  void saveToDisk();
}

function moveToToteNow(itemId: string, toteId: string) {
  Object.assign(store, moveToTote(store, 'user', itemId, toteId));
  void saveToDisk();
  emitWorn();
}

function setScheduleNow() {
  const schedule = store.doc.schedules[activeSchedule.value];
  const outfitId = schedule?.outfitId ?? null;
  Object.assign(store, setSchedule(store, 'user', activeSchedule.value, outfitId));
  void saveToDisk();
}

function toggleSchedule() {
  store.doc.schedules[activeSchedule.value].enabled = !store.doc.schedules[activeSchedule.value].enabled;
  void saveToDisk();
}

function emitWorn() {
  emit('worn-change', {
    worn: { ...store.doc.worn } as Record<LockerSlot, string>,
    items: { ...store.doc.items },
  });
}

watch(() => props.characterName, async (next) => {
  if (!next) return;
  store.doc.characterName = next;
  await loadFromDisk();
});

// A new render means a new verdict. The adult lane shows nothing until then.
watch(() => props.previewImage, () => { void runPreviewGate(); });

// Entering the adult lane needs a fresh verdict even if the render is the same.
watch(() => props.lane, () => { void runPreviewGate(); });

void loadFromDisk();
</script>

<template>
  <section class="locker">
    <header class="locker-header">
      <span class="locker-title">The Locker</span>
      <span class="locker-character">{{ store.doc.characterName }}</span>
      <span class="locker-lane">{{ lane === 'nsfw' ? 'adult lane' : 'clean lane' }}</span>
      <button class="locker-ledger" type="button" @click="ledgerOpen = !ledgerOpen">Ledger</button>
    </header>

    <div class="locker-body">
      <aside class="locker-stage" aria-label="Avatar preview">
        <div class="locker-stage-frame">
          <div v-if="previewApproved" class="locker-stage-figure">
            <div class="locker-figure-head" :style="{ background: (wornSlots.head as LockerItem | null)?.primaryColor ?? '#9fd8ef' }" />
            <div class="locker-figure-body" :style="{ background: (wornSlots.torso as LockerItem | null)?.primaryColor ?? '#f2ead8' }" />
            <div class="locker-figure-legs" :style="{ background: (wornSlots.legs as LockerItem | null)?.primaryColor ?? '#2a2e3a' }" />
            <div class="locker-figure-feet" :style="{ background: (wornSlots.feet as LockerItem | null)?.primaryColor ?? '#1c1f26' }" />
          </div>
          <p v-else class="locker-stage-blocked">Preview held until the local judge clears it.</p>
        </div>
        <p class="locker-stage-note">Preview colors are ours. {{ previewGate }}</p>
      </aside>

      <div class="locker-closet">
        <div v-for="slot in LOCKER_SLOTS" :key="slot" class="locker-slot">
          <h3 class="locker-slot-name">{{ slot }}</h3>
          <div v-if="wornSlots[slot as LockerSlot]" class="locker-worn">
            <span class="locker-worn-name">{{ (wornSlots[slot as LockerSlot] as LockerItem).name }}</span>
            <button type="button" @click="unwear(slot as LockerSlot)">Remove</button>
          </div>
          <ul class="locker-items">
            <li v-for="item in itemsBySlot(slot)" :key="item.id" class="locker-item">
              <span class="locker-chip" :style="{ background: item.primaryColor }" />
              <span class="locker-chip" :style="{ background: item.secondaryColor }" />
              <span class="locker-item-name">{{ item.name }}</span>
              <button type="button" @click="wear(item.id)">Wear</button>
              <button type="button" @click="archive(item.id)">Archive</button>
              <select v-if="totes.length" class="locker-tote-select" @change="moveToToteNow(item.id, ($event.target as HTMLSelectElement).value)">
                <option value="">Tote…</option>
                <option v-for="tote in totes" :key="tote.id" :value="tote.id">{{ tote.name }}</option>
              </select>
            </li>
          </ul>
        </div>
      </div>
    </div>

    <div class="locker-actions">
      <input v-model="outfitName" class="locker-input" placeholder="Outfit name" />
      <button type="button" @click="saveOutfitNow">Save Outfit</button>
      <select v-model="activeSchedule" class="locker-input">
        <option v-for="name in LOCKER_SCHEDULE_NAMES" :key="name" :value="name">{{ name }}</option>
      </select>
      <button type="button" @click="setScheduleNow">Schedule</button>
      <button type="button" @click="toggleSchedule">Toggle schedule</button>
      <input v-model="toteName" class="locker-input" placeholder="Tote name" />
      <button type="button" @click="addToteNow">New Tote</button>
    </div>

    <div class="locker-outfits">
      <button v-for="outfit in outfits" :key="outfit.id" type="button" @click="wearOutfitNow(outfit.id)">
        {{ outfit.name }}
      </button>
    </div>

    <div class="locker-catalog">
      <button v-for="entry in catalog" :key="entry.id" type="button" @click="addFromCatalog(entry.id)">
        {{ entry.name }}
      </button>
    </div>

    <div v-if="ledgerOpen" class="locker-ledger-panel">
      <h3>Ledger</h3>
      <p>{{ statusLine() }}</p>
      <ol>
        <li v-for="entry in [...store.ledger].reverse()" :key="entry.index">
          {{ entry.index }} · {{ entry.action }} · {{ entry.at }}
        </li>
      </ol>
      <p v-if="archivedCount">Archived pieces kept forever: {{ archivedCount }}.</p>
    </div>

    <footer class="locker-footer">
      <span>{{ statusLine() }}</span>
      <span>{{ storagePath || 'Stored on this machine only. Every change recorded. Nothing deleted.' }}</span>
    </footer>
  </section>
</template>

<style scoped>
.locker { display: flex; flex-direction: column; gap: 0.75rem; font-family: inherit; }
.locker-header { display: flex; align-items: center; gap: 1rem; padding: 0.5rem 1rem; background: #1c1f26; color: #f2ead8; border-radius: 0.5rem 0.5rem 0 0; }
.locker-title { font-weight: 700; color: #ff5a36; }
.locker-character { flex: 1; }
.locker-lane { font-size: 0.85rem; color: #9fd8ef; }
.locker-ledger { background: #2a2e3a; color: #f2ead8; border: 1px solid #5b6b7d; border-radius: 0.35rem; padding: 0.2rem 0.6rem; }
.locker-body { display: flex; gap: 1rem; }
.locker-stage { width: 34%; min-width: 180px; }
.locker-stage-frame { border: 2px solid #5b6b7d; border-radius: 0.5rem; background: #e7c98f; padding: 0.75rem; min-height: 220px; display: flex; align-items: center; justify-content: center; }
.locker-stage-figure { display: flex; flex-direction: column; align-items: center; gap: 0.2rem; }
.locker-stage-blocked { margin: 0; color: #7a4b8f; font-size: 0.8rem; text-align: center; }
.locker-figure-head { width: 3rem; height: 3rem; border-radius: 50%; }
.locker-figure-body { width: 4.5rem; height: 4.5rem; border-radius: 0.6rem 0.6rem 0 0; }
.locker-figure-legs { width: 4.5rem; height: 2.6rem; }
.locker-figure-feet { width: 4.5rem; height: 0.8rem; border-radius: 0 0 0.5rem 0.5rem; }
.locker-stage-note { font-size: 0.8rem; color: #5b6b7d; }
.locker-closet { flex: 1; max-height: 420px; overflow-y: auto; }
.locker-slot-name { text-transform: capitalize; color: #7a4b8f; margin: 0.4rem 0 0.2rem; }
.locker-worn { display: flex; gap: 0.5rem; align-items: center; font-size: 0.9rem; }
.locker-items { list-style: none; margin: 0; padding: 0; }
.locker-item { display: flex; gap: 0.4rem; align-items: center; padding: 0.15rem 0; }
.locker-chip { width: 0.8rem; height: 0.8rem; border-radius: 50%; display: inline-block; border: 1px solid #1c1f26; }
.locker-item-name { flex: 1; }
.locker-tote-select { max-width: 6rem; }
.locker-actions, .locker-outfits, .locker-catalog { display: flex; flex-wrap: wrap; gap: 0.4rem; align-items: center; }
.locker-input { padding: 0.25rem 0.5rem; border: 1px solid #5b6b7d; border-radius: 0.35rem; }
.locker-ledger-panel { border-top: 1px solid #5b6b7d; padding: 0.5rem 1rem; font-size: 0.85rem; }
.locker-footer { display: flex; justify-content: space-between; gap: 1rem; padding: 0.4rem 1rem; background: #2a2e3a; color: #9fd8ef; font-size: 0.8rem; border-radius: 0 0 0.5rem 0.5rem; }
</style>
