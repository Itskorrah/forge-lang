// Workspace persistence layer: IndexedDB primary store with localStorage fallback.

import { DEFAULT_ENTRY, DEFAULT_FILES } from '../data/defaultProject.js';

export type ThemeMode = 'dark' | 'light';

export interface IdeSettings {
  theme: ThemeMode;
  maxSteps: number;
  maxHeap: number;
  maxDepth: number;
  seed: number;
  fontSize: number;
  tabSize: number;
  wordWrap: boolean;
}

export interface WorkspaceState {
  version: 1;
  files: Record<string, string>;
  entry: string;
  activeFile: string;
  openTabs: string[];
  stdin: string;
  settings: IdeSettings;
  completedTutorials: string[];
}

export const DEFAULT_SETTINGS: IdeSettings = {
  theme: 'dark',
  maxSteps: 100_000,
  maxHeap: 50_000,
  maxDepth: 256,
  seed: 42,
  fontSize: 13,
  tabSize: 2,
  wordWrap: false,
};

export function createDefaultWorkspace(): WorkspaceState {
  return {
    version: 1,
    files: { ...DEFAULT_FILES },
    entry: DEFAULT_ENTRY,
    activeFile: DEFAULT_ENTRY,
    openTabs: Object.keys(DEFAULT_FILES),
    stdin: '',
    settings: { ...DEFAULT_SETTINGS },
    completedTutorials: [],
  };
}

const DB_NAME = 'forge-ide-db';
const DB_VERSION = 1;
const STORE_NAME = 'workspace';
const STATE_KEY = 'current';
const LS_FALLBACK_KEY = 'forge-ide-workspace-v1';

function openDB(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function sanitizeWorkspace(raw: unknown): WorkspaceState {
  const def = createDefaultWorkspace();
  if (!raw || typeof raw !== 'object') return def;
  const obj = raw as Partial<WorkspaceState>;
  const files: Record<string, string> = {};
  if (obj.files && typeof obj.files === 'object') {
    for (const [k, v] of Object.entries(obj.files)) {
      if (typeof k === 'string' && k.trim() && typeof v === 'string') {
        files[k] = v;
      }
    }
  }
  const fileNames = Object.keys(files);
  if (fileNames.length === 0) return def;

  const entry = obj.entry && files[obj.entry] !== undefined ? obj.entry : fileNames[0]!;
  const activeFile = obj.activeFile && files[obj.activeFile] !== undefined ? obj.activeFile : entry;
  const openTabs = Array.isArray(obj.openTabs)
    ? obj.openTabs.filter((t): t is string => typeof t === 'string' && files[t] !== undefined)
    : [];
  if (!openTabs.includes(activeFile)) openTabs.push(activeFile);

  const rawSettings = (obj.settings ?? {}) as Partial<IdeSettings>;
  const settings: IdeSettings = {
    theme: rawSettings.theme === 'light' ? 'light' : 'dark',
    maxSteps: clampInt(rawSettings.maxSteps, 100, 10_000_000, DEFAULT_SETTINGS.maxSteps),
    maxHeap: clampInt(rawSettings.maxHeap, 100, 10_000_000, DEFAULT_SETTINGS.maxHeap),
    maxDepth: clampInt(rawSettings.maxDepth, 8, 4096, DEFAULT_SETTINGS.maxDepth),
    seed: clampInt(rawSettings.seed, 0, 2_147_483_647, DEFAULT_SETTINGS.seed),
    fontSize: clampInt(rawSettings.fontSize, 10, 24, DEFAULT_SETTINGS.fontSize),
    tabSize: clampInt(rawSettings.tabSize, 2, 8, DEFAULT_SETTINGS.tabSize),
    wordWrap: Boolean(rawSettings.wordWrap),
  };

  return {
    version: 1,
    files,
    entry,
    activeFile,
    openTabs,
    stdin: typeof obj.stdin === 'string' ? obj.stdin : '',
    settings,
    completedTutorials: Array.isArray(obj.completedTutorials)
      ? obj.completedTutorials.filter((x): x is string => typeof x === 'string')
      : [],
  };
}

function clampInt(val: unknown, min: number, max: number, fallback: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(val)));
}

export async function loadWorkspace(): Promise<WorkspaceState> {
  const db = await openDB();
  if (db) {
    try {
      const value = await new Promise<unknown>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).get(STATE_KEY);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      db.close();
      if (value) return sanitizeWorkspace(value);
    } catch {
      db.close();
    }
  }

  try {
    const raw = localStorage.getItem(LS_FALLBACK_KEY);
    if (raw) return sanitizeWorkspace(JSON.parse(raw));
  } catch {
    // ignore storage access issues
  }
  return createDefaultWorkspace();
}

export async function saveWorkspace(state: WorkspaceState): Promise<void> {
  // Always mirror to localStorage as synchronous backup
  try {
    localStorage.setItem(LS_FALLBACK_KEY, JSON.stringify(state));
  } catch {
    // quota or disabled
  }

  const db = await openDB();
  if (!db) return;
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const req = tx.objectStore(STORE_NAME).put(state, STATE_KEY);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
    // ignore
  } finally {
    db.close();
  }
}
