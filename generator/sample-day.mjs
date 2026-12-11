import { execFile } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
import { mkdir, rm, rmdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { writeShareCard } from './share-templates.mjs';
import { renderTemplateScreens } from './templates.mjs';

const run = promisify(execFile);
const scenes = ['scene-1.png', 'scene-2.png', 'scene-3.png'];
const assets = ['included.jpg', 'quiet.jpg', 'say-it.mp4'];
const poster = 'poster.jpg';
export const defaultVideoSeconds = 15;
export const maxVideoSeconds = 120;
export const framesPerSecond = 30;
const transitionFrames = 21;

function posts(website) {
  return [
    {
      id: 'included', title: 'You make people feel included', time: '07:00',
      type: 'image', file: assets[0], destination: 'all', status: 'draft', updatedAt: null,
      captions: {
        instagram: "Some people make room for you before you even have to ask. Tell one of them today. 💜\n\n#Letyetbe #Kindness #Appreciation",
        facebook: 'Who made you feel welcome before you even asked? Tell them what it meant to you.',
        threads: 'Think of someone who always makes you feel included. What would you say if you thanked them today?',
        x: '“You make people feel included. That matters.” Send this to someone who always makes room for you.',
      },
    },
    {
      id: 'quiet', title: 'Appreciation can be quiet', time: '13:00',
      type: 'image', file: assets[1], destination: 'all', status: 'draft', updatedAt: null,
      captions: {
        instagram: "If saying it out loud feels hard, write one honest line. It can mean more than you think. 💜\n\n#Letyetbe #IntrovertLife #KindWords",
        facebook: 'Appreciation can be quiet. An honest note is enough to tell someone what you noticed.',
        threads: 'What compliment have you thought about giving but never said? One honest line is enough.',
        x: 'You can be quiet and still make someone feel seen. Write the compliment you’ve been thinking about.',
      },
    },
    {
      id: 'say-it', title: 'Some things deserve to be said', time: '20:30',
      type: 'video', file: assets[2], durationSeconds: defaultVideoSeconds,
      destination: 'all', status: 'draft', updatedAt: null,
      captions: {
        instagram: '“I appreciate you more than I say.” If that reminded you of someone, send it to them. 💜\n\n' + website + '\n\n#Letyetbe #Kindness #Appreciation',
        facebook: 'When someone makes your day easier, tell them what they did. It might be the first time they’ve heard it.\n\n' + website,
        threads: 'One thing worth saying out loud today: “I appreciate you more than I say.” 💜\n' + website,
        x: '“I appreciate you more than I say.” Send this to someone who should hear it.',
        youtube: 'A small reminder to say the kind thing you’ve been thinking. Make someone’s day with Letyetbe.\n\n' + website + '\n\n#Shorts #Letyetbe',
      },
    },
  ];
}

// The transitions the dashboard offers. "random" picks one of these for each change, "none" cuts straight.
export const reelTransitions = ['fade', 'fadeblack', 'dissolve', 'slideleft', 'slideup', 'smoothleft', 'wipeleft', 'circleopen', 'zoomin', 'radial'];
const moreScenes = Array.from({ length: 8 }, (_, index) => `more-${index + 1}.png`);

// Plans a Reel's text screens, in frames: the opening line, the extra lines, the two main lines, then the
// logo screen. Each text screen shows for the chosen time; extra lines that do not fit are left out.
// When there is not enough text to fill the music, the texts stay longer, so the logo screen never holds
// for more than about twice the text time. Without Reel settings the three screens share the time equally.
export function reelPlan(videoSeconds, extraLines = 0, reel = null) {
  const total = Math.max(3, Math.round(videoSeconds * framesPerSecond));
  const wanted = Math.max(1, Math.round((reel?.secondsPerText ?? videoSeconds / 3) * framesPerSecond));
  let used = Math.min(2 + extraLines, Math.floor(total / wanted) - 1);
  let screen = wanted;
  if (used < 2) {
    used = 2;
    screen = Math.floor(total / 3);
  }
  const longestLast = Math.max(2 * screen, 5 * framesPerSecond);
  if (reel && total - used * screen > longestLast) screen = Math.floor((total - longestLast) / used);
  const last = total - used * screen;
  const fade = reel?.transition === 'none' ? 1 : Math.round((reel?.transitionSeconds ?? transitionFrames / framesPerSecond) * framesPerSecond);
  const overlap = Math.max(1, Math.min(fade, Math.floor(screen / 2), Math.floor(last / 2)));
  return { total, extra: used - 2, screen, last, overlap };
}

function pickTransition(name) {
  if (name === 'random') return reelTransitions[randomInt(reelTransitions.length)];
  return reelTransitions.includes(name) ? name : 'fade';
}

function videoFilters(plan, reel = null) {
  const lengths = [...Array(plan.extra + 2).fill(plan.screen + plan.overlap), plan.last];
  const time = frames => (frames / framesPerSecond).toFixed(6);
  const filters = lengths.map((length, index) => reel?.zoom
    // A slow 6% zoom over each screen. Drawing at double size first keeps the movement smooth.
    ? `[${index}:v]format=yuv444p,scale=2160:3840,zoompan=z='1+0.06*on/${length}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)'` +
      `:d=${length}:s=1080x1920:fps=${framesPerSecond},setsar=1,settb=1/${framesPerSecond},setpts=N[scene${index}]`
    : `[${index}:v]format=yuv444p,setsar=1,loop=loop=${length - 1}:size=1:start=0,settb=1/${framesPerSecond},setpts=N[scene${index}]`);
  let previous = '[scene0]';
  for (let index = 1; index < lengths.length; index++) {
    const output = index === lengths.length - 1 ? ',format=yuv420p[v]' : `[joined${index}]`;
    filters.push(`${previous}[scene${index}]xfade=transition=${pickTransition(reel?.transition)}` +
      `:duration=${time(plan.overlap)}:offset=${time(index * plan.screen)}${output}`);
    previous = `[joined${index}]`;
  }
  return filters;
}

// For a video template: the video plays under the texts (repeating if it is shorter than the Reel), cropped to
// fill 9:16. Each text screen is laid over it with the same timing as the transitions above, fading in and out.
function overlayFilters(plan, screenCount) {
  const filters = [`[0:v]fps=${framesPerSecond},scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1,` +
    `settb=1/${framesPerSecond},setpts=N,trim=end_frame=${plan.total}[bg]`];
  let previous = '[bg]';
  for (let index = 0; index < screenCount; index++) {
    const start = index * plan.screen;
    const last = index === screenCount - 1;
    const length = last ? plan.total - start : plan.screen + plan.overlap;
    const fadeIn = index === 0 ? '' : `,fade=t=in:s=0:n=${plan.overlap}:alpha=1`;
    const fadeOut = last ? '' : `,fade=t=out:s=${length - plan.overlap}:n=${plan.overlap}:alpha=1`;
    filters.push(`[${index + 1}:v]format=rgba,loop=loop=${length - 1}:size=1:start=0,settb=1/${framesPerSecond},setpts=N+${start}${fadeIn}${fadeOut}[text${index}]`);
    filters.push(`${previous}[text${index}]overlay=0:0:eof_action=pass${last ? ',format=yuv420p[v]' : `[layer${index}]`}`);
    previous = `[layer${index}]`;
  }
  return filters;
}

// Splits a line longer than about 26 characters in two near the middle.
function splitLine(text) {
  if (text.length <= 26) return [text];
  const spaces = Array.from(text.matchAll(/ /g), match => match.index);
  if (!spaces.length) return [text];
  const middle = text.length / 2;
  const split = spaces.reduce((best, position) => Math.abs(position - middle) < Math.abs(best - middle) ? position : best);
  return [text.slice(0, split), text.slice(split + 1)];
}

function selectExcerpt(cut, track, videoSeconds, matchFullCut) {
  const excerptSeconds = Math.min(videoSeconds, cut.end - cut.start);
  const maxOffset = Math.max(0, Math.floor((cut.end - cut.start - excerptSeconds) * 1000));
  const offset = !matchFullCut && maxOffset > 0 ? randomInt(maxOffset + 1) / 1000 : 0;
  const start = cut.start + offset;
  const crossfade = 0.35;
  const repeats = excerptSeconds >= 4 && excerptSeconds < videoSeconds
    ? Math.ceil((videoSeconds - crossfade) / (excerptSeconds - crossfade))
    : 1;
  return {
    start, end: start + excerptSeconds, excerptSeconds, crossfade, repeats,
    cutId: cut.id, cutName: cut.name, trackName: track.name,
  };
}

function audioFilters(excerpt, videoSeconds, audioIndex) {
  const filters = [];
  const { repeats, crossfade, excerptSeconds } = excerpt;
  let input = `[${audioIndex}:a]`;
  if (repeats > 1) {
    const segments = Array.from({ length: repeats }, (_, index) => '[music' + index + ']');
    filters.push(input + 'aresample=48000,asetpts=PTS-STARTPTS,asplit=' + repeats + segments.join(''));
    input = segments[0];
    for (let index = 1; index < repeats; index++) {
      const combined = '[mix' + index + ']';
      filters.push(input + segments[index] + 'acrossfade=d=' + crossfade + ':c1=tri:c2=tri' + combined);
      input = combined;
    }
  }
  // Leave room for AAC encoder priming and padding when muxing without edit lists.
  const audioEnd = videoSeconds - 0.06;
  const audibleSeconds = Math.min(audioEnd, repeats === 1 ? excerptSeconds : audioEnd);
  const fadeSeconds = Math.min(0.45, audibleSeconds / 2);
  const fadeStart = Math.max(0, audibleSeconds - fadeSeconds);
  filters.push(input + 'atrim=duration=' + audioEnd.toFixed(6) + ',afade=t=in:d=' +
    Math.min(0.25, fadeSeconds).toFixed(6) + ',afade=t=out:st=' + fadeStart.toFixed(6) +
    ':d=' + fadeSeconds.toFixed(6) + ',apad=whole_dur=' + audioEnd.toFixed(6) + '[a]');
  return filters;
}

async function renderArt({ folder, logo, website, mode, copyFile, signal }) {
  await run('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned',
    '-File', join(import.meta.dirname, 'render-sample.ps1'),
    '-OutputDir', folder, '-LogoFile', logo, '-Website', new URL(website).hostname, '-Mode', mode,
    ...(copyFile ? ['-CopyFile', copyFile] : []),
  ], { windowsHide: true, timeout: 45_000, signal });
}

// art draws the screens (the system design unless a template draws them). backgroundVideo is a video template.
async function renderMedia({ folder, logo, website, cut, track, musicFile, videoSeconds, mode, copyFile, signal, matchFullCut, plan, reel = null, art = null, backgroundVideo = null }) {
  plan ??= reelPlan(videoSeconds, 0, reel);
  const excerpt = cut ? selectExcerpt(cut, track, videoSeconds, matchFullCut) : null;
  await (art ? art() : renderArt({ folder, logo, website, mode, copyFile, signal }));
  // Screen order: opening line, extra lines, the two main lines, logo screen.
  const sceneFiles = [scenes[0], ...moreScenes.slice(0, plan.extra), scenes[1], scenes[2]];
  const videoInputs = backgroundVideo ? 1 : 0;
  const audioIndex = videoInputs + sceneFiles.length;
  const filters = [
    ...(backgroundVideo ? overlayFilters(plan, sceneFiles.length) : videoFilters(plan, reel)),
    ...(excerpt ? audioFilters(excerpt, videoSeconds, audioIndex) : []),
  ];
  const audioInput = excerpt
    ? ['-ss', excerpt.start.toFixed(6), '-t', excerpt.excerptSeconds.toFixed(6), '-i', musicFile]
    : ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo'];
  await run('ffmpeg', [
    '-v', 'error', '-n', ...(backgroundVideo ? ['-stream_loop', '-1', '-i', backgroundVideo] : []),
    ...sceneFiles.flatMap(scene => ['-framerate', String(framesPerSecond), '-i', join(folder, scene)]),
    ...audioInput,
    '-filter_complex_threads', '2', '-filter_complex', filters.join(';'),
    '-map', '[v]', '-map', excerpt ? '[a]' : `${audioIndex}:a:0`, '-t', String(videoSeconds), '-c:v', 'libx264', '-preset', 'veryfast',
    '-crf', '21', '-pix_fmt', 'yuv420p', '-bf', '0', '-threads', '3',
    '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-ac', '2',
    '-movflags', '+faststart', '-use_editlist', '0', '-avoid_negative_ts', 'disabled', join(folder, assets[2]),
  ], { windowsHide: true, timeout: backgroundVideo ? 480_000 : 240_000, signal });
  await run('ffmpeg', [
    '-v', 'error', '-n', '-i', join(folder, assets[2]),
    '-frames:v', '1', '-q:v', '3', join(folder, poster),
  ], { windowsHide: true, timeout: 15_000, signal });
  await removeFiles(folder, [...scenes, ...moreScenes]);
  return excerpt ? { cutId: excerpt.cutId, cutName: excerpt.cutName, trackName: excerpt.trackName, start: excerpt.start, end: excerpt.end, looped: excerpt.repeats > 1 } : null;
}

// design is one of your templates ({ box, color, ..., path, video }); without it the system design is used.
// system is the Custom system design for this post (system-design.mjs systemChoice); without it, the Auto one.
export async function renderRoutinePost({ folder, logo, website, artwork, type, signal, template, reel = null, design = null, system = null, ...musicSettings }) {
  await mkdir(folder);
  const copyFile = join(folder, 'artwork.json');
  try {
    if (type === 'image' && design) {
      await renderTemplateScreens({ template: design, kind: 'post', folder, background: design.path, signal,
        screens: [{ name: assets[0], lines: artwork.lines }] });
      return { file: assets[0], contentType: 'image/jpeg', design: design.id };
    }
    if (type === 'video' && design) {
      const plan = reelPlan(musicSettings.videoSeconds, artwork.more?.length ?? 0, reel);
      // The same screens as the system design: opening line, extra lines, the two main lines, then the website.
      const screens = [
        { name: scenes[0], lines: artwork.opening?.length ? artwork.opening : artwork.lines },
        ...(artwork.more ?? []).slice(0, plan.extra).map((line, index) => ({ name: moreScenes[index], lines: splitLine(line) })),
        { name: scenes[1], lines: artwork.lines },
        { name: scenes[2], lines: [new URL(website).hostname] },
      ];
      const art = () => renderTemplateScreens({ template: design, kind: 'reel', folder, screens, background: design.video ? null : design.path, signal });
      const music = await renderMedia({ folder, logo, website, signal, plan, reel, art, backgroundVideo: design.video ? design.path : null, ...musicSettings });
      return { file: assets[2], contentType: 'video/mp4', music, screens: plan.extra + 3, design: design.id };
    }
    if (type === 'image' && system?.layout === 'card') {
      const file = await writeShareCard({ folder, template: null, text: artwork.lines.join('\n'), delivery: 'feed', signal, style: system.card });
      return { file, contentType: 'image/jpeg' };
    }
    if (type === 'image' && !system && template) {
      const file = await writeShareCard({
        folder, template, text: artwork.lines.join('\n'), delivery: 'feed', signal,
      });
      return { file, contentType: 'image/jpeg', template };
    }
    if (type === 'image') {
      await writeFile(copyFile, JSON.stringify(system ? { ...artwork, style: system.big } : artwork));
      await renderArt({ folder, logo, website, mode: 'Image', copyFile, signal });
      await rm(copyFile);
      return { file: assets[0], contentType: 'image/jpeg' };
    }
    const plan = reelPlan(musicSettings.videoSeconds, artwork.more?.length ?? 0, reel);
    await writeFile(copyFile, JSON.stringify({ ...artwork, more: (artwork.more ?? []).slice(0, plan.extra).map(splitLine), ...(system ? { style: system.big } : {}) }));
    const music = await renderMedia({ folder, logo, website, mode: 'Video', copyFile, signal, plan, reel, ...musicSettings });
    await rm(copyFile);
    return { file: assets[2], contentType: 'video/mp4', music, screens: plan.extra + 3 };
  } catch (error) {
    await removeFiles(folder, [...scenes, ...moreScenes, ...assets, poster, 'artwork.json', 'template-spec.json']);
    await rmdir(folder).catch(() => {}); // keep the real error even if something else is left in the folder
    throw error;
  }
}

// A Story in the big text design (Custom). Returns the file name, story.jpg, in folder (which must exist).
export async function renderBigTextStory({ folder, logo, website, artwork, style, signal }) {
  const copyFile = join(folder, 'artwork.json');
  try {
    await writeFile(copyFile, JSON.stringify({ ...artwork, style }));
    await renderArt({ folder, logo, website, mode: 'Story', copyFile, signal });
    return 'story.jpg';
  } finally {
    await rm(copyFile, { force: true });
  }
}

export async function renderSampleDay({ data, ...input }) {
  const id = randomUUID();
  const folder = join(data, id);
  await mkdir(folder);
  try {
    const music = await renderMedia({ ...input, folder, mode: 'All', videoSeconds: defaultVideoSeconds });
    return {
      id, createdAt: new Date().toISOString(), website: input.website,
      timeZone: 'Asia/Kolkata', posts: posts(input.website), music,
    };
  } catch (error) {
    await discardSampleDay(data, id);
    throw error;
  }
}

export async function rerenderSampleVideo({ data, dayId, ...input }) {
  const videoVersion = randomUUID();
  const folder = join(data, dayId, videoVersion);
  await mkdir(folder);
  try {
    const music = await renderMedia({ ...input, folder, mode: 'Video' });
    return { videoVersion, durationSeconds: input.videoSeconds, music };
  } catch (error) {
    await discardSampleVideo(data, dayId, videoVersion);
    throw error;
  }
}

export async function discardSampleVideo(data, dayId, videoVersion) {
  const dayFolder = join(data, dayId);
  const folder = videoVersion ? join(dayFolder, videoVersion) : dayFolder;
  await removeFiles(folder, [...scenes, assets[2], poster]);
  if (videoVersion) {
    try {
      await rmdir(folder);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
}

async function removeFiles(folder, names) {
  await Promise.all(names.map(name => rm(join(folder, name), { force: true })));
}

export async function discardSampleDay(data, id) {
  const folder = join(data, id);
  await removeFiles(folder, [...scenes, ...assets, poster]);
  await rmdir(folder);
}

export async function discardRoutinePost(folder) {
  await removeFiles(folder, [...scenes, ...assets, poster, 'artwork.json', 'story.jpg']);
  await rmdir(folder);
}
