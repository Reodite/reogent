// Happy DOM eagerly creates finished promises; normal animation cancellation rejects them.
if (typeof window !== "undefined" && "happyDOM" in window && window.Animation) {
  const cancel = window.Animation.prototype.cancel;
  window.Animation.prototype.cancel = function () {
    void this.finished.catch((error: unknown) => {
      if ((error as { name?: string } | null)?.name !== "AbortError") throw error;
    });
    cancel.call(this);
  };
}

// Browser storage for DOM tests. Node 25+ puts its own localStorage on the global object, which is undefined
// without --localstorage-file and hides the DOM's, so tests get one in-memory Storage per file, shared by the
// global and window like a browser's. Tests that need storage to fail stub it themselves.
if (typeof window !== "undefined") {
  const storage = (): Storage => {
    const items = new Map<string, string>();
    return {
      getItem: (key) => items.get(String(key)) ?? null,
      setItem: (key, value) => void items.set(String(key), String(value)),
      removeItem: (key) => void items.delete(String(key)),
      clear: () => items.clear(),
      key: (index) => Array.from(items.keys())[index] ?? null,
      get length() {
        return items.size;
      },
    };
  };
  for (const name of ["localStorage", "sessionStorage"] as const) {
    const value = storage();
    for (const target of new Set<object>([globalThis, window])) {
      Object.defineProperty(target, name, { value, configurable: true, writable: true });
    }
  }
}
