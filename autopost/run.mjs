// Letyetbe daily job. GitHub runs it on a timer, and the dashboard starts it after you change something.
//   node autopost/run.mjs --mode post      plan the next posts and schedule them in Buffer (every night)
//   node autopost/run.mjs --mode apply     take the waiting posts out of Buffer and plan them again with the current settings.
//                                          With "paused": true it only takes them out: that is the dashboard's Stop all.
//   node autopost/run.mjs --mode dry-run   make the next posts into the output folder only. Nothing is sent or saved.
//   node autopost/run.mjs --mode status    test the keys and channels and read each post's result from Buffer
//   node autopost/run.mjs --mode sample    make one test Reel, Post and Story for the dashboard. Nothing is sent.
import { execFile } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { appendFile, copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { promisify } from 'node:util';
import { groqIdeas } from '../generator/content.mjs';
import { localParts, routinePosts, storyDraft, toInstant, zones } from '../generator/planner.mjs';
import { framesPerSecond, maxVideoSeconds, reelTransitions, renderBigTextStory, renderRoutinePost } from '../generator/sample-day.mjs';
import { routineImageTemplate, templateSettings, writeShareCard } from '../generator/share-templates.mjs';
import { readSystemDesign, systemChoice } from '../generator/system-design.mjs';
import { renderTemplateScreens, templateFonts, templateSizes } from '../generator/templates.mjs';
import { createBuffer } from './buffer.mjs';

const run = promisify(execFile);
const root = join(import.meta.dirname, '..');
const files = {
  settings: join(root, 'settings.json'),
  state: join(root, 'state', 'history.json'),
  lastRun: join(root, 'state', 'last-run.json'),
  status: join(root, 'state', 'status.json'),
  // Pictures and Reel videos for the dashboard. GitHub keeps this folder on the "previews" branch,
  // which every run replaces, so old videos never pile up in the repository.
  previews: join(root, 'previews'),
  oldPreviews: join(root, 'state', 'previews'), // where earlier versions kept the pictures
  output: join(root, 'output'),
  logo: join(root, 'assets', 'logo.png'),
};
const leadMs = 15 * 60_000; // Never schedule a post less than 15 minutes ahead.
const horizonMs = 30 * 3_600_000; // Plan a day once its first post is less than 30 hours away.
const keepDays = 21; // Post details kept in state/history.json. The list of used ideas is kept forever.
const videoDays = 7; // A Reel's video stays playable on the dashboard until 7 days after it posts. Its picture stays longer.
const maxPreviewBytes = 15 * 1024 * 1024; // A bigger Reel is shrunk for the dashboard.
const validTime = /^([01]\d|2[0-3]):[0-5]\d$/;
const modes = ['post', 'apply', 'dry-run', 'status', 'check', 'sample'];
const maxHashtags = 5; // Instagram allows at most 5 hashtags on a post.
const hashtagPattern = /^#[\p{L}\p{N}_]{1,50}$/u;
const captionLimits = { instagram: 2200, facebook: 5000, threads: 500, x: 280, youtube: 5000 };
const platformKeys = ['instagram', 'threads', 'youtube', 'facebook'];
const labels = { instagram: 'Instagram', threads: 'Threads', youtube: 'YouTube', facebook: 'Facebook' };
// What each platform takes. A post's kind is video (Reel), image (Post) or story.
const formats = {
  instagram: { video: 'Reel', image: 'Post', story: 'Story' },
  threads: { video: 'Video post', image: 'Image post' },
  youtube: { video: 'Short' },
  facebook: { video: 'Reel', image: 'Post' },
};
const switches = { video: 'reel', image: 'post', story: 'story' };
// Your templates (the dashboard's Templates page), by the type of post they are for.
const templateTypes = { post: 'Post', story: 'Story', reel: 'Reel' };
const templateFile = /^templates\/[A-Za-z0-9._-]+\.(jpe?g|png|mp4)$/i;
// With "mix", how your templates take turns with the system design: true is one of yours.
const mixTurns = { '1of2': [true, false], '1of3': [true, false, false], '2of3': [true, true, false] };
const finalStatuses = new Set(['sent', 'error', 'deleted']);

const problems = [];
const warnings = [];
const results = [];

function fail(message) {
  throw new Error(message);
}

function problem(message) {
  problems.push(message);
  console.log('::error::' + message);
}

function warn(message) {
  warnings.push(message);
  console.log('::warning::' + message);
}

// A short reason for a warning. A drawing program (PowerShell or FFmpeg) that fails says why on its error
// output; the command itself is long and means nothing to a reader.
function reason(error) {
  if (!error.cmd) return error.message.split('\n')[0].trim();
  if (error.killed) return 'it took too long and was stopped';
  // PowerShell wraps its message over several lines, then adds "At ..." and "+ ..." lines about where it was.
  const message = [];
  for (const line of String(error.stderr ?? '').split(/\r?\n/).map(item => item.trim())) {
    if (/^(At |\+ |~)/.test(line) || (!line && message.length)) break;
    if (line) message.push(line);
  }
  const text = (message.join(' ').replace(/^.*?\.ps1 : /i, '') || 'the drawing program stopped').replace(/\.$/, '');
  return text.length > 200 ? text.slice(0, 197) + '...' : text;
}

function formatName(key, kind) {
  return formats[key]?.[kind] ?? kind;
}

function runUrl() {
  const { GITHUB_SERVER_URL: server, GITHUB_REPOSITORY: repository, GITHUB_RUN_ID: id } = process.env;
  return server && repository && id ? `${server}/${repository}/actions/runs/${id}` : null;
}

function readMode() {
  const index = process.argv.indexOf('--mode');
  const mode = index >= 0 ? process.argv[index + 1] : 'dry-run';
  if (!modes.includes(mode)) fail('Use --mode post, apply, dry-run, status or sample.');
  return mode;
}

async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw new Error(relative(root, file) + ' could not be read: ' + error.message);
  }
}

async function writeJson(file, value) {
  await mkdir(join(file, '..'), { recursive: true });
  const temporary = file + '.tmp';
  await writeFile(temporary, JSON.stringify(value, null, 2) + '\n');
  await rename(temporary, file);
}

// settings.json from before the dashboard used postTimes, videosPerDay, storyEnabled, channels and music.
function legacySettings(raw) {
  const patterns = [['post', 'post', 'post'], ['post', 'reel', 'post'], ['reel', 'post', 'reel'], ['reel', 'reel', 'reel']];
  const pattern = patterns[raw.videosPerDay] ?? patterns[2];
  const music = Array.isArray(raw.music) ? raw.music : [];
  return {
    ...raw,
    slots: [...raw.postTimes].sort().map((time, index) => ({ time, type: pattern[index] ?? 'post' })),
    story: { enabled: raw.storyEnabled === true, time: raw.storyTime },
    platforms: Object.fromEntries(['instagram', 'threads', 'youtube'].map(key =>
      [key, { enabled: raw.channels?.[key] !== false, reel: true, post: true, story: true }])),
    songs: music.map(item => ({ id: item.id, name: item.name ?? item.id, file: item.file })),
    cuts: music.map(item => ({ id: item.id, song: item.id, name: item.name ?? item.id, start: 0, end: null, enabled: true })),
  };
}

async function readSettings() {
  let raw = await readJson(files.settings, null);
  if (!raw) fail('settings.json is missing.');
  if (!raw.slots && Array.isArray(raw.postTimes)) raw = legacySettings(raw);
  if (!zones.some(([id]) => id === raw.timeZone)) fail('settings.json: timeZone must be one of ' + zones.map(([id]) => id).join(', ') + '.');
  if (!Array.isArray(raw.slots) || raw.slots.length !== 3) fail('settings.json: slots needs three entries.');
  const slots = raw.slots.map((slot, index) => {
    if (!validTime.test(slot?.time ?? '')) fail(`settings.json: time ${index + 1} must look like "07:00".`);
    if (!['reel', 'post', 'off'].includes(slot.type)) fail(`settings.json: time ${index + 1} must be "reel", "post" or "off".`);
    return { time: slot.time, type: slot.type };
  });
  const active = slots.filter(slot => slot.type !== 'off').map(slot => slot.time);
  if (new Set(active).size !== active.length) fail('settings.json: two posting times are the same.');
  const story = { enabled: raw.story?.enabled === true, time: raw.story?.time ?? '18:00' };
  if (!validTime.test(story.time)) fail('settings.json: the Story time must look like "18:00".');
  if (story.enabled && active.includes(story.time)) fail('settings.json: the Story time must differ from the posting times.');
  const platforms = Object.fromEntries(platformKeys.map(key => {
    const value = raw.platforms?.[key];
    const entry = { enabled: value?.enabled === undefined ? key !== 'facebook' : value.enabled === true };
    for (const kind of Object.keys(formats[key])) entry[switches[kind]] = value?.[switches[kind]] !== false;
    return [key, entry];
  }));
  if (!['public', 'unlisted', 'private'].includes(raw.youtube?.privacy)) {
    fail('settings.json: youtube.privacy must be "public", "unlisted" or "private".');
  }
  if (!/^\d{1,3}$/.test(raw.youtube?.categoryId ?? '')) fail('settings.json: youtube.categoryId must be a number such as "22".');
  let website;
  try {
    website = new URL(raw.website).href.replace(/\/$/, '');
  } catch {
    fail('settings.json: website must be a full link such as https://letyetbe.com.');
  }
  const songs = [];
  for (const song of Array.isArray(raw.songs) ? raw.songs : []) {
    if (typeof song?.id !== 'string' || !song.id || typeof song.file !== 'string' || !/^music\/[^/\\]+$/.test(song.file)) {
      problem(`settings.json: the song "${song?.name ?? song?.id ?? '?'}" needs an id and a file in the music folder. It was skipped.`);
      continue;
    }
    songs.push({ id: song.id, name: String(song.name || song.id), file: song.file });
  }
  const cuts = [];
  for (const cut of Array.isArray(raw.cuts) ? raw.cuts : []) {
    const start = Number(cut?.start ?? 0);
    const end = cut?.end == null ? null : Number(cut.end);
    if (typeof cut?.id !== 'string' || !cut.id || typeof cut.song !== 'string' || !Number.isFinite(start) || start < 0 ||
        (end !== null && (!Number.isFinite(end) || end <= start))) {
      problem(`settings.json: the cut "${cut?.name ?? cut?.id ?? '?'}" needs a song and an end after its start. It was skipped.`);
      continue;
    }
    cuts.push({ id: cut.id, song: cut.song, name: String(cut.name || cut.id), start, end, enabled: cut.enabled !== false });
  }
  return {
    paused: raw.paused === true,
    timeZone: raw.timeZone,
    slots,
    story,
    platforms,
    youtube: { privacy: raw.youtube.privacy, categoryId: raw.youtube.categoryId },
    website,
    imageTemplates: raw.imageTemplates ?? {},
    songs,
    cuts,
    content: readContent(raw.content, website),
    reel: readReel(raw.reel),
    templates: readTemplates(raw.templates),
    systemDesign: readSystemDesign(raw.systemDesign, warn),
  };
}

// The Templates page: for each type of post, which designs to use ("system", "mine" or "mix") and your templates.
// A template's box is in fractions of the picture, so it fits whatever size the template file is.
function readTemplates(raw) {
  const result = {};
  for (const [type, label] of Object.entries(templateTypes)) {
    const value = raw?.[type];
    const use = ['system', 'mine', 'mix'].includes(value?.use) ? value.use : 'system';
    const mix = Object.hasOwn(mixTurns, value?.mix ?? '') ? value.mix : '1of2';
    const items = [];
    for (const item of Array.isArray(value?.items) ? value.items : []) {
      const name = String(item?.name || item?.id || '?');
      const box = item?.box;
      const boxOk = box && ['x', 'y', 'w', 'h'].every(key => typeof box[key] === 'number' && Number.isFinite(box[key])) &&
        box.x >= 0 && box.y >= 0 && box.w >= 0.05 && box.h >= 0.03 && box.x + box.w <= 1.001 && box.y + box.h <= 1.001;
      if (typeof item?.id !== 'string' || !item.id || typeof item.file !== 'string' || !templateFile.test(item.file) ||
          (type !== 'reel' && /\.mp4$/i.test(item.file)) || !boxOk) {
        warn(`settings.json: the ${label} template "${name}" needs a ${type === 'reel' ? 'picture or video' : 'picture'} in the templates folder and a text box. It was skipped.`);
        continue;
      }
      items.push({
        id: item.id, name, file: item.file, enabled: item.enabled !== false,
        box: { x: box.x, y: box.y, w: Math.min(box.w, 1 - box.x), h: Math.min(box.h, 1 - box.y) },
        color: /^#[0-9a-f]{6}$/i.test(item.color ?? '') ? item.color : '#FFFFFF',
        font: templateFonts.includes(item.font) ? item.font : templateFonts[0],
        bold: item.bold === true,
        align: ['left', 'center', 'right'].includes(item.align) ? item.align : 'center',
        size: Object.hasOwn(templateSizes, item.size ?? '') ? item.size : 'large',
        shadow: item.shadow !== false,
      });
    }
    if (use !== 'system' && !items.some(item => item.enabled)) {
      warn(`${label}s are set to use your templates, but none is switched on, so the system designs are used. Add or switch one on on the Templates page.`);
    }
    result[type] = { use, mix, items };
  }
  return result;
}

// The dashboard's Captions settings. Before they existed, the website went below the captions.
function readContent(content, website) {
  const hashtags = [];
  for (const tag of Array.isArray(content?.hashtags) ? content.hashtags : []) {
    const text = String(tag ?? '').trim();
    const name = text.startsWith('#') ? text : '#' + text;
    if (!hashtagPattern.test(name)) {
      warn(`The hashtag "${text}" has a space or a sign hashtags cannot have. It was left out.`);
      continue;
    }
    if (!hashtags.some(item => item.toLowerCase() === name.toLowerCase())) hashtags.push(name);
  }
  if (hashtags.length > maxHashtags) warn(`Only the first ${maxHashtags} fixed hashtags are used: Instagram allows ${maxHashtags} per post.`);
  const fixed = hashtags.slice(0, maxHashtags);
  const room = maxHashtags - fixed.length;
  const trend = Number(content?.trendHashtags);
  return {
    brief: typeof content?.instructions === 'string' ? content.instructions.trim().slice(0, 2000) : '',
    fixedText: content ? String(content.fixedText ?? '').trim().slice(0, 1000) : website,
    hashtags: fixed,
    trendHashtags: Number.isInteger(trend) ? Math.max(0, Math.min(room, trend)) : Math.min(3, room),
  };
}

// The dashboard's Reel video settings.
function readReel(reel) {
  const number = (value, min, max, fallback) => {
    const parsed = typeof value === 'number' ? value : Number.NaN;
    return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
  };
  return {
    transition: ['none', 'random', ...reelTransitions].includes(reel?.transition) ? reel.transition : 'fade',
    transitionSeconds: number(reel?.transitionSeconds, 0.2, 1.5, 0.7),
    secondsPerText: number(reel?.secondsPerText, 2, 10, 4),
    zoom: reel?.zoom === true,
  };
}

// Every caption is: the text written for the post, the fixed text, then the hashtags (fixed ones first, then
// the trend ones), separated by blank lines. Threads counts only one tag, so it gets the first. If a caption
// would be too long for its platform, the hashtags are left out first, then the fixed text.
function composeCaptions(body, trendTags, content) {
  const tags = [...content.hashtags];
  for (const tag of trendTags ?? []) {
    if (tags.length >= content.hashtags.length + content.trendHashtags) break;
    if (hashtagPattern.test(tag) && !tags.some(item => item.toLowerCase() === tag.toLowerCase())) tags.push(tag);
  }
  return Object.fromEntries(Object.entries(body ?? {}).filter(([, text]) => text).map(([key, text]) => {
    const own = key === 'threads' || key === 'x' ? tags.slice(0, 1) : tags;
    const limit = captionLimits[key] ?? 2200;
    for (const parts of [[text, content.fixedText, own.join(' ')], [text, content.fixedText], [text]]) {
      const caption = parts.filter(Boolean).join('\n\n');
      if (caption.length <= limit) return [key, caption];
    }
    return [key, text.slice(0, limit - 1) + '…'];
  }));
}

async function probeSeconds(file) {
  const { stdout } = await run('ffprobe', [
    '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file,
  ], { windowsHide: true, timeout: 30_000 });
  return Number(stdout.trim());
}

// The cuts that are turned on, each with its song file and exact length.
async function loadMusic(settings) {
  const lengths = new Map();
  const cuts = [];
  for (const cut of settings.cuts.filter(item => item.enabled)) {
    const song = settings.songs.find(item => item.id === cut.song);
    if (!song) {
      warn(`The cut "${cut.name}" belongs to a song that is no longer in the list. It was skipped.`);
      continue;
    }
    const file = join(root, song.file);
    if (!lengths.has(file)) lengths.set(file, await probeSeconds(file).catch(() => NaN));
    const seconds = lengths.get(file);
    if (!Number.isFinite(seconds)) {
      problem(`The song file ${song.file} could not be read. Upload it again on the dashboard's Music page.`);
      continue;
    }
    const start = Math.min(cut.start, seconds);
    const end = Math.min(cut.end ?? seconds, seconds);
    if (end - start < 3) {
      warn(`The cut "${cut.name}" is shorter than 3 seconds inside its song. It was skipped.`);
      continue;
    }
    cuts.push({ id: cut.id, name: cut.name, start, end, file, track: song.name });
  }
  if (!cuts.length) warn('No music cut is turned on. Videos are made without music.');
  return cuts;
}

async function readState() {
  const empty = { version: 2, lastMusicId: null, history: [], days: {} };
  return { ...empty, ...await readJson(files.state, empty) };
}

async function saveState(state, mode) {
  if (mode !== 'post' && mode !== 'apply') return; // Test runs never change the history.
  await writeJson(files.state, state);
}

function addDays(date, days) {
  return new Date(Date.parse(date + 'T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10);
}

function instantOf(date, time, settings) {
  try {
    return Date.parse(toInstant(date, time, settings.timeZone));
  } catch {
    return NaN; // A time skipped by daylight saving.
  }
}

// Each day's posts: the three times (Reel, Post or off) plus the Story.
function wantedSlots(settings) {
  const wanted = settings.slots.filter(slot => slot.type !== 'off')
    .map(slot => ({ time: slot.time, kind: slot.type === 'reel' ? 'video' : 'image' }));
  if (settings.story.enabled) wanted.push({ time: settings.story.time, kind: 'story' });
  return wanted;
}

function datesToPrepare(now, settings) {
  const today = localParts(now, settings.timeZone).date;
  return [today, addDays(today, 1)].filter(date => {
    const times = wantedSlots(settings).map(slot => instantOf(date, slot.time, settings)).filter(Number.isFinite);
    return times.some(time => time > now + leadMs) && Math.min(...times) < now + horizonMs;
  });
}

// The platforms that take this kind of post with the current switches.
function targetsFor(kind, settings) {
  return platformKeys.filter(key => formats[key][kind] && settings.platforms[key].enabled && settings.platforms[key][switches[kind]]);
}

function compact(post) {
  return { id: post.id, date: post.date, title: post.title, ...(post.hook ? { hook: post.hook } : {}), captions: post.captions };
}

// Adds posts for this day's future times that have none yet.
async function fillDay(date, settings, state, now, signal) {
  const day = state.days[date] ?? { createdAt: new Date(now).toISOString(), posts: [] };
  const missing = wantedSlots(settings).filter(slot => {
    if (day.posts.some(post => (post.slot ?? post.time) === slot.time)) return false;
    if (!(instantOf(date, slot.time, settings) > now + leadMs)) return false;
    if (targetsFor(slot.kind, settings).length) return true;
    console.log(`${date} ${slot.time}: every platform is switched off for this kind of post, so none is made.`);
    return false;
  });
  if (!missing.length) {
    state.days[date] = day;
    return false;
  }
  const groqKey = process.env.GROQ_API_KEY?.trim();
  const ideasFor = async (count, history) => {
    if (!groqKey) return [];
    try {
      return await groqIdeas({
        apiKey: groqKey, date, history, signal, count, brief: settings.content.brief,
        trendHashtags: settings.content.trendHashtags, fixedHashtags: settings.content.hashtags,
      });
    } catch (error) {
      warn(`Groq could not write new ideas for ${date} (${error.message}). Using the built-in ideas.`);
      return [];
    }
  };
  const drafts = [];
  const regular = missing.filter(slot => slot.kind !== 'story');
  if (regular.length) {
    // videoCount 3 makes the planner write captions for every platform; each slot's own kind is applied below.
    const routine = { timeZone: settings.timeZone, slots: regular.map(slot => slot.time), videoCount: 3, durationSeconds: 15, destination: 'all' };
    const planned = routinePosts(date, routine, settings.website, state.history, await ideasFor(regular.length, state.history));
    planned.forEach((draft, index) => drafts.push({ draft, slot: regular[index] }));
  }
  const storySlot = missing.find(slot => slot.kind === 'story');
  if (storySlot) {
    const history = [...state.history, ...drafts.map(item => item.draft)];
    const draft = storyDraft(date, { time: storySlot.time, timeZone: settings.timeZone }, settings.website, history, await ideasFor(1, history));
    drafts.push({ draft, slot: storySlot });
  }
  const stamp = Date.now().toString(36);
  const posts = drafts.map(({ draft, slot }) => ({
    id: `${date}-${slot.time.replace(':', '')}-${slot.kind}-${stamp}`,
    date,
    slot: slot.time,
    kind: slot.kind,
    time: draft.time,
    scheduledAt: draft.scheduledAt,
    title: draft.title,
    hook: draft.artwork?.hook,
    captions: composeCaptions(draft.captions, draft.hashtags, settings.content),
    artwork: draft.artwork,
    contentSource: draft.contentSource,
    ...(draft.trend ? { trend: draft.trend } : {}),
    deliveries: {},
  }));
  day.posts.push(...posts);
  day.posts.sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt));
  state.days[date] = day;
  state.history.push(...posts.map(compact));
  return true;
}

function chooseCut(cuts, lastId) {
  const candidates = cuts.length > 1 ? cuts.filter(cut => cut.id !== lastId) : cuts;
  return candidates[randomInt(candidates.length)];
}

// Which of your templates this post uses, or null for a system design. "mine" always uses one. "mix" takes
// turns with the system design (1 in 2, 1 in 3 or 2 in 3 posts are yours), counted per type in the state.
// It never picks the same template twice in a row when there are others. A post made again (a retry) keeps
// its choice while that template is still switched on.
function pickTemplate(post, settings, state) {
  const type = switches[post.kind];
  const { use, mix, items } = settings.templates[type];
  const ready = items.filter(item => item.enabled);
  if (post.template !== undefined) {
    const same = ready.find(item => item.id === post.template);
    if (same || post.template === null) return same ?? null;
  }
  let mine = use === 'mine';
  if (use === 'mix' && ready.length) {
    const turns = mixTurns[mix];
    const turn = state.mixTurns?.[type] ?? 0;
    mine = turns[turn % turns.length];
    state.mixTurns = { ...state.mixTurns, [type]: turn + 1 };
  }
  let chosen = null;
  if (mine && ready.length) {
    const last = state.lastTemplates?.[type];
    const candidates = ready.length > 1 ? ready.filter(item => item.id !== last) : ready;
    chosen = candidates[randomInt(candidates.length)];
    state.lastTemplates = { ...state.lastTemplates, [type]: chosen.id };
  }
  post.template = chosen?.id ?? null;
  return chosen;
}

async function renderPost(post, settings, cuts, state, signal) {
  const dayFolder = join(files.output, post.date);
  const folder = join(dayFolder, post.id);
  await rm(folder, { recursive: true, force: true });
  await mkdir(dayFolder, { recursive: true });
  delete post.design; // set again below when the Custom system design makes this post
  const template = pickTemplate(post, settings, state);
  if (template) {
    try {
      const path = join(root, template.file);
      await stat(path).catch(() => fail(`its file ${template.file} is missing. Upload it again on the Templates page`));
      return await renderDesign(post, settings, cuts, state, signal, folder, { ...template, path, video: /\.mp4$/i.test(template.file) });
    } catch (error) {
      if (signal.aborted) throw error;
      // A template problem never costs a post: it is made with a system design instead.
      warn(`The ${templateTypes[switches[post.kind]]} template "${template.name}" could not be used (${reason(error)}). ` +
        `The ${templateTypes[switches[post.kind]]} for ${post.date} ${post.time} has a system design instead.`);
      post.template = null;
      await rm(folder, { recursive: true, force: true });
    }
  }
  if (settings.systemDesign.mode === 'custom') {
    const system = systemChoice(settings.systemDesign, post.kind, post.artwork?.variant);
    try {
      const file = await renderDesign(post, settings, cuts, state, signal, folder, null, system);
      post.design = { theme: system.theme, layout: system.layout };
      return file;
    } catch (error) {
      if (signal.aborted) throw error;
      // Your system design never costs a post either: it is made with the original (Auto) design instead.
      warn(`Your system design could not be used for the ${templateTypes[switches[post.kind]]} for ${post.date} ${post.time} ` +
        `(${reason(error)}). It has the original design instead.`);
      await rm(folder, { recursive: true, force: true });
    }
  }
  return renderDesign(post, settings, cuts, state, signal, folder, null, null);
}

// Makes the post's picture or video: with design (one of your templates) or a system design, which is the
// Custom one when system is given (see system-design.mjs) and the Auto one otherwise.
async function renderDesign(post, settings, cuts, state, signal, folder, design, system = null) {
  const library = { shareTemplates: settings.imageTemplates };
  const lines = post.artwork?.lines?.length ? post.artwork.lines : [post.title];
  if (post.kind === 'story') {
    await mkdir(folder);
    if (design) {
      await renderTemplateScreens({ template: design, kind: 'story', folder, background: design.path, signal, screens: [{ name: 'story.jpg', lines }] });
      return join(folder, 'story.jpg');
    }
    if (system?.layout === 'card') {
      return join(folder, await writeShareCard({ folder, template: null, text: lines.join('\n'), delivery: 'story', signal, style: system.card }));
    }
    if (system) {
      return join(folder, await renderBigTextStory({ folder, logo: files.logo, website: settings.website, artwork: { ...post.artwork, lines }, style: system.big, signal }));
    }
    const templates = templateSettings(library).filter(template => template.enabled);
    const template = templates[Math.abs(post.artwork.variant) % templates.length]?.id ?? 'black';
    return join(folder, await writeShareCard({ folder, template, text: lines.join('\n'), delivery: 'story', signal }));
  }
  if (post.kind === 'image') {
    const media = await renderRoutinePost({
      folder, logo: files.logo, website: settings.website, artwork: post.artwork, type: 'image', signal, design, system,
      template: routineImageTemplate(library, post.artwork.variant),
    });
    return join(folder, media.file);
  }
  let cut = cuts.find(item => item.id === post.musicId);
  if (!cut && cuts.length) {
    cut = chooseCut(cuts, state.lastMusicId);
    post.musicId = cut.id;
    state.lastMusicId = cut.id;
  }
  const length = cut ? Math.min(cut.end - cut.start, maxVideoSeconds) : 15;
  const videoSeconds = Math.floor((length + 1e-9) * framesPerSecond) / framesPerSecond;
  post.durationSeconds = videoSeconds;
  const music = cut ? { cut, track: { name: cut.track }, musicFile: cut.file, matchFullCut: true } : {};
  const media = await renderRoutinePost({
    folder, logo: files.logo, website: settings.website, artwork: post.artwork, type: 'video', signal,
    template: null, design, system, videoSeconds, reel: settings.reel, ...music,
  });
  return join(folder, media.file);
}

// A picture of the post for the dashboard, and for a Reel the video itself with its music.
// The names saved in the post are relative to the previews folder (test posts sit in previews/samples).
async function makePreview(post, file, { folder = files.previews, name = post.id, prefix = '' } = {}) {
  await mkdir(folder, { recursive: true });
  const picture = name + '.jpg';
  const input = post.kind === 'video' ? ['-ss', '1.2', '-i', file] : ['-i', file];
  try {
    await run('ffmpeg', ['-v', 'error', '-y', ...input, '-frames:v', '1', '-vf', 'scale=540:-2', '-q:v', '5',
      join(folder, picture)], { windowsHide: true, timeout: 30_000 });
    post.preview = prefix + picture;
  } catch (error) {
    delete post.preview;
    console.log(`No picture for the dashboard for ${post.id}: ${error.message}`);
  }
  if (post.kind !== 'video') return;
  const video = name + '.mp4';
  try {
    if ((await stat(file)).size <= maxPreviewBytes) {
      await copyFile(file, join(folder, video)); // the exact video that goes to Buffer
    } else {
      await run('ffmpeg', ['-v', 'error', '-y', '-i', file, '-vf', 'scale=720:-2', '-c:v', 'libx264', '-preset', 'veryfast',
        '-crf', '28', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart',
        join(folder, video)], { windowsHide: true, timeout: 300_000 });
    }
    post.video = prefix + video;
  } catch (error) {
    delete post.video;
    console.log(`No video for the dashboard for ${post.id}: ${error.message}`);
  }
}

// Earlier versions kept the pictures in state/previews. Moves them to the previews folder, once.
async function moveOldPreviews(state) {
  let names;
  try {
    names = await readdir(files.oldPreviews);
  } catch {
    return;
  }
  await mkdir(files.previews, { recursive: true });
  for (const name of names) await copyFile(join(files.oldPreviews, name), join(files.previews, name)).catch(() => {});
  for (const day of Object.values(state.days)) {
    for (const post of day.posts) {
      if (post.preview?.startsWith('state/previews/')) post.preview = post.preview.slice('state/previews/'.length);
    }
  }
  await rm(files.oldPreviews, { recursive: true, force: true });
}

function postInput({ key, channelId, post, assetId, settings }) {
  const base = {
    channelId,
    schedulingType: 'automatic',
    mode: 'customScheduled',
    dueAt: post.scheduledAt,
    needsApproval: false,
    assets: [post.kind === 'video' ? { video: { id: assetId } } : { image: { id: assetId } }],
  };
  if (key === 'instagram') {
    const type = post.kind === 'story' ? 'story' : post.kind === 'video' ? 'reel' : 'post';
    return {
      ...base,
      ...(post.kind === 'story' ? {} : { text: post.captions.instagram }),
      metadata: { instagram: { type, shouldShareToFeed: post.kind !== 'story' } },
    };
  }
  if (key === 'threads') return { ...base, text: post.captions.threads };
  if (key === 'facebook') {
    return {
      ...base,
      text: post.captions.facebook ?? post.captions.instagram,
      metadata: { facebook: { type: post.kind === 'video' ? 'reel' : 'post' } },
    };
  }
  return {
    ...base,
    text: post.captions.youtube,
    metadata: {
      youtube: {
        type: 'short', title: post.title.slice(0, 100), categoryId: settings.youtube.categoryId,
        privacy: settings.youtube.privacy, madeForKids: false, notifySubscribers: true,
      },
    },
  };
}

async function connectBuffer(settings) {
  const buffer = createBuffer({ apiKey: process.env.BUFFER_API_KEY?.trim(), log: message => console.log(message) });
  const organizations = await buffer.organizations();
  if (!organizations.length) fail('This Buffer account has no organization.');
  if (organizations.length > 1) warn(`Buffer has ${organizations.length} organizations. Using "${organizations[0].name}".`);
  const organization = organizations[0];
  const list = await buffer.channels(organization.id);
  const channels = {};
  for (const key of platformKeys) {
    if (!settings.platforms[key].enabled) continue;
    const matches = list.filter(channel => String(channel.service).toLowerCase() === key);
    const channel = matches.find(item => !item.isDisconnected && !item.isLocked) ?? matches[0];
    if (!channel) {
      problem(`${labels[key]} is switched on but not connected in Buffer. Connect it in Buffer, or switch it off on the dashboard.`);
    } else if (channel.isDisconnected) {
      problem(`${labels[key]} (${channel.displayName || channel.name}) is disconnected. Open Buffer and click Reconnect.`);
    } else if (channel.isLocked) {
      problem(`${labels[key]} (${channel.displayName || channel.name}) is locked in Buffer. The free plan allows 3 channels.`);
    } else {
      if (channel.isQueuePaused) warn(`${labels[key]}'s queue is paused in Buffer. Its posts wait until you resume it there.`);
      channels[key] = { id: channel.id, name: channel.displayName || channel.name };
    }
  }
  return { buffer, organization, channels, list };
}

async function writeSummary(lines) {
  console.log(lines.join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
}

// Takes every post due after the cutoff out of Buffer and out of the plan, so it can be planned again.
async function clearUpcoming(context, cutoff) {
  const { state, mode } = context;
  let removed = 0;
  for (const [date, day] of Object.entries(state.days)) {
    const keep = [];
    for (const post of day.posts) {
      if (Date.parse(post.scheduledAt) <= cutoff) {
        keep.push(post);
        continue;
      }
      let stuck = false;
      for (const [key, delivery] of Object.entries(post.deliveries)) {
        if (!delivery?.postId) {
          delete post.deliveries[key];
          continue;
        }
        try {
          await context.buffer.deletePost(delivery.postId);
          delete post.deliveries[key];
          removed++;
          results.push([post.date, post.time, labels[key] ?? key, formatName(key, post.kind), 'Removed from Buffer']);
        } catch (error) {
          stuck = true;
          problem(`Could not remove the ${labels[key] ?? key} ${formatName(key, post.kind)} for ${post.date} ${post.time} from Buffer: ${error.message}`);
        }
      }
      if (stuck) {
        keep.push(post);
      } else {
        // The idea was never used, so it can come back another day.
        state.history = state.history.filter(entry => entry.id ? entry.id !== post.id : !(entry.date === post.date && entry.title === post.title));
      }
    }
    // A day that lost posts is planned again by the next run that can reach it.
    const changed = keep.length !== day.posts.length;
    day.posts = keep;
    if (!keep.length) delete state.days[date];
    else if (changed) day.open = true;
    await saveState(state, mode);
  }
  return removed;
}

async function deliverDay(day, context) {
  const { settings, state, mode, now } = context;
  for (const post of day.posts) {
    const wanted = targetsFor(post.kind, settings);
    post.targets = wanted;
    const pending = wanted.filter(key => !post.deliveries[key]?.postId && post.deliveries[key]?.status !== 'missed');
    if (!pending.length) continue;
    if (Date.parse(post.scheduledAt) < now + leadMs) {
      for (const key of pending) {
        post.deliveries[key] = { status: 'missed', ...(post.deliveries[key]?.error ? { error: post.deliveries[key].error } : {}) };
        results.push([post.date, post.time, labels[key], formatName(key, post.kind), 'Skipped: time already passed']);
      }
      await saveState(state, mode);
      continue;
    }
    const ready = pending.filter(key => context.channels[key]);
    if (!ready.length) continue;
    let file;
    try {
      console.log(`Making the ${post.kind} for ${post.date} ${post.time}: "${post.title}"`);
      file = await renderPost(post, settings, context.cuts, state, context.signal);
    } catch (error) {
      problem(`Could not make the ${post.kind} for ${post.date} ${post.time}: ${error.message}`);
      continue;
    }
    if (mode !== 'dry-run') await makePreview(post, file);
    await saveState(state, mode);
    for (const key of ready) {
      const format = formatName(key, post.kind);
      if (mode === 'dry-run') {
        context.plan.push({
          date: post.date, time: post.time, channel: labels[key], format, file: relative(root, file),
          input: postInput({ key, channelId: 'dry-run', post, assetId: 'dry-run', settings }),
        });
        results.push([post.date, post.time, labels[key], format, 'Made (test run, not sent)']);
        continue;
      }
      try {
        const existing = await context.findExisting(key, post.scheduledAt);
        if (existing) {
          post.deliveries[key] = { postId: existing.id, scheduledAt: post.scheduledAt };
          results.push([post.date, post.time, labels[key], format, 'Already in Buffer']);
        } else {
          console.log(`Scheduling the ${labels[key]} ${format} for ${post.date} ${post.time}`);
          const assetId = await context.buffer.upload(file, context.organization.id);
          const created = await context.buffer.createPost(postInput({ key, channelId: context.channels[key].id, post, assetId, settings }));
          post.deliveries[key] = { postId: created.id, scheduledAt: created.dueAt ?? post.scheduledAt };
          results.push([post.date, post.time, labels[key], format, '✅ Scheduled']);
        }
      } catch (error) {
        post.deliveries[key] = { error: error.message, at: new Date().toISOString() };
        problem(`${labels[key]} ${format} for ${post.date} ${post.time}: ${error.message}`);
        results.push([post.date, post.time, labels[key], format, '❌ ' + error.message]);
      }
      await saveState(state, mode);
    }
  }
}

// Keeps the pictures of the posts still in the plan and the videos of the last week's Reels. Deletes the rest.
async function prunePreviews(state, now) {
  const videoCutoff = now - videoDays * 86_400_000;
  const used = new Set();
  for (const day of Object.values(state.days)) {
    for (const post of day.posts) {
      if (post.preview) used.add(post.preview);
      if (!post.video) continue;
      if (Date.parse(post.scheduledAt) >= videoCutoff) used.add(post.video);
      else delete post.video;
    }
  }
  let entries = [];
  try {
    entries = await readdir(files.previews, { withFileTypes: true });
  } catch {
    return;
  }
  // Folders (the test posts in samples/) are left alone.
  await Promise.all(entries.filter(entry => entry.isFile() && !used.has(entry.name))
    .map(entry => rm(join(files.previews, entry.name), { force: true })));
}

// Makes one test Reel, Post and Story with the current settings and saves them in previews/samples for the
// dashboard. Nothing is sent to Buffer and the history is not changed. A kind that no platform takes is skipped.
async function makeSamples(settings) {
  const state = await readState();
  const now = Date.now();
  const scratch = { ...state, days: {}, history: [...state.history] };
  const date = addDays(localParts(now, settings.timeZone).date, 2); // every time on that day is in the future
  const plan = {
    ...settings,
    slots: [{ time: '10:00', type: 'reel' }, { time: '12:00', type: 'post' }, { time: '14:00', type: 'off' }],
    story: { enabled: true, time: '16:00' },
  };
  const signal = AbortSignal.timeout(25 * 60_000);
  if (!process.env.GROQ_API_KEY?.trim()) warn('GROQ_API_KEY is not set, so the test posts use the built-in ideas.');
  const cuts = await loadMusic(settings);
  await fillDay(date, plan, scratch, now, signal);
  const folder = join(files.previews, 'samples');
  await rm(folder, { recursive: true, force: true });
  await mkdir(folder, { recursive: true });
  const stamp = now.toString(36); // new names each time, so the dashboard never shows an old copy
  const made = [];
  for (const post of scratch.days[date]?.posts ?? []) {
    try {
      console.log(`Making the test ${post.kind}: "${post.title}"`);
      const file = await renderPost(post, settings, cuts, scratch, signal);
      await makePreview(post, file, { folder, name: `${stamp}-${post.kind}`, prefix: 'samples/' });
      const targets = targetsFor(post.kind, settings);
      made.push({
        id: post.id, kind: post.kind, title: post.title, hook: post.hook, targets,
        captions: Object.fromEntries(Object.entries(post.captions).filter(([key]) => targets.includes(key))),
        ...(post.preview ? { preview: post.preview } : {}), ...(post.video ? { video: post.video } : {}),
        ...(post.musicId ? { musicId: post.musicId } : {}), ...(post.durationSeconds ? { durationSeconds: post.durationSeconds } : {}),
        contentSource: post.contentSource, ...(post.trend ? { trend: post.trend } : {}),
        ...(post.template ? { template: post.template } : {}), ...(post.design ? { design: post.design } : {}),
      });
    } catch (error) {
      problem(`Could not make the test ${post.kind}: ${error.message}`);
    }
  }
  await writeJson(join(folder, 'samples.json'), { madeAt: new Date().toISOString(), runUrl: runUrl(), posts: made, problems, warnings });
  await writeSummary(['## Test posts (nothing was sent)', '',
    made.length ? made.map(post => `- ${post.kind}: ${post.title} (${post.contentSource === 'groq' ? 'written by Groq' : 'built-in idea'})`).join('\n')
      : 'No test post could be made.', '', 'Open the dashboard to see them.']);
}

async function planAndSchedule(mode, settings) {
  const state = await readState();
  const now = Date.now();
  const context = {
    settings, state, mode, now, cuts: [], plan: [],
    signal: AbortSignal.timeout(40 * 60_000),
    channels: Object.fromEntries(targetsFor('video', settings).concat(targetsFor('image', settings), targetsFor('story', settings))
      .map(key => [key, { id: 'dry-run' }])),
  };
  const title = mode === 'dry-run' ? '## Test run (nothing was sent)'
    : mode === 'apply' ? (settings.paused ? '## Stop all' : '## Settings applied') : '## Daily posts';
  if (settings.paused && mode !== 'apply') {
    await writeSummary([title, '', 'Posting is stopped. Nothing was made or scheduled. Press Keep going on the dashboard to start again.']);
    return;
  }
  if (mode === 'dry-run') {
    state.days = {}; // Plan from scratch. Nothing is saved.
  } else {
    await moveOldPreviews(state);
    await saveState(state, mode);
    Object.assign(context, await connectBuffer(settings));
    const queues = new Map();
    context.findExisting = async (key, scheduledAt) => {
      if (!queues.has(key)) {
        try {
          queues.set(key, await context.buffer.scheduledPosts(context.organization.id, context.channels[key].id));
        } catch (error) {
          warn(`Could not read the ${labels[key]} queue to check for duplicates (${error.message}).`);
          queues.set(key, []);
        }
      }
      const target = Date.parse(scheduledAt);
      return queues.get(key).find(item => Math.abs(Date.parse(item.dueAt) - target) < 60_000);
    };
  }
  let removed = 0;
  if (mode === 'apply') removed = await clearUpcoming(context, settings.paused ? now : now + leadMs);

  let dates = [];
  if (!settings.paused) {
    context.cuts = await loadMusic(settings);
    if (!process.env.GROQ_API_KEY?.trim()) warn('GROQ_API_KEY is not set. Using the built-in ideas, which run out after about a week.');
    dates = datesToPrepare(now, settings);
    for (const date of dates) {
      if (!state.days[date] || state.days[date].open || mode === 'apply') {
        try {
          console.log(`Planning the posts for ${date}`);
          await fillDay(date, settings, state, now, context.signal);
          delete state.days[date].open;
          await saveState(state, mode);
        } catch (error) {
          problem(`Could not plan the posts for ${date}: ${error.message}`);
          continue;
        }
      }
      await deliverDay(state.days[date], context);
    }
  }
  const oldest = addDays(localParts(now, settings.timeZone).date, -keepDays);
  for (const date of Object.keys(state.days)) if (date < oldest) delete state.days[date];
  if (mode !== 'dry-run') await prunePreviews(state, now);
  await saveState(state, mode);
  if (mode === 'dry-run') await writeJson(join(files.output, 'plan.json'), context.plan);

  const lines = [title, ''];
  if (settings.paused) lines.push(`Posting is stopped. ${removed} waiting post${removed === 1 ? ' was' : 's were'} taken out of Buffer.`, '');
  else if (!dates.length) lines.push('Nothing to prepare right now. The next day is planned when its first post is less than 30 hours away.', '');
  if (results.length) {
    lines.push('| Date | Time | Channel | Format | Result |', '|---|---|---|---|---|');
    for (const row of results) lines.push('| ' + row.map(cell => String(cell).replaceAll('|', '/')).join(' | ') + ' |');
  } else if (dates.length) {
    lines.push('Everything for ' + dates.join(' and ') + ' was already scheduled.');
  }
  if (problems.length) lines.push('', '### Needs attention', ...problems.map(message => '- ' + message));
  await writeSummary(lines);
}

// Reads the keys, the channels and the result of every post that is due, for the dashboard.
async function statusRun(settings) {
  const now = Date.now();
  const previous = await readJson(files.status, {});
  const state = await readState();
  const report = {
    checkedAt: new Date(now).toISOString(), runUrl: runUrl(),
    buffer: { ok: false }, channels: [], groq: { ok: false }, posts: {}, problems: [], warnings: [],
  };
  const tracked = [];
  for (const day of Object.values(state.days)) {
    for (const post of day.posts ?? []) {
      for (const [key, delivery] of Object.entries(post.deliveries ?? {})) {
        if (delivery?.postId) tracked.push({ id: delivery.postId, key, post, dueAt: Date.parse(delivery.scheduledAt ?? post.scheduledAt) });
      }
    }
  }
  try {
    const { buffer, organization, list } = await connectBuffer(settings);
    report.buffer = { ok: true, organization: organization.name };
    report.channels = list.map(channel => ({
      service: String(channel.service).toLowerCase(), name: channel.displayName || channel.name,
      connected: !channel.isDisconnected, locked: Boolean(channel.isLocked), queuePaused: Boolean(channel.isQueuePaused),
    }));
    for (const item of tracked) {
      const known = previous.posts?.[item.id];
      if (known && finalStatuses.has(known.status)) {
        report.posts[item.id] = known;
        continue;
      }
      if (!(item.dueAt <= now)) {
        report.posts[item.id] = { status: 'scheduled' };
        continue;
      }
      const what = `${labels[item.key] ?? item.key} ${formatName(item.key, item.post.kind)} for ${item.post.date} ${item.post.time}`;
      try {
        const found = await buffer.post(item.id);
        const entry = !found ? { status: 'deleted' } : {
          status: found.status,
          ...(found.sentAt ? { sentAt: found.sentAt } : {}),
          ...(found.externalLink ? { link: found.externalLink } : {}),
          ...(found.error?.message ? { error: found.error.message } : {}),
        };
        report.posts[item.id] = entry;
        if (entry.status === 'error') problem(`${what} could not be published: ${entry.error ?? 'Buffer gave no reason'}`);
        if (entry.status === 'deleted') warn(`${what} is no longer in Buffer. It was deleted there.`);
      } catch (error) {
        warn(`Could not read the ${what} from Buffer (${error.message}).`);
        report.posts[item.id] = known ?? { status: 'unknown' };
      }
    }
  } catch (error) {
    report.buffer = { ok: false, error: error.message };
    problem(error.message);
  }
  const groqKey = process.env.GROQ_API_KEY?.trim();
  if (!groqKey) {
    report.groq = { ok: false, error: 'GROQ_API_KEY is not set.' };
    warn('GROQ_API_KEY is not set. Posts use the built-in ideas, which run out after about a week.');
  } else {
    const response = await fetch('https://api.groq.com/openai/v1/models', {
      headers: { Authorization: 'Bearer ' + groqKey }, signal: AbortSignal.timeout(20_000),
    }).catch(() => null);
    if (response?.ok) {
      report.groq = { ok: true };
    } else {
      report.groq = { ok: false, error: response ? 'HTTP ' + response.status : 'no response' };
      problem(`Groq did not accept the key (${report.groq.error}). Check the GROQ_API_KEY secret.`);
    }
  }
  report.problems = problems;
  report.warnings = warnings;
  await writeJson(files.status, report);

  const counts = {};
  for (const entry of Object.values(report.posts)) counts[entry.status] = (counts[entry.status] ?? 0) + 1;
  const lines = ['## Status check', ''];
  if (report.buffer.ok) {
    lines.push(`Buffer account works. Organization: **${report.buffer.organization}**`, '', '| Buffer channel | Account | Status |', '|---|---|---|');
    for (const channel of report.channels) {
      const health = !channel.connected ? '❌ Disconnected' : channel.locked ? '❌ Locked' : channel.queuePaused ? '⏸️ Queue paused' : '✅ Connected';
      lines.push(`| ${channel.service} | ${channel.name} | ${health} |`);
    }
  }
  lines.push('', report.groq.ok ? '✅ Groq key works.' : '⚠️ Groq: ' + report.groq.error);
  lines.push('', 'Posts: ' + (Object.entries(counts).map(([status, count]) => `${count} ${status}`).join(', ') || 'none yet'));
  if (problems.length) lines.push('', '### Needs attention', ...problems.map(message => '- ' + message));
  await writeSummary(lines);
  // A new problem turns the run red once, so GitHub sends one email. Ongoing problems stay on the dashboard.
  const before = new Set(previous.problems ?? []);
  if (problems.some(message => !before.has(message))) process.exitCode = 1;
}

async function writeLastRun(mode, startedAt, paused) {
  await writeJson(files.lastRun, {
    mode, startedAt, finishedAt: new Date().toISOString(), ok: problems.length === 0, paused, runUrl: runUrl(),
    problems, warnings,
    results: results.map(([date, time, channel, format, result]) => ({ date, time, channel, format, result })),
  });
}

async function main() {
  const mode = readMode();
  const startedAt = new Date().toISOString();
  let settings = null;
  try {
    settings = await readSettings();
    if (mode === 'status' || mode === 'check') {
      await statusRun(settings);
      return;
    }
    if (mode === 'sample') await makeSamples(settings);
    else await planAndSchedule(mode, settings);
  } catch (error) {
    problem(error.message);
    process.exitCode = 1;
  }
  if (mode === 'post' || mode === 'apply') await writeLastRun(mode, startedAt, settings?.paused ?? null).catch(error => warn(error.message));
  if (mode !== 'status' && mode !== 'check' && problems.length) process.exitCode = 1;
}

await main();
