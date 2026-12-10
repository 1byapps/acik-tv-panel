const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 4000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'aciktv123';
const GITHUB_TOKEN = (process.env.GITHUB_TOKEN || '').trim();
const TMDB_API_KEY = (process.env.TMDB_API_KEY || '').trim();
const GITHUB_REPO = (process.env.GITHUB_REPO || '1byapps/acik-tv-panel').trim();
const GITHUB_BRANCH = (process.env.GITHUB_BRANCH || 'data').trim();
const GITHUB_FILE = 'data.json';

const DATA_FILE = path.join(__dirname, 'data.json');
const ADMIN_HTML_FILE = path.join(__dirname, 'public', 'admin.html');

const activeTokens = new Set();

const DEFAULT_DATA = {
  announcement: '',
  sources: [
    {
      id: 'panel-tr-open',
      type: 'live',
      name: 'Türkiye Açık (Panel)',
      category: '',
      description: 'Online panelden yönetilen Türkiye açık yayın listesi',
      url: 'https://iptv-org.github.io/iptv/countries/tr.m3u',
      logo: '',
      fallbackUrl: '',
      referer: '',
      userAgent: '',
      icon: 'tv-outline',
      licenseNote: 'Online Panel Kaynağı',
      active: true,
      order: 1,
    },
  ],
};

let memoryData = null;
let githubSha = null;
let githubSynced = false;

// In-memory cache for iptv-org channel & logo auto-lookup (refreshed every 12 hours)
let lookupCache = null;
let lookupLoadedAt = 0;
const LOOKUP_TTL_MS = 12 * 60 * 60 * 1000;

const CAT_TR = {
  news: 'Haber',
  sports: 'Spor',
  general: 'Genel',
  entertainment: 'Eğlence',
  documentary: 'Belgesel',
  education: 'Eğitim',
  science: 'Bilim',
  music: 'Müzik',
  kids: 'Çocuk',
  movies: 'Sinema',
  series: 'Dizi',
  business: 'Ekonomi',
  culture: 'Kültür',
  lifestyle: 'Yaşam',
  religious: 'Dini',
};

function normText(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/ı/g, 'i')
    .replace(/İ/g, 'i')
    .replace(/ş/g, 's')
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c')
    .replace(/[^a-z0-9]/g, '');
}

async function getLookupIndex() {
  if (lookupCache && Date.now() - lookupLoadedAt < LOOKUP_TTL_MS) {
    return lookupCache;
  }
  const [channelsRes, logosRes] = await Promise.all([
    fetch('https://iptv-org.github.io/api/channels.json'),
    fetch('https://iptv-org.github.io/api/logos.json'),
  ]);
  const [channels, logos] = await Promise.all([channelsRes.json(), logosRes.json()]);

  const logoMap = new Map();
  for (const l of logos) {
    if (!l.channel || !l.url) continue;
    if (!logoMap.has(l.channel) || l.in_use) {
      logoMap.set(l.channel, l.url);
    }
  }

  lookupCache = channels
    .filter((c) => !c.is_nsfw && !c.closed && c.name)
    .map((c) => {
      const primaryCat = Array.isArray(c.categories) && c.categories[0] ? c.categories[0] : 'general';
      return {
        id: c.id,
        name: c.name,
        norm: normText(c.name),
        altNorms: Array.isArray(c.alt_names) ? c.alt_names.map(normText) : [],
        country: c.country || '',
        category: CAT_TR[primaryCat.toLowerCase()] || 'Genel',
        logo: logoMap.get(c.id) || '',
      };
    });
  lookupLoadedAt = Date.now();
  return lookupCache;
}

function readLocalData() {
  try {
    if (!fs.existsSync(DATA_FILE)) {
      fs.writeFileSync(DATA_FILE, JSON.stringify(DEFAULT_DATA, null, 2), 'utf8');
      return JSON.parse(JSON.stringify(DEFAULT_DATA));
    }
    return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch {
    return JSON.parse(JSON.stringify(DEFAULT_DATA));
  }
}

function getData() {
  if (!memoryData) memoryData = readLocalData();
  return memoryData;
}

async function githubRequest(apiPath, method = 'GET', body = null) {
  const res = await fetch(`https://api.github.com${apiPath}`, {
    method,
    headers: {
      Authorization: `Bearer ${GITHUB_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'acik-tv-panel',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { ok: res.ok, status: res.status, json };
}

async function ensureGithubDataBranch() {
  const refCheck = await githubRequest(
    `/repos/${GITHUB_REPO}/git/ref/heads/${GITHUB_BRANCH}`
  );
  if (refCheck.ok) return true;

  // Create `data` branch from `main` HEAD if it doesn't exist yet
  const mainRef = await githubRequest(`/repos/${GITHUB_REPO}/git/ref/heads/main`);
  if (!mainRef.ok || !mainRef.json?.object?.sha) return false;

  const created = await githubRequest(`/repos/${GITHUB_REPO}/git/refs`, 'POST', {
    ref: `refs/heads/${GITHUB_BRANCH}`,
    sha: mainRef.json.object.sha,
  });
  return created.ok;
}

async function initPersistentStorage() {
  memoryData = readLocalData();
  if (!GITHUB_TOKEN) {
    console.log('GITHUB_TOKEN tanımlı değil — yerel data.json kullanılıyor.');
    return;
  }
  try {
    await ensureGithubDataBranch();
    const res = await githubRequest(
      `/repos/${GITHUB_REPO}/contents/${GITHUB_FILE}?ref=${encodeURIComponent(GITHUB_BRANCH)}`
    );
    if (res.ok && res.json?.content) {
      const decoded = Buffer.from(res.json.content, 'base64').toString('utf8');
      memoryData = JSON.parse(decoded);
      githubSha = res.json.sha;
      githubSynced = true;
      fs.writeFileSync(DATA_FILE, JSON.stringify(memoryData, null, 2), 'utf8');
      console.log(`GitHub kalıcı depolama yüklendi (${GITHUB_REPO}@${GITHUB_BRANCH})`);
    } else if (res.status === 404) {
      await persistData(memoryData);
    }
  } catch (err) {
    console.error('GitHub depolama başlatma hatası:', err.message);
  }
}

async function persistData(data) {
  memoryData = data;
  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2), 'utf8');
  } catch {
    // Ignore local write issues
  }

  if (!GITHUB_TOKEN) return;

  try {
    await ensureGithubDataBranch();
    if (!githubSha) {
      const existing = await githubRequest(
        `/repos/${GITHUB_REPO}/contents/${GITHUB_FILE}?ref=${encodeURIComponent(GITHUB_BRANCH)}`
      );
      if (existing.ok && existing.json?.sha) {
        githubSha = existing.json.sha;
      }
    }

    const contentBase64 = Buffer.from(JSON.stringify(data, null, 2), 'utf8').toString('base64');
    const payload = {
      message: `Update panel data (${new Date().toISOString()})`,
      content: contentBase64,
      branch: GITHUB_BRANCH,
      ...(githubSha ? { sha: githubSha } : {}),
    };

    const saved = await githubRequest(
      `/repos/${GITHUB_REPO}/contents/${GITHUB_FILE}`,
      'PUT',
      payload
    );
    if (saved.ok && saved.json?.content?.sha) {
      githubSha = saved.json.content.sha;
      githubSynced = true;
    }
  } catch (err) {
    console.error('GitHub kayıt hatası:', err.message);
  }
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  });
  res.end(JSON.stringify(payload));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk.toString();
      if (body.length > 1e6) reject(new Error('Payload too large'));
    });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function isAuthorized(req) {
  const auth = req.headers.authorization || '';
  const token = auth.replace(/^Bearer\s+/i, '').trim();
  return token && activeTokens.has(token);
}

async function lookupVodMetadataSingle(q) {
  if (!q || q.length < 2) return null;
  try {
    if (TMDB_API_KEY) {
      const tmdbRes = await fetch(
        `https://api.themoviedb.org/3/search/multi?api_key=${encodeURIComponent(TMDB_API_KEY)}&language=tr-TR&query=${encodeURIComponent(q)}`
      );
      if (tmdbRes.ok) {
        const tmdbJson = await tmdbRes.json();
        const first = (tmdbJson.results || []).find(
          (i) => i.media_type === 'movie' || i.media_type === 'tv'
        );
        if (first) {
          return {
            name: first.title || first.name || q,
            year: (first.release_date || first.first_air_date || '').slice(0, 4),
            logo: first.poster_path ? `https://image.tmdb.org/t/p/w500${first.poster_path}` : '',
            category: first.media_type === 'tv' ? 'Dizi' : 'Film',
            description: (first.overview || '').trim(),
          };
        }
      }
    }

    const imdbRes = await fetch(
      `https://v3.sg.media-imdb.com/suggestion/x/${encodeURIComponent(q.toLowerCase())}.json`
    );
    if (imdbRes.ok) {
      const imdbJson = await imdbRes.json();
      const first = (imdbJson.d || []).find(
        (d) => d.l && (d.qid === 'movie' || d.qid === 'tvSeries' || d.qid === 'tvMiniSeries')
      );
      if (first) {
        return {
          name: first.l,
          year: first.y ? String(first.y) : '',
          logo: first.i?.imageUrl || '',
          category: first.qid === 'movie' ? 'Film' : 'Dizi',
          description: first.s ? `Oyuncular: ${first.s}` : '',
        };
      }
    }
  } catch {
    // Ignore lookup failure on individual item
  }
  return null;
}

function parseBulkLines(rawText, defaultType, defaultCategory) {
  const text = String(rawText || '').replace(/\r\n/g, '\n').trim();
  if (!text) return [];
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const parsed = [];

  // Mode 1: Raw M3U (#EXTINF) content
  if (text.includes('#EXTINF:')) {
    let curMeta = null;
    for (const line of lines) {
      if (line.startsWith('#EXTINF:')) {
        curMeta = line;
        continue;
      }
      if (line.startsWith('#')) continue;
      if (curMeta && /^https?:\/\//i.test(line)) {
        const comma = curMeta.indexOf(',');
        const name = (comma >= 0 ? curMeta.slice(comma + 1).trim() : '') || 'İsimsiz';
        const logoMatch = curMeta.match(/tvg-logo="([^"]*)"/i);
        const catMatch = curMeta.match(/group-title="([^"]*)"/i);
        parsed.push({
          type: defaultType,
          name,
          category: (catMatch?.[1] || defaultCategory || '').split(';')[0].trim(),
          logo: logoMatch?.[1]?.trim() || '',
          url: line,
        });
        curMeta = null;
      }
    }
    return parsed;
  }

  // Mode 2: Pipe-separated lines:
  // "Name | Category | URL"  OR  "Name | URL"  OR  "Name | Category | URL | PosterURL"
  for (const line of lines) {
    const parts = line.split('|').map((p) => p.trim()).filter(Boolean);
    if (parts.length < 2) continue;
    let name = parts[0];
    let category = defaultCategory || '';
    let url = '';
    let logo = '';

    if (parts.length === 2) {
      url = parts[1];
    } else if (parts.length === 3) {
      if (/^https?:\/\//i.test(parts[1])) {
        url = parts[1];
        logo = parts[2];
      } else {
        category = parts[1];
        url = parts[2];
      }
    } else {
      category = parts[1];
      url = parts[2];
      logo = parts[3];
    }

    if (/^https?:\/\//i.test(url)) {
      parsed.push({ type: defaultType, name, category, logo, url });
    }
  }
  return parsed;
}

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url, `http://${req.headers.host}`);
  const pathname = urlObj.pathname;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    });
    return res.end();
  }

  // Serve Web Admin UI
  if (req.method === 'GET' && (pathname === '/' || pathname === '/admin')) {
    try {
      const html = fs.readFileSync(ADMIN_HTML_FILE, 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(html);
    } catch {
      res.writeHead(500);
      return res.end('Admin UI not found');
    }
  }

  // Public App Config API
  if (req.method === 'GET' && pathname === '/api/config') {
    const data = getData();
    const sortedActive = (data.sources || [])
      .filter((s) => s.active !== false)
      .sort((a, b) => (a.order ?? 999) - (b.order ?? 999));

    const activeSources = sortedActive
      .filter((s) => (s.type || 'live') !== 'vod')
      .map((s) => ({
        id: s.id,
        name: s.name,
        description: s.description || 'Online panel kaynağı',
        url: s.url,
        logo: s.logo || '',
        fallbackUrl: s.fallbackUrl || '',
        referer: s.referer || '',
        userAgent: s.userAgent || '',
        category: s.category || '',
        icon: s.icon || 'tv-outline',
        isBuiltIn: false,
        licenseNote: s.licenseNote || 'Online Panel',
      }));

    const vodSources = sortedActive
      .filter((s) => s.type === 'vod')
      .map((s) => ({
        id: s.id,
        name: s.name,
        url: s.url || '',
        posterUrl: s.logo || '',
        description: s.description || '',
        year: s.year || '',
        subtitleUrl: s.subtitleUrl || '',
        audioUrl: s.audioUrl || '',
        fallbackUrl: s.fallbackUrl || '',
        referer: s.referer || '',
        userAgent: s.userAgent || '',
        category: s.category || '',
        episodes: Array.isArray(s.episodes)
          ? [...s.episodes].sort(
              (a, b) => (a.season - b.season) || (a.episode - b.episode)
            )
          : [],
        isFromPanel: true,
      }));

    return sendJson(res, 200, {
      ok: true,
      updatedAt: new Date().toISOString(),
      announcement: data.announcement || '',
      sources: activeSources,
      vodSources,
    });
  }

  // Admin Login
  if (req.method === 'POST' && pathname === '/api/admin/login') {
    try {
      const body = await readBody(req);
      if (body.password === ADMIN_PASSWORD) {
        const token = crypto.randomBytes(24).toString('hex');
        activeTokens.add(token);
        return sendJson(res, 200, { ok: true, token });
      }
      return sendJson(res, 401, { ok: false, error: 'Hatalı şifre' });
    } catch {
      return sendJson(res, 400, { ok: false, error: 'Geçersiz istek' });
    }
  }

  // Protected Admin Endpoints
  if (pathname.startsWith('/api/admin/')) {
    if (!isAuthorized(req)) {
      return sendJson(res, 401, { ok: false, error: 'Yetkisiz erişim' });
    }

    if (req.method === 'GET' && pathname === '/api/admin/data') {
      const data = getData();
      const sorted = {
        ...data,
        sources: [...(data.sources || [])].sort(
          (a, b) => (a.order ?? 999) - (b.order ?? 999)
        ),
      };
      return sendJson(res, 200, {
        ok: true,
        persistent: Boolean(GITHUB_TOKEN),
        githubSynced,
        storageInfo: GITHUB_TOKEN
          ? `GitHub (${GITHUB_REPO}@${GITHUB_BRANCH})`
          : 'Geçici Yerel Disk (Render yeniden başlayınca sıfırlanabilir)',
        data: sorted,
      });
    }

    if (req.method === 'POST' && pathname === '/api/admin/sources') {
      try {
        const body = await readBody(req);
        const isVod = body.type === 'vod';
        if (!body.name || (!isVod && !body.url)) {
          return sendJson(res, 400, {
            ok: false,
            error: isVod
              ? 'Film/Dizi adı zorunludur (dizi için URL boş bırakılıp bölüm eklenebilir).'
              : 'Ad ve URL zorunludur.',
          });
        }
        const data = getData();
        const item = {
          id: `panel-${Date.now()}`,
          type: isVod ? 'vod' : 'live',
          name: String(body.name).trim(),
          category: String(body.category || '').trim(),
          description: String(body.description || '').trim(),
          year: String(body.year || '').trim(),
          url: String(body.url || '').trim(),
          logo: String(body.logo || '').trim(),
          subtitleUrl: String(body.subtitleUrl || '').trim(),
          audioUrl: String(body.audioUrl || '').trim(),
          fallbackUrl: String(body.fallbackUrl || '').trim(),
          referer: String(body.referer || '').trim(),
          userAgent: String(body.userAgent || '').trim(),
          episodes: Array.isArray(body.episodes) ? body.episodes : [],
          icon: String(body.icon || (isVod ? 'film-outline' : 'tv-outline')).trim(),
          licenseNote: String(body.licenseNote || 'Online Panel').trim(),
          active: true,
          order: (data.sources?.length || 0) + 1,
        };
        data.sources.push(item);
        await persistData(data);
        return sendJson(res, 201, { ok: true, source: item });
      } catch (e) {
        return sendJson(res, 400, { ok: false, error: e.message });
      }
    }

    // Bulk import multiple movies, series, or channels at once (with optional auto-poster/synopsis)
    if (req.method === 'POST' && pathname === '/api/admin/bulk-import') {
      try {
        const body = await readBody(req);
        const type = body.type === 'vod' ? 'vod' : 'live';
        const defaultCategory = String(body.category || '').trim();
        const autoMeta = body.autoMeta !== false && type === 'vod';
        const rawItems = parseBulkLines(body.text, type, defaultCategory);

        if (rawItems.length === 0) {
          return sendJson(res, 400, {
            ok: false,
            error: 'Geçerli satır bulunamadı. Örnek: Film Adı | Kategori | https://...m3u8',
          });
        }

        const data = getData();
        const existingUrls = new Set((data.sources || []).map((s) => s.url));
        const toAdd = rawItems.filter((it) => !existingUrls.has(it.url)).slice(0, 100);

        // Fetch poster/year/synopsis in small parallel batches if autoMeta is enabled
        const enriched = [];
        const batchSize = 5;
        for (let i = 0; i < toAdd.length; i += batchSize) {
          const batch = toAdd.slice(i, i + batchSize);
          const resolved = await Promise.all(
            batch.map(async (it) => {
              let meta = null;
              if (autoMeta && !it.logo) {
                meta = await lookupVodMetadataSingle(it.name);
              }
              return {
                id: `panel-${Date.now()}-${Math.floor(Math.random() * 100000)}`,
                type: it.type,
                name: meta?.name || it.name,
                category: it.category || meta?.category || (type === 'vod' ? 'Film' : 'Genel'),
                description: meta?.description || '',
                year: meta?.year || '',
                url: it.url,
                logo: it.logo || meta?.logo || '',
                fallbackUrl: '',
                referer: String(body.referer || '').trim(),
                userAgent: '',
                episodes: [],
                icon: type === 'vod' ? 'film-outline' : 'tv-outline',
                licenseNote: 'Online Panel',
                active: true,
                order: (data.sources?.length || 0) + enriched.length + 1,
              };
            })
          );
          enriched.push(...resolved);
        }

        data.sources.push(...enriched);
        await persistData(data);
        return sendJson(res, 201, {
          ok: true,
          addedCount: enriched.length,
          skippedCount: rawItems.length - toAdd.length,
        });
      } catch (e) {
        return sendJson(res, 400, { ok: false, error: e.message });
      }
    }

    // Add an episode to a VOD series
    const epPostMatch = pathname.match(/^\/api\/admin\/sources\/([^/]+)\/episodes$/);
    if (req.method === 'POST' && epPostMatch) {
      const id = decodeURIComponent(epPostMatch[1]);
      try {
        const body = await readBody(req);
        if (!body.url) {
          return sendJson(res, 400, { ok: false, error: 'Bölüm yayın URL zorunludur.' });
        }
        const data = getData();
        const src = data.sources.find((s) => s.id === id);
        if (!src) return sendJson(res, 404, { ok: false, error: 'Dizi bulunamadı' });
        if (!Array.isArray(src.episodes)) src.episodes = [];
        const season = Math.max(1, parseInt(body.season, 10) || 1);
        const episode = Math.max(1, parseInt(body.episode, 10) || src.episodes.length + 1);
        const ep = {
          id: `ep-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
          season,
          episode,
          title: String(body.title || `${season}. Sezon ${episode}. Bölüm`).trim(),
          url: String(body.url).trim(),
          subtitleUrl: String(body.subtitleUrl || '').trim(),
          audioUrl: String(body.audioUrl || '').trim(),
          fallbackUrl: String(body.fallbackUrl || '').trim(),
        };
        src.episodes.push(ep);
        src.episodes.sort((a, b) => (a.season - b.season) || (a.episode - b.episode));
        await persistData(data);
        return sendJson(res, 201, { ok: true, episode: ep, episodes: src.episodes });
      } catch (e) {
        return sendJson(res, 400, { ok: false, error: e.message });
      }
    }

    // Delete an episode from a VOD series
    const epDelMatch = pathname.match(/^\/api\/admin\/sources\/([^/]+)\/episodes\/([^/]+)$/);
    if (req.method === 'DELETE' && epDelMatch) {
      const id = decodeURIComponent(epDelMatch[1]);
      const epId = decodeURIComponent(epDelMatch[2]);
      const data = getData();
      const src = data.sources.find((s) => s.id === id);
      if (!src) return sendJson(res, 404, { ok: false, error: 'Dizi bulunamadı' });
      src.episodes = (src.episodes || []).filter((e) => e.id !== epId);
      await persistData(data);
      return sendJson(res, 200, { ok: true, episodes: src.episodes });
    }

    if (req.method === 'PUT' && pathname.startsWith('/api/admin/sources/')) {
      const id = decodeURIComponent(pathname.replace('/api/admin/sources/', ''));
      try {
        const body = await readBody(req);
        const data = getData();
        const idx = data.sources.findIndex((s) => s.id === id);
        if (idx === -1) return sendJson(res, 404, { ok: false, error: 'Bulunamadı' });
        data.sources[idx] = { ...data.sources[idx], ...body, id };
        await persistData(data);
        return sendJson(res, 200, { ok: true, source: data.sources[idx] });
      } catch (e) {
        return sendJson(res, 400, { ok: false, error: e.message });
      }
    }

    if (req.method === 'POST' && pathname === '/api/admin/reorder') {
      try {
        const body = await readBody(req);
        const ids = Array.isArray(body.ids) ? body.ids : [];
        const data = getData();
        const orderMap = new Map(ids.map((id, i) => [id, i + 1]));
        data.sources = data.sources.map((s) => ({
          ...s,
          order: orderMap.get(s.id) ?? 999,
        }));
        data.sources.sort((a, b) => a.order - b.order);
        await persistData(data);
        return sendJson(res, 200, { ok: true });
      } catch (e) {
        return sendJson(res, 400, { ok: false, error: e.message });
      }
    }

    if (req.method === 'DELETE' && pathname.startsWith('/api/admin/sources/')) {
      const id = decodeURIComponent(pathname.replace('/api/admin/sources/', ''));
      const data = getData();
      data.sources = data.sources.filter((s) => s.id !== id);
      await persistData(data);
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'PUT' && pathname === '/api/admin/announcement') {
      try {
        const body = await readBody(req);
        const data = getData();
        data.announcement = String(body.announcement || '').trim();
        await persistData(data);
        return sendJson(res, 200, { ok: true, announcement: data.announcement });
      } catch (e) {
        return sendJson(res, 400, { ok: false, error: e.message });
      }
    }

    if (req.method === 'GET' && pathname === '/api/admin/lookup') {
      const q = (urlObj.searchParams.get('q') || '').trim();
      const qNorm = normText(q);
      if (qNorm.length < 2) {
        return sendJson(res, 200, { ok: true, results: [] });
      }
      try {
        const index = await getLookupIndex();
        const scored = [];
        for (const item of index) {
          let score = 0;
          if (item.norm === qNorm) score = 100;
          else if (item.norm.startsWith(qNorm)) score = 80;
          else if (item.norm.includes(qNorm)) score = 50;
          else if (item.altNorms.some((a) => a.includes(qNorm))) score = 45;
          if (!score) continue;

          if (item.country === 'TR') score += 40;
          if (item.logo) score += 15;
          scored.push({ score, item });
        }
        scored.sort((a, b) => b.score - a.score);
        const results = scored.slice(0, 8).map(({ item }) => ({
          id: item.id,
          name: item.name,
          logo: item.logo,
          category: item.category,
          country: item.country,
        }));
        return sendJson(res, 200, { ok: true, results });
      } catch {
        return sendJson(res, 200, { ok: false, results: [], error: 'Veritabanına ulaşılamadı' });
      }
    }

    if (req.method === 'GET' && pathname === '/api/admin/lookup-vod') {
      const q = (urlObj.searchParams.get('q') || '').trim();
      if (q.length < 2) {
        return sendJson(res, 200, { ok: true, results: [] });
      }
      try {
        const results = [];

        // 1. Optional TMDB Turkish lookup if TMDB_API_KEY is configured
        if (TMDB_API_KEY) {
          const tmdbRes = await fetch(
            `https://api.themoviedb.org/3/search/multi?api_key=${encodeURIComponent(TMDB_API_KEY)}&language=tr-TR&query=${encodeURIComponent(q)}`
          );
          if (tmdbRes.ok) {
            const tmdbJson = await tmdbRes.json();
            for (const item of (tmdbJson.results || []).slice(0, 8)) {
              if (item.media_type !== 'movie' && item.media_type !== 'tv') continue;
              results.push({
                name: item.title || item.name || '',
                year: (item.release_date || item.first_air_date || '').slice(0, 4),
                logo: item.poster_path ? `https://image.tmdb.org/t/p/w500${item.poster_path}` : '',
                category: item.media_type === 'tv' ? 'Dizi' : 'Film',
                description: (item.overview || '').trim(),
              });
            }
          }
        }

        // 2. Free zero-key IMDb + TVMaze lookup
        if (results.length === 0) {
          const [imdbRes, tvmazeRes] = await Promise.allSettled([
            fetch(`https://v3.sg.media-imdb.com/suggestion/x/${encodeURIComponent(q.toLowerCase())}.json`).then((r) => r.json()),
            fetch(`https://api.tvmaze.com/search/shows?q=${encodeURIComponent(q)}`).then((r) => r.json()),
          ]);

          const seen = new Set();

          if (tvmazeRes.status === 'fulfilled' && Array.isArray(tvmazeRes.value)) {
            for (const entry of tvmazeRes.value.slice(0, 4)) {
              const show = entry.show;
              if (!show?.name) continue;
              const key = show.name.toLowerCase();
              if (seen.has(key)) continue;
              seen.add(key);
              const cleanDesc = (show.summary || '').replace(/<[^>]+>/g, '').trim();
              results.push({
                name: show.name,
                year: (show.premiered || '').slice(0, 4),
                logo: show.image?.original || show.image?.medium || '',
                category: show.genres?.[0] ? 'Dizi' : 'Dizi',
                description: cleanDesc,
              });
            }
          }

          if (imdbRes.status === 'fulfilled' && Array.isArray(imdbRes.value?.d)) {
            for (const d of imdbRes.value.d.slice(0, 6)) {
              if (!d.l || (d.qid !== 'movie' && d.qid !== 'tvSeries' && d.qid !== 'tvMiniSeries')) {
                continue;
              }
              const key = d.l.toLowerCase();
              if (seen.has(key)) continue;
              seen.add(key);
              results.push({
                name: d.l,
                year: d.y ? String(d.y) : '',
                logo: d.i?.imageUrl || '',
                category: d.qid === 'movie' ? 'Film' : 'Dizi',
                description: d.s ? `Oyuncular: ${d.s}` : '',
              });
            }
          }
        }

        return sendJson(res, 200, { ok: true, results: results.slice(0, 8) });
      } catch {
        return sendJson(res, 200, { ok: false, results: [] });
      }
    }

    if (req.method === 'POST' && pathname === '/api/admin/test-m3u') {
      try {
        const body = await readBody(req);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 7000);
        try {
          const r = await fetch(body.url, { signal: controller.signal });
          if (!r.ok) return sendJson(res, 200, { ok: false, error: `HTTP ${r.status}` });
          const text = await r.text();
          const count = (text.match(/#EXTINF:/g) || []).length;
          return sendJson(res, 200, { ok: true, channelCount: count });
        } finally {
          clearTimeout(timer);
        }
      } catch {
        return sendJson(res, 200, { ok: false, error: 'Bağlantı zaman aşımı veya hata' });
      }
    }
  }

  sendJson(res, 404, { ok: false, error: 'Endpoint bulunamadı' });
});

initPersistentStorage().then(() => {
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Açık TV Online Panel çalışıyor: http://localhost:${PORT}/admin`);
  });
});
