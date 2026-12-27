// Reviews are kept in this browser's own database. Only the owner's sign-in (cloud.js) copies them anywhere else.

const DATABASE = "chess-coach";
const STORE = "reviews";
const SCANS = "scans";
let opening = null;
const listeners = [];

// Tells cloud.js about changes made on this device.
export function onReviewChange(listener) {
  listeners.push(listener);
}

function open() {
  if (!opening) {
    opening = new Promise((resolve, reject) => {
      const request = indexedDB.open(DATABASE, 2);
      request.onupgradeneeded = () => {
        for (const name of [STORE, SCANS]) {
          if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name, { keyPath: "id" });
        }
      };
      request.onblocked = () => reject(new Error("The chess coach was updated. Close its other tabs, then reload this page."));
      request.onsuccess = () => {
        // Let a newer version of the page, open in another tab, update the database.
        request.result.onversionchange = () => request.result.close();
        resolve(request.result);
      };
      request.onerror = () => reject(request.error);
    });
  }
  return opening;
}

async function run(mode, action, name = STORE) {
  const database = await open();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(name, mode);
    const request = action(transaction.objectStore(name));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

// A review is { id, game, analysis, lesson, savedAt, logs }.
export async function saveReview(review) {
  const saved = { ...review, savedAt: Date.now() };
  await putReview(saved);
  for (const listener of listeners) listener({ type: "saved", review: saved });
}

// Stores a review as it is, without telling anyone.
export function putReview(review) {
  return run("readwrite", (store) => store.put(review));
}

export function loadReview(id) {
  return run("readonly", (store) => store.get(id));
}

export function loadAllReviews() {
  return run("readonly", (store) => store.getAll());
}

export async function deleteReview(id) {
  await removeReview(id);
  for (const listener of listeners) listener({ type: "deleted", id });
}

export function removeReview(id) {
  return run("readwrite", (store) => store.delete(id));
}

// A scan is a quick look at one game, without Claude. See scan.js.
export function saveScan(scan) {
  return run("readwrite", (store) => store.put(scan), SCANS);
}

export function loadScan(id) {
  return run("readonly", (store) => store.get(id), SCANS);
}

export function loadAllScans() {
  return run("readonly", (store) => store.getAll(), SCANS);
}
