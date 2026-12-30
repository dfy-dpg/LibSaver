// anime.js - загрузка серий AnimeLIB: плеер Kodik серии -> прямая ссылка на MP4 -> файл качается частями -> описание в MP4 -> загрузчик браузера (engine.js, runTitle).
// Рядом с сериями - «Описание.txt» и обложка тайтла (по галочкам раздела «Видео»).
// Цепочка Kodik проверена 2026-10-19: HTML плеера (urlParams, vInfo) -> POST на адрес из JS плеера -> ссылки в ROT18 + base64,
// ссылка вида .../720.mp4:hls:manifest.m3u8 без суффикса - цельный MP4 (H.264 + AAC, moov в начале). Referer Kodik не проверяет.
// Поддерживаются родной плеер AnimeLIB (с субтитрами, нужен вход на сайте) и Kodik (по умолчанию fallback или ручной выбор).

const KODIK_ENDPOINT_FALLBACK = '/ftor';
const ANIME_EPISODE_PAUSE_MS = 300;
// CDN Kodik отдаёт ~0.3 МБ/с на соединение, 8 соединений - ~2.3 МБ/с (замер 2026-10-19): серия качается частями по 4 МБ в 8 потоков
const VIDEO_CONNECTIONS = 8;
const VIDEO_CHUNK = 4 << 20;
const VIDEO_CHUNK_TRIES = 3;

// Kodik кодирует ссылки так же, как раскодирует их его плеер: сдвиг букв на 18, затем base64
function decodeKodikLink(encoded) {
  return atob(encoded.replace(/[a-zA-Z]/g, char => {
    const last = char <= 'Z' ? 90 : 122;
    const code = char.charCodeAt(0) + 18;
    return String.fromCharCode(last >= code ? code : code - 26);
  }));
}

const DEFAULT_ANIME_VIDEO_SERVERS = [
  { id: 'main', url: 'https://video1.cdnlibs.org/.аs/' },
  { id: 'secondary_1', url: 'https://video2.cdnlibs.org/' },
  { id: 'secondary_2', url: 'https://video1.imglib.info/' }
];
const SAFE_ANIME_ASSET_HOST = /(^|\.)(cdnlibs\.org|imglib\.info|animelib\.org|anilib\.me|hentaicdn\.org)$/;

// Наибольшее качество из списка чисел не выше limit ('max' - любое); если все выше - наименьшее из имеющихся
function selectQualityNumber(available, limit) {
  const qualities = available.map(Number).filter(q => q > 0).sort((a, b) => b - a);
  if (!qualities.length) return null;
  const max = Number(limit) || Infinity;
  return qualities.find(q => q <= max) ?? qualities[qualities.length - 1];
}

function pickKodikQuality(links, limit) {
  return selectQualityNumber(Object.keys(links || {}).filter(q => links[q]?.[0]?.src), limit);
}

function isLocalVideoHost(hostname) {
  return /^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.)/.test(hostname) || hostname.endsWith('.local') || hostname.includes(':');
}

function animelibAssetUrl(href, base, extraHosts) {
  if (typeof href !== 'string' || !href) throw new Error('AnimeLIB: пустая ссылка на файл');
  const raw = href.startsWith('//') ? `https:${href}` : href;
  let url;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) {
    url = new URL(raw);
  } else {
    const normalizedBase = (base || DEFAULT_ANIME_VIDEO_SERVERS[0].url).replace(/\/+$/, '') + '/';
    url = new URL(raw.replace(/^\/+/, ''), normalizedBase);
  }
  if (url.protocol !== 'https:') throw new Error('AnimeLIB: ссылка не https');
  if (url.username || url.password || isLocalVideoHost(url.hostname)) {
    throw new Error(`AnimeLIB: недопустимый адрес (${url.host})`);
  }
  if (!SAFE_ANIME_ASSET_HOST.test(url.hostname) && !extraHosts?.has(url.hostname)) {
    throw new Error(`AnimeLIB: чужой адрес видео (${url.host})`);
  }
  return url.href;
}

const isKodikPlayer = player => player?.player === 'Kodik' && Boolean(player.src);
const isAnimelibPlayer = player => player?.player === 'Animelib'
  && Array.isArray(player.video?.quality)
  && player.video.quality.some(item => item?.href && Number(item.quality) > 0);

function pickAnimelibQuality(items, limit) {
  const valid = (items || []).filter(item => item?.href && Number(item.quality) > 0);
  const picked = selectQualityNumber(valid.map(item => item.quality), limit);
  if (!picked) return null;
  const matching = valid.filter(item => Number(item.quality) === picked).sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
  return matching[0] || null;
}

function resolveAnimelib(player, qualityLimit, servers = DEFAULT_ANIME_VIDEO_SERVERS) {
  const chosen = pickAnimelibQuality(player?.video?.quality, qualityLimit);
  if (!chosen) throw new Error('AnimeLIB: нет доступного качества');
  const list = Array.isArray(servers) && servers.length ? servers : DEFAULT_ANIME_VIDEO_SERVERS;
  const server = list.find(s => s?.id === player.video_domain && s.url) || list.find(s => s?.id === 'main' && s.url) || list[0];
  const extraHosts = new Set(list.map(s => { try { return new URL(s.url).hostname; } catch { return ''; } }).filter(Boolean));
  const url = animelibAssetUrl(chosen.href, server?.url, extraHosts);
  const subtitles = (Array.isArray(player.subtitles) ? player.subtitles : []).flatMap(sub => {
    if (!sub?.src) return [];
    try {
      const safeFormat = String(sub.format || '').toLowerCase().match(/^(ass|vtt|srt|ssa)$/)?.[1]
        || sub.src.match(/\.(ass|vtt|srt|ssa)(?=$|\?)/i)?.[1]?.toLowerCase()
        || 'ass';
      return [{ format: safeFormat, url: animelibAssetUrl(sub.src, undefined, extraHosts) }];
    } catch {
      return [];
    }
  });
  return { url, quality: Number(chosen.quality), subtitles };
}

async function saveEpisodeSubtitles(subtitles, baseName, folder, hooks, stop) {
  if (!Array.isArray(subtitles) || !subtitles.length) return 0;
  let count = 0;
  for (const [i, sub] of subtitles.entries()) {
    try {
      stop();
      const response = await fetch(sub.url, { credentials: 'omit' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const suffix = subtitles.length > 1 ? `.${i + 1}.${sub.format}` : `.${sub.format}`;
      try {
        await hooks.save(url, `${baseName}${suffix}`, folder);
        count++;
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      }
    } catch (e) {
      if (e.canceled) throw e;
      hooks.log(`${baseName}: не удалось скачать субтитры (${e.message})`, true);
    }
  }
  return count;
}

// Плеер выбранной команды по приоритету ('animelib' с запасом Kodik той же команды | 'kodik'), иначе первый доступный серии
function pickAnimePlayer(players, teamPriority, preferred = 'kodik') {
  const list = players || [];
  const priorities = (Array.isArray(teamPriority) ? teamPriority : [teamPriority])
    .filter(id => id != null && id !== '')
    .map(String);
  const findForTeam = (pred, id) => list.find(p => pred(p) && String(p.team?.id) === id);
  for (const id of priorities) {
    if (preferred === 'animelib') {
      const hit = findForTeam(isAnimelibPlayer, id) || findForTeam(isKodikPlayer, id);
      if (hit) return hit;
    } else {
      const hit = findForTeam(isKodikPlayer, id);
      if (hit) return hit;
    }
  }
  if (preferred === 'animelib') return list.find(isAnimelibPlayer) || list.find(isKodikPlayer) || null;
  return list.find(isKodikPlayer) || null;
}

// Расширению открыты все сайты (<all_urls>), а адрес плеера приходит из API AnimeLIB: запросы - только по https к хостам Kodik, без cookie
const KODIK_HOST = /(^|\.)kodikplayer\.com$/;
function kodikUrl(href, base) {
  const url = new URL(href, base);
  if (url.protocol !== 'https:' || !KODIK_HOST.test(url.hostname)) throw new Error(`Kodik: адрес не на kodikplayer.com (${url.host || url.protocol})`);
  return url.href;
}

// Прямая ссылка на MP4 из ссылки Kodik: HLS-суффикс отрезается, схема - только https (ссылку получает загрузчик браузера)
function kodikMp4Url(link) {
  const url = new URL(link.replace(/:hls:manifest\.m3u8$/, ''), 'https://kodikplayer.com/');
  if (url.protocol !== 'https:') throw new Error('Kodik: ссылка на видео не https');
  // Видео качает само расширение, а CDN у Kodik меняются (solodcdn и др.): вместо списка хостов - только имена, не IP и не локальные.
  // URL приводит любую запись IP к виду 1.2.3.4 или [::1]. shortcut: имя, которое резолвится в адрес своей сети, не ловится
  if (url.hostname.startsWith('[') || /\.\d+$|^\d+$/.test(url.hostname) || /(^|\.)(localhost|local|internal|lan|home|arpa)$|^[^.]+$/i.test(url.hostname)) {
    throw new Error(`Kodik: ссылка на видео ведёт в локальную сеть (${url.host})`);
  }
  return url.href;
}

// Адрес запроса ссылок плеер хранит как atob("...") в своём JS; путь меняется - берём из JS, не вышло - известный.
// Годится только путь на том же хосте: «//хост/...» увёл бы запрос на чужой сайт
const kodikEndpoints = new Map(); // адрес JS плеера -> путь
async function kodikEndpoint(html, page) {
  const script = html.match(/<script[^>]+src=["']([^"']*app\.player[^"']*\.js)["']/)?.[1];
  if (!script) return KODIK_ENDPOINT_FALLBACK;
  let scriptUrl;
  try {
    scriptUrl = kodikUrl(script, page);
  } catch (e) {
    return KODIK_ENDPOINT_FALLBACK;
  }
  if (!kodikEndpoints.has(scriptUrl)) {
    let path = KODIK_ENDPOINT_FALLBACK;
    try {
      const encoded = (await (await fetch(scriptUrl, { credentials: 'omit' })).text()).match(/type:\s*"POST",\s*url:\s*atob\("([A-Za-z0-9+/=]+)"\)/)?.[1];
      if (encoded && /^\/[\w-]/.test(atob(encoded))) path = atob(encoded);
    } catch (e) { /* остаётся известный путь */ }
    kodikEndpoints.set(scriptUrl, path);
  }
  return kodikEndpoints.get(scriptUrl);
}

// Плеер Kodik (src без схемы: //kodikplayer.com/seria/...) -> { url, quality }
async function resolveKodik(src, qualityLimit) {
  const page = kodikUrl(src, 'https://kodikplayer.com/');
  const html = await (await fetch(page, { credentials: 'omit' })).text();
  const params = html.match(/urlParams\s*=\s*'([^']+)'/)?.[1];
  const info = key => html.match(new RegExp(`vInfo\\.${key}\\s*=\\s*'([^']*)'`))?.[1];
  if (!params || !info('hash') || !info('id')) throw new Error('Kodik: не удалось разобрать страницу плеера');
  const { d, d_sign, pd, pd_sign, ref, ref_sign } = JSON.parse(params);
  const body = new URLSearchParams({
    d, d_sign, pd, pd_sign, ref: decodeURIComponent(ref || ''), ref_sign,
    bad_user: 'false', cdn_is_working: 'true', type: info('type') || 'seria', hash: info('hash'), id: info('id'), info: '{}'
  });
  const endpoint = new URL(await kodikEndpoint(html, page), page);
  if (endpoint.origin !== new URL(page).origin) throw new Error('Kodik: запрос ссылок ушёл бы на другой сайт');
  const response = await fetch(endpoint, { method: 'POST', body, credentials: 'omit' });
  if (!response.ok) throw new Error(`Kodik: HTTP ${response.status}`);
  const { links } = await response.json();
  const quality = pickKodikQuality(links, qualityLimit);
  if (!quality) throw new Error('Kodik: нет ссылок на видео');
  return { url: kodikMp4Url(decodeKodikLink(links[quality][0].src)), quality };
}

const pad2 = value => String(value).padStart(2, '0');

// MP4 частями по VIDEO_CHUNK в VIDEO_CONNECTIONS потоков -> Blob. Размер узнаётся запросом первого байта; сервер без Range отдаёт файл целиком.
// onPart(скачано байт, размер файла) - ход серии, stop() бросает отмену. Части - Blob: большие браузер держит на диске, а не в памяти страницы
async function fetchVideo(url, onPart, stop) {
  const abort = new AbortController();
  const cancelTimer = typeof setInterval === 'function' ? setInterval(() => {
    try { stop(); } catch {
      abort.abort();
      clearInterval(cancelTimer);
    }
  }, 200) : null;
  const retry = async task => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await task();
      } catch (e) {
        if (abort.signal.aborted) stop();
        if (e.canceled || abort.signal.aborted || attempt >= VIDEO_CHUNK_TRIES) throw e;
        await waitCancelable(1000 * attempt, stop);
      }
    }
  };
  const get = async (from, to) => {
    const response = await fetch(url, { headers: { Range: `bytes=${from}-${to}` }, signal: abort.signal, credentials: 'omit' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response;
  };
  // Тело ответа - по кускам сети: поток на ~0.3 МБ/с качает часть секунд 15, а ход и скорость видны сразу.
  // Перед каждым куском - «Пауза» и отмена (download.js), они срабатывают тут же
  const read = async (response, onChunk) => {
    const pieces = [];
    for (const reader = response.body.getReader(); ;) {
      await checkPause();
      stop();
      const { done, value } = await reader.read();
      if (done) return pieces;
      pieces.push(value);
      onChunk(value.length);
    }
  };
  // Оборвалась часть - её байты из хода вычитаются
  const part = (from, to) => retry(async () => {
    let got = 0;
    try {
      const response = await get(from, to);
      if (response.status !== 206) throw new Error('сервер прислал не ту часть файла');
      const blob = new Blob(await read(response, size => {
        got += size;
        doneBytes += size;
        onPart(doneBytes, total);
      }));
      if (blob.size !== to - from + 1) throw new Error('сервер прислал не ту часть файла');
      return blob;
    } catch (e) {
      doneBytes -= got;
      throw e;
    }
  });
  let doneBytes = 0;
  let total = 0;
  try {
    const probe = await retry(() => get(0, 0));
    total = probe.status === 206 ? Number(probe.headers.get('content-range')?.match(/\/(\d+)$/)?.[1]) : 0;
    if (!total) {
      // Сервер без Range прислал файл целиком: читаем его с теми же «Паузой», отменой и ходом
      const size = Number(probe.headers.get('content-length')) || 0;
      let got = 0;
      try {
        return new Blob(await read(probe, chunk => onPart(got += chunk, size)), { type: 'video/mp4' });
      } catch (e) {
        abort.abort();
        throw e;
      }
    }
    probe.body?.cancel();
    const count = Math.ceil(total / VIDEO_CHUNK);
    const parts = [];
    let next = 0;
    onPart(0, total);
    const worker = async () => {
      while (next < count) {
        stop();
        const index = next++;
        const from = index * VIDEO_CHUNK;
        parts[index] = await part(from, Math.min(from + VIDEO_CHUNK, total) - 1);
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(VIDEO_CONNECTIONS, count) }, worker));
    } catch (e) {
      abort.abort(); // остальные потоки не докачивают серию, которая уже не сохранится
      throw e;
    }
    return new Blob(parts, { type: 'video/mp4' });
  } catch (e) {
    if (abort.signal.aborted) stop();
    throw e;
  } finally {
    if (cancelTimer !== null) clearInterval(cancelTimer);
  }
}

// Блоки MP4: [размер 4 байта][тип 4 байта][содержимое]
function mp4Box(type, ...parts) {
  const size = 8 + parts.reduce((sum, part) => sum + part.length, 0);
  const box = new Uint8Array(size);
  new DataView(box.buffer).setUint32(0, size);
  for (let i = 0; i < 4; i++) box[4 + i] = type.charCodeAt(i); // «©» тегов iTunes - один байт 0xA9
  let offset = 8;
  for (const part of parts) {
    box.set(part, offset);
    offset += part.length;
  }
  return box;
}

function u32(...values) {
  const bytes = new Uint8Array(values.length * 4);
  values.forEach((value, i) => new DataView(bytes.buffer).setUint32(i * 4, value));
  return bytes;
}

function* mp4Children(view, start, end) {
  for (let offset = start; offset + 8 <= end;) {
    const size = view.getUint32(offset);
    if (size < 8 || offset + size > end) throw new Error('MP4: неожиданное устройство файла');
    yield { type: String.fromCharCode(...new Uint8Array(view.buffer, view.byteOffset + offset + 4, 4)), start: offset, end: offset + size };
    offset += size;
  }
}

// Таблицы stco/co64 хранят смещения кусков видео от начала файла: moov перед mdat вырос на delta - куски за ним сдвигаются
function shiftChunkOffsets(view, start, end, from, delta) {
  for (const box of mp4Children(view, start, end)) {
    if (['trak', 'mdia', 'minf', 'stbl'].includes(box.type)) shiftChunkOffsets(view, box.start + 8, box.end, from, delta);
    if (box.type !== 'stco' && box.type !== 'co64') continue;
    const wide = box.type === 'co64';
    const count = view.getUint32(box.start + 12);
    for (let i = 0; i < count; i++) {
      const at = box.start + 16 + i * (wide ? 8 : 4);
      if (wide) {
        const value = view.getBigUint64(at);
        if (value >= BigInt(from)) view.setBigUint64(at, value + BigInt(delta));
      } else {
        const value = view.getUint32(at);
        if (value < from) continue;
        if (value + delta > 0xFFFFFFFF) throw new Error('MP4: файл слишком большой для описания');
        view.setUint32(at, value + delta);
      }
    }
  }
}

// Теги iTunes (moov/udta/meta/ilst) - их читают ffmpeg, Jellyfin, Plex, Kodi, VLC, проводник Windows
function animeTags(metadata, episode) {
  const show = metadata.titleRu || metadata.titleOriginal || metadata.titleEn || '';
  const whole = value => Number.isInteger(Number(value)) && Number(value) > 0 ? Number(value) : null;
  const comment = [
    metadata.titleOriginal && `Оригинальное название: ${metadata.titleOriginal}`,
    metadata.publisher && `Студия: ${metadata.publisher}`,
    metadata.author && `Автор: ${metadata.author}`,
    metadata.status && `Статус: ${metadata.status}`,
    metadata.ageRestriction && `Возраст: ${metadata.ageRestriction}`,
    metadata.tags && `Метки: ${metadata.tags}`,
    metadata.rating && `Оценка Shikimori: ${metadata.rating}`,
    metadata.shikimori
  ].filter(Boolean).join('\n');
  return [
    ['©nam', episode.name || `Серия ${episode.number}`],
    ['tvsh', show],
    ['©alb', show],
    ['tvsn', whole(episode.volume)],
    ['tves', whole(episode.number)],
    ['©day', String(metadata.year || '').match(/\d{4}/)?.[0]],
    ['©gen', metadata.genres],
    ['desc', metadata.description],
    ['ldes', metadata.description],
    ['©cmt', comment],
    ['stik', 10] // вид ролика: сериал
  ].filter(([, value]) => value || value === 0);
}

function ilstItem(type, value) {
  const number = typeof value === 'number';
  const data = number ? (type === 'stik' ? Uint8Array.of(value) : u32(value)) : new TextEncoder().encode(value);
  return mp4Box(type, mp4Box('data', u32(number ? 21 : 1, 0), data)); // 1 - текст UTF-8, 21 - целое
}

// Новый moov: старые блоки без udta + udta с тегами. Остальной файл не читается в память - Blob ссылается на исходный
async function tagMp4(blob, tags) {
  let moov = null;
  for (let offset = 0; offset + 8 <= blob.size && !moov;) {
    const head = new DataView(await blob.slice(offset, offset + 16).arrayBuffer());
    const short = head.getUint32(0);
    const size = short === 1 ? Number(head.getBigUint64(8)) : short || blob.size - offset;
    if (size < 8) throw new Error('MP4: неожиданное устройство файла');
    if (String.fromCharCode(head.getUint8(4), head.getUint8(5), head.getUint8(6), head.getUint8(7)) === 'moov') {
      if (short === 1) throw new Error('MP4: moov больше 4 ГБ');
      moov = { start: offset, end: offset + size };
    }
    offset += size;
  }
  if (!moov) throw new Error('MP4: нет блока moov');
  const bytes = new Uint8Array(await blob.slice(moov.start, moov.end).arrayBuffer());
  const kept = [...mp4Children(new DataView(bytes.buffer), 8, bytes.length)].filter(box => box.type !== 'udta').map(box => bytes.subarray(box.start, box.end));
  const hdlr = mp4Box('hdlr', u32(0, 0), new TextEncoder().encode('mdirappl'), u32(0, 0), Uint8Array.of(0));
  const meta = mp4Box('meta', u32(0), hdlr, mp4Box('ilst', ...tags.map(([type, value]) => ilstItem(type, value))));
  const tagged = mp4Box('moov', ...kept, mp4Box('udta', meta));
  shiftChunkOffsets(new DataView(tagged.buffer), 8, tagged.length, moov.start, tagged.length - bytes.length);
  return new Blob([blob.slice(0, moov.start), tagged, blob.slice(moov.end)], { type: 'video/mp4' });
}

// «Описание.txt»: всё о тайтле обычным текстом, открывается в Блокноте
function buildAnimeInfoText(metadata) {
  const duration = metadata.duration && /\d/.test(String(metadata.duration)) ? String(metadata.duration).trim() : '';
  const lines = [
    ['Название на русском', metadata.titleRu],
    ['Оригинальное название', metadata.titleOriginal],
    ['Английское название', metadata.titleEn],
    ['Другие названия', String(metadata.titleAlt || '').split('\n').map(name => name.trim()).filter(Boolean).join(', ')],
    ['Формат', metadata.releaseFormat],
    ['Год', metadata.year],
    ['Статус', metadata.status],
    ['Возраст', metadata.ageRestriction],
    ['Студия', metadata.publisher],
    ['Автор', metadata.author],
    ['Длительность', duration],
    ['Жанры', metadata.genres],
    ['Метки', metadata.tags],
    ['Оценка Shikimori', metadata.rating],
    ['Shikimori', metadata.shikimori]
  ].filter(([, value]) => value).map(([name, value]) => `${name}: ${value}`);
  return [...lines, ...(metadata.description ? [...(lines.length ? [''] : []), 'Описание:', metadata.description] : [])].join('\r\n') + '\r\n';
}

const COVER_EXT_BY_MIME = { 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif' };

const stripOrigSuffix = url => (typeof url === 'string' && !url.startsWith('data:') ? url.replace(/_orig(\.[a-z0-9]+)(?=$|\?)/i, '$1') : '');

// Описание (Описание.txt) и обложка в папку серий - каждое по своей галочке «Видео».
// Обложку качаем через fetch -> blob:, потому что прямой chrome.downloads на CDN нередко получает 403 (poster.htm).
// На AnimeLIB ссылки *_orig.jpg из /covers часто отдают 404, поэтому пробуем кандидатов по порядку с откатом на default и metadata.cover
async function saveTitleExtras(snapshot, folder, hooks) {
  const data = snapshot.downloadData;
  const metadata = data.metadata || {};
  // Первая обложка из редактора; у загруженной с компьютера url - имя файла, картинка - в dataUrl (как BaseFormatter.extractCoverUrl)
  const firstCover = data.allCovers?.[0];
  const primaryCover = firstCover?.dataUrl || firstCover?.url || (typeof firstCover === 'string' && firstCover) || '';
  const coverCandidates = [...new Set([
    primaryCover,
    stripOrigSuffix(primaryCover),
    metadata.cover || '',
    stripOrigSuffix(metadata.cover || '')
  ].filter(Boolean))];
  if (snapshot.stored?.animeSaveText !== false) {
    const text = URL.createObjectURL(new Blob([buildAnimeInfoText(metadata)], { type: 'text/plain;charset=utf-8' }));
    try {
      await hooks.save(text, 'Описание.txt', folder);
    } catch (e) {
      hooks.log(`Не удалось сохранить описание (Описание.txt): ${e.message}`, true);
    } finally {
      setTimeout(() => URL.revokeObjectURL(text), 60000); // загрузчик браузера читает blob уже после download()
    }
  }
  if (snapshot.stored?.animeSavePoster !== false && coverCandidates.length > 0) {
    let lastError = null;
    for (const cover of coverCandidates) {
      let url = null;
      try {
        const response = await fetch(cover, cover.startsWith('data:') ? undefined : { credentials: 'omit' });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const blob = await response.blob();
        if (blob.type && !blob.type.startsWith('image/')) {
          throw new Error(`сервер вернул не картинку (${blob.type})`);
        }
        const typeFromUrl = cover.match(/^data:image\/(jpe?g|png|webp|gif|avif)|\.(jpe?g|png|webp|gif|avif)(?=$|\?)/i);
        const rawExt = COVER_EXT_BY_MIME[blob.type?.toLowerCase()] || typeFromUrl?.[1] || typeFromUrl?.[2] || 'jpg';
        const ext = rawExt.toLowerCase() === 'jpeg' ? 'jpg' : rawExt.toLowerCase();
        url = URL.createObjectURL(blob);
        await hooks.save(url, `poster.${ext}`, folder);
        lastError = null;
        break;
      } catch (e) {
        lastError = e;
      } finally {
        if (url) setTimeout(() => URL.revokeObjectURL(url), 60000);
      }
    }
    if (lastError) {
      hooks.log(`Не удалось сохранить обложку: ${lastError.message}`, true);
    }
  }
}

// Скорость - trackSpeed из download.js (последние 10 с); оставшееся время - остаток серии и столько же на каждую следующую выбранную
function createVideoMeter(episodeCount, now = () => Date.now()) {
  const start = now();
  const samples = [];
  let finishedBytes = 0; // серии, скачанные целиком
  const megabytes = bytes => (bytes / 1048576).toFixed(0);
  return {
    // index - номер серии в выборе, done/size - байты этой серии -> строки статистики загрузки
    update(index, done, size) {
      const t = now();
      const speed = trackSpeed(samples, t, finishedBytes + done);
      const remaining = Math.max(size - done, 0) + Math.max(episodeCount - index - 1, 0) * size;
      return {
        video: true,
        elapsed: formatTime((t - start) / 1000),
        estimated: speed > 0 ? formatTime(remaining / speed) : 'Вычисляется...',
        etaSeconds: speed > 0 ? remaining / speed : null, // по нему окно загрузок и плашка на сайте решают, показывать ли время
        speed: speed > 0 ? formatSpeed(speed) : undefined, // неизвестную окна не показывают
        episodeDownloaded: `${megabytes(done)} из ${megabytes(size)} МБ`,
        totalDownloaded: formatFileSize(finishedBytes + done)
      };
    },
    finishEpisode(size) {
      finishedBytes += size;
    }
  };
}

async function waitCancelable(ms, stop) {
  for (let left = ms; left > 0; left -= 250) {
    stop();
    await new Promise(resolve => setTimeout(resolve, Math.min(250, left)));
  }
  stop();
}

async function animeApiRetry(tabId, path, stop, hooks) {
  for (let attempt = 0; attempt < 4; attempt++) {
    stop();
    const res = await pageCall('animelib', 'animeApi', [path], tabId);
    stop();
    if (res?.success) return res;
    const retryable = res?.status === 429 || (res?.status >= 500 && res?.status < 600);
    if (!retryable || attempt === 3) return res;
    const wait = Math.min(20000, Math.max((res.retryAfter || 0) * 1000, 3000 * (2 ** attempt)));
    hooks?.log?.(`Лимит запросов AnimeLIB (${res.status}), жду ${Math.ceil(wait / 1000)} с…`);
    await waitCancelable(wait, stop);
  }
}

// Серии снимка по очереди. hooks: { log(line, isError), progress(done, total, part), stats(строки), isCanceled(), save(url, name, folder), onEpisodeDone(chapter) }
async function downloadAnime(snapshot, hooks) {
  const data = snapshot.downloadData;
  const metadata = data.metadata || {};
  const ids = Array.isArray(data.selectedChapterIds) ? new Set(data.selectedChapterIds) : null;
  const seen = new Set();
  const episodes = (data.chapters || []).filter(ch => (!ids || ids.has(ch.id)) && !seen.has(ch.id) && seen.add(ch.id));
  if (!episodes.length) throw new Error('Не выбрано ни одной серии');
  const folder = snapshot.title || data.slug;
  const preferredPlayer = snapshot.stored?.animePlayer === 'kodik' ? 'kodik' : 'animelib';
  const quality = snapshot.stored?.animeQuality || 'max';
  const withInfo = snapshot.stored?.animeSaveInfo !== false;
  const stop = () => { if (hooks.isCanceled()) throw canceledError(); };

  await saveTitleExtras(snapshot, folder, hooks);
  let saved = 0;
  let warnedAuth = false;
  let videoServers = null;
  const completeChapters = [];
  hooks.progress(0, episodes.length, 0);
  const meter = createVideoMeter(episodes.length);
  for (const [index, episode] of episodes.entries()) {
    stop();
    const label = `Сезон ${episode.volume}. Серия ${episode.number}${episode.name ? '. ' + episode.name : ''}`;
    try {
      const details = await animeApiRetry(data.tabId, `/api/episodes/${encodeURIComponent(episode.id)}`, stop, hooks);
      if (!details?.success) throw new Error(details?.error || 'нет ответа API');
      stop();
      // Озвучка, выбранная для серии в редакторе глав (ключ «branch_team»), затем общий список приоритета озвучек, затем исходная команда серии
      const override = snapshot.titleExtras?.chapterBranchOverrides?.[episode.id];
      const teamKeyId = key => typeof key === 'string' && key ? key.split('_')[0] : null;
      const teamIds = [
        teamKeyId(override),
        ...(Array.isArray(snapshot.titleExtras?.translatorPriority) ? snapshot.titleExtras.translatorPriority.map(teamKeyId) : []),
        episode.branchId
      ].filter(Boolean);
      const players = details.data?.players || [];
      const player = pickAnimePlayer(players, teamIds, preferredPlayer);
      if (preferredPlayer === 'animelib' && !isAnimelibPlayer(player)) {
        if (details.hasAuth === false && !players.some(isAnimelibPlayer) && !warnedAuth) {
          warnedAuth = true;
          hooks.log(
            `Плеер AnimeLIB доступен только после входа в аккаунт на сайте — войдите на AnimeLIB и обновите вкладку${player ? ' (пока скачиваю через Kodik)' : ''}`,
            !player
          );
        }
        if (!player) {
          throw new Error(details.hasAuth === false ? 'войдите в аккаунт AnimeLIB на сайте и обновите вкладку' : 'нет плеера AnimeLIB и Kodik');
        }
      } else if (!player) {
        throw new Error('нет плеера Kodik');
      }
      if (isAnimelibPlayer(player) && videoServers === null) {
        try {
          const constants = await animeApiRetry(data.tabId, '/api/constants?fields[]=videoServers', stop, hooks);
          videoServers = Array.isArray(constants?.data?.videoServers) && constants.data.videoServers.length
            ? constants.data.videoServers
            : DEFAULT_ANIME_VIDEO_SERVERS;
        } catch (e) {
          if (e.canceled) throw e;
          videoServers = DEFAULT_ANIME_VIDEO_SERVERS;
        }
      }
      const video = isAnimelibPlayer(player)
        ? resolveAnimelib(player, quality, videoServers)
        : await resolveKodik(player.src, quality);
      stop();
      let file = await fetchVideo(video.url, (done, size) => {
        hooks.progress(index, episodes.length, size ? done / size : 0);
        hooks.stats?.(meter.update(index, done, size));
      }, stop);
      meter.finishEpisode(file.size);
      stop();
      if (withInfo) {
        try {
          file = await tagMp4(file, animeTags(metadata, episode));
        } catch (e) {
          hooks.log(`${label}: описание в файл не записано (${e.message}), серия сохранена без него`, true);
        }
      }
      const baseName = `${folder} - S${pad2(episode.volume)}E${pad2(episode.number)}`;
      const url = URL.createObjectURL(file);
      try {
        await hooks.save(url, `${baseName}.mp4`, folder);
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 60000); // загрузчик браузера читает blob уже после download()
      }
      const subsSaved = await saveEpisodeSubtitles(video.subtitles, baseName, folder, hooks, stop);
      saved++;
      const doneEpisode = { volume: episode.volume, number: episode.number };
      completeChapters.push(doneEpisode);
      await hooks.onEpisodeDone?.(doneEpisode);
      const playerTag = isAnimelibPlayer(player) ? 'AnimeLIB' : 'Kodik';
      const subsTag = subsSaved ? `, субтитры (${subsSaved})` : '';
      hooks.log(`${label} - ${player.team?.name || 'без команды'} [${playerTag}], ${video.quality}p, ${(file.size / 1048576).toFixed(0)} МБ${subsTag}: сохранена`);
    } catch (e) {
      if (e.canceled) throw e;
      hooks.log(`${label}: пропущена (${e.message})`, true);
    }
    hooks.progress(index + 1, episodes.length, 0);
    if (index < episodes.length - 1) await waitCancelable(ANIME_EPISODE_PAUSE_MS, stop);
  }
  if (!saved) throw new Error('Ни одна серия не скачана: подробности в журнале');
  hooks.progress(saved, episodes.length, 0); // меньше выбранного - «Готово с пропусками» в списке загрузок
  hooks.log(`Готово: ${saved} из ${episodes.length} серий`);
  return { filename: folder, completeChapters };
}
