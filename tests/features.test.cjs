// Поиск глав, «Выбрать новые», разбивка на файлы, резервная копия настроек, подсказки к ошибкам, зеркала сайтов
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const source = file => fs.readFileSync(path.join(root, file), 'utf8');
function functionSource(file, name) {
  const text = source(file);
  const match = new RegExp(`(?:async )?function ${name}\\(`).exec(text);
  assert.ok(match, `Missing function: ${name}`);
  return text.slice(match.index, text.indexOf('\n}', match.index) + 2);
}
const json = value => JSON.parse(JSON.stringify(value));

const range = () => {
  const ctx = vm.createContext({});
  vm.runInContext(source('src/core/chapter-range.js') + '\nthis.downloadedStoreKey = downloadedStoreKey;', ctx); // const не попадает в контекст сам
  return ctx;
};
const chapters = [
  { id: 'a', volume: 1, number: '1', name: 'Начало' },
  { id: 'b', volume: 1, number: '2', name: 'Дорога' },
  { id: 'c', volume: 1, number: '2.5', name: 'Экстра' },
  { id: 'd', volume: 2, number: '10', name: '', displayTitle: 'Глава 10. Конец' }
];

test('findChapters: exact number, range in any order, name or display title, only among selected', () => {
  const { findChapters } = range();
  assert.deepEqual(json(findChapters(chapters, '2')), [1]);
  assert.deepEqual(json(findChapters(chapters, '2,5')), [2]);
  assert.deepEqual(json(findChapters(chapters, '10 - 2')), [1, 2, 3]);
  assert.deepEqual(json(findChapters(chapters, 'ДОРОГ')), [1]);
  assert.deepEqual(json(findChapters(chapters, 'конец')), [3]);
  assert.deepEqual(json(findChapters(chapters, '', new Set(['a', 'd']))), [0, 3]);
  assert.deepEqual(json(findChapters(chapters, 'экстра', new Set(['a']))), []);
});

test('findChapters: search by translator or team name in branchTeamName or branches', () => {
  const { findChapters } = range();
  const translatorChapters = [
    { id: '1', number: '1', branchTeamName: 'avgystinal' },
    { id: '2', number: '2', branchTeamName: 'TLSamurai' },
    { id: '3', number: '3', branches: [{ teams: [{ id: 1, name: 'Spokon Jutsu Team' }] }] },
    { id: '4', number: '4', branchTeamName: 'Spokon Jutsu Team' },
    { id: '5', number: '5', branches: [{ user: { username: 'avgystinal' } }] }
  ];

  assert.deepEqual(json(findChapters(translatorChapters, 'Spokon Jutsu Team')), [2, 3]);
  assert.deepEqual(json(findChapters(translatorChapters, 'spokon')), [2, 3]);
  assert.deepEqual(json(findChapters(translatorChapters, 'avgystinal')), [0, 4]);
  assert.deepEqual(json(findChapters(translatorChapters, 'samurai')), [1]);
});
test('findChapters: multi-condition with ; (OR) and + (AND)', () => {
  const { findChapters } = range();
  const testChapters = [
    { id: '1', number: '1', name: 'Любовь и голуби', branchTeamName: 'Spokon' },
    { id: '2', number: '2', name: 'Обычный день', branchTeamName: 'Spokon' },
    { id: '3', number: '5', name: 'Любовь зла', branchTeamName: 'avgystinal' },
    { id: '4', number: '10', name: 'Финал', branchTeamName: 'TLSamurai' },
    { id: '5', number: '25', name: 'Экстра', branchTeamName: 'KitKut' },
  ];

  // OR (;) queries
  assert.deepEqual(json(findChapters(testChapters, 'Spokon ; TLSamurai')), [0, 1, 3]);
  assert.deepEqual(json(findChapters(testChapters, '1 ; 5 ; 25')), [0, 2, 4]);
  assert.deepEqual(json(findChapters(testChapters, '1-2 ; 10-30')), [0, 1, 3, 4]);

  // AND (+) queries
  assert.deepEqual(json(findChapters(testChapters, 'Любовь + Spokon')), [0]);
  assert.deepEqual(json(findChapters(testChapters, 'Любовь + avgystinal')), [2]);
  assert.deepEqual(json(findChapters(testChapters, '1-5 + Spokon')), [0, 1]);
  assert.deepEqual(json(findChapters(testChapters, '1-5 + KitKut')), []);

  // Combined (; and +) queries
  assert.deepEqual(json(findChapters(testChapters, '1-2 + Spokon ; 10 + TLSamurai')), [0, 1, 3]);
  assert.deepEqual(json(findChapters(testChapters, 'Любовь + Spokon ; Экстра + KitKut')), [0, 4]);

  // Tolerant to spaces and empty delimiters
  assert.deepEqual(json(findChapters(testChapters, '  ;  Spokon  ;  ')), [0, 1]);
  assert.deepEqual(json(findChapters(testChapters, 'Spokon + ')), [0, 1]);
  assert.deepEqual(json(findChapters(testChapters, '; ; + +')), [0, 1, 2, 3, 4]);
});


test('downloaded chapters are keyed by volume and number, so another translation still counts as downloaded', () => {
  const { mergeDownloaded, newChapterIds, downloadedStoreKey } = range();
  assert.equal(downloadedStoreKey('1--x'), 'downloadedChapters:1--x');
  const stored = mergeDownloaded(['1:1'], [{ volume: 1, number: '1' }, { volume: 1, number: '2' }]);
  assert.deepEqual(json(stored), ['1:1', '1:2']);
  assert.deepEqual(json(newChapterIds(chapters, stored)), ['c', 'd']);
  assert.deepEqual(json(newChapterIds([{ id: 'other-branch', volume: 1, number: '2' }], stored)), []);
});

test('split: parts of N chapters, numbered file names that sort in order', () => {
  const ctx = vm.createContext({});
  vm.runInContext(functionSource('src/engine/engine.js', 'splitParts') + functionSource('src/engine/engine.js', 'partFilename'), ctx);
  const list = Array.from({ length: 25 }, (_, i) => ({ number: String(i + 1) }));
  assert.deepEqual(json(ctx.splitParts(list, 0)), [null]);
  assert.deepEqual(json(ctx.splitParts(list, 25)), [null]);
  assert.deepEqual(json(ctx.splitParts(list, 10).map(part => part.length)), [10, 10, 5]);
  assert.equal(ctx.partFilename('Тайтл.epub', 0, 12, list.slice(0, 10)), 'Тайтл - 01 (1-10).epub');
  assert.equal(ctx.partFilename('Тайтл', 2, 3, list.slice(20, 21)), 'Тайтл - 3 (21)');
});

test('settings backup: only LibSaver files, only known keys', () => {
  const ctx = vm.createContext({});
  const text = source('src/core/settings.js');
  vm.runInContext(text.slice(text.indexOf('const BACKUP_APP'), text.indexOf('\n}', text.indexOf('function parseSettingsBackup')) + 2), ctx);
  const parse = (data, known = ['imageQuality', 'theme']) => ctx.parseSettingsBackup(typeof data === 'string' ? data : JSON.stringify(data), known);
  assert.deepEqual(json(parse({ app: 'LibSaver', settings: { imageQuality: 'FHD', theme: null, 'titleData:x': {}, evil: 1 } })), { imageQuality: 'FHD' });
  assert.throws(() => parse('{oops'), /не JSON/);
  assert.throws(() => parse({ app: 'Other', settings: {} }), /не резервная копия/);
  assert.throws(() => parse({ app: 'LibSaver', settings: [] }), /не резервная копия/);
  assert.throws(() => parse({ app: 'LibSaver', settings: { unknown: 1 } }), /нет настроек/);
});

test('a failed download says what to do next', () => {
  const ctx = vm.createContext({ console, chrome: {} });
  vm.runInContext(source('src/utils/page-call.js') + source('src/core/downloads-view.js'), ctx);
  assert.match(ctx.errorHelp('HTTP 429: Too Many'), /Ускорить/);
  assert.match(ctx.errorHelp('Failed to fetch'), /зеркало/);
  assert.match(ctx.errorHelp('что-то странное'), /Логи/);
  const html = ctx.renderQueueItem({ id: 'a', slug: 's', siteKey: 'mangalib', title: 'T', format: 'epub', status: 'error', error: 'HTTP 404', progress: { current: 0, total: 1 } });
  assert.match(html, /dl-error-help">Глава или файл удалены/);
});

// Фон над фейковой сетью: hosts - какие адреса отвечают и куда переадресуют
function mirrorContext(hosts, stored = {}) {
  const data = { ...stored };
  const fetched = [];
  const ctx = vm.createContext({
    URL, AbortController, setTimeout, clearTimeout,
    fetch: async url => {
      fetched.push(url);
      if (!(url in hosts)) throw new TypeError('Failed to fetch');
      const val = hosts[url];
      if (val && typeof val === 'object') return { url: val.url || url, ok: val.ok !== false, status: val.status || 200 };
      return { url: hosts[url] || url };
    },
    chrome: { storage: { local: { get: async () => ({ ...data }), set: async values => Object.assign(data, values) } } }
  });
  const background = source('src/background.js');
  vm.runInContext(source('src/utils/page-call.js') + ['probeOrigin', 'findMirror', 'refreshMirrors'].map(name => functionSource('src/background.js', name)).join('\n') + '\nlet mirrorCheck = null;', ctx);
  assert.match(background, /let mirrorCheck = null;/);
  return { ctx, data, fetched };
}

test('mirrors: kept off while the main domain answers, found among v1..v9 when it does not, untouched offline', async () => {
  const answering = mirrorContext({ 'https://mangalib.me': null, 'https://v5.animelib.org': null, 'https://v2.shlib.life': null, 'https://ranobelib.me': null, 'https://hentailib.me': null }, { siteMirrors: { mangalib: 'https://v3.mangalib.me' } });
  const result = await answering.ctx.refreshMirrors();
  assert.deepEqual(json(result), { animelib: 'https://v5.animelib.org', shlib: 'https://v2.shlib.life' });
  // a redirect away from the site is not a working mirror; offline nothing changes
  const offline = mirrorContext({ 'https://animelib.org': 'https://parking.example/' }, { siteMirrors: { animelib: 'https://v5.animelib.org' } });
  assert.equal(await offline.ctx.findMirror('animelib'), undefined);
  assert.deepEqual(json((await offline.ctx.refreshMirrors()).animelib), 'https://v5.animelib.org');
});

test('mirrors: HTTP 403/500 errors count as dead main domain and trigger mirror fallback', async () => {
  const http403 = mirrorContext({
    'https://animelib.org': { url: 'https://animelib.org', ok: false, status: 403 },
    'https://v5.animelib.org': null
  });
  assert.equal(await http403.ctx.findMirror('animelib'), 'https://v5.animelib.org');
});
test('SiteMenuRestorer: updates AnimeLIB link to v5 and removes disabled sites', () => {
  function makeElement(tag, attrs = {}) {
    const children = [];
    const classes = new Set(attrs.className ? attrs.className.split(' ') : []);
    const attributes = { ...attrs };
    const dataset = {};
    const el = {
      tagName: tag.toUpperCase(),
      dataset,
      children,
      parent: null,
      get classList() {
        return {
          contains: c => classes.has(c),
          add: c => classes.add(c),
          forEach: fn => classes.forEach(fn),
          [Symbol.iterator]: () => classes[Symbol.iterator]()
        };
      },
      getAttribute: a => attributes[a] || null,
      setAttribute: (a, v) => { attributes[a] = String(v); if (a === 'href') el.href = v; },
      hasAttribute: a => a in attributes,
      href: attrs.href || '',
      textContent: attrs.textContent || '',
      closest: sel => {
        const parts = sel.split(',').map(s => s.trim().replace(/^\./, ''));
        let cur = el;
        while (cur) {
          if (parts.some(p => cur.classList?.contains(p))) return cur;
          cur = cur.parent;
        }
        return null;
      },
      appendChild: child => {
        if (child.nodeType === 11) {
          while (child.children.length > 0) {
            const c = child.children.shift();
            c.parent = el;
            children.push(c);
          }
          return child;
        }
        child.parent = el;
        children.push(child);
        return child;
      },
      addEventListener: () => {},
      removeEventListener: () => {},
      querySelectorAll: sel => {
        const res = [];
        function walk(node) {
          for (const ch of node.children) {
            if (sel.includes('.menu-item') && ch.classList?.contains('menu-item')) res.push(ch);
            walk(ch);
          }
        }
        walk(el);
        return res;
      },
      querySelector: sel => el.querySelectorAll(sel)[0] || null,
      cloneNode: deep => makeElement(tag, { ...attributes, className: Array.from(classes).join(' '), textContent: el.textContent, href: el.href }),
      get innerHTML() { return ''; },
      set innerHTML(val) { if (val === '') children.length = 0; }
    };
    return el;
  }

  function runRestorer(storageValues) {
    const tippyBox = makeElement('div', { className: 'tippy-box' });
    const menuList = makeElement('div', { className: 'menu-list' });
    tippyBox.appendChild(menuList);
    const items = [
      makeElement('a', { className: 'menu-item axh_f7', href: 'https://hentailib.me', textContent: 'HentaiLIB' }),
      makeElement('a', { className: 'menu-item axh_f7', href: 'https://v2.shlib.life', textContent: 'SlashLIB' }),
      makeElement('a', { className: 'menu-item axh_f7', href: 'https://ranobelib.me', textContent: 'RanobeLIB' }),
      makeElement('a', { className: 'menu-item axh_f7', href: 'https://animelib.org', textContent: 'AnimeLIB' })
    ];
    items.forEach(it => menuList.appendChild(it));

    const listeners = { storage: [] };
    const ctx = {
      console,
      URL,
      Array,
      Map,
      Set,
      JSON,
      setTimeout: fn => fn(),
      clearTimeout: () => {},
      window: { location: { hostname: 'mangalib.me' }, addEventListener: () => {} },
      document: {
        body: makeElement('body'),
        querySelectorAll: sel => sel.includes('.menu-list') ? [menuList] : [],
        createElement: (tag, attrs) => makeElement(tag, attrs),
        createDocumentFragment: () => {
          const frag = makeElement('fragment');
          frag.nodeType = 11;
          return frag;
        },
        addEventListener: () => {}
      },
      chrome: {
        storage: {
          local: { get: (keys, cb) => cb(storageValues) },
          onChanged: { addListener: fn => listeners.storage.push(fn) }
        },
        runtime: { getURL: f => f }
      },
      MutationObserver: class {
        observe() {}
        disconnect() {}
      }
    };
    ctx.window.document = ctx.document;
    vm.runInNewContext(source('src/content/SiteMenuRestorer.js'), ctx);
    return { menuList, listeners, ctx };
  }

  // 1. With custom link, AnimeLIB URL is updated to v5
  const { menuList: m1 } = runRestorer({
    enableSiteMenu: true,
    useCustomSiteLinks: true,
    customSiteLinks: { animelib: 'https://v5.animelib.org' },
    disabledSites: {}
  });
  const hrefs1 = m1.children.map(c => c.href);
  assert.ok(hrefs1.includes('https://v5.animelib.org'));
  assert.ok(!hrefs1.includes('https://animelib.org'));

  // 2. When disabled, AnimeLIB is removed from menu
  const { menuList: m2 } = runRestorer({
    enableSiteMenu: true,
    useCustomSiteLinks: true,
    customSiteLinks: { animelib: 'https://v5.animelib.org' },
    disabledSites: { animelib: true }
  });
  const hrefs2 = m2.children.map(c => c.href);
  assert.ok(!hrefs2.some(h => h.includes('animelib')));
  assert.equal(m2.children.length, 3);

  // 3. Custom order: RanobeLIB placed first
  const { menuList: m3 } = runRestorer({
    enableSiteMenu: true,
    useCustomSiteLinks: true,
    customSiteLinks: { animelib: 'https://v5.animelib.org' },
    siteMenuOrder: ['site-ranobelib', 'site-mangalib', 'site-hentailib', 'site-shlib', 'site-animelib'],
    disabledSites: {}
  });
  assert.ok(m3.children[0].href.includes('ranobelib'));

  // 4. All sites disabled -> menu is empty
  const { menuList: m4 } = runRestorer({
    enableSiteMenu: true,
    disabledSites: { mangalib: true, hentailib: true, shlib: true, ranobelib: true, animelib: true }
  });
  assert.equal(m4.children.length, 0);

  // 5. Only one site enabled -> only that site is in menu
  const { menuList: m5 } = runRestorer({
    enableSiteMenu: true,
    disabledSites: { mangalib: true, hentailib: true, shlib: true, animelib: true }
  });
  assert.equal(m5.children.length, 1);
  assert.ok(m5.children[0].href.includes('ranobelib'));

  // 6. Настройки сохраняют и стандартные ссылки: такая ссылка не своя и не перебивает рабочее зеркало
  const { menuList: m6 } = runRestorer({
    enableSiteMenu: true,
    useCustomSiteLinks: true,
    customSiteLinks: { ranobelib: 'https://ranobelib.me/', hentailib: 'https://my.hentailib.example' },
    siteMirrors: { ranobelib: 'https://v2.ranobelib.me', hentailib: 'https://v3.hentailib.me' },
    disabledSites: {}
  });
  const hrefs6 = m6.children.map(c => c.href);
  assert.ok(hrefs6.includes('https://v2.ranobelib.me'));
  assert.ok(hrefs6.includes('https://my.hentailib.example'));

  // 7. SiteMenuRestorer applies custom link even if useCustomSiteLinks is false (custom links are for the site menu itself)
  const { menuList: m7 } = runRestorer({
    enableSiteMenu: true,
    useCustomSiteLinks: false,
    customSiteLinks: { hentailib: 'https://my.hentailib.example' },
    disabledSites: {}
  });
  const hrefs7 = m7.children.map(c => c.href);
  assert.ok(hrefs7.includes('https://my.hentailib.example'));
});

test('updateSiteMenuLinksVisibility: sub-checkbox and site-menu-links visibility depends only on enableSiteMenu', () => {
  const ctx = {
    document: {
      getElementById(id) {
        if (id === 'enable-site-menu') return ctx.enableSiteMenu;
        if (id === 'use-custom-site-links-field') return ctx.useCustomField;
        return null;
      },
      querySelector(sel) {
        if (sel === '.site-menu-links') return ctx.siteMenuLinks;
        return null;
      }
    }
  };
  function makeElement() {
    const classes = new Set();
    return {
      classList: {
        add(c) { classes.add(c); },
        remove(c) { classes.delete(c); },
        toggle(c, force) {
          if (force === undefined) force = !classes.has(c);
          if (force) classes.add(c); else classes.delete(c);
          return force;
        },
        has(c) { return classes.has(c); }
      }
    };
  }

  ctx.enableSiteMenu = { checked: true };
  ctx.useCustomField = makeElement();
  ctx.siteMenuLinks = makeElement();
  ctx.useCustomField.classList.add('hidden');
  ctx.siteMenuLinks.classList.add('hidden');

  vm.runInNewContext(functionSource('src/core/settings.js', 'updateSiteMenuLinksVisibility'), ctx);

  // When enableSiteMenu is true, both sub-checkbox and links are visible
  ctx.updateSiteMenuLinksVisibility();
  assert.equal(ctx.useCustomField.classList.has('hidden'), false);
  assert.equal(ctx.siteMenuLinks.classList.has('hidden'), false);

  // When enableSiteMenu is false, both sub-checkbox and links are hidden
  ctx.enableSiteMenu.checked = false;
  ctx.updateSiteMenuLinksVisibility();
  assert.equal(ctx.useCustomField.classList.has('hidden'), true);
  assert.equal(ctx.siteMenuLinks.classList.has('hidden'), true);
});

test('renderSiteLinks: свои ссылки сайтов скрыты в настройках при выключенном меню сайтов - и не действуют', () => {
  const ctx = {
    siteLinks: () => ['https://mangalib.me'],
    escapeHtml: s => s,
    siteMirrors: {},
    customSiteLinks: { mangalib: 'my.mangalib.example' },
    useCustomSiteLinks: true,
    enableMirrorSearch: true,
    enableSiteMenu: true
  };
  vm.runInNewContext(functionSource('src/core/downloads-view.js', 'renderSiteLinks'), ctx);
  assert.match(ctx.renderSiteLinks('mangalib'), /^<a href="https:\/\/my\.mangalib\.example"/);
  ctx.enableSiteMenu = false;
  assert.doesNotMatch(ctx.renderSiteLinks('mangalib'), /my\.mangalib/);
});

test('populateTranslators: card is hidden if 0 or 1 translator, visible if 2 or more', () => {
  const card = {
    style: { display: 'none' },
    querySelector(sel) {
      if (sel === 'h4') return { firstChild: { textContent: '' } };
      return null;
    }
  };
  const list = {
    children: [],
    _innerHTML: '',
    get innerHTML() { return this._innerHTML; },
    set innerHTML(val) { this._innerHTML = val; if (val === '') this.children = []; },
    appendChild(child) { this.children.push(child); return child; },
    querySelectorAll() { return []; }
  };

  const ctx = vm.createContext({
    console,
    document: {
      getElementById(id) {
        if (id === 'translator-card') return card;
        if (id === 'translator-list') return list;
        return null;
      },
      createElement(tag) {
        return {
          className: '',
          dataset: {},
          textContent: '',
          children: [],
          style: {},
          addEventListener() {},
          appendChild(child) { this.children.push(child); return child; },
          querySelector() { return null; },
          querySelectorAll() { return []; }
        };
      }
    }
  });

  vm.runInContext(source('src/core/chapter-range.js'), ctx);
  vm.runInContext(functionSource('src/editors/chapters.js', 'updateButtonStates'), ctx);
  vm.runInContext(functionSource('src/editors/chapters.js', 'updatePriorityList'), ctx);
  vm.runInContext(functionSource('src/editors/chapters.js', 'populateTranslators'), ctx);

  // 1. Only 1 translator -> hidden
  ctx.uniqueChapters = [{ id: '1', number: '1' }];
  ctx.allChapters = [
    { id: '1', number: '1', branches: [{ branch_id: 1, teams: [{ id: 10, name: 'Team A' }] }] },
    { id: '2', number: '2', branches: [{ branch_id: 1, teams: [{ id: 10, name: 'Team A' }] }] }
  ];
  ctx.translatorPriority = [];
  ctx.populateTranslators();
  assert.equal(list.children.length, 1);
  assert.equal(card.style.display, 'none');

  // 2. 2 translators -> visible
  ctx.allChapters = [
    { id: '1', number: '1', branches: [{ branch_id: 1, teams: [{ id: 10, name: 'Team A' }] }] },
    { id: '2', number: '2', branches: [{ branch_id: 2, teams: [{ id: 20, name: 'Team B' }] }] }
  ];
  ctx.translatorPriority = [];
  ctx.populateTranslators();
  assert.equal(list.children.length, 2);
  assert.equal(card.style.display, '');

  // 3. 0 translators -> hidden
  ctx.allChapters = [{ id: '1', number: '1' }];
  ctx.translatorPriority = [];
  ctx.populateTranslators();
  assert.equal(list.children.length, 0);
  assert.equal(card.style.display, 'none');
});

test('rules.json prioritizes cover.cdnlibs.org over cdnlibs.org and includes AnimeLIB image CDN hosts', () => {
  const rules = JSON.parse(source('src/rules.json'));
  const coverRule = rules.find(r => r.condition?.urlFilter === '*cover.cdnlibs.org*');
  const genericCdn = rules.find(r => r.condition?.urlFilter === '*cdnlibs.org*');
  assert.ok(coverRule && genericCdn);
  assert.ok(coverRule.priority > genericCdn.priority);
  for (const host of ['*img2.animelib.org*', '*img3.animelib.org*']) {
    const rule = rules.find(r => r.condition?.urlFilter === host);
    assert.ok(rule, host);
    assert.equal(rule.action.requestHeaders.find(h => h.header === 'Referer')?.value, 'https://animelib.org/');
  }
  const novelsRule = rules.find(r => r.condition?.urlFilter === '*novelslib.me/uploads*');
  assert.ok(novelsRule);
  assert.equal(novelsRule.action.requestHeaders.find(h => h.header === 'Referer')?.value, 'https://novelslib.me/');
  for (const host of ['*video*.cdnlibs.org*', '*video*.imglib.info*', '*cdnlibs.org/uploads/subtitles*']) {
    const rule = rules.find(r => r.condition?.urlFilter === host);
    assert.ok(rule, host);
    assert.ok(rule.priority > genericCdn.priority);
    assert.equal(rule.action.requestHeaders.find(h => h.header === 'Referer')?.value, 'https://animelib.org/');
  }
});

test('populateTranslators shows clean 0 сер. counts (no ?) while AnimeLIB episodes have teamsPending', () => {
  const created = [];
  const list = {
    children: [],
    _innerHTML: '',
    get innerHTML() { return this._innerHTML; },
    set innerHTML(val) { this._innerHTML = val; if (val === '') this.children = []; },
    appendChild(child) { this.children.push(child); return child; },
    querySelectorAll() { return []; }
  };
  const card = { style: { display: 'none' }, querySelector: sel => sel === 'h4' ? { firstChild: { textContent: '' } } : null };
  const ctx = vm.createContext({
    console,
    document: {
      getElementById(id) {
        return { 'translator-card': card, 'translator-list': list }[id] || null;
      },
      createElement() {
        const el = {
          className: '', dataset: {}, textContent: '', children: [], style: {},
          addEventListener() {}, appendChild(child) { this.children.push(child); return child; },
          querySelector() { return null; }, querySelectorAll() { return []; }
        };
        created.push(el);
        return el;
      }
    }
  });
  vm.runInContext(source('src/core/chapter-range.js'), ctx);
  for (const fn of ['updateButtonStates', 'updatePriorityList', 'populateTranslators']) {
    vm.runInContext(functionSource('src/editors/chapters.js', fn), ctx);
  }
  ctx.uniqueChapters = [{ id: 1, episode: true, teamsPending: true }, { id: 2, episode: true, teamsPending: true }];
  ctx.allChapters = ctx.uniqueChapters;
  ctx.titleTeams = [
    { branch_id: 10, teams: [{ id: 10, name: 'AniDUB' }] },
    { branch_id: 20, teams: [{ id: 20, name: 'SHIZA' }] }
  ];
  ctx.translatorPriority = [];
  ctx.populateTranslators();
  assert.equal(card.style.display, '');
  const counts = list.children.map(item => item.children[1].textContent);
  assert.deepEqual(counts, ['0 сер.', '0 сер.']);
  assert.doesNotMatch(source('src/html/chapters.html'), /btn-check-anime-teams/);
});

test('fetchAnimeEpisodeTeamsQueue switches to gentle pacing on > 72 episodes and slows down/retries cleanly on HTTP 429', async () => {
  const realSetTimeout = setTimeout;
  let fakeNow = 100000;
  const ctx = vm.createContext({
    console,
    Date: { now: () => fakeNow },
    setTimeout: (fn, ms = 0) => realSetTimeout(() => { fakeNow += Math.max(1, ms); fn(); }, 0),
    siteKeyOfTab: async () => 'animelib',
    pageCall: async () => ({ success: true, data: {} })
  });
  vm.runInContext(source('src/core/api.js'), ctx);
  const eps = Array.from({ length: 75 }, (_, i) => ({ id: i + 1 }));
  const seen = new Map();
  let hits429 = 0;
  let rateLimitNotified = 0;
  const controller = {};
  const loadedPromise = ctx.fetchAnimeEpisodeTeamsQueue({
    episodes: eps,
    controller,
    fetchEpisode: async (_tabId, id) => {
      const n = (seen.get(id) || 0) + 1;
      seen.set(id, n);
      if (id === 3 && n === 1) {
        hits429++;
        throw Object.assign(new Error('HTTP 429'), { status: 429, retryAfter: 1 });
      }
      return [{ branch_id: id, teams: [{ id: 1, name: 'T' }] }];
    },
    onRateLimit: () => { rateLimitNotified++; }
  });
  const urgent = await controller.requestEpisode({ id: 74 });
  assert.equal(urgent[0].branch_id, 74);
  const loaded = await loadedPromise;
  assert.equal(hits429, 1);
  assert.equal(rateLimitNotified, 1);
  assert.equal(loaded.size, 75);
});

test('split downloads keep toggled speedMode across parts and queued titles, and keep bounds on cross-volume matching numbers', async () => {
  // 1. partFilename различает 1 главу vs несколько глав с одинаковыми крайними номерами
  const fnCtx = vm.createContext({});
  vm.runInContext(functionSource('src/engine/engine.js', 'partFilename'), fnCtx);
  assert.equal(fnCtx.partFilename('Манга.cbz', 0, 2, [{ number: '10' }, { number: '10' }]), 'Манга - 1 (10-10).cbz');
  assert.equal(fnCtx.partFilename('Манга.cbz', 1, 2, [{ number: '10' }]), 'Манга - 2 (10).cbz');

  // 2. Переключение speedMode во время 1-й части доходит до 2-й части и следующего тайтла в очереди
  let onConn = null;
  let releaseFirstPart = null;
  const seenSnapshots = [];
  const persists = [];
  const ctx = {
    console, structuredClone, Date, Blob,
    URL: { createObjectURL: () => 'blob:mock', revokeObjectURL() {} },
    setTimeout: (fn) => { setImmediate(fn); return 1; },
    clearTimeout() {},
    findSiteTab: async () => 1,
    setNoTabHandler() {},
    setDownloadListener() {},
    downloadControl: { pause() {}, resume() {}, retry() {}, skip() {}, setSpeedMode() {}, cancel() {} },
    startDownload: async (snap) => {
      seenSnapshots.push({ slug: snap.slug, chapters: snap.downloadData.selectedChapterIds, speedMode: snap.stored?.speedMode });
      if (seenSnapshots.length === 1) await new Promise(resolve => { releaseFirstPart = resolve; });
      return { blob: {}, filename: `${snap.slug}.epub`, completeChapters: [] };
    },
    chrome: {
      downloads: { download: async () => 1 },
      runtime: {
        onConnect: { addListener: fn => { onConn = fn; } },
        sendMessage: async (msg) => {
          if (msg?.action === 'saveDownloadQueue') persists.push(JSON.parse(JSON.stringify(msg.entries)));
          return {};
        }
      }
    }
  };
  vm.createContext(ctx);
  vm.runInContext(source('src/engine/queue-store.js') + source('src/engine/queue.js') + source('src/engine/engine.js'), ctx);
  const port = { name: 'libsaver-engine', postMessage() {}, onMessage: { addListener: fn => { port.send = fn; } }, onDisconnect: { addListener() {} } };
  onConn(port);
  await new Promise(resolve => setTimeout(resolve, 10));

  port.send({
    cmd: 'enqueue',
    snapshot: {
      id: 't1', slug: 's1', siteKey: 'ranobelib', title: 'T1',
      stored: { splitChapters: 1, speedMode: true },
      downloadData: { selectedFormat: 'epub', chapters: [{ id: 1, number: '1' }, { id: 2, number: '2' }], selectedChapterIds: [1, 2] }
    }
  });
  port.send({
    cmd: 'enqueue',
    snapshot: {
      id: 't2', slug: 's2', siteKey: 'ranobelib', title: 'T2',
      stored: { splitChapters: 0, speedMode: true },
      downloadData: { selectedFormat: 'epub', chapters: [{ id: 3, number: '1' }], selectedChapterIds: [3] }
    }
  });
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(seenSnapshots.length, 1);

  port.send({ cmd: 'speedMode', on: false });
  await new Promise(resolve => setTimeout(resolve, 10));
  releaseFirstPart();
  await new Promise(resolve => setTimeout(resolve, 30));

  assert.deepEqual(json(seenSnapshots), [
    { slug: 's1', chapters: [1], speedMode: true },
    { slug: 's1', chapters: [2], speedMode: false },
    { slug: 's2', chapters: [3], speedMode: false }
  ]);
  assert.equal(persists.some(entries => entries.some(e => e.id === 't2' && e.snapshot.stored.speedMode === false)), true);
});

test('TxtFormatter packs ZIP when quality is NONE but cover is downloaded, and drops ZIP when no covers exist', async () => {
  const JSZip = require(path.join(root, 'src/libs/jszip.min.js'));
  const ctx = vm.createContext({
    console, Blob, JSZip,
    DOMParser: class { parseFromString() { return { body: { textContent: 'текст', querySelectorAll: () => [] }, querySelectorAll: () => [] }; } },
    Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 },
    window: {},
    document: { createElement: () => ({ innerHTML: '', querySelectorAll: () => [] }) }
  });
  vm.runInContext(source('src/formatters/base.js') + source('src/formatters/txt.js') + '\nthis.Txt = TxtFormatter;', ctx);

  const withCover = new ctx.Txt({ textOnly: false, quality: 'NONE', coverQuality: 'ORIGINAL', allCovers: ['https://img/c.jpg'] });
  withCover.processCovers = async zip => {
    zip.file('cover_01.jpg', new Uint8Array([1, 2, 3]));
    return { downloaded: 1, failed: 0, total: 1 };
  };
  withCover.fetchChapterData = async () => ({ chapterContent: { content: '<p>Глава</p>' }, attachments: [] });
  const zipOut = await withCover.format([{ id: 1, volume: '1', number: '1', displayTitle: 'Г1' }], { titleRu: 'Ранобэ' });
  assert.match(zipOut.filename, /\.zip$/);
  const loadedZip = await JSZip.loadAsync(await zipOut.blob.arrayBuffer());
  assert.ok(loadedZip.file('cover_01.jpg'));
  assert.ok(loadedZip.file('Ранобэ.txt'));

  const noCovers = new ctx.Txt({ textOnly: false, quality: 'NONE', coverQuality: 'ORIGINAL', allCovers: [] });
  noCovers.fetchChapterData = async () => ({ chapterContent: { content: '<p>Глава</p>' }, attachments: [] });
  const txtOut = await noCovers.format([{ id: 1, volume: '1', number: '1', displayTitle: 'Г1' }], { titleRu: 'Ранобэ' });
  assert.match(txtOut.filename, /\.txt$/);
});

test('chapters TOC settings reset to defaults when removed by profile or backup import', async () => {
  const inputs = [{ dataset: { index: '0', default: 'old' }, value: 'old' }];
  const storageListeners = [];
  const runtimeListeners = [];
  const storageValues = { tocFormat: 'custom', customTocFormat: 'X', hideChapterName: true, hideVolumeNumber: true };
  const ctx = {
    console,
    formatChapterTitle: (v, n, name, fmt, custom, hc, hv) => `${fmt}:${custom}:${hc}:${hv}:${v}.${n}.${name}`,
    getUniqueChapters: arr => arr,
    titleStoreKey: (k, s) => `${k}:${s}`,
    downloadedStoreKey: s => `downloadedChapters:${s}`,
    newChapterIds: () => [],
    setupThemeMessageListener() {},
    enableAutosave() {},
    document: {
      getElementById: () => ({ addEventListener() {}, querySelector: () => ({}) }),
      querySelectorAll: sel => (sel === '.chapter-input' ? inputs : []),
      addEventListener() {}
    },
    chrome: {
      storage: {
        local: { get: (keys, cb) => cb({ ...storageValues }) },
        onChanged: { addListener: fn => storageListeners.push(fn) }
      },
      runtime: { onMessage: { addListener: fn => runtimeListeners.push(fn) } }
    }
  };
  const chSrc = source('src/editors/chapters.js');
  const start = chSrc.indexOf('let tocFormat = ');
  const end = chSrc.indexOf('\nfunction renderChaptersList');
  vm.createContext(ctx);
  vm.runInContext(
    chSrc.slice(0, chSrc.indexOf('\ndocument.getElementById(\'select-new\')')) +
    '\n' + chSrc.slice(start, chSrc.indexOf('\nfunction extractBranches')) +
    '\n' + chSrc.slice(chSrc.indexOf('chrome.storage.onChanged.addListener('), end) +
    "\nallChapters = [{ id: 1, volume: '1', number: '2', name: 'Имя', displayTitle: 'old' }];" +
    "\noriginalChapters = [{ id: 1, volume: '1', number: '2', name: 'Имя' }];" +
    "\nthis.getFirstTitle = () => allChapters[0].displayTitle;",
    ctx
  );

  // Имитируем удаление ключей оглавления из storage (применение профиля без этих ключей)
  delete storageValues.tocFormat;
  delete storageValues.customTocFormat;
  delete storageValues.hideChapterName;
  delete storageValues.hideVolumeNumber;
  runtimeListeners[0]({ action: 'reformatChapters' });
  assert.equal(ctx.getFirstTitle(), 'default::false:false:1.2.Имя');
  assert.equal(inputs[0].value, 'default::false:false:1.2.Имя');

  storageListeners[0]({ tocFormat: { newValue: 'format1' } }, 'local');
  assert.equal(inputs[0].value, 'format1::false:false:1.2.Имя');
  storageListeners[0]({ tocFormat: {} }, 'local');
  assert.equal(inputs[0].value, 'default::false:false:1.2.Имя');
});

test('metadata editor resets all 15 labels including release-format and reloads safely on settingsReplaced', async () => {
  const fields = ['title-ru', 'title-en', 'title-original', 'title-alt', 'author', 'artist', 'year', 'status', 'country', 'release-format', 'publisher', 'age-restriction', 'description', 'genres', 'tags']
    .map(id => {
      const label = { textContent: 'Переименовано' };
      return { id, label, querySelector: sel => (sel === 'label' ? label : null) };
    });
  const removed = [];
  const runtimeListeners = [];
  let reloads = 0;
  let storeUpdates = 0;
  const src = source('src/editors/metadata.js');
  const ctx = {
    console,
    location: { reload: () => { reloads++; } },
    setupThemeMessageListener() {},
    enableAutosave() {},
    document: {
      addEventListener() {},
      getElementById: id => ({ addEventListener() {}, value: 'v', style: {} }),
      querySelector: sel => {
        const m = sel.match(/\[data-field="([^"]+)"\]/);
        return m ? fields.find(f => f.id === m[1]) : null;
      },
      querySelectorAll: () => []
    },
    updateTitleStore: async () => { storeUpdates++; },
    chrome: {
      storage: { local: { remove: keys => removed.push(keys) } },
      runtime: { onMessage: { addListener: fn => runtimeListeners.push(fn) } }
    }
  };
  vm.createContext(ctx);
  vm.runInContext(
    src.slice(0, src.indexOf('\n// Загрузка метаданных')) +
    '\n' + functionSource('src/editors/metadata.js', 'saveMetadata') +
    '\n' + functionSource('src/editors/metadata.js', 'resetAllFieldLabels'),
    ctx
  );
  ctx.resetAllFieldLabels();
  assert.equal(fields.find(f => f.id === 'release-format').label.textContent, 'Формат');
  assert.deepEqual(json(removed), [['fieldLabels']]);

  ctx.currentSlug = '1--test';
  runtimeListeners[0]({ action: 'settingsReplaced' });
  assert.equal(reloads, 1);
  await ctx.saveMetadata();
  assert.equal(storeUpdates, 0);
});

test('covers zoom updates when coversZoomLevel changes externally and PDF defaults to merriweather', () => {
  const storageListeners = [];
  const slider = { value: '3' };
  const container = {
    classes: new Set(),
    classList: {
      add: (...c) => c.forEach(x => container.classes.add(x)),
      remove: (...c) => c.forEach(x => container.classes.delete(x))
    },
    closest: () => null,
    querySelectorAll: () => []
  };
  const coversSrc = source('src/editors/covers.js');
  const ctx = {
    console,
    setupThemeMessageListener() {},
    enableAutosave() {},
    initSortable() {},
    ZOOM_LABELS: { 1: 'Список', 2: 'Мелкая', 3: 'Средняя', 4: 'Крупная', 5: 'Очень крупная' },
    document: {
      addEventListener() {},
      getElementById: id => ({ 'covers-list': container, 'zoom-slider': slider, 'btn-add': { addEventListener() {} }, 'btn-reset': { addEventListener() {} }, 'btn-delete-all': { addEventListener() {} } }[id] || null)
    },
    window: { addEventListener() {} },
    chrome: {
      storage: {
        local: { set() {} },
        onChanged: { addListener: fn => storageListeners.push(fn) }
      }
    }
  };
  vm.createContext(ctx);
  vm.runInContext(coversSrc.slice(0, coversSrc.indexOf('\n// Прикрепление Tippy')) + '\nfunction initSortable() {}', ctx);
  storageListeners[0]({ coversZoomLevel: { newValue: 5 } }, 'local');
  assert.equal(slider.value, 5);
  assert.ok(container.classes.has('view-grid-2'));
  storageListeners[0]({ coversZoomLevel: {} }, 'local');
  assert.equal(slider.value, 3);
  assert.ok(container.classes.has('view-grid-4'));

  assert.match(source('src/core/download.js'), /pdfFont:\s*result\.pdfFont \|\| 'merriweather'/);
  assert.match(source('src/formatters/pdf.js'), /pdfFont \|\| 'merriweather'/);
});

test('formatChapterTitle keeps «Глава» inside chapter name when hideVolumeNumber is on and replaces repeated placeholders', () => {
  const ctx = vm.createContext({});
  vm.runInContext(source('src/utils/header.js'), ctx);
  assert.equal(ctx.formatChapterTitle('1', '5', 'Глава о котах', 'default', '', false, true), 'Глава 5. Глава о котах');
  assert.equal(ctx.formatChapterTitle('2', '7', 'Глава о псах', 'format2', '', false, true), 'Глава 7 - Глава о псах');
  assert.equal(ctx.formatChapterTitle('2', '7', 'Финал', 'custom', '{vol}:{vol}-{num}:{num} {name}/{name}', false, false), '2:2-7:7 Финал/Финал');
});

test('covers.js stores dataUrl in metadata.cover even when file upload also keeps file name in url', async () => {
  let savedMeta = null;
  const ctx = vm.createContext({
    console,
    setupThemeMessageListener() {},
    enableAutosave() {},
    document: {
      addEventListener() {},
      getElementById: () => ({ addEventListener() {} })
    },
    window: { addEventListener() {} },
    chrome: { storage: { onChanged: { addListener() {} } } },
    updateTitleStore: async (_kinds, _slug, fn) => {
      const state = { titleData: { '1--test': { metadata: {} } } };
      fn(state);
      savedMeta = state.titleData['1--test'].metadata;
    }
  });
  vm.runInContext(source('src/editors/covers.js') + "\ncurrentSlug = '1--test'; userCovers = [{ type: 'file', url: 'mycover.png', dataUrl: 'data:image/png;base64,AA' }];", ctx);
  await ctx.saveCovers();
  assert.equal(savedMeta.cover, 'data:image/png;base64,AA');
});

test('handleRateLimitError lowers speed below 60 for titles with >= 50 chapters', () => {
  const ctx = vm.createContext({
    console, Date, Math,
    window: { getSpeedMode: () => false }
  });
  vm.runInContext(source('src/core/download.js'), ctx);
  assert.equal(ctx.calculateInitialSpeed(120), 60);
  ctx.handleRateLimitError();
  const afterFirst = vm.runInContext('baseSpeed', ctx);
  assert.ok(afterFirst < 60 && afterFirst >= 20, `expected < 60 and >= 20, got ${afterFirst}`);
  for (let i = 0; i < 10; i++) ctx.handleRateLimitError();
  assert.equal(vm.runInContext('baseSpeed', ctx), 20);
});

test('FB2 validates align and respects converted blob MIME; EPUB processCovers returns stats object for NONE', async () => {
  const ctx = vm.createContext({
    console, URL, Blob, TextEncoder, TextDecoder,
    JSZip: require(path.join(root, 'src/libs/jszip.min.js')),
    window: {}
  });
  vm.runInContext(
    source('src/formatters/base.js') + '\n' +
    source('src/formatters/fb2.js') + '\n' +
    source('src/formatters/epub.js') + '\n' +
    'this.Fb2 = Fb2Formatter; this.Epub = EpubFormatter;',
    ctx
  );
  const fb2 = new ctx.Fb2({});
  assert.equal(fb2.getMimeType(), 'application/x-fictionbook+xml');
  assert.equal(fb2.resolveImageMime({ type: 'image/jpeg' }, 'https://x/pic.png'), 'image/jpeg');
  assert.equal(fb2.resolveImageMime({ type: '' }, 'https://x/pic.png?v=1'), 'image/png');
  const badAlign = await fb2.convertJsonToFb2Xml({ type: 'paragraph', attrs: { textAlign: 'center" onclick="x' }, content: [{ type: 'text', text: 'hi' }] });
  assert.equal(badAlign, '<p>hi</p>');
  const goodAlign = await fb2.convertJsonToFb2Xml({ type: 'paragraph', attrs: { textAlign: 'center' }, content: [{ type: 'text', text: 'hi' }] });
  assert.equal(goodAlign, '<p text-align="center">hi</p>');

  const epub = new ctx.Epub({ coverQuality: 'NONE' });
  assert.deepEqual(JSON.parse(JSON.stringify(await epub.processCovers({}, {}))), { downloaded: 0, failed: 0, total: 0 });
});

test('BaseFormatter re-encodes same-format JPEG/WebP when quality < 1.0 and skips at 1.0', async () => {
  const calls = [];
  const ctx = vm.createContext({
    console, URL, Blob,
    Image: class { set src(_) { setTimeout(() => this.onload(), 0); } get width() { return 800; } get height() { return 1200; } },
    fetch: async () => ({ blob: async () => new Blob([new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0])], { type: 'image/jpeg' }) }),
    directFetch: (_req, cb) => cb({ success: true, data: 'data:image/jpeg;base64,/9j/4A==' }),
    document: {
      createElement: () => ({
        width: 0, height: 0,
        getContext: () => ({ drawImage() {} }),
        toBlob(cb, type, quality) { calls.push([type, quality]); cb(new Blob(['reencoded'], { type })); }
      })
    }
  });
  ctx.URL.createObjectURL = () => 'blob:x';
  ctx.URL.revokeObjectURL = () => {};
  vm.runInContext(source('src/formatters/base.js') + '\nthis.Base = BaseFormatter;', ctx);

  // JPEG + 1.0 без уменьшения размера -> не перекодируем
  const f1 = new ctx.Base({ imageFormat: 'jpeg', jpegQuality: 1.0 });
  await f1.downloadAndResizeImage('https://img/a.jpg', 'ORIGINAL', 'jpeg');
  await f1.applyImageQuality(new Blob(['jpg'], { type: 'image/jpeg' }), 'FHD');
  assert.equal(calls.length, 0);

  // JPEG + 0.6 без уменьшения размера -> перекодируем обе функции
  const f2 = new ctx.Base({ imageFormat: 'jpeg', jpegQuality: 0.6 });
  await f2.downloadAndResizeImage('https://img/a.jpg', 'ORIGINAL', 'jpeg');
  await f2.applyImageQuality(new Blob(['jpg'], { type: 'image/jpeg' }), 'FHD');
  assert.deepEqual(calls, [['image/jpeg', 0.6], ['image/jpeg', 0.6]]);

  // WebP + 0.7 без уменьшения размера -> перекодируем
  calls.length = 0;
  const f3 = new ctx.Base({ imageFormat: 'webp', jpegQuality: 0.7 });
  await f3.applyImageQuality(new Blob(['webp'], { type: 'image/webp' }), 'FHD');
  assert.deepEqual(calls, [['image/webp', 0.7]]);
});
