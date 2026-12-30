// In-memory stand-in for the few Redis commands the attempt limiter uses.
// Expiry is recorded but not simulated.
export const store = new Map<string, number>();
export const ttl = new Map<string, number>();

export const redis = {
  multi() {
    const results: Array<[null, unknown]> = [];
    const tx = {
      set(key: string, value: number, _ex: 'EX', seconds: number, _nx: 'NX') {
        const created = !store.has(key);
        if (created) {
          store.set(key, Number(value));
          ttl.set(key, seconds);
        }
        results.push([null, created ? 'OK' : null]);
        return tx;
      },
      incr(key: string) {
        store.set(key, (store.get(key) ?? 0) + 1);
        results.push([null, store.get(key)]);
        return tx;
      },
      exec: async () => results,
    };
    return tx;
  },
  del: async (...keys: string[]) => keys.filter((k) => store.delete(k)).length,
};
