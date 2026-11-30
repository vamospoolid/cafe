import { getRedisClient, isRedisReady } from './redis';

interface MemoryEntry {
  value: string;
  expiresAt: number;
}

const memoryStore = new Map<string, MemoryEntry>();

/**
 * Menyimpan objek JSON sementara ke Redis dengan TTL (detik),
 * atau fallback otomatis ke In-Memory Map ber-TTL bila Redis nonaktif.
 */
export async function setEphemeralJson<T>(key: string, data: T, ttlSeconds: number): Promise<void> {
  const safeTtl = Math.max(1, Math.floor(ttlSeconds));
  const serialized = JSON.stringify(data);
  const expiresAt = Date.now() + safeTtl * 1000;

  memoryStore.set(key, { value: serialized, expiresAt });
  if (memoryStore.size > 10000) {
    const now = Date.now();
    for (const [k, entry] of memoryStore.entries()) {
      if (entry.expiresAt <= now) {
        memoryStore.delete(k);
      }
    }
  }

  const redis = getRedisClient();
  if (redis && isRedisReady()) {
    try {
      await redis.set(key, serialized, 'EX', safeTtl);
    } catch (err) {
      console.warn(`[EphemeralStore] Redis set gagal untuk ${key}, memakai in-memory:`, err);
    }
  }
}

export async function getEphemeralJson<T>(key: string): Promise<T | null> {
  const redis = getRedisClient();
  if (redis && isRedisReady()) {
    try {
      const raw = await redis.get(key);
      if (raw !== null) {
        return JSON.parse(raw) as T;
      }
      return null;
    } catch (err) {
      console.warn(`[EphemeralStore] Redis get gagal untuk ${key}, memakai in-memory:`, err);
    }
  }

  const local = memoryStore.get(key);
  if (!local) return null;
  if (Date.now() > local.expiresAt) {
    memoryStore.delete(key);
    return null;
  }
  return JSON.parse(local.value) as T;
}

export async function deleteEphemeralKey(key: string): Promise<void> {
  memoryStore.delete(key);
  const redis = getRedisClient();
  if (redis && isRedisReady()) {
    try {
      await redis.del(key);
    } catch (err) {
      console.warn(`[EphemeralStore] Redis del gagal untuk ${key}:`, err);
    }
  }
}

export async function hasEphemeralKey(key: string): Promise<boolean> {
  const val = await getEphemeralJson(key);
  return val !== null;
}

export function clearMemoryEphemeralStore(): void {
  memoryStore.clear();
}
