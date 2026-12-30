// api.js - Модуль для работы с API ranobelib.me, mangalib.me, hentailib.me, shlib.life, animelib.org

// Функция для извлечения текста из сложной структуры summary
function extractDescriptionText(summary) {
  if (!summary || !summary.content || !Array.isArray(summary.content)) {
    return '';
  }

  const paragraphs = [];
  
  summary.content.forEach(paragraph => {
    if (paragraph.type === 'paragraph' && paragraph.content && Array.isArray(paragraph.content)) {
      const paragraphText = extractTextFromNodes(paragraph.content);
      if (paragraphText) {
        paragraphs.push(paragraphText);
      }
    }
  });

  return paragraphs.join('\n\n');
}

// Рекурсивная функция для извлечения текста из content nodes
function extractTextFromNodes(nodes) {
  if (!nodes || !Array.isArray(nodes)) {
    return '';
  }

  let result = '';
  
  nodes.forEach(node => {
    if (node.type === 'text' && node.text) {
      result += node.text;
    }
  });

  return result;
}

// AnimeLIB: запрос к API через страницу сайта, ответ - поле data
async function animeApi(tabId, path) {
  const result = await pageCall('animelib', 'animeApi', [path], tabId);
  if (!result?.success) {
    throw Object.assign(new Error(result?.error || 'Нет ответа API AnimeLIB'), {
      status: result?.status || 0,
      retryAfter: result?.retryAfter || 0
    });
  }
  return result.data;
}

const namesOf = list => Array.isArray(list) ? list.map(item => item?.rus_name || item?.name || '').filter(Boolean).join(', ') : '';

const ANIME_EAGER_TEAM_LIMIT = 24;
const ANIME_GENTLE_THRESHOLD = 72;

// Уникальные команды (озвучки / субтитры), реально присутствующие в players серии AnimeLIB
function extractAnimeEpisodeBranches(players) {
  const byTeam = new Map();
  for (const player of players || []) {
    const id = player?.team?.id;
    if (id == null || byTeam.has(String(id))) continue;
    byTeam.set(String(id), { branch_id: id, teams: [{ id, name: player.team?.name || 'Неизвестный' }] });
  }
  return [...byTeam.values()];
}

async function loadAnimeEpisodeTeams(tabId, episodeId) {
  const details = await animeApi(tabId, `/api/episodes/${encodeURIComponent(episodeId)}`);
  return extractAnimeEpisodeBranches(details?.players);
}

// Адаптивная очередь проверки озвучек серий:
// до 72 серий — быстрый щадящий старт (~90 мс), больше 72 — плавный старт (~200 мс) с автоторможением при 429 и возвратом скорости
async function fetchAnimeEpisodeTeamsQueue({ episodes, tabId = null, fetchEpisode = loadAnimeEpisodeTeams, onEpisode, onRateLimit, isAborted, controller }) {
  const list = [...(episodes || [])];
  if (!list.length && !controller) return new Map();
  const gentle = list.length > ANIME_GENTLE_THRESHOLD;
  const baseDelay = gentle ? 150 : 90;
  const startConcurrency = gentle ? 3 : 4;
  let activeConcurrency = startConcurrency;
  let delayMs = baseDelay;
  let nextStartAt = 0;
  let pauseUntil = 0;
  let backoffMs = 2500;
  let consecutiveOk = 0;
  const attempts = new Map();
  const results = new Map();
  const urgentQueue = [];
  const urgentWaiters = new Map();
  const inFlight = new Set();
  const queue = list.slice();
  const sleep = ms => new Promise(resolve => (typeof setTimeout === 'function' ? setTimeout(resolve, ms) : resolve()));

  const settleUrgent = (id, fn) => {
    const waiters = urgentWaiters.get(id);
    if (!waiters) return;
    urgentWaiters.delete(id);
    for (const w of waiters) fn(w);
  };

  if (controller) {
    controller.requestEpisode = episode => {
      if (results.has(episode.id)) return Promise.resolve(results.get(episode.id));
      return new Promise((resolve, reject) => {
        const listForId = urgentWaiters.get(episode.id) || [];
        listForId.push({ resolve, reject });
        urgentWaiters.set(episode.id, listForId);
        const queuedIdx = queue.findIndex(item => item.id === episode.id);
        if (queuedIdx >= 0) queue.splice(queuedIdx, 1);
        if (!inFlight.has(episode.id) && !urgentQueue.some(item => item.id === episode.id)) {
          urgentQueue.unshift(episode);
        }
      });
    };
  }

  const runWorker = async workerIndex => {
    while ((urgentQueue.length > 0 || queue.length > 0) && !isAborted?.()) {
      if (workerIndex >= activeConcurrency) {
        await sleep(Math.max(150, delayMs));
        continue;
      }
      const now = Date.now();
      const slot = Math.max(now, pauseUntil, nextStartAt);
      nextStartAt = slot + delayMs;
      if (slot > now) await sleep(slot - now);
      while (pauseUntil > Date.now() && !isAborted?.()) {
        await sleep(pauseUntil - Date.now());
      }
      if (isAborted?.()) return;
      const episode = urgentQueue.shift() || queue.shift();
      if (!episode || isAborted?.()) return;
      if (results.has(episode.id)) {
        settleUrgent(episode.id, w => w.resolve(results.get(episode.id)));
        continue;
      }
      const tries = (attempts.get(episode.id) || 0) + 1;
      attempts.set(episode.id, tries);
      inFlight.add(episode.id);
      try {
        const branches = await fetchEpisode(tabId, episode.id);
        backoffMs = 2500;
        consecutiveOk++;
        if (consecutiveOk >= 10) {
          consecutiveOk = 0;
          delayMs = Math.max(baseDelay, Math.round(delayMs * 0.85));
          if (activeConcurrency < startConcurrency) activeConcurrency++;
        }
        results.set(episode.id, branches);
        await onEpisode?.(episode, branches);
        settleUrgent(episode.id, w => w.resolve(branches));
      } catch (err) {
        const rateLimited = err?.status === 429 || /HTTP 429/.test(String(err?.message || ''));
        if (rateLimited && tries < 5) {
          consecutiveOk = 0;
          const wait = Math.min(20000, Math.max(backoffMs, (err?.retryAfter || 0) * 1000));
          pauseUntil = Math.max(pauseUntil, Date.now() + wait);
          activeConcurrency = 1;
          delayMs = Math.min(700, Math.max(delayMs, Math.round(delayMs * 1.4)));
          backoffMs = Math.min(20000, Math.round(wait * 1.6));
          onRateLimit?.(wait);
          if (urgentWaiters.has(episode.id)) urgentQueue.unshift(episode);
          else queue.unshift(episode);
        } else if (tries < 2 && !isAborted?.()) {
          pauseUntil = Math.max(pauseUntil, Date.now() + 800);
          if (urgentWaiters.has(episode.id)) urgentQueue.push(episode);
          else queue.push(episode);
        } else {
          settleUrgent(episode.id, w => w.reject(err));
        }
      } finally {
        inFlight.delete(episode.id);
      }
    }
  };

  await Promise.all(Array.from({ length: startConcurrency }, (_, index) => runWorker(index)));
  return results;
}

// Серии AnimeLIB в виде глав: сезон - том. Какие озвучки есть у серии, API отдаёт только по каждой серии отдельно (/api/episodes/{id}):
// до 24 серий загружаем озвучки сразу, при большом числе - не тормозим открытие окна и проверяем плавно в фоне в разделе «Серии»
async function loadAnimeChapters(tabId, slug) {
  const [episodes, title] = await Promise.all([
    animeApi(tabId, `/api/episodes?anime_id=${encodeURIComponent(slug)}`),
    animeApi(tabId, `/api/anime/${encodeURIComponent(slug)}?fields[]=teams`)
  ]);
  const titleTeams = (title.teams || []).map(team => ({ branch_id: team.id, teams: [{ id: team.id, name: team.name }] }));
  const eagerMap = episodes.length <= ANIME_EAGER_TEAM_LIMIT
    ? await fetchAnimeEpisodeTeamsQueue({ episodes, tabId })
    : new Map();

  const chapters = episodes.map(episode => {
    const known = eagerMap.has(episode.id);
    return {
      id: episode.id,
      volume: episode.season || '1',
      number: episode.number,
      name: episode.name || '',
      episode: true,
      branches: known ? eagerMap.get(episode.id) : [],
      ...(!known && { teamsPending: true })
    };
  });
  return { success: true, slug, chapters, titleTeams };
}

async function loadAnimeMetadata(tabId, slug) {
  const fields = ['eng_name', 'otherNames', 'summary', 'releaseDate', 'genres', 'tags', 'teams', 'authors', 'publisher', 'anime_status_id', 'time', 'episodes_count', 'type_id'];
  const data = await animeApi(tabId, `/api/anime/${encodeURIComponent(slug)}?${fields.map(field => `fields[]=${field}`).join('&')}`);
  const rawDuration = String(data.time?.formated || '').trim();
  const metadata = {
    titleRu: data.rus_name || '',
    titleEn: data.eng_name || '',
    titleOriginal: data.name || '',
    titleAlt: Array.isArray(data.otherNames) ? data.otherNames.join('\n') : '',
    author: namesOf(data.authors),
    artist: '',
    year: data.releaseDate || '',
    status: data.status?.label || '',
    country: '',
    releaseFormat: data.type?.label || '',
    publisher: namesOf(data.publisher), // у AnimeLIB здесь студия
    ageRestriction: data.ageRestriction?.label || '',
    description: extractDescriptionText(data.summary) || '',
    genres: namesOf(data.genres),
    tags: namesOf(data.tags), // через запятую, без #: в MP4 (комментарий ©cmt) и «Описание.txt» метки уходят как есть
    cover: data.cover?.default || data.cover?.md || '',
    allCovers: [],
    totalChapters: data.items_count?.uploaded || 0,
    duration: Number(data.time?.value) > 0 && /\d/.test(rawDuration) ? rawDuration : '',
    rating: data.shiki_rate ? String(data.shiki_rate) : '',
    shikimori: data.shikimori_href || ''
  };
  return { success: true, metadata, slug };
}

// Загрузка глав; slug нужен только AnimeLIB (страничный вызов глав берёт его из адреса вкладки)
async function loadChapters(tabId, slug) {
  try {
    const siteKey = await siteKeyOfTab(tabId);
    if (siteKey === 'animelib') return await loadAnimeChapters(tabId, slug);
    const result = await pageCall(siteKey, 'chapters', [], tabId);
    if (!result || !result.success) {
      return { success: false, error: result?.error || 'Не удалось загрузить главы' };
    }

    return result;

  } catch (err) {
    return { success: false, error: 'Ошибка выполнения скрипта: ' + err.message };
  }
}

// Загрузка метаданных
async function loadMetadata(tabId, slug) {
  try {
    const siteKey = await siteKeyOfTab(tabId);
    if (siteKey === 'animelib') return await loadAnimeMetadata(tabId, slug);
    const domData = await pageCall(siteKey, 'metadata', [], tabId);

    if (domData) {
      if (!domData || !domData.slug || !domData.config) {
        throw new Error('Invalid DOM data structure');
      }
      
      const infoData = await pageCall(siteKey, 'metadataExtra', [domData.slug, domData.config], tabId);

      if (infoData) {
        if (infoData && infoData.data) {
          const metadata = {
            titleRu: infoData.data.rus_name || '',
            titleEn: infoData.data.eng_name || '',
            titleOriginal: infoData.data.name || '',
            titleAlt: Array.isArray(infoData.data.otherNames) 
              ? infoData.data.otherNames.join('\n') 
              : '',
            author: Array.isArray(infoData.data.authors) 
              ? infoData.data.authors.map(a => a?.name || '').filter(Boolean).join(', ') 
              : '',
            artist: Array.isArray(infoData.data.artists)
              ? infoData.data.artists.map(a => a?.name || '').filter(Boolean).join(', ')
              : '',
            year: infoData.data.releaseDate || '',
            status: `${infoData.data.status?.label || ''} / ${infoData.data.scanlateStatus?.label || ''}`,
            country: infoData.data.type?.label || '',
            releaseFormat: Array.isArray(infoData.data.format)
              ? infoData.data.format.map(f => f?.name || '').filter(Boolean).join(', ')
              : '',
            publisher: Array.isArray(infoData.data.publisher)
              ? infoData.data.publisher.map(p => p?.name || '').filter(Boolean).join(', ')
              : '',
            ageRestriction: infoData.data.ageRestriction?.label || '',
            description: extractDescriptionText(infoData.data.summary) || '',
            genres: Array.isArray(infoData.data.genres) 
              ? infoData.data.genres.map(g => g?.name || '').filter(Boolean).join(', ') 
              : '',
            tags: Array.isArray(infoData.data.tags)
              ? infoData.data.tags.map(t => t?.name ? `#${t.name.replace(/\s+/g, '')}` : '').filter(Boolean).join(' ')
              : '',
            cover: infoData.data.cover?.default || infoData.data.cover?.md || '',
            allCovers: [],
            totalChapters: infoData.data.items_count?.uploaded || 0
          };
          
          return { success: true, metadata, slug: domData.slug };
        }
      }
    }
    return { success: false, error: 'Не удалось загрузить метаданные' };
  } catch (e) {
    console.error('Ошибка при загрузке метаданных:', e);
    return { success: false, error: e.message };
  }
}

// Загрузка обложек
async function loadCovers(tabId, slug) {
  try {
    const siteKey = await siteKeyOfTab(tabId);
    const coversData = siteKey === 'animelib'
      ? { data: await animeApi(tabId, `/api/anime/${encodeURIComponent(slug)}/covers`) }
      : await pageCall(siteKey, 'covers', [slug], tabId);

    if (coversData) {
      if (coversData && Array.isArray(coversData.data)) {
        const sortedCovers = coversData.data.sort((a, b) => a.order - b.order);
        const allCovers = sortedCovers.map(cover => {
          let url;
          if (typeof cover.cover === 'string') {
            url = cover.cover;
          } else if (typeof cover.cover === 'object' && cover.cover !== null) {
            url = cover.cover?.orig || cover.cover?.default || cover.cover?.md;
          } else {
            url = null;
          }
          return url;
        }).filter(url => typeof url === 'string' && url.length > 0);
        
        return { success: true, covers: allCovers };
      }
    }
    return { success: false, error: 'Не удалось загрузить обложки' };
  } catch (e) {
    console.error('Ошибка при загрузке обложек:', e);
    return { success: false, error: e.message };
  }
}
