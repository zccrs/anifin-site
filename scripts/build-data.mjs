import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';

const source = path.resolve(process.argv[2] || 'source');
const out = path.resolve(process.argv[3] || 'data/catalog.json');
let submoduleConfig = '';
try { submoduleConfig = fs.readFileSync(path.join(source, '.gitmodules'), 'utf8'); } catch {}
const quarterRe = /^(\d{4})年-(冬季番|春季番|夏季番|秋季番)$/;
function quarterFromDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ''));
  if (!match) return '';
  const year = Number(match[1]), month = Number(match[2]);
  const season = month <= 3 ? '冬季番' : month <= 6 ? '春季番' : month <= 9 ? '夏季番' : '秋季番';
  return `${year}年-${season}`;
}
function weekdayFromDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ''));
  if (!match) return null;
  const day = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))).getUTCDay();
  return (day + 6) % 7;
}
const qnum = q => {
  const m = quarterRe.exec(q || '');
  return m ? Number(m[1]) * 100 + ({ 冬季番: 1, 春季番: 4, 夏季番: 7, 秋季番: 10 })[m[2]] : 0;
};
const quotePath = value => String(value || '').split('/').map(encodeURIComponent).join('/');
const text = value => String(value || '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");
const tag = (xml, name) => { const m = new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, 'i').exec(xml || ''); return m ? text(m[1].trim()) : ''; };
const allTags = (xml, name) => [...String(xml || '').matchAll(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, 'gi'))].map(m => text(m[1].trim()));
const mergeEpisode = (a, b) => ({ ...a, ...b });
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function fetchRetry(url, headers = {}) {
  let failure;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const response = await fetch(url, { headers: { 'Cache-Control': 'no-cache', ...headers } });
      if (response.status < 500 || attempt === 3) return response;
      failure = new Error(`HTTP ${response.status}`);
    } catch (error) { failure = error; }
    await pause(500 * (attempt + 1));
  }
  throw failure;
}

function annualYears() {
  let modules = '';
  try { modules = fs.readFileSync(path.join(source, '.gitmodules'), 'utf8'); } catch {}
  const years = [...modules.matchAll(/\[submodule\s+"meta\/(\d{4})"\]/g)].map(m => m[1]);
  if (years.length) return [...new Set(years)].sort();
  return Array.from({ length: 18 }, (_, i) => String(2010 + i));
}

async function defaultBranch(repository) {
  const headers = { Accept: 'application/vnd.github+json' };
  const token = process.env.GITHUB_TOKEN;
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetchRetry(`https://api.github.com/repos/zccrs/${repository}`, headers);
  if (!response.ok) throw new Error(`Failed to inspect zccrs/${repository}: HTTP ${response.status}`);
  return (await response.json()).default_branch;
}

function configuredMetaBranch(year) {
  const pattern = new RegExp(`\\[submodule\\s+"meta/${year}"\\]([\\s\\S]*?)(?=\\n\\[|$)`);
  const block = pattern.exec(submoduleConfig)?.[1] || '';
  return /^\s*branch\s*=\s*(\S+)/m.exec(block)?.[1] || '';
}

async function readAnnualCatalog(year, branch, mediaBranches) {
  const url = `https://raw.githubusercontent.com/zccrs/anifin-meta-${year}/${branch}/catalog.json.gz`;
  const response = await fetchRetry(url);
  if (response.ok) {
    const raw = Buffer.from(await response.arrayBuffer());
    const parsed = JSON.parse(zlib.gunzipSync(raw).toString('utf8'));
    return parsed.works || [];
  }
  const local = path.join(source, 'meta', year, 'catalog.json.gz');
  if (fs.existsSync(local)) {
    const parsed = JSON.parse(zlib.gunzipSync(fs.readFileSync(local)).toString('utf8'));
    return parsed.works || [];
  }
  if (response.status === 404) return readNfoCatalog(year, mediaBranches);
  throw new Error(`Failed to read ${url}: HTTP ${response.status}`);
}

function readNfoCatalog(year, mediaBranches) {
  const root = path.join(source, 'meta', year, '动漫');
  try { fs.accessSync(root); } catch { return []; }
  const works = [];
  for (const quarter of fs.readdirSync(root, { withFileTypes: true })) {
    if (!quarter.isDirectory() || !quarterRe.test(quarter.name)) continue;
    const quarterDir = path.join(root, quarter.name);
    for (const item of fs.readdirSync(quarterDir, { withFileTypes: true })) {
      if (!item.isDirectory()) continue;
      const dir = path.join(quarterDir, item.name);
      let xml = '';
      try { xml = fs.readFileSync(path.join(dir, 'tvshow.nfo'), 'utf8'); } catch { continue; }
      const title = tag(xml, 'title') || item.name;
      const tmdb = tag(xml, 'tmdbid');
      const imdb = tag(xml, 'imdbid');
      const id = createHash('sha1').update(`${title}\0${tmdb || imdb}`).digest('hex').slice(0, 12);
      const seasons = [];
      const seasonDirs = fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory() && /^Season\s+\d+/i.test(e.name));
      for (const sd of seasonDirs) {
        const seasonNo = Number(/\d+/.exec(sd.name)?.[0]) || 1;
        const episodes = [];
        for (const file of fs.readdirSync(path.join(dir, sd.name), { withFileTypes: true })) {
          if (!file.isFile() || !/\.nfo$/i.test(file.name)) continue;
          const epMatch = /S\d+E(\d+)/i.exec(file.name);
          if (!epMatch) continue;
          let epXml = '';
          try { epXml = fs.readFileSync(path.join(dir, sd.name, file.name), 'utf8'); } catch {}
          episodes.push({ ep: Number(epMatch[1]), name: tag(epXml, 'title'), plot: tag(epXml, 'plot'), aired: tag(epXml, 'aired') });
        }
        seasons.push({ season: seasonNo, episodes: episodes.sort((a, b) => a.ep - b.ep) });
      }
      const relativePath = path.posix.join('动漫', quarter.name, item.name);
      const poster = mediaUrlFromSidecar(year, relativePath, ['poster.webp', 'poster.jpg', 'poster.jpeg', 'poster.png'], mediaBranches);
      const fanart = mediaUrlFromSidecar(year, relativePath, ['fanart.jpg', 'fanart.webp', 'fanart.png'], mediaBranches);
      works.push({
        id, title, original_title: tag(xml, 'originaltitle'), year: tag(xml, 'year'), rating: tag(xml, 'rating'), plot: tag(xml, 'plot'),
        tmdb, imdb, episodes: seasons.reduce((n, s) => n + s.episodes.length, 0), quarters: [quarter.name], path: relativePath,
        season_number: seasons.length === 1 ? seasons[0].season : undefined,
        season_by_quarter: seasons.length ? { [quarter.name]: seasons.at(-1).season } : {},
        seasons, genres: allTags(xml, 'genre'),
        poster, fanart,
      });
    }
  }
  return works;
}

function mediaUrlFromSidecar(sourceYear, relativePath, filename, mediaBranches) {
  if (!relativePath) return '';
  for (const name of (Array.isArray(filename) ? filename : [filename])) {
    const sidecar = path.join(source, 'meta', sourceYear, ...relativePath.split('/'), `${name}.anifin-stat`);
    try {
      const doc = JSON.parse(fs.readFileSync(sidecar, 'utf8'));
      const raw = String(doc.path || '').replace(/^\/+/, '');
      const m = /^(anifin-media-(?:\d{4}|common))\/(.+)$/.exec(raw);
      if (m) {
        const year = /-(\d{4})$/.exec(m[1])?.[1] || sourceYear;
        return `https://raw.githubusercontent.com/zccrs/${m[1]}/${mediaBranches[year] || 'main'}/${quotePath(m[2])}`;
      }
      if (raw) return `https://raw.githubusercontent.com/zccrs/anifin-media-${sourceYear}/${mediaBranches[sourceYear] || 'main'}/${quotePath(raw)}`;
    } catch {}
  }
  return '';
}

function normalize(work, sourceYear, mediaBranches) {
  const quarters = [...new Set((work.quarters || []).filter(q => quarterRe.test(String(q))))];
  const relativePath = String(work.path || '').replace(/^\/+/, '');
  const seasons = (work.seasons || []).map(season => ({
    ...season,
    season: Number(season.season) || 1,
    episodes: (season.episodes || []).map(ep => ({
      ...ep,
      ep: Number(ep.ep) || 0,
      name: text(ep.name || ''),
      plot: text(ep.plot || ''),
      aired: ep.aired || '',
      thumb_url: ep.thumb && relativePath
        ? `https://raw.githubusercontent.com/zccrs/anifin-media-${sourceYear}/${mediaBranches[sourceYear] || 'main'}/${quotePath(`${relativePath}/${ep.thumb}`)}`
        : '',
    })).filter(ep => ep.ep > 0),
  }));
  const quarter = quarters[0] || '';
  const year = (quarterRe.exec(quarter) || [,''])[1] || String(sourceYear);
  const mediaBranch = mediaBranches[year] || 'main';
  const poster = mediaUrlFromSidecar(sourceYear, relativePath, ['poster.webp', 'poster.jpg', 'poster.jpeg', 'poster.png'], mediaBranches);
  const fanart = mediaUrlFromSidecar(sourceYear, relativePath, ['fanart.jpg', 'fanart.webp', 'fanart.png'], mediaBranches);
  let actors = work.actors || [];
  if (!actors.length && relativePath) {
    try { actors = JSON.parse(fs.readFileSync(path.join(source, 'meta', sourceYear, ...relativePath.split('/'), 'cast.json'), 'utf8')).actors || []; } catch {}
  }
  actors = actors.map(actor => {
    const value = String(actor.image || '');
    const file = /[?&]path=([^&]+)/.exec(value)?.[1];
    const relativeCastPath = file ? decodeURIComponent(file).replace(/^\/+/, '') : '';
    const image = relativeCastPath
      ? (mediaUrlFromSidecar('common', 'cast', relativeCastPath.split('/').at(-1), mediaBranches) || value)
      : value;
    return { ...actor, image };
  });
  const seasonByQuarter = { ...(work.season_by_quarter || {}) };
  const explicitSeason = Number(work.season_number) || (seasons.length === 1 ? seasons[0].season : 0);
  if (explicitSeason) for (const q of quarters) seasonByQuarter[q] ??= explicitSeason;
  const weekdays = { ...(work.weekdays || {}) };
  const datedEpisodes = seasons.flatMap(s => s.episodes || []).filter(ep => ep.aired);
  for (const q of quarters) {
    if (Number.isInteger(weekdays[q])) continue;
    const match = datedEpisodes.find(ep => quarterFromDate(ep.aired) === q);
    const fallbackDates = [work.first_air_date, work.first_aired, work.air_date, work.aired, work.premiered];
    const date = match?.aired || fallbackDates.find(value => quarterFromDate(value) === q);
    let weekday = date ? weekdayFromDate(date) : null;
    if (weekday == null) {
      const raw = work.weekday ?? work.air_weekday ?? work.broadcast_weekday;
      const n = Number(raw);
      if (Number.isInteger(n) && n >= 0 && n <= 6) weekday = n;
    }
    if (weekday != null) weekdays[q] = weekday;
  }
  return {
    ...work,
    id: String(work.id || work.tmdb || work.imdb || `${sourceYear}-${work.title || ''}`),
    title: text(work.title || ''),
    original_title: text(work.original_title || work.originaltitle || work.originalTitle || ''),
    plot: text(work.plot || ''),
    year: String(work.year || year),
    rating: work.rating || '',
    episodes: Number(work.episodes) || seasons.reduce((n, s) => n + s.episodes.length, 0),
    quarters,
    weekdays,
    season_by_quarter: seasonByQuarter,
    seasons,
    poster,
    fanart,
    has_poster: Boolean(poster),
    has_fanart: Boolean(fanart),
    media_base: relativePath
      ? `https://raw.githubusercontent.com/zccrs/anifin-media-${year}/${mediaBranch}/${quotePath(relativePath)}`
      : '',
    actors,
    updated: Number(work.updated) || 0,
  };
}

const years = annualYears();
const metaBranches = Object.fromEntries(await Promise.all(years.map(async year => [year, configuredMetaBranch(year) || await defaultBranch(`anifin-meta-${year}`)])));
const mediaYears = [...years, 'common'];
const mediaBranches = Object.fromEntries(await Promise.all(mediaYears.map(async year => [year, await defaultBranch(`anifin-media-${year}`)])));
const catalogs = await Promise.all(years.map(async year => {
  const works = await readAnnualCatalog(year, metaBranches[year], mediaBranches);
  if (!works.length) console.warn(`No catalog/NFO entries found in anifin-meta-${year}`);
  return { year, works };
}));
const byId = new Map();
for (const { year, works: annualWorks } of catalogs) for (const raw of annualWorks) {
  const next = normalize(raw, year, mediaBranches);
  if (!next.title || !next.quarters.length) continue;
  const old = byId.get(next.id);
  if (!old) { byId.set(next.id, next); continue; }
  const mergedSeasons = new Map((old.seasons || []).map(s => [Number(s.season), s]));
  for (const season of next.seasons) {
    const current = mergedSeasons.get(Number(season.season));
    if (!current) { mergedSeasons.set(Number(season.season), season); continue; }
    const episodes = new Map((current.episodes || []).map(ep => [Number(ep.ep), ep]));
    for (const ep of season.episodes || []) episodes.set(Number(ep.ep), mergeEpisode(episodes.get(Number(ep.ep)) || {}, ep));
    mergedSeasons.set(Number(season.season), { ...current, ...season, episodes: [...episodes.values()].sort((a, b) => a.ep - b.ep) });
  }
  byId.set(next.id, {
    ...old,
    ...next,
    quarters: [...new Set([...(old.quarters || []), ...next.quarters])].sort((a, b) => qnum(b) - qnum(a)),
    weekdays: { ...(old.weekdays || {}), ...(next.weekdays || {}) },
    season_by_quarter: { ...(old.season_by_quarter || {}), ...(next.season_by_quarter || {}) },
    seasons: [...mergedSeasons.values()].sort((a, b) => a.season - b.season),
  });
}

// Keep supplementary NFO-derived original titles already present in the last generated file
// when an annual catalog does not publish that optional field.
let previousByTitle = new Map();
try {
  const previous = JSON.parse(fs.readFileSync(out, 'utf8'));
  previousByTitle = new Map((previous.works || []).map(w => [String(w.title || ''), w]));
} catch {}
const works = [...byId.values()].map(work => {
  const previous = previousByTitle.get(work.title);
  return { ...work, original_title: work.original_title || previous?.original_title || '' };
}).sort((a, b) => String(a.title).localeCompare(String(b.title), 'zh-Hans-CN'));
if (!works.length) throw new Error('No anime works were loaded from the annual main branch catalogs.');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify({
  generated_at: new Date().toISOString(),
  sources: years.map(year => ({ repository: `zccrs/anifin-meta-${year}`, branch: metaBranches[year] })),
  media_branches: mediaBranches,
  works,
}));
console.log(`Wrote ${works.length} works from ${catalogs.filter(c => c.works.length).length} annual default-branch catalogs to ${out}`);
