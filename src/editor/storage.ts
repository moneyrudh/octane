// Where the project lives between visits: IndexedDB, the browser's own database. The scene
// document goes in one store and the bytes of imported files in another, keyed by asset ID.
// Nothing leaves the machine.

import type { ProjectStorage } from "./project";

const DATABASE = "octane";
const VERSION = 1;
const PROJECT = "project";
const ASSETS = "assets";
const SCENE_KEY = "scene";
const UNREADABLE_KEY = "scene.unreadable";
const SESSION_KEY = "session";

/** Opens the editor's database, creating it on a first visit. Rejects if the browser refuses, as some do in private windows. */
export function openBrowserStorage(factory: IDBFactory = indexedDB): Promise<ProjectStorage> {
  return new Promise((resolve, reject) => {
    const request = factory.open(DATABASE, VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(PROJECT)) db.createObjectStore(PROJECT);
      if (!db.objectStoreNames.contains(ASSETS)) db.createObjectStore(ASSETS);
    };
    request.onsuccess = () => resolve(new BrowserStorage(request.result));
    request.onerror = () => reject(request.error ?? new Error("could not open the database"));
    request.onblocked = () => reject(new Error("the database is in use by an older version of this page"));
  });
}

class BrowserStorage implements ProjectStorage {
  constructor(private readonly db: IDBDatabase) {}

  loadScene(): Promise<unknown> {
    return this.run(PROJECT, "readonly", (store) => store.get(SCENE_KEY));
  }

  async saveScene(scene: unknown): Promise<void> {
    await this.run(PROJECT, "readwrite", (store) => store.put(scene, SCENE_KEY));
  }

  async keepUnreadable(value: unknown): Promise<void> {
    await this.run(PROJECT, "readwrite", (store) => store.put(value, UNREADABLE_KEY));
  }

  async loadSession(): Promise<string | undefined> {
    const lines = await this.run(PROJECT, "readonly", (store) => store.get(SESSION_KEY) as IDBRequest<unknown>);
    return typeof lines === "string" ? lines : undefined;
  }

  async saveSession(lines: string): Promise<void> {
    await this.run(PROJECT, "readwrite", (store) => store.put(lines, SESSION_KEY));
  }

  get(id: string): Promise<ArrayBuffer | undefined> {
    return this.run(ASSETS, "readonly", (store) => store.get(id) as IDBRequest<ArrayBuffer | undefined>);
  }

  async put(id: string, data: ArrayBuffer): Promise<void> {
    await this.run(ASSETS, "readwrite", (store) => store.put(data, id));
  }

  async delete(id: string): Promise<void> {
    await this.run(ASSETS, "readwrite", (store) => store.delete(id));
  }

  async keys(): Promise<string[]> {
    const keys = await this.run(ASSETS, "readonly", (store) => store.getAllKeys());
    return keys.map(String);
  }

  /** Runs one request in its own transaction, and settles once the transaction has. */
  private run<T>(storeName: string, mode: IDBTransactionMode, start: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      const transaction = this.db.transaction(storeName, mode);
      const request = start(transaction.objectStore(storeName));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onerror = () => reject(transaction.error ?? new Error("the database refused the request"));
      transaction.onabort = () => reject(transaction.error ?? new Error("the database gave up on the request"));
    });
  }
}
