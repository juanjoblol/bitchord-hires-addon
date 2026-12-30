export function createCache(ttlMs, maxEntries = 500) {
    const store = new Map();
    const inflight = new Map();

    return {
        get(key) {
            const hit = store.get(key);
            if (!hit) return undefined;
            if (Date.now() > hit.expires) {
                store.delete(key);
                return undefined;
            }
            store.delete(key);
            store.set(key, hit);
            return hit.value;
        },
        set(key, value) {
            if (store.size >= maxEntries) {
                const oldest = store.keys().next().value;
                if (oldest !== undefined) store.delete(oldest);
            }
            store.set(key, { value, expires: Date.now() + ttlMs });
            return value;
        },
        wrap(key, fn) {
            const cached = this.get(key);
            if (cached !== undefined) return Promise.resolve(cached);
            const pending = inflight.get(key);
            if (pending) return pending;
            const promise = Promise.resolve(fn())
                .then((value) => {
                    this.set(key, value);
                    return value;
                })
                .finally(() => {
                    inflight.delete(key);
                });
            inflight.set(key, promise);
            return promise;
        },
        size: () => store.size,
    };
}

export const searchCache = createCache(10 * 60 * 1000);
export const streamCache = createCache(10 * 60 * 1000);
export const probeCache = createCache(10 * 60 * 1000);
