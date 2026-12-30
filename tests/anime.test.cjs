const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const source = file => fs.readFileSync(path.join(root, file), 'utf8');

// engine/anime.js in a vm: fetch, pageCall and saving are fakes
function animeContext({ fetch, pageCall } = {}) {
  const ctx = vm.createContext({
    console, URL, URLSearchParams, Blob, atob, btoa, setTimeout: fn => fn(), AbortController, TextEncoder,
    fetch, pageCall, window: { getStatisticsValue: () => 0 },
    canceledError: () => Object.assign(new Error('Загрузка отменена'), { canceled: true })
  });
  ctx.blobs = [];
  ctx.URL.createObjectURL = blob => (ctx.blobs.push(blob), 'blob:video');
  ctx.URL.revokeObjectURL = () => {};
  // В движке download.js грузится раньше: формат времени и размера, скорость, «Пауза» - его
  vm.runInContext(source('src/core/download.js') + '\nthis.downloadControl = downloadControl;' + source('src/engine/anime.js'), ctx);
  return ctx;
}

// Обратное к decodeKodikLink: base64, затем сдвиг букв на 8 (= -18 по кругу из 26)
const encodeKodik = text => btoa(text).replace(/[a-zA-Z]/g, char => {
  const first = char <= 'Z' ? 65 : 97;
  return String.fromCharCode((char.charCodeAt(0) - first + 8) % 26 + first);
});

test('Kodik links decode back to the URL, and the HLS suffix gives the direct MP4', () => {
  const ctx = animeContext();
  const link = '//cloud.solodcdn.com/useruploads/abc/def:2026101911/720.mp4:hls:manifest.m3u8';
  assert.equal(ctx.decodeKodikLink(encodeKodik(link)), link);
  // реальная строка из ответа /ftor 2026-10-19 (360p серии 1 Umayuru)
  assert.match(ctx.decodeKodikLink('Tg9rjO91HK5hj2fdHOVsjq5rj20dlFVtkvDejO9pHPUdGEU2VuY2HOUbUBluGq00VEVtTEQ1UhCbUBYfG2RtVOQ5VhCeThZpUhs2HuQ2V2HqHLkgVLC5UuU0HrRpU2GeGBUeVLCgWrQeUrGfULM5UBIdUhGeTu1eVLxwjPU6jENciEHtk3YcjBV1WI'), /^\/\/cloud\.solodcdn\.com\/useruploads\/.+\/360\.mp4:hls:manifest\.m3u8$/);
  assert.equal(ctx.kodikMp4Url(link), 'https://cloud.solodcdn.com/useruploads/abc/def:2026101911/720.mp4');
});

test('quality: the best not above the limit, otherwise the lowest there is', () => {
  const ctx = animeContext();
  const links = { 360: [{ src: 'a' }], 480: [{ src: 'b' }], 720: [{ src: 'c' }] };
  assert.deepEqual(['max', '1080', '720', '480', '360', undefined].map(limit => ctx.pickKodikQuality(links, limit)), [720, 720, 720, 480, 360, 720]);
  assert.equal(ctx.pickKodikQuality({ 720: [{ src: 'c' }] }, '480'), 720);
  assert.equal(ctx.pickKodikQuality({}, 'max'), null);
});

test('player: selects by preferred player with team priority and safe Kodik fallback', () => {
  const ctx = animeContext();
  const kodikOnly = [
    { player: 'Animelib', src: 'x', team: { id: 1 } }, // без video.quality не считается рабочим
    { player: 'Kodik', src: 'k2', team: { id: 2 } },
    { player: 'Kodik', src: 'k3', team: { id: 3 } }
  ];
  assert.equal(ctx.pickAnimePlayer(kodikOnly, '3').src, 'k3');
  assert.equal(ctx.pickAnimePlayer(kodikOnly, '1').src, 'k2');
  assert.equal(ctx.pickAnimePlayer([kodikOnly[0]], '1'), null);

  const mixed = [
    { player: 'Kodik', src: 'k7', team: { id: 7 } },
    { player: 'Animelib', video: { quality: [{ quality: 1080, href: '/a.mp4' }] }, team: { id: 7 } },
    { player: 'Animelib', video: { quality: [{ quality: 720, href: '/b.mp4' }] }, team: { id: 20 } },
    { player: 'Kodik', src: 'k21', team: { id: 21 } }
  ];
  assert.equal(ctx.pickAnimePlayer(mixed, '7', 'animelib').player, 'Animelib');
  assert.equal(ctx.pickAnimePlayer(mixed, '7', 'kodik').src, 'k7');
  assert.equal(ctx.pickAnimePlayer(mixed, '21', 'animelib').src, 'k21'); // у выбранной команды только Kodik - не меняем озвучку
  assert.equal(ctx.pickAnimePlayer(mixed, ['999', '20', '7'], 'animelib').team.id, 20); // идём по списку приоритета
  assert.equal(ctx.pickAnimePlayer(mixed, '999', 'animelib').player, 'Animelib'); // неизвестная команда - первый Animelib
});

test('«Описание.txt» is plain text: «Название на русском», valid duration only, description last', () => {
  const ctx = animeContext();
  const text = ctx.buildAnimeInfoText({
    titleRu: 'Пони', titleOriginal: 'Umayuru', titleAlt: 'Uma\nУмаюру', description: 'Описание <b>', year: '2026-09-27', status: 'Онгоинг', ageRestriction: 'PG-13',
    publisher: 'Atorie A.B.C.', duration: '24 мин.', genres: 'Комедия, Повседневность', tags: 'Еда, Чиби', rating: '6.3', shikimori: 'https://shikimori.io/animes/64867'
  });
  assert.equal(text.split('\r\n')[0], 'Название на русском: Пони');
  for (const line of ['Название на русском: Пони', 'Оригинальное название: Umayuru', 'Другие названия: Uma, Умаюру', 'Год: 2026-09-27',
    'Студия: Atorie A.B.C.', 'Длительность: 24 мин.', 'Жанры: Комедия, Повседневность',
    'Метки: Еда, Чиби', 'Оценка Shikimori: 6.3', 'Shikimori: https://shikimori.io/animes/64867']) {
    assert.ok(text.includes(`\r\n${line}\r\n`) || text.startsWith(line + '\r\n'), line);
  }
  assert.ok(text.endsWith('\r\n\r\nОписание:\r\nОписание <b>\r\n'));
  // Пустая строка вида « мин.» без цифр не печатается в файле
  assert.equal(ctx.buildAnimeInfoText({ titleRu: 'X', duration: ' мин.' }), 'Название на русском: X\r\n\r\n'.replace('\r\n\r\n', '\r\n'));
});

// Маленький MP4: ftyp, moov (trak/.../stco со смещением куска видео, старый udta), mdat. moovLast - moov после mdat
function fakeMp4(ctx, moovLast) {
  const box = ctx.mp4Box;
  const ftyp = box('ftyp', new TextEncoder().encode('isom'));
  const moov = offset => box('moov', box('trak', box('mdia', box('minf', box('stbl', box('stco', ctx.u32(0, 1, offset)))))), box('udta', box('©too', ctx.u32(7))));
  const mdat = box('mdat', new TextEncoder().encode('VIDEO'));
  const parts = moovLast ? [ftyp, mdat, moov(ftyp.length + 8)] : [ftyp, moov(ftyp.length + moov(0).length + 8), mdat];
  return new Blob(parts, { type: 'video/mp4' });
}

// Смещение из stco и что лежит по нему
const readChunk = bytes => {
  const at = Buffer.from(bytes).indexOf('stco') + 12;
  const offset = new DataView(bytes.buffer).getUint32(at);
  return Buffer.from(bytes.subarray(offset, offset + 5)).toString();
};

test('tags go into moov/udta: the old udta is replaced, chunk offsets follow a grown moov, a trailing moov keeps them', async () => {
  const ctx = animeContext();
  const tags = ctx.animeTags({ titleRu: 'Пони', titleOriginal: 'Pony', year: '2026-09-27', genres: 'Комедия', description: 'Описание', publisher: 'Studio', tags: 'Еда' }, { volume: '1', number: '2' });
  assert.deepEqual(Array.from(tags, ([type]) => type), ['©nam', 'tvsh', '©alb', 'tvsn', 'tves', '©day', '©gen', 'desc', 'ldes', '©cmt', 'stik']);
  for (const moovLast of [false, true]) {
    const source = fakeMp4(ctx, moovLast);
    const tagged = new Uint8Array(await (await ctx.tagMp4(source, tags)).arrayBuffer());
    const text = Buffer.from(tagged);
    assert.ok(tagged.length > source.size);
    assert.equal(readChunk(tagged), 'VIDEO', moovLast ? 'moov в конце' : 'moov в начале');
    for (const part of ['udta', 'meta', 'hdlr', 'mdirappl', 'ilst', 'tvsh', 'Пони', 'Серия 2', 'Студия: Studio']) assert.ok(text.includes(part), part);
    assert.ok(text.includes(Buffer.from([0xA9, 0x6E, 0x61, 0x6D])), '©nam одним байтом 0xA9');
    assert.ok(!text.includes(Buffer.from([0xA9, 0x74, 0x6F, 0x6F])), 'старый udta убран');
    const tves = text.indexOf('tves');
    assert.equal(new DataView(tagged.buffer).getUint32(tves + 20), 2, 'номер серии - целое');
  }
  await assert.rejects(ctx.tagMp4(new Blob([ctx.mp4Box('mdat', new Uint8Array(4))]), tags), /нет блока moov/);
});

// Сервер видео: Range -> 206, тело двумя кусками; breakOnce(from) - тело этой части один раз обрывается после первого куска
function videoServer(file, { breakOnce = null } = {}) {
  const broken = new Set();
  return async (url, { headers }) => {
    const [from, to] = headers.Range.match(/(\d+)-(\d+)/).slice(1).map(Number);
    const piece = file.subarray(from, to + 1);
    const cut = from === breakOnce && !broken.has(from) && broken.add(from);
    const body = new ReadableStream({ start(c) { c.enqueue(piece.subarray(0, piece.length >> 1)); if (cut) c.error(new Error('обрыв')); else { c.enqueue(piece.subarray(piece.length >> 1)); c.close(); } } });
    return new Response(body, { status: 206, headers: { 'content-range': `bytes ${from}-${to}/${file.length}` } });
  };
}

test('fetchVideo: cancel stops in the middle of a part, pause holds the reads until resume', async () => {
  const file = Buffer.alloc((4 << 20) * 3, 1);
  let checks = 0;
  const ctx = animeContext({ fetch: videoServer(file) });
  await assert.rejects(ctx.fetchVideo('https://cdn.example/x.mp4', () => {}, () => { if (++checks > 2) throw ctx.canceledError(); }), error => error.canceled);

  const paused = animeContext({ fetch: videoServer(file) });
  paused.setTimeout = setTimeout; // checkPause ждёт по 100 мс
  const progress = [];
  paused.downloadControl.pause();
  const run = paused.fetchVideo('https://cdn.example/x.mp4', done => progress.push(done), () => {});
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.deepEqual(progress, [0], 'на паузе ни байта');
  paused.downloadControl.resume();
  assert.equal((await run).size, file.length);
});

test('fetchVideo: a part cut off mid-body is fetched again and its bytes are not counted twice', async () => {
  const file = Buffer.alloc((4 << 20) * 2, 2);
  const progress = [];
  const ctx = animeContext({ fetch: videoServer(file, { breakOnce: 4 << 20 }) });
  const blob = await ctx.fetchVideo('https://cdn.example/x.mp4', done => progress.push(done), () => {});
  assert.equal(blob.size, file.length);
  assert.equal(progress.at(-1), file.length);
  assert.ok(Math.max(...progress) <= file.length);
});

test('fetchVideo: the size from the first byte, then 4 MB parts in parallel, retried; no Range - the whole file', async () => {
  const file = Buffer.alloc((4 << 20) * 2 + 5, 0);
  file.write('END', file.length - 3);
  const calls = [];
  let inFlight = 0;
  let maxInFlight = 0;
  let failOnce = true;
  const fetch = async (url, { headers }) => {
    const [from, to] = headers.Range.match(/(\d+)-(\d+)/).slice(1).map(Number);
    calls.push(from);
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise(resolve => setImmediate(resolve));
    inFlight--;
    if (from === 4 << 20 && failOnce) { failOnce = false; return { ok: false, status: 503 }; }
    const piece = file.subarray(from, to + 1);
    const body = new ReadableStream({ start(c) { c.enqueue(piece.subarray(0, piece.length >> 1)); c.enqueue(piece.subarray(piece.length >> 1)); c.close(); } });
    return new Response(body, { status: 206, headers: { 'content-range': `bytes ${from}-${to}/${file.length}` } });
  };
  const ctx = animeContext({ fetch });
  const parts = [];
  const blob = await ctx.fetchVideo('https://cdn.example/x.mp4', (done, size) => parts.push([done, size]), () => {});
  assert.equal(blob.size, file.length);
  assert.equal(Buffer.from(await blob.slice(-3).arrayBuffer()).toString(), 'END');
  assert.equal(maxInFlight, 3);
  assert.deepEqual(calls.filter(from => from === 4 << 20).length, 2, 'упавшая часть запрошена ещё раз');
  assert.deepEqual(parts[0], [0, file.length]);
  assert.deepEqual(parts.at(-1), [file.length, file.length], 'в конце скачан весь файл');
  assert.ok(parts.some(([done]) => done % (4 << 20) !== 0 && done < file.length), 'ход виден и посреди части');

  const whole = animeContext({ fetch: async () => new Response('all') });
  assert.equal(await (await whole.fetchVideo('https://cdn.example/x.mp4', () => {}, () => {})).text(), 'all');
  // сервер без Range: файл целиком, но с той же отменой (audit #7)
  const canceled = animeContext({ fetch: async () => new Response('all') });
  await assert.rejects(canceled.fetchVideo('https://cdn.example/x.mp4', () => {}, () => { throw canceled.canceledError(); }), error => error.canceled);
  const broken = animeContext({ fetch: async () => ({ ok: false, status: 404 }) });
  await assert.rejects(broken.fetchVideo('https://cdn.example/x.mp4', () => {}, () => {}), /HTTP 404/);
});

test('downloadAnime resolves each selected episode through Kodik, tags the MP4 and saves it, skipping episodes without Kodik', async () => {
  const html = `<script src="/assets/js/app.player_single.abc.js"></script>
    var urlParams = '{"d":"kodikplayer.com","d_sign":"s1","pd":"kodikplayer.com","pd_sign":"s2","ref":"","ref_sign":"s3","advert_debug":true}';
    vInfo.type = 'seria'; vInfo.hash = 'h1'; vInfo.id = '42';`;
  const posts = [];
  const fetch = async (url, options) => {
    url = String(url);
    if (url.endsWith('.js')) return { ok: true, text: async () => 'x({type:"POST",url:atob("L2Z0b3Iy"),cache:!1})' }; // /ftor2
    if (options?.method === 'POST') {
      posts.push([url, Object.fromEntries(options.body)]);
      return { ok: true, json: async () => ({ links: { 360: [{ src: encodeKodik('//cdn.example/360.mp4:hls:manifest.m3u8') }], 720: [{ src: encodeKodik('//cdn.example/720.mp4:hls:manifest.m3u8') }] } }) };
    }
    if (url.startsWith('https://cdn.example/')) return new Response(mp4);
    if (url.startsWith('https://cover/')) return new Response(new Blob(['PNG'], { type: 'image/png' }));
    if (url.startsWith('data:')) return new Response(new Blob(['PNG'], { type: 'image/png' }));
    return { ok: true, text: async () => html };
  };
  const players = { 11: [{ player: 'Kodik', src: '//kodikplayer.com/seria/42/h1/720p', team: { id: 7, name: 'SHIZA' } }], 12: [] };
  const pageCall = async (siteKey, name, [apiPath]) => {
    assert.deepEqual([siteKey, name], ['animelib', 'animeApi']);
    return { success: true, data: { players: players[apiPath.split('/').pop()] } };
  };
  const ctx = animeContext({ fetch, pageCall });
  const mp4 = fakeMp4(ctx, false);
  const saved = [];
  const logs = [];
  const progress = [];
  const snapshot = {
    title: 'Пони', stored: { animeQuality: '480', animePlayer: 'kodik' },
    downloadData: {
      slug: 'x', tabId: 5, metadata: { titleRu: 'Пони', cover: 'https://cover/p.png' }, allCovers: [],
      chapters: [{ id: 11, volume: '1', number: '1', branchId: '7' }, { id: 12, volume: '1', number: '2' }, { id: 13, volume: '1', number: '3' }],
      selectedChapterIds: [11, 12]
    }
  };
  const result = await ctx.downloadAnime(snapshot, {
    log: (line, isError) => logs.push([line, !!isError]),
    progress: (done, total) => progress.push([done, total]),
    isCanceled: () => false,
    save: async (url, name, folder) => saved.push([url, name, folder])
  });
  assert.equal(result.filename, 'Пони');
  assert.deepEqual(Array.from(result.completeChapters, c => ({ ...c })), [{ volume: '1', number: '1' }]);
  assert.deepEqual(saved, [['blob:video', 'Описание.txt', 'Пони'], ['blob:video', 'poster.png', 'Пони'], ['blob:video', 'Пони - S01E01.mp4', 'Пони']]);
  assert.ok((await ctx.blobs[0].text()).startsWith('Название на русском: Пони\r\n'), 'Описание.txt');
  const file = Buffer.from(await ctx.blobs.at(-1).arrayBuffer());
  assert.ok(file.includes('tvsh') && file.includes('Пони'), 'описание записано в MP4');
  assert.equal(posts[0][0], 'https://kodikplayer.com/ftor2');
  assert.deepEqual([posts[0][1].hash, posts[0][1].id, posts[0][1].type, posts[0][1].d_sign, 'advert_debug' in posts[0][1]], ['h1', '42', 'seria', 's1', false]);
  assert.ok(logs.some(([line, isError]) => isError && line.includes('Серия 2') && line.includes('нет плеера Kodik')));
  assert.deepEqual(progress.at(-1), [1, 2]);

  // галочки «Видео» выключены: ни описания, ни обложки, только серия
  saved.length = 0;
  await ctx.downloadAnime({ ...snapshot, stored: { animeSaveText: false, animeSavePoster: false }, downloadData: { ...snapshot.downloadData, selectedChapterIds: [11] } }, {
    log: () => {}, progress: () => {}, isCanceled: () => false, save: async (url, name, folder) => saved.push([url, name, folder])
  });
  assert.deepEqual(saved.map(([, name]) => name), ['Пони - S01E01.mp4']);

  // озвучка, выбранная в редакторе глав, важнее выбранной при загрузке; обложка с компьютера - из dataUrl (audit #4, #6)
  players[11].push({ player: 'Kodik', src: '//kodikplayer.com/seria/43/h2/720p', team: { id: 20, name: 'AniDUB' } });
  saved.length = 0;
  logs.length = 0;
  await ctx.downloadAnime({
    ...snapshot, stored: { animeSaveText: false }, titleExtras: { chapterBranchOverrides: { 11: '20_20' } },
    downloadData: { ...snapshot.downloadData, selectedChapterIds: [11], allCovers: [{ url: 'my.png', dataUrl: 'data:image/png;base64,UE5H', type: 'file' }] }
  }, { log: line => logs.push(line), progress: () => {}, isCanceled: () => false, save: async (url, name) => saved.push([url, name]) });
  assert.ok(logs.some(line => line.includes('AniDUB')));
  assert.deepEqual(saved[0], ['blob:video', 'poster.png']);
});

test('only https Kodik hosts are requested: a foreign player, a //host endpoint and a non-https video link are refused', async () => {
  const requested = [];
  const fetch = async (url, options) => {
    requested.push([String(url), options?.method || 'GET']);
    if (String(url).endsWith('.js')) return { ok: true, text: async () => 'x({type:"POST",url:atob("' + btoa('//evil.test/steal') + '")})' };
    if (options?.method === 'POST') return { ok: true, json: async () => ({ links: { 720: [{ src: encodeKodik('//cdn.example/720.mp4') }] } }) };
    return { ok: true, text: async () => `<script src="/assets/js/app.player_single.x.js"></script> var urlParams = '{"d":"a","ref":""}'; vInfo.hash = 'h'; vInfo.id = '1';` };
  };
  const ctx = animeContext({ fetch });
  for (const src of ['//127.0.0.1:8080/admin', 'http://kodikplayer.com/seria/1', 'https://kodikplayer.com.evil.test/x', 'javascript:alert(1)']) {
    await assert.rejects(ctx.resolveKodik(src, 'max'), /Kodik: адрес не на kodikplayer\.com/, src);
  }
  assert.deepEqual(requested, []);
  const video = await ctx.resolveKodik('//kodikplayer.com/seria/1/h/720p', 'max');
  assert.equal(video.url, 'https://cdn.example/720.mp4');
  assert.deepEqual(requested.map(([url, method]) => `${method} ${url}`), [
    'GET https://kodikplayer.com/seria/1/h/720p', 'GET https://kodikplayer.com/assets/js/app.player_single.x.js', 'POST https://kodikplayer.com/ftor'
  ]);
  assert.throws(() => ctx.kodikMp4Url('http://cdn.example/720.mp4'), /не https/);
  for (const link of ['//localhost/x.mp4', '//192.168.1.1/x.mp4', '//2130706433/x.mp4', '//[::1]/x.mp4', '//router.lan/x.mp4', '//nas/x.mp4', '//8.8.8.8/x.mp4']) {
    assert.throws(() => ctx.kodikMp4Url(link), /локальную сеть/, link);
  }
  assert.equal(ctx.kodikMp4Url('//cloud.solodcdn.com/u/720.mp4:hls:manifest.m3u8'), 'https://cloud.solodcdn.com/u/720.mp4');
});

test('speed over the last 10 s, ETA = the rest of this episode plus as much for each next one', () => {
  const ctx = animeContext();
  let t = 0;
  const meter = ctx.createVideoMeter(3, () => t);
  const MB = 1048576;
  const first = meter.update(0, 0, 100 * MB);
  assert.deepEqual([first.speed, first.etaSeconds, first.estimated], [undefined, null, 'Вычисляется...']);
  t = 5000;
  let row = meter.update(0, 10 * MB, 100 * MB);
  assert.deepEqual([row.video, row.speed, row.episodeDownloaded, row.elapsed], [true, '2.0 МБ/с', '10 из 100 МБ', '5 сек']);
  assert.equal(row.etaSeconds, (90 + 2 * 100) / 2); // 90 МБ этой серии + 2 серии по 100 МБ при 2 МБ/с
  assert.equal(row.estimated, '2 мин 25 сек');
  meter.finishEpisode(100 * MB);
  t = 50000;
  row = meter.update(1, 20 * MB, 100 * MB); // окно 10 с: скорость не по всей загрузке, а по последним замерам
  assert.equal(row.totalDownloaded, '120.00 MB');
  assert.equal(row.speed, `${((120 - 10) / 45).toFixed(1)} МБ/с`);
});

test('downloadAnime stops on cancel and fails when nothing was saved', async () => {
  const ctx = animeContext({ fetch: async () => { throw new Error('offline'); }, pageCall: async () => ({ success: true, data: { players: [{ player: 'Kodik', src: '//k/x' }] } }) });
  const snapshot = { title: 'T', stored: { animeSaveInfo: false }, downloadData: { chapters: [{ id: 1, volume: '1', number: '1' }] } };
  const hooks = { log: () => {}, progress: () => {}, save: async () => {} };
  await assert.rejects(ctx.downloadAnime(snapshot, { ...hooks, isCanceled: () => false }), /Ни одна серия не скачана/);
  await assert.rejects(ctx.downloadAnime(snapshot, { ...hooks, isCanceled: () => true }), error => error.canceled === true);
});

test('AnimeLIB is wired in: title page, buttons under «Начать смотреть», engine page scripts, settings group', () => {
  const ctx = vm.createContext({ console, URL });
  vm.runInContext(source('src/utils/page-call.js'), ctx);
  assert.equal(ctx.isTitlePage('https://animelib.org/ru/anime/27380--umayuru-full-gate-anime'), true);
  assert.equal(ctx.isTitlePage('https://animelib.org/ru/anime/27380--umayuru-full-gate-anime/watch'), false);
  assert.deepEqual([ctx.siteTypeOf('animelib'), ctx.siteTypeOf('mangalib'), ctx.siteTypeOf('ranobelib')], ['anime', 'manga', 'ranobe']);
  assert.match(source('src/content/site-ui.js'), /animelib: \['a\.btn\.variant-primary\[href\*="\/watch"\]'\]/);
  for (const page of ['src/engine/engine.html', 'src/engine/background-firefox.html']) {
    assert.match(source(page), /engine\/anime\.js"><\/script>\s*<script src="\.\.\/engine\/engine\.js"/, page);
  }
  assert.match(source('src/html/settings.html'), /data-group="video" data-site-type="anime"/);
  for (const id of ['anime-save-info', 'anime-save-text', 'anime-save-poster']) {
    assert.match(source('src/html/settings.html'), new RegExp(`id="${id}" checked`), id);
    assert.match(source('src/core/settings.js'), new RegExp(`'${id}': true`), id);
  }
  assert.match(source('src/core/snapshot.js'), /'animeQuality', 'animeSaveInfo', 'animeSaveText', 'animeSavePoster'/);
  assert.match(source('src/core/snapshot.js'), /'animePlayer'/);
  assert.match(source('src/html/settings.html'), /id="anime-player"/);
  assert.match(source('src/html/panel.html'), /id="anime-player"/);
  // редакторы под аниме: без обложек, студия вместо художника и типа, серии без «Том/Глава», озвучка вместо перевода
  assert.match(source('src/core/panel.js'), /\.\.\.\(siteType === 'anime' \? \[\] : \[\{ id: 'covers'/);
  const metadata = source('src/editors/metadata.js');
  assert.match(metadata, /for \(const fieldId of \['artist', 'country'\]\)/);
  assert.match(metadata, /publisherLabel = 'Студия';/);
  assert.ok((metadata.match(/'publisher': publisherLabel/g) || []).length >= 1);
  const chapters = source('src/editors/chapters.js');
  assert.match(chapters, /label\.textContent = episode \? `Серия \$\{originalCh\.number\}/);
  assert.match(chapters, /episode \? 'Озвучка ' : 'Перевод '/);
  assert.equal((chapters.match(/episode: ch\.episode/g) || []).length, 2, 'флаг серии доходит до originalChapters');
});

test('resolveAnimelib validates URLs/servers, picks <= quality ceiling, and keeps valid subtitles only', () => {
  const ctx = animeContext();
  const servers = [
    { id: 'main', url: 'https://video1.cdnlibs.org/.аs/' },
    { id: 'secondary_1', url: 'https://video2.cdnlibs.org/' }
  ];
  const player = {
    player: 'Animelib',
    video_domain: 'main',
    team: { id: 7, name: 'AniSlovo' },
    video: {
      quality: [
        { href: '/uploads/v_360.mp4', quality: 360, bitrate: 700 },
        { href: '/uploads/v_1080_low.mp4', quality: 1080, bitrate: 2000 },
        { href: '/uploads/v_1080_hi.mp4', quality: 1080, bitrate: 3500 }
      ]
    },
    subtitles: [
      { format: 'ass', src: 'https://api.cdnlibs.org/uploads/subtitles/ep1.ass' },
      { format: 'ass', src: 'http://evil.example/bad.ass' }
    ]
  };
  const maxRes = ctx.resolveAnimelib(player, 'max', servers);
  assert.equal(maxRes.quality, 1080);
  assert.equal(maxRes.url, 'https://video1.cdnlibs.org/.%D0%B0s/uploads/v_1080_hi.mp4');
  assert.deepEqual(JSON.parse(JSON.stringify(maxRes.subtitles)), [{ format: 'ass', url: 'https://api.cdnlibs.org/uploads/subtitles/ep1.ass' }]);

  const capped = ctx.resolveAnimelib({ ...player, video_domain: 'secondary_1' }, '720', servers);
  assert.equal(capped.quality, 360);
  assert.equal(capped.url, 'https://video2.cdnlibs.org/uploads/v_360.mp4');

  assert.throws(() => ctx.animelibAssetUrl('http://video1.cdnlibs.org/a.mp4'), /не https/);
  assert.throws(() => ctx.animelibAssetUrl('https://127.0.0.1/a.mp4'), /недопустимый адрес/);
  assert.throws(() => ctx.animelibAssetUrl('https://evil.example/a.mp4'), /чужой адрес видео/);
});

test('downloadAnime defaults to Animelib (with .ass subs), warns once if not signed in, and falls back to Kodik or skips', async () => {
  const fetch = async (url, options) => {
    url = String(url);
    if (url.startsWith('https://video1.cdnlibs.org/.%D0%B0s/uploads/ep1_1080.mp4')) return new Response(mp4);
    if (url === 'https://api.cdnlibs.org/uploads/subtitles/s1.ass') return new Response(new Blob(['[Script Info]\nTitle: S1']));
    if (url.startsWith('https://kodikplayer.com/seria/')) {
      return { ok: true, text: async () => '<script src="/assets/js/app.player_single.js"></script>var urlParams=\'{"d":"kodikplayer.com","d_sign":"s1","pd":"kodikplayer.com","pd_sign":"s2","ref":"","ref_sign":"s3"}\';vInfo.type=\'seria\';vInfo.hash=\'h1\';vInfo.id=\'9\';' };
    }
    if (url.endsWith('.js')) return { ok: true, text: async () => 'x({type:"POST",url:atob("L2Z0b3I="),cache:!1})' };
    if (url.startsWith('https://cdn.example/')) return new Response(mp4);
    if (options?.method === 'POST') return { ok: true, json: async () => ({ links: { 720: [{ src: encodeKodik('//cdn.example/720.mp4') }] } }) };
    throw new Error('Unexpected fetch: ' + url);
  };
  let constantsCalls = 0;
  let auth = true;
  const pageCall = async (_site, _fn, [apiPath]) => {
    if (apiPath.startsWith('/api/constants')) {
      constantsCalls++;
      return { success: true, hasAuth: true, data: { videoServers: [{ id: 'main', url: 'https://video1.cdnlibs.org/.аs/' }] } };
    }
    if (apiPath === '/api/episodes/1') {
      return {
        success: true, hasAuth: auth,
        data: {
          players: auth ? [{
            player: 'Animelib', video_domain: 'main', team: { id: 1, name: 'AniSlovo' },
            video: { quality: [{ href: '/uploads/ep1_1080.mp4', quality: 1080, bitrate: 3000 }] },
            subtitles: [{ format: 'ass', src: 'https://api.cdnlibs.org/uploads/subtitles/s1.ass' }]
          }] : [{ player: 'Kodik', src: '//kodikplayer.com/seria/9/h1/720p', team: { id: 1, name: 'SHIZA' } }]
        }
      };
    }
    return { success: true, hasAuth: auth, data: { players: [] } };
  };
  const ctx = animeContext({ fetch, pageCall });
  const mp4 = fakeMp4(ctx, false);

  const saved = [];
  const logs = [];
  await ctx.downloadAnime({
    title: 'Тайтл', stored: { animeSaveText: false, animeSavePoster: false },
    downloadData: { slug: 't', tabId: 1, metadata: { titleRu: 'Тайтл' }, chapters: [{ id: 1, volume: '1', number: '1', branchId: '1' }], selectedChapterIds: [1] }
  }, { log: (l, e) => logs.push([l, !!e]), progress: () => {}, isCanceled: () => false, save: async (u, n) => saved.push(n) });
  assert.equal(constantsCalls, 1);
  assert.deepEqual(saved, ['Тайтл - S01E01.mp4', 'Тайтл - S01E01.ass']);
  assert.ok(logs.some(([l, e]) => !e && l.includes('[AnimeLIB]') && l.includes('1080p') && l.includes('субтитры (1)')));

  // Не вошёл в аккаунт: для серии 1 подсказка в логе + Kodik, для серии 2 нет ни того ни другого - ошибка про вход
  auth = false;
  saved.length = 0;
  logs.length = 0;
  await ctx.downloadAnime({
    title: 'Тайтл', stored: { animeSaveText: false, animeSavePoster: false },
    downloadData: {
      slug: 't', tabId: 1, metadata: { titleRu: 'Тайтл' },
      chapters: [{ id: 1, volume: '1', number: '1', branchId: '1' }, { id: 2, volume: '1', number: '2' }],
      selectedChapterIds: [1, 2]
    }
  }, { log: (l, e) => logs.push([l, !!e]), progress: () => {}, isCanceled: () => false, save: async (u, n) => saved.push(n) });
  assert.deepEqual(saved, ['Тайтл - S01E01.mp4']);
  assert.ok(logs.some(([l, e]) => !e && l.includes('войдите на AnimeLIB')));
  assert.ok(logs.some(([l, e]) => e && l.includes('Серия 2') && l.includes('войдите в аккаунт AnimeLIB')));
});

test('PAGE_CALLS.animeApi forwards auth headers and reports hasAuth status', async () => {
  const seen = [];
  const ctx = vm.createContext({
    window: { location: { href: 'https://v5.animelib.org/ru/anime/1--x' } },
    libsaverSiteConfig: () => ({ siteId: '5', referer: 'https://v5.animelib.org/' }),
    libsaverApiHeaders: cfg => ({ 'Site-Id': cfg.siteId, Authorization: 'Bearer tok123', 'Content-Type': 'application/json' }),
    fetch: async (url, init) => {
      seen.push({ url, headers: init.headers });
      return { ok: true, json: async () => ({ data: { ok: 1 } }) };
    }
  });
  vm.runInContext(source('src/core/page-calls.js') + '\nthis.PAGE_CALLS = PAGE_CALLS;', ctx);
  const res = await ctx.PAGE_CALLS.animeApi('/api/episodes/1');
  assert.equal(res.hasAuth, true);
  assert.equal(seen[0].headers.Authorization, 'Bearer tok123');
  assert.equal('Content-Type' in seen[0].headers, false);

  const errCtx = vm.createContext({
    window: { location: { href: 'https://v5.animelib.org/' } },
    libsaverSiteConfig: () => ({ siteId: '5', referer: 'https://v5.animelib.org/' }),
    libsaverApiHeaders: cfg => ({ 'Site-Id': cfg.siteId }),
    fetch: async () => ({ ok: false, status: 429, headers: new Headers({ 'retry-after': '5' }) })
  });
  vm.runInContext(source('src/core/page-calls.js') + '\nthis.PAGE_CALLS = PAGE_CALLS;', errCtx);
  const errRes = await errCtx.PAGE_CALLS.animeApi('/api/episodes/1');
  assert.equal(errRes.success, false);
  assert.equal(errRes.status, 429);
  assert.equal(errRes.retryAfter, 5);
});

test('saveTitleExtras refuses non-image/403 cover responses instead of saving poster.htm, and loadAnimeChapters handles small vs large anime honestly', async () => {
  const ctx = animeContext({
    fetch: async () => new Response('<html>403 Forbidden</html>', { status: 403, headers: { 'content-type': 'text/html' } })
  });
  const saved = [];
  const logs = [];
  await ctx.saveTitleExtras({
    stored: { animeSaveText: false, animeSavePoster: true },
    downloadData: { metadata: { cover: 'https://cover.hentaicdn.org/uploads/anime/1/cover/a.jpg' }, allCovers: [] }
  }, 'Тайтл', { save: async (u, n) => saved.push(n), log: (l, e) => logs.push([l, !!e]) });
  assert.deepEqual(saved, []);
  assert.ok(logs.some(([l, e]) => e && l.includes('Не удалось сохранить обложку')));

  // Проверка 200 HTML вместо картинки
  const htmlCtx = animeContext({
    fetch: async () => new Response('<html>blocked</html>', { status: 200, headers: { 'content-type': 'text/html' } })
  });
  logs.length = 0;
  await htmlCtx.saveTitleExtras({
    stored: { animeSaveText: false, animeSavePoster: true },
    downloadData: { metadata: { cover: 'https://cover.hentaicdn.org/a.jpg' }, allCovers: [] }
  }, 'Тайтл', { save: async (u, n) => saved.push(n), log: (l, e) => logs.push([l, !!e]) });
  assert.deepEqual(saved, []);
  assert.ok(logs.some(([l, e]) => e && l.includes('не картинку')));

  // api.js: <= 24 серий -> реальные озвучки по каждой серии; > 24 (как One Piece) -> без фальшивых 1180 сер. и лишних 1180 запросов
  const calls = [];
  const apiCtx = vm.createContext({
    setTimeout: fn => fn(),
    siteKeyOfTab: async () => 'animelib',
    pageCall: async (_site, _fn, [apiPath]) => {
      calls.push(apiPath);
      if (apiPath.startsWith('/api/episodes?anime_id=small')) {
        return { success: true, data: [{ id: 1, season: '1', number: '1' }, { id: 2, season: '1', number: '2' }] };
      }
      if (apiPath.startsWith('/api/episodes?anime_id=big')) {
        return { success: true, data: Array.from({ length: 30 }, (_, i) => ({ id: 100 + i, season: '1', number: String(i + 1) })) };
      }
      if (apiPath.startsWith('/api/anime/')) {
        return { success: true, data: { time: { value: null, formated: ' мин.' }, teams: [{ id: 1, name: 'Team A' }, { id: 2, name: 'Team B' }] } };
      }
      if (apiPath === '/api/episodes/1') return { success: true, data: { players: [{ team: { id: 1, name: 'Team A' } }, { team: { id: 2, name: 'Team B' } }] } };
      if (apiPath === '/api/episodes/2') return { success: true, data: { players: [{ team: { id: 1, name: 'Team A' } }] } };
      return { success: true, data: {} };
    }
  });
  vm.runInContext(source('src/core/api.js'), apiCtx);
  const small = await apiCtx.loadAnimeChapters(1, 'small');
  assert.deepEqual(Array.from(small.chapters[0].branches, b => b.teams[0].name), ['Team A', 'Team B']);
  assert.deepEqual(Array.from(small.chapters[1].branches, b => b.teams[0].name), ['Team A']);
  assert.equal(Boolean(small.chapters[0].teamsPending), false);

  calls.length = 0;
  const big = await apiCtx.loadAnimeChapters(1, 'big');
  assert.equal(calls.filter(c => c.startsWith('/api/episodes/')).length, 0);
  assert.equal(big.chapters.length, 30);
  assert.equal(big.chapters[0].teamsPending, true);
  assert.deepEqual(Array.from(big.chapters[0].branches), []);
  assert.deepEqual(Array.from(big.titleTeams, t => t.teams[0].name), ['Team A', 'Team B']);

  const meta = await apiCtx.loadAnimeMetadata(1, 'small');
  assert.equal(meta.metadata.duration, '');

  // downloadAnime учитывает translatorPriority целиком (если #1 отсутствует в серии - берёт #2, а не случайную)
  const dlCtx = animeContext({
    fetch: async () => new Response(fakeMp4(animeContext(), false)),
    pageCall: async () => ({
      success: true, hasAuth: true,
      data: {
        players: [
          { player: 'Kodik', src: '//kodikplayer.com/seria/1/h/720p', team: { id: 1, name: 'Other' } },
          { player: 'Animelib', video_domain: 'main', team: { id: 20, name: 'SHIZA' }, video: { quality: [{ href: '/u/20.mp4', quality: 1080 }] } }
        ]
      }
    })
  });
  const dlLogs = [];
  await dlCtx.downloadAnime({
    title: 'Очередь',
    stored: { animeSaveText: false, animeSavePoster: false },
    titleExtras: { chapterBranchOverrides: {}, translatorPriority: ['999_999', '20_20'] },
    downloadData: { slug: 'o', tabId: 1, metadata: { titleRu: 'Очередь' }, chapters: [{ id: 1, volume: '1', number: '1', branchId: '999' }], selectedChapterIds: [1] }
  }, { log: l => dlLogs.push(l), progress: () => {}, isCanceled: () => false, save: async () => {} });
  assert.ok(dlLogs.some(l => l.includes('SHIZA') && l.includes('[AnimeLIB]')));
});

test('downloadAnime retries HTTP 429 from animeApi and records saved episodes incrementally even if canceled later', async () => {
  let epCalls = 0;
  let canceled = false;
  const pageCall = async (_site, _fn, [apiPath]) => {
    if (apiPath === '/api/constants?fields[]=videoServers') {
      return { success: true, hasAuth: true, data: { videoServers: [{ id: 'main', url: 'https://video1.cdnlibs.org/.аs/' }] } };
    }
    if (apiPath === '/api/episodes/1') {
      epCalls++;
      if (epCalls === 1) return { success: false, status: 429, retryAfter: 1, error: 'HTTP 429', hasAuth: true };
      return {
        success: true, hasAuth: true,
        data: { players: [{ player: 'Animelib', video_domain: 'main', team: { id: 7, name: 'AniLibria' }, video: { quality: [{ href: '/u/1.mp4', quality: 1080 }] } }] }
      };
    }
    return {
      success: true, hasAuth: true,
      data: { players: [{ player: 'Animelib', video_domain: 'main', team: { id: 7, name: 'AniLibria' }, video: { quality: [{ href: '/u/2.mp4', quality: 1080 }] } }] }
    };
  };
  const ctx = animeContext({
    fetch: async () => new Response(fakeMp4(animeContext(), false)),
    pageCall
  });
  const savedEpisodes = [];
  const logs = [];
  await assert.rejects(ctx.downloadAnime({
    title: 'Ван-Пис',
    stored: { animeSaveText: false, animeSavePoster: false },
    downloadData: {
      slug: 'op', tabId: 1, metadata: { titleRu: 'Ван-Пис' },
      chapters: [{ id: 1, volume: '1', number: '1' }, { id: 2, volume: '1', number: '2' }],
      selectedChapterIds: [1, 2]
    }
  }, {
    log: l => logs.push(l),
    progress: () => {},
    isCanceled: () => canceled,
    save: async () => {},
    onEpisodeDone: ch => {
      savedEpisodes.push({ ...ch });
      canceled = true; // отмена после 1-й серии: 1-я должна уже числиться скачанной
    }
  }), error => error.canceled === true);
  assert.equal(epCalls, 2);
  assert.ok(logs.some(l => l.includes('Лимит запросов AnimeLIB (429)')));
  assert.deepEqual(savedEpisodes, [{ volume: '1', number: '1' }]);
});

test('saveTitleExtras falls back from 404 *_orig.jpg to default URL and metadata.cover', async () => {
  const seen = [];
  const ctx = animeContext({
    fetch: async url => {
      seen.push(url);
      if (url.includes('_orig.jpg')) {
        return new Response('<html>404</html>', { status: 404, headers: { 'content-type': 'text/html' } });
      }
      return new Response(new Blob(['JPG'], { type: 'image/jpeg' }));
    }
  });
  const saved = [];
  const logs = [];
  await ctx.saveTitleExtras({
    stored: { animeSaveText: false, animeSavePoster: true },
    downloadData: {
      allCovers: [{ url: 'https://cover.cdnlibs.org/uploads/anime/26821/cover/abc_orig.jpg', type: 'url' }],
      metadata: { cover: 'https://cover.hentaicdn.org/uploads/anime/26821/cover/abc.jpg' }
    }
  }, 'Табакошка', { save: async (_u, n) => saved.push(n), log: (l, e) => logs.push([l, !!e]) });
  assert.deepEqual(seen, [
    'https://cover.cdnlibs.org/uploads/anime/26821/cover/abc_orig.jpg',
    'https://cover.cdnlibs.org/uploads/anime/26821/cover/abc.jpg'
  ]);
  assert.deepEqual(saved, ['poster.jpg']);
  assert.deepEqual(logs, []);

  // Если первая обложка из /covers полностью недоступна, берётся metadata.cover
  const seen2 = [];
  const ctx2 = animeContext({
    fetch: async url => {
      seen2.push(url);
      if (url.includes('broken')) return new Response('nope', { status: 404 });
      return new Response(new Blob(['PNG'], { type: 'image/png' }));
    }
  });
  const saved2 = [];
  await ctx2.saveTitleExtras({
    stored: { animeSaveText: false, animeSavePoster: true },
    downloadData: {
      allCovers: [{ url: 'https://cover.cdnlibs.org/broken.jpg', type: 'url' }],
      metadata: { cover: 'https://cover.hentaicdn.org/working.png' }
    }
  }, 'Табакошка', { save: async (_u, n) => saved2.push(n), log: () => {} });
  assert.deepEqual(seen2, ['https://cover.cdnlibs.org/broken.jpg', 'https://cover.hentaicdn.org/working.png']);
  assert.deepEqual(saved2, ['poster.png']);
});

test('fetchVideo aborts a hanging request immediately when canceled', async () => {
  let canceled = false;
  let aborted = false;
  const ctx = vm.createContext({
    console, URL, URLSearchParams, Blob, atob, btoa, setTimeout, clearTimeout, setInterval, clearInterval, AbortController, TextEncoder,
    window: { getStatisticsValue: () => 0 },
    canceledError: () => Object.assign(new Error('Загрузка отменена'), { canceled: true }),
    fetch: (_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => {
        aborted = true;
        reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
      });
    })
  });
  vm.runInContext(source('src/core/download.js') + '\nthis.downloadControl = downloadControl;' + source('src/engine/anime.js'), ctx);
  const stop = () => { if (canceled) throw ctx.canceledError(); };
  setTimeout(() => { canceled = true; }, 50);
  await assert.rejects(ctx.fetchVideo('https://cdn.example/video.mp4', () => {}, stop), err => err.canceled === true);
  assert.equal(aborted, true);
});
