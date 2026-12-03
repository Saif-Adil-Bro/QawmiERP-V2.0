"use client";

declare global {
  interface Window {
    __qawmiActiveSaveTokens?: Set<string>;
  }
}

function getTokenSet(): Set<string> | null {
  if (typeof window === "undefined") return null;
  if (!window.__qawmiActiveSaveTokens) {
    window.__qawmiActiveSaveTokens = new Set<string>();
  }
  return window.__qawmiActiveSaveTokens;
}

export function hasActiveSaveGuards(): boolean {
  const set = getTokenSet();
  return Boolean(set && set.size > 0);
}

export function hasUnsavedChangeGuards(): boolean {
  const set = getTokenSet();
  if (!set || set.size === 0) return false;
  for (const token of set) {
    if (token.startsWith("unsaved:")) return true;
  }
  return false;
}

export function releaseAllUnsavedChangeGuards(): void {
  const set = getTokenSet();
  if (!set || set.size === 0) return;
  let changed = false;
  for (const token of Array.from(set)) {
    if (token.startsWith("unsaved:")) {
      set.delete(token);
      changed = true;
    }
  }
  if (changed) {
    syncWindowOnBeforeUnload();
  }
}

let listenerAttached = false;

function beforeUnloadHandler(event: BeforeUnloadEvent): string | undefined {
  if (!hasActiveSaveGuards()) return undefined;
  event.preventDefault();
  // WHATWG HTML standard + legacy cross-browser trigger for native Leave/Stay prompt
  event.returnValue = "সেভ চলছে";
  return event.returnValue;
}

function syncWindowOnBeforeUnload() {
  if (typeof window === "undefined") return;
  if (hasActiveSaveGuards()) {
    if (!listenerAttached) {
      window.addEventListener("beforeunload", beforeUnloadHandler);
      listenerAttached = true;
    }
    window.onbeforeunload = beforeUnloadHandler;
  } else {
    if (listenerAttached) {
      window.removeEventListener("beforeunload", beforeUnloadHandler);
      listenerAttached = false;
    }
    if (window.onbeforeunload === beforeUnloadHandler) {
      window.onbeforeunload = null;
    }
  }
}

export function installGlobalSaveGuardListeners(): () => void {
  if (typeof window === "undefined") return () => {};
  getTokenSet();
  syncWindowOnBeforeUnload();
  return () => {
    syncWindowOnBeforeUnload();
  };
}

let autoSeq = 0;

export function acquireSaveGuard(label = "save"): () => void {
  if (typeof window === "undefined") return () => {};
  installGlobalSaveGuardListeners();
  const set = getTokenSet()!;
  autoSeq += 1;
  const token = `${label}:${Date.now()}:${autoSeq}`;
  set.add(token);
  syncWindowOnBeforeUnload();

  let released = false;
  return () => {
    if (released) return;
    released = true;
    set.delete(token);
    syncWindowOnBeforeUnload();
  };
}
