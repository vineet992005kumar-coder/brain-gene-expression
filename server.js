import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PUBLIC_DIR = path.join(__dirname, 'public');
const RESULTS_CSV_PATH = path.join(__dirname, 'results.csv');
const BRAIN_IMAGE_PATH = path.join(__dirname, 'brain_zscore.png');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.csv': 'text/csv; charset=utf-8',
  '.ico': 'image/x-icon',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
};

function parseResultsCsv(csvText) {
  const lines = csvText.trim().split(/\r?\n/);
  if (lines.length < 2) return [];
  const headers = lines[0].split(',').map((h) => h.trim());
  const rows = [];

  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;
    const cols = line.split(',').map((v) => v.trim());
    if (cols.length !== headers.length) continue;
    const row = {};
    headers.forEach((header, idx) => {
      row[header] = cols[idx];
    });
    rows.push({
      id: Number(row.id),
      label: row.label,
      hemisphere: row.hemisphere,
      structure: row.structure,
      z: Number(row.z),
      p: Number(row.p),
      p_corrected: Number(row.p_corrected),
    });
  }

  const ranked = [...rows].sort((a, b) => b.z - a.z);
  const rankMap = new Map(ranked.map((r, idx) => [r.id, idx + 1]));
  return rows.map((r) => ({ ...r, rank: rankMap.get(r.id) }));
}

let cachedCsv = null;
let cachedRegionsJson = null;

function loadData() {
  if (!cachedCsv) {
    cachedCsv = fs.readFileSync(RESULTS_CSV_PATH, 'utf8');
    const regions = parseResultsCsv(cachedCsv);
    const cortexCount = regions.filter((r) => r.structure === 'cortex').length;
    const subcortexCount = regions.length - cortexCount;
    const significantCount = regions.filter((r) => r.p_corrected < 0.05).length;
    const nominalCount = regions.filter((r) => r.p < 0.05).length;

    cachedRegionsJson = JSON.stringify({
      summary: {
        totalRegions: regions.length,
        cortexCount,
        subcortexCount,
        significantCount,
        nominalCount,
        gwasAssociations: 7464,
        gwasCutoff: '1e-10',
        mappedGenes: 474,
        uniqueGwasGenes: 837,
        totalExpressionGenes: 15633,
        permutations: 10000,
        donors: 6,
      },
      regions,
    });
  }
  return { csv: cachedCsv, json: cachedRegionsJson };
}

function sendFile(res, filePath, contentType, extraHeaders = {}) {
  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(err.code === 'ENOENT' ? 404 : 500, {
        'Content-Type': 'text/plain; charset=utf-8',
        ...SECURITY_HEADERS,
      });
      res.end(err.code === 'ENOENT' ? 'Not found' : 'Internal server error');
      return;
    }
    res.writeHead(200, {
      'Content-Type': contentType,
      ...SECURITY_HEADERS,
      ...extraHeaders,
    });
    res.end(content);
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS });
    res.end('Method not allowed');
    return;
  }

  if (pathname === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS });
    res.end('ok');
    return;
  }

  if (pathname === '/api/regions') {
    try {
      const { json } = loadData();
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=300',
        ...SECURITY_HEADERS,
      });
      res.end(req.method === 'HEAD' ? undefined : json);
    } catch {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8', ...SECURITY_HEADERS });
      res.end(JSON.stringify({ error: 'Unable to load region results.' }));
    }
    return;
  }

  if (pathname === '/results.csv') {
    sendFile(res, RESULTS_CSV_PATH, 'text/csv; charset=utf-8', {
      'Content-Disposition': 'attachment; filename="results.csv"',
      'Cache-Control': 'public, max-age=300',
    });
    return;
  }

  if (pathname === '/brain-zscore.png' || pathname === '/brain_zscore.png') {
    sendFile(res, BRAIN_IMAGE_PATH, 'image/png', {
      'Cache-Control': 'public, max-age=86400',
    });
    return;
  }

  const safePath = pathname === '/' ? '/index.html' : pathname;
  const resolved = path.resolve(PUBLIC_DIR, `.${safePath}`);
  if (!resolved.startsWith(PUBLIC_DIR + path.sep) && resolved !== PUBLIC_DIR) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS });
    res.end('Forbidden');
    return;
  }

  const ext = path.extname(resolved).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  sendFile(res, resolved, contentType, {
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
  });
});

// Preload and validate CSV at startup so errors fail fast
loadData();

const port = Number(process.env.PORT || 8080);
const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';
server.listen(port, host, () => {
  console.log(`Server listening at http://localhost:${port}`);
});
