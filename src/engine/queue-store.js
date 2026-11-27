// queue-store.js - чтение и сохранение активной очереди загрузок в storage браузера.
// В Firefox фон и движок живут на одной странице (background-firefox.html): функции background.js вызываются напрямую.
// В Chrome offscreen-документ (engine.html) обращается к background.js через runtime.sendMessage.

async function readSavedQueue() {
  if (typeof loadDownloadQueue === 'function') return loadDownloadQueue();
  const res = await chrome.runtime.sendMessage({ action: 'getDownloadQueue' });
  return Array.isArray(res?.entries) ? res.entries : [];
}

async function writeSavedQueue(entries) {
  if (typeof saveDownloadQueue === 'function') return saveDownloadQueue(entries);
  await chrome.runtime.sendMessage({ action: 'saveDownloadQueue', entries });
}
