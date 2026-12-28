import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import zlib from 'node:zlib';

const source = path.resolve(process.argv[2] || 'source');
const out = path.resolve(process.argv[3] || 'data/catalog.json');
const quarterRe = /^(\d{4})年-(冬季番|春季番|夏季番|秋季番)$/;
const quarterOrder = { 冬季番: 1, 春季番: 2, 夏季番: 3, 秋季番: 4 };
const quote = s => encodeURIComponent(s).replace(/%2F/gi, '/');
const git = (cwd, ...args) => { try { return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore','pipe','ignore'] }).trim(); } catch { return ''; } };
const mediaCommitOfYear = year => {
  const annual = path.join(source, 'meta', year), mediaRoot = path.join(annual, 'media');
  if (fs.existsSync(path.join(mediaRoot, '.git'))) { const checked = git(mediaRoot, 'rev-parse', 'HEAD'); if (checked) return checked; }
  return /\bcommit ([0-9a-f]{40})\s+media$/.exec(git(annual, 'ls-tree', 'HEAD', 'media'))?.[1] || '';
};
const text = s => String(s || '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([\da-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
const tag = (xml, name) => { const m = new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, 'i').exec(xml || ''); return m ? text(m[1].trim()) : ''; };
const allTags = (xml, name) => [...String(xml || '').matchAll(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, 'gi'))].map(m => text(m[1].trim()));
const walk = dir => { let entries; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; } return entries.flatMap(e => { const p = path.join(dir, e.name); try { if (e.isSymbolicLink()) { const st = fs.statSync(p); return st.isDirectory() ? walk(p) : [p]; } } catch { return []; } return e.isDirectory() ? walk(p) : e.isFile() ? [p] : []; }); };
const read = p => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } };

// Prefer a checked-in aggregate when a source checkout provides one; otherwise build from annual NFO files.
let works = [];
const aggregateCandidates = [path.join(source, 'catalog.json.gz'), path.join(source, 'meta', 'common', 'catalog.json.gz')];
for (const file of aggregateCandidates) if (fs.existsSync(file)) {
  try { const obj = JSON.parse(zlib.gunzipSync(fs.readFileSync(file))); works = obj.works || []; break; } catch {}
}
if (works.length) {
  works = works.map(w => ({ ...w, original_title: w.original_title || w.originaltitle || '', seasons: w.seasons || [], quarters: w.quarters || [] }));
} else {
  const roots = [path.join(source, '动漫'), ...fs.readdirSync(path.join(source, 'meta'), { withFileTypes: true }).filter(e => e.isDirectory() && /^\d{4}$/.test(e.name)).map(e => path.join(source, 'meta', e.name, '动漫'))].filter(fs.existsSync);
  const byKey = new Map();
  for (const root of roots) for (const qdir of fs.readdirSync(root, { withFileTypes: true })) {
    if (!qdir.isDirectory() || !quarterRe.test(qdir.name)) continue;
    const qpath = path.join(root, qdir.name);
    for (const item of fs.readdirSync(qpath, { withFileTypes: true })) {
      if (!item.isDirectory()) continue;
      const dir = path.join(qpath, item.name), nfo = path.join(dir, 'tvshow.nfo');
      const xml = read(nfo); if (!xml) continue;
      const title = tag(xml, 'title') || item.name;
      const key = createHash('sha1').update(`${title}\0${tag(xml, 'tmdbid') || tag(xml, 'imdbid')}`).digest('hex').slice(0, 12);
      let w = byKey.get(key);
      if (!w) { w = { id: key, title, original_title: tag(xml, 'originaltitle'), year: tag(xml, 'year'), rating: tag(xml, 'rating'), plot: tag(xml, 'plot'), episodes: 0, quarters: [], season_by_quarter: {}, seasons: [], genres: allTags(xml, 'genre'), path: path.relative(source, dir).split(path.sep).join('/'), _path: dir }; byKey.set(key, w); }
      if (!w.quarters.includes(qdir.name)) w.quarters.push(qdir.name);
      const mediaRoot = path.join(source, 'meta', qdir.name.slice(0, 4), 'media');
      const mediaCommit = mediaCommitOfYear(qdir.name.slice(0, 4));
      const mediaRepo = `anifin-media-${qdir.name.slice(0, 4)}`;
      const mediaPath = path.posix.join('动漫', qdir.name, item.name);
      const mediaDir = path.join(mediaRoot, ...mediaPath.split('/'));
      const findPoster = d => { try { return fs.readdirSync(d).find(x => /^poster\.(webp|jpe?g|png)$/i.test(x)); } catch { return ''; } };
      const localPoster = findPoster(dir) || findPoster(mediaDir);
      const poster = `https://raw.githubusercontent.com/zccrs/${mediaRepo}/${mediaCommit || 'main'}/${quote(path.posix.join(mediaPath, localPoster || 'poster.webp'))}`;
      if (poster && !w.poster) w.poster = poster;
      const seasonDirs = fs.readdirSync(dir, { withFileTypes: true }).filter(x => x.isDirectory() && /^Season\s+\d+/i.test(x.name));
      if (!seasonDirs.length && !w.seasons.length) w.seasons.push({ season: Number(tag(xml, 'seasonnumber')) || 1, episodes: [] });
      for (const sd of seasonDirs) {
        const sn = Number(/\d+/.exec(sd.name)?.[0]) || 1;
        let season = w.seasons.find(x => Number(x.season) === sn);
        if (!season) { season = { season: sn, episodes: [] }; w.seasons.push(season); }
        const epDir = path.join(dir, sd.name);
        for (const epPath of walk(epDir).filter(x => /\.nfo$/i.test(x))) {
          const epXml = read(epPath), base = path.basename(epPath);
          const epNo = Number(/S\d+E(\d+)/i.exec(base)?.[1] || tag(epXml, 'episode') || 0);
          if (!epNo || season.episodes.some(e => e.ep === epNo)) continue;
          season.episodes.push({ ep: epNo, name: tag(epXml, 'title') || `第${epNo}集`, plot: tag(epXml, 'plot'), aired: tag(epXml, 'aired') });
        }
      }
      const latest = w.seasons.slice().sort((a,b) => b.season-a.season)[0];
      w.season_by_quarter[qdir.name] = latest?.season || 1;
    }
  }
  works = [...byKey.values()];
}

const commits = {};
for (const year of new Set(works.flatMap(w => (w.quarters || []).map(q => quarterRe.exec(q)?.[1]).filter(Boolean)))) {
  const annual = path.join(source, 'meta', year);
  commits[year] = { meta: git(annual, 'rev-parse', 'HEAD'), media: mediaCommitOfYear(year) };
  if (!commits[year].media) {
    try { const r = await fetch(`https://api.github.com/repos/zccrs/anifin-media-${year}/commits/main`, { headers: { 'Accept': 'application/vnd.github+json' } }); if (r.ok) commits[year].media = (await r.json()).sha; } catch {}
  }
}
// Aggregate catalog entries carry relative poster paths. Pin all such images to the annual media submodule commit.
for (const w of works) {
  if (!w.quarters?.length) continue;
  if (w.path) {
    const nfo = read(path.join(source, String(w.path), 'tvshow.nfo'));
    if (nfo) {
      w.original_title ||= tag(nfo, 'originaltitle');
      w.plot ||= tag(nfo, 'plot');
      w.rating ||= tag(nfo, 'rating');
      w.year ||= tag(nfo, 'year');
    }
  }
  if (w.poster && !/^https?:/.test(w.poster)) {
    const year = (quarterRe.exec(w.quarters[0]) || [,''])[1];
    const dir = String(w.path || '').replace(/^.*?动漫\//, '动漫/');
    const localDir = path.join(source, dir);
    const foundPoster = (() => { try { return fs.readdirSync(localDir).find(x => /^poster\.(webp|jpe?g|png)$/i.test(x)); } catch { return ''; } })();
    const posterName = w.poster || 'poster.jpg';
    const mediaCommit = commits[year]?.media || '';
    if (mediaCommit) w.poster = `https://raw.githubusercontent.com/zccrs/anifin-media-${year}/${mediaCommit}/${quote(path.posix.join(dir, foundPoster || posterName))}`;
  }
  if (!w.poster && w.path) {
    const year = (quarterRe.exec(w.quarters[0] || '') || [,''])[1];
    const dir = String(w.path).replace(/^.*?动漫\//, '动漫/');
    const localDir = path.join(source, dir);
    const foundPoster = (() => { try { return fs.readdirSync(localDir).find(x => /^poster\.(webp|jpe?g|png)$/i.test(x)); } catch { return ''; } })();
    const mediaCommit = commits[year]?.media || '';
    if (mediaCommit) w.poster = `https://raw.githubusercontent.com/zccrs/anifin-media-${year}/${mediaCommit}/${quote(path.posix.join(dir, foundPoster || 'poster.webp'))}`;
  }
  w.episodes = Number(w.episodes) || (w.seasons || []).reduce((n,s) => n + (s.episodes || []).length, 0);
  const updateTimes = (w.quarters || []).map(q => {
    const year = (quarterRe.exec(q) || [,''])[1];
    const rel0 = w.path ? String(w.path) : `动漫/${q}/${w.title}`;
    const annual = path.join(source, 'meta', year);
    const inAnnual = fs.existsSync(annual);
    const rel = inAnnual ? rel0.replace(/^meta\/\d{4}\//, '') : rel0;
    return Number(git(inAnnual ? annual : source, 'log', '-1', '--format=%ct', '--', rel)) || 0;
  });
  if (!Number(w.updated)) w.updated = Math.max(0, ...updateTimes);
  w.seasons = (w.seasons || []).map(s => ({ ...s, episodes: (s.episodes || []).map(e => ({ ep: e.ep, name: e.name || '', plot: e.plot || '', aired: e.aired || '' })) }));
}
works = works.filter(w => w.title && w.quarters?.length).map(({ _path, ...w }) => w);
works.sort((a,b) => String(a.title).localeCompare(String(b.title), 'zh-Hans-CN'));
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify({ generated_at: new Date().toISOString(), source: 'zccrs/anifin-meta@master', commits, works }, null, 0));
console.log(`Wrote ${works.length} works to ${out}`);
