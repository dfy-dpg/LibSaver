// queue.js - очередь загрузок фонового движка: один тайтл за раз, без chrome API

// Статусы, при которых тайтл ещё в работе (повторное «Скачать» отклоняется)
const ACTIVE_STATUSES = ['queued', 'running', 'paused', 'waiting-tab', 'waiting-decision'];

// run(item, snapshot) -> Promise<{ filename }>: скачивает тайтл; onChange(items) - после каждого изменения; onPersist(entries) - при изменении состава или паузы
function createQueue({ run, onChange, onPersist }) {
  const records = []; // { item: QueueItem, snapshot }
  let inFlight = null; // запись, чей run ещё не завершился (даже если её уже отменили)

  const find = id => records.find(record => record.item.id === id);
  const items = () => records.map(({ item }) => ({ ...item, progress: { ...item.progress } }));
  const changed = () => onChange(items());
  const persistedEntries = () => records
    .filter(({ item, snapshot }) => snapshot && ACTIVE_STATUSES.includes(item.status))
    .map(({ item, snapshot }) => ({ id: item.id, paused: item.status === 'paused', snapshot: structuredClone(snapshot) }));
  const persist = () => onPersist?.(persistedEntries());

  const makeItem = snapshot => ({
    id: snapshot.id,
    slug: snapshot.slug,
    siteKey: snapshot.siteKey,
    title: snapshot.title,
    format: snapshot.downloadData?.selectedFormat,
    status: 'queued',
    progress: { current: 0, total: 0 }
  });

  function finish(record, update) {
    if (record.item.status !== 'canceled') Object.assign(record.item, update);
    record.snapshot = null; // снимок прочитан и изменён загрузкой - больше не нужен
    inFlight = null;
    changed();
    persist();
    pump();
  }

  function pump() {
    if (inFlight) return;
    // Пауза на восстановленном из хранилища задании держит очередь так же, как пауза во время скачивания
    if (records.some(({ item }) => item.status === 'paused')) return;
    const record = records.find(({ item }) => item.status === 'queued');
    if (!record) return;
    inFlight = record;
    record.item.status = 'running';
    changed();
    Promise.resolve()
      .then(() => run({ ...record.item }, structuredClone(record.snapshot)))
      .then(
        result => finish(record, { status: 'done', filename: result?.filename }),
        error => finish(record, { status: 'error', error: error?.message || String(error) })
      );
  }

  function enqueue(snapshot) {
    if (records.some(({ item }) => item.slug === snapshot.slug && ACTIVE_STATUSES.includes(item.status))) {
      return { ok: false, reason: 'already-queued' };
    }
    const copy = structuredClone(snapshot); // своя копия: startDownload меняет главы снимка
    records.push({ snapshot: copy, item: makeItem(copy) });
    changed();
    persist();
    pump();
    return { ok: true };
  }

  // Восстановление очереди после перезапуска браузера или выгрузки offscreen-документа
  function restore(entries) {
    if (!Array.isArray(entries) || !entries.length) return;
    let added = false;
    for (const entry of entries) {
      const snapshot = entry?.snapshot;
      if (!snapshot?.slug || !snapshot.id) continue;
      if (records.some(({ item }) => item.id === snapshot.id || (item.slug === snapshot.slug && ACTIVE_STATUSES.includes(item.status)))) {
        continue;
      }
      const copy = structuredClone(snapshot);
      const item = makeItem(copy);
      if (entry.paused) item.status = 'paused';
      records.push({ snapshot: copy, item });
      added = true;
    }
    if (!added) return;
    changed();
    pump();
  }

  function resumePaused() {
    const record = records.find(({ item }) => item.status === 'paused');
    if (!record || record === inFlight) return false;
    record.item.status = 'queued';
    changed();
    persist();
    pump();
    return true;
  }

  // Ожидающий отменяется сразу; идущий помечается, а следующий начнётся, когда его run завершится
  function cancel(id) {
    const record = find(id);
    if (!record || !ACTIVE_STATUSES.includes(record.item.status)) return;
    record.item.status = 'canceled';
    if (record !== inFlight) record.snapshot = null;
    changed();
    persist();
    if (record !== inFlight) pump();
  }

  function remove(id) {
    const record = find(id);
    if (!record || (record === inFlight && record.item.status !== 'canceled')) return false;
    records.splice(records.indexOf(record), 1);
    changed();
    persist();
    pump();
    return true;
  }

  // extra: поля QueueItem (progress, decision, error, filename); undefined убирает поле
  function setStatus(id, status, extra = {}) {
    const record = find(id);
    if (!record) return;
    const prevStatus = record.item.status;
    Object.assign(record.item, { status }, extra);
    for (const key of Object.keys(extra)) if (extra[key] === undefined) delete record.item[key];
    changed();
    if (prevStatus !== status && (status === 'paused' || prevStatus === 'paused')) {
      persist();
    }
  }

  // Пользователь переключил «Ускорить» в окне загрузок: обновляем снимки ожидающих и отложенных тайтлов
  function setSpeedMode(on) {
    let updated = false;
    for (const record of records) {
      if (record === inFlight || !record.snapshot || !ACTIVE_STATUSES.includes(record.item.status)) continue;
      record.snapshot.stored ??= {};
      if (record.snapshot.stored.speedMode === on) continue;
      record.snapshot.stored.speedMode = on;
      updated = true;
    }
    if (updated) persist();
  }

  return { enqueue, restore, resumePaused, cancel, remove, setStatus, setSpeedMode, items, persistedEntries };
}
