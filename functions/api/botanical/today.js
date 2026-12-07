import { json } from '../../_utils/http.js';
import { recoveryPlants, collectedAt } from '../../_utils/botanical-cache.js';
import { additionalPlants, additionalCollectedAt } from '../../_utils/botanical-reserve.js';
import { onlineBatch, plantKey } from '../../_utils/botanical-source.js';

const reserve = [...additionalPlants, ...recoveryPlants];
const matchesHistory = (plant, seen) => seen.has(plantKey(plant)) || seen.has(plant.title);
const choose = plants => plants[crypto.getRandomValues(new Uint32Array(1))[0] % plants.length];
const reply = (plant, cached, date) => json({ plant, cached, collectedAt: date }, { headers: { 'Cache-Control': 'no-store' } });

export async function onRequestGet({ request, waitUntil }) {
  const url = new URL(request.url);
  const seen = new Set([url.searchParams.get('exclude') || '']);
  try {
    const history = JSON.parse(url.searchParams.get('seen') || '[]');
    if (Array.isArray(history)) {
      for (const id of history.slice(-500)) if (typeof id === 'string' && id.length < 120) seen.add(id);
    }
  } catch { /* Older or malformed history can still exclude the current plant. */ }

  const cache = globalThis.caches?.default;
  const key = path => new Request(new URL('/__botanical/' + path, url));
  const poolKey = key('online-pool-v3');
  const cursorKey = key('page-cursor-v2');
  const cooldownKey = key('refill-v3');
  const read = async k => { try { return await (await cache?.match(k))?.json(); } catch { return null; } };
  const write = async (k, data, seconds) => {
    try { await cache?.put(k, json(data, { headers: { 'Cache-Control': 'public,max-age=' + seconds } })); }
    catch { /* The fetched records are usable even when edge caching fails. */ }
  };

  const previous = await read(poolKey);
  const stored = previous?.plants || [];
  const unseen = plants => plants.filter(p => !matchesHistory(p, seen));
  const online = unseen(stored);
  const extra = unseen(additionalPlants);
  const backup = unseen(recoveryPlants);
  const offer = online.length ? reply(choose(online), true, previous.date)
    : extra.length ? reply(choose(extra), true, additionalCollectedAt)
    : backup.length ? reply(choose(backup), true, collectedAt) : null;
  const fresh = previous && Date.now() - previous.savedAt < 6 * 3600_000;
  if (fresh && online.length > 5) return offer;

  const failed = (code, retry = 0) => json({ code, retryAfter: retry }, {
    status: code === 'NO_UNSEEN_PLANTS' ? 409 : 503,
    headers: { 'Cache-Control': 'no-store', ...(retry ? { 'Retry-After': String(retry) } : {}) }
  });
  const cooldown = await read(cooldownKey);
  if (cooldown?.until > Date.now()) {
    return offer || failed(cooldown.code, Math.ceil((cooldown.until - Date.now()) / 1000));
  }
  const pause = (code, seconds) => write(cooldownKey, { code, until: Date.now() + seconds * 1000 }, seconds);
  async function refill() {
    await pause('SOURCE_RETRY_LATER', 30);
    const excluded = new Set(seen);
    for (const p of [...stored, ...reserve]) excluded.add(plantKey(p));
    // The bundled reserve was collected through result 1100 (50 results per live page).
    let page = (await read(cursorKey))?.page || 23;
    try {
      // Skip a sparse or already-known page within the same refresh.
      for (let attempt = 0; attempt < 2; attempt++) {
        const next = page >= 100 ? 1 : page + 1;
        await write(cursorKey, { page: next }, 604800);
        const plants = await onlineBatch(excluded, page);
        if (plants.length) {
          const date = new Date().toISOString().slice(0, 10);
          const latest = (await read(poolKey))?.plants || stored;
          const pool = new Map();
          for (const plant of [...plants, ...latest]) {
            if (!pool.has(plantKey(plant))) pool.set(plantKey(plant), plant);
          }
          await write(poolKey, { plants: [...pool.values()].slice(0, 500), savedAt: Date.now(), date }, 604800);
          await write(cooldownKey, { until: 0 }, 1);
          return reply(choose(plants), false, date);
        }
        page = next;
      }
      await write(cooldownKey, { until: 0 }, 1);
      return failed('NO_UNSEEN_PLANTS');
    } catch (error) {
      const limited = error.code === 'source_http_429';
      const code = limited ? 'SOURCE_RATE_LIMITED' : 'SOURCE_UNAVAILABLE';
      const retry = limited ? 900 : 30;
      await pause(code, retry);
      return failed(code, retry);
    }
  }

  if (offer && waitUntil) {
    waitUntil(refill());
    return offer;
  }
  const result = await refill();
  return result.ok ? result : offer || result;
}
