const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 4000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'aciktv123';
const DATA_FILE = path.join(__dirname, 'data.json');
const ADMIN_HTML_FILE = path.join(__dirname, 'public', 'admin.html');

const activeTokens = new Set();

const DEFAULT_DATA = {
  announcement: '',
  sources: [
    {
      id: 'panel-tr-open',
      name: 'Türkiye Açık (Panel)',
      description: 'Online panelden yönetilen Türkiye açık yayın listesi',
      url: 'https://iptv-org.github.io/iptv/countries/tr.m3u',
      icon: 'tv-outline',
      licenseNote: 'Online Panel Kaynağı',
      active: true,
      order: 1,
    },
    {
      id: 'panel-news',
      name: 'Haber (Panel)',
      description: 'Uluslararası açık haber yayınları',
      url: 'https://iptv-org.github.io/iptv/categories/news.m3u',
      icon: 'newspaper-outline',
      licenseNote: 'Online Panel Kaynağı',
      active: true,
      order: 2,
    },
  ],
};

function readData() {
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

function writeData(data) {
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2), 'utf8');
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

  // Public App Config API (consumed by Açık TV mobile & Android TV Box app)
  if (req.method === 'GET' && pathname === '/api/config') {
    const data = readData();
    const sortedActive = (data.sources || [])
      .filter((s) => s.active !== false)
      .sort((a, b) => (a.order || 99) - (b.order || 99));

    const activeSources = sortedActive
      .filter((s) => (s.type || 'live') !== 'vod')
      .map((s) => ({
        id: s.id,
        name: s.name,
        description: s.description || 'Online panel kaynağı',
        url: s.url,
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
        url: s.url,
        fallbackUrl: s.fallbackUrl || '',
        referer: s.referer || '',
        userAgent: s.userAgent || '',
        category: s.category || '',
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

    // Get all sources (including inactive)
    if (req.method === 'GET' && pathname === '/api/admin/data') {
      return sendJson(res, 200, { ok: true, data: readData() });
    }

    // Add new M3U source
    if (req.method === 'POST' && pathname === '/api/admin/sources') {
      try {
        const body = await readBody(req);
        if (!body.name || !body.url) {
          return sendJson(res, 400, { ok: false, error: 'Ad ve M3U URL zorunludur.' });
        }
        const data = readData();
        const item = {
          id: `panel-${Date.now()}`,
          type: body.type === 'vod' ? 'vod' : 'live',
          name: String(body.name).trim(),
          category: String(body.category || '').trim(),
          description: String(body.description || 'Online M3U listesi').trim(),
          url: String(body.url).trim(),
          fallbackUrl: String(body.fallbackUrl || '').trim(),
          referer: String(body.referer || '').trim(),
          userAgent: String(body.userAgent || '').trim(),
          icon: String(body.icon || (body.type === 'vod' ? 'film-outline' : 'tv-outline')).trim(),
          licenseNote: String(body.licenseNote || 'Online Panel').trim(),
          active: true,
          order: (data.sources?.length || 0) + 1,
        };
        data.sources.push(item);
        writeData(data);
        return sendJson(res, 201, { ok: true, source: item });
      } catch (e) {
        return sendJson(res, 400, { ok: false, error: e.message });
      }
    }

    // Toggle / Update source
    if (req.method === 'PUT' && pathname.startsWith('/api/admin/sources/')) {
      const id = decodeURIComponent(pathname.replace('/api/admin/sources/', ''));
      try {
        const body = await readBody(req);
        const data = readData();
        const idx = data.sources.findIndex((s) => s.id === id);
        if (idx === -1) return sendJson(res, 404, { ok: false, error: 'Bulunamadı' });
        data.sources[idx] = { ...data.sources[idx], ...body, id };
        writeData(data);
        return sendJson(res, 200, { ok: true, source: data.sources[idx] });
      } catch (e) {
        return sendJson(res, 400, { ok: false, error: e.message });
      }
    }

    // Delete source
    if (req.method === 'DELETE' && pathname.startsWith('/api/admin/sources/')) {
      const id = decodeURIComponent(pathname.replace('/api/admin/sources/', ''));
      const data = readData();
      data.sources = data.sources.filter((s) => s.id !== id);
      writeData(data);
      return sendJson(res, 200, { ok: true });
    }

    // Update announcement
    if (req.method === 'PUT' && pathname === '/api/admin/announcement') {
      try {
        const body = await readBody(req);
        const data = readData();
        data.announcement = String(body.announcement || '').trim();
        writeData(data);
        return sendJson(res, 200, { ok: true, announcement: data.announcement });
      } catch (e) {
        return sendJson(res, 400, { ok: false, error: e.message });
      }
    }

    // Test M3U URL before saving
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
      } catch (e) {
        return sendJson(res, 200, { ok: false, error: 'Bağlantı zaman aşımı veya hata' });
      }
    }
  }

  sendJson(res, 404, { ok: false, error: 'Endpoint bulunamadı' });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Açık TV Online Panel çalışıyor: http://localhost:${PORT}/admin`);
  console.log(`Uygulama API Adresi: http://localhost:${PORT}/api/config`);
});
