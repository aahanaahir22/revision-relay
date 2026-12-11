import { createCase, SCHEMA } from './case-state.js';

export async function openStore() {
  try {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('revision-relay-cases', SCHEMA);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains('cases')) request.result.createObjectStore('cases');
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('Close other Revision Relay tabs and retry.'));
    });
    return {
      persistent: true,
      update(id, name, reducer = state => state) {
        return new Promise((resolve, reject) => {
          const tx = db.transaction('cases', 'readwrite');
          const store = tx.objectStore('cases');
          const read = store.get(id);
          let next;
          let failure;
          read.onsuccess = () => {
            try {
              const previous = read.result ?? createCase(id, name);
              next = reducer(previous);
              if (next !== previous) store.put(next, id);
            } catch (error) { failure = error; tx.abort(); }
          };
          tx.oncomplete = () => resolve(next);
          tx.onabort = tx.onerror = () => reject(failure ?? tx.error ?? new Error('Unable to save case.'));
        });
      },
      clear(id) {
        return new Promise((resolve, reject) => {
          const tx = db.transaction('cases', 'readwrite');
          if (id) tx.objectStore('cases').delete(id);
          else tx.objectStore('cases').clear();
          tx.oncomplete = resolve;
          tx.onabort = tx.onerror = () => reject(tx.error);
        });
      }
    };
  } catch {
    const map = new Map();
    return {
      persistent: false,
      async update(id, name, reducer = state => state) {
        const next = reducer(map.get(id) ?? createCase(id, name));
        map.set(id, next);
        return next;
      },
      async clear(id) { if (id) map.delete(id); else map.clear(); }
    };
  }
}
