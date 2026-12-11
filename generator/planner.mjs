import { randomUUID } from 'node:crypto';
import { uniquePosts } from './content.mjs';
import { deliveryRoutes } from './operations.mjs';

export const platforms = { instagram: 'Instagram', facebook: 'Facebook Page', threads: 'Threads', x: 'X', youtube: 'YouTube Shorts' };

export function withFacebookCaption(captions) {
  return captions.facebook || !captions.instagram ? captions : { ...captions, facebook: captions.instagram };
}
export const zones = [
  ['Asia/Kolkata', 'India · Kolkata'],
  ['America/New_York', 'United States · Eastern'],
  ['America/Los_Angeles', 'United States · Pacific'],
  ['America/Toronto', 'Canada · Toronto'],
  ['Europe/London', 'United Kingdom · London'],
  ['Europe/Dublin', 'Ireland · Dublin'],
  ['Europe/Berlin', 'Germany · Berlin'],
  ['Asia/Dubai', 'United Arab Emirates · Dubai'],
  ['Asia/Singapore', 'Singapore'],
  ['Australia/Sydney', 'Australia · Sydney'],
  ['Pacific/Auckland', 'New Zealand · Auckland'],
  ['UTC', 'UTC'],
];

export const settingsDefaults = {
  generationEnabled: true,
  autoPublish: false,
  timeZone: 'Asia/Kolkata',
  slots: ['07:00', '13:00', '20:30'],
  videoCount: 1,
  durationSeconds: 15,
  durationMode: 'match-cut',
  destination: 'all',
};

const supportedZones = new Set(zones.map(([id]) => id));
const formatters = new Map();
const validTime = /^([01]\d|2[0-3]):[0-5]\d$/;
const hourMs = 3_600_000;

export function plannerError(status, message) {
  return Object.assign(new Error(message), { status });
}

export function localParts(instant, timeZone) {
  if (!formatters.has(timeZone)) {
    formatters.set(timeZone, new Intl.DateTimeFormat('en-GB', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
      weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }));
  }
  const parts = Object.fromEntries(formatters.get(timeZone).formatToParts(instant).map(({ type, value }) => [type, value]));
  return { date: parts.year + '-' + parts.month + '-' + parts.day, time: parts.hour + ':' + parts.minute, weekday: parts.weekday };
}

export function toInstant(date, time, timeZone) {
  if (typeof date !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(date) ||
      typeof time !== 'string' || !validTime.test(time) || !supportedZones.has(timeZone)) {
    throw plannerError(400, 'Choose a valid date, time, and time zone.');
  }
  const naive = Date.parse(date + 'T' + time + ':00Z');
  if (!Number.isFinite(naive) || new Date(naive).toISOString().slice(0, 10) !== date) {
    throw plannerError(400, 'Choose a valid calendar date.');
  }
  const candidates = [-36, 0, 36].map(hours => {
    const probe = naive + hours * hourMs;
    const local = localParts(probe, timeZone);
    const offset = Date.parse(local.date + 'T' + local.time + ':00Z') - probe;
    return naive - offset;
  }).filter(candidate => {
    const local = localParts(candidate, timeZone);
    return local.date === date && local.time === time;
  });
  if (!candidates.length) throw plannerError(400, 'That time is skipped by daylight saving. Choose another time.');
  return new Date(Math.min(...candidates)).toISOString();
}

function recurringInstant(date, time, timeZone) {
  try {
    return toInstant(date, time, timeZone);
  } catch (error) {
    const next = Date.parse(date + 'T' + time + ':00Z');
    for (let minutes = 1; minutes <= 180; minutes++) {
      const shifted = new Date(next + minutes * 60_000).toISOString();
      try {
        return toInstant(shifted.slice(0, 10), shifted.slice(11, 16), timeZone);
      } catch (failure) {
        if (failure.status !== 400) throw failure;
      }
    }
    throw error;
  }
}

export function settingsOf(library) {
  return { ...settingsDefaults, ...library.routineSettings };
}

export function availablePlatforms(type) {
  return Object.keys(platforms).filter(key => type === 'video' || key !== 'youtube');
}

function verifyDestination(destination, type) {
  if (destination !== 'all' && !availablePlatforms(type).includes(destination)) {
    throw plannerError(400, 'Choose a destination that accepts this media.');
  }
  return destination;
}

export function validateSettings(payload) {
  if (!payload || !supportedZones.has(payload.timeZone) || !Array.isArray(payload.slots) ||
      payload.slots.length !== 3 || payload.slots.some(time => typeof time !== 'string' || !validTime.test(time)) ||
      new Set(payload.slots).size !== 3) {
    throw plannerError(400, 'Choose a time zone and three different posting times.');
  }
  if (![1, 2].includes(payload.videoCount) || !Number.isInteger(payload.durationSeconds) ||
      payload.durationSeconds < 15 || payload.durationSeconds > 120) {
    throw plannerError(400, 'Choose a daily format mix and a video duration from 15 to 120 seconds.');
  }
  return {
    generationEnabled: payload.generationEnabled === true, autoPublish: payload.autoPublish === true,
    timeZone: payload.timeZone, slots: [...payload.slots].sort(),
    videoCount: payload.videoCount, durationSeconds: payload.durationSeconds,
    durationMode: payload.durationMode === 'fixed' ? 'fixed' : 'match-cut',
    destination: verifyDestination(payload.destination, 'image'),
  };
}

export function manualDetails(payload, type, now = Date.now()) {
  const { date, time, timeZone, destination } = payload ?? {};
  const title = typeof payload?.title === 'string' ? payload.title.trim() : '';
  const caption = typeof payload?.caption === 'string' ? payload.caption.trim() : '';
  if (!title || title.length > 120 || !caption || caption.length > 4000) {
    throw plannerError(400, 'Enter a title and a caption within the listed limits.');
  }
  const scheduledAt = toInstant(date, time, timeZone);
  if (Date.parse(scheduledAt) <= now) throw plannerError(400, 'Choose a future date and time.');
  verifyDestination(destination, type);
  return {
    date, time, timeZone, title, caption, destination, scheduledAt,
    captions: Object.fromEntries(availablePlatforms(type).map(key => [key, caption])),
  };
}

export function createManual(details, media) {
  return { ...details, ...media, id: randomUUID(), source: 'manual', approved: true, state: 'scheduled' };
}

const themes = [
  ['You make room', 'for others.', 'People notice who makes them feel welcome.'],
  ['Your kindness', 'stays with people.', 'A little kindness can outlast the moment.'],
  ['You make ordinary', 'days feel lighter.', 'Think of someone who makes a regular day better.'],
  ['Thanks for always', 'making me laugh.', 'Tell the friend who finds the light in a long day.'],
  ['You listen like', 'it really matters.', 'Being heard is one of the quietest kinds of care.'],
  ['Your calm', 'is a gift.', 'Some people make a room feel easier to be in.'],
  ['I feel more myself', 'around you.', 'Good company lets you set your guard down.'],
  ['You show up', 'when it counts.', 'The small ways you show up mean more than you know.'],
  ['You make quiet', 'feel comfortable.', 'Sometimes closeness feels like sharing a silence.'],
  ['Small things', 'can mean a lot.', 'Send the compliment you almost kept to yourself.'],
  ['You notice the', 'little things.', 'Remembering the details is its own kind of kindness.'],
  ['Your effort', 'does get seen.', 'If someone has been trying hard, tell them you noticed.'],
  ['I am glad', 'we crossed paths.', 'A chance meeting can turn into a lasting connection.'],
  ['You make it easier', 'to try again.', 'Thank the person who gives you room to grow.'],
  ['Your ideas', 'make me think.', 'Let someone know you appreciate how they see things.'],
  ['You make people', 'feel like they belong.', 'Feeling included can change the tone of a whole day.'],
  ['I appreciate', 'your patience.', 'The space you give people to find their words matters.'],
  ['You bring a little', 'more good with you.', 'Tell the person whose kindness you look forward to.'],
  ['You give credit', 'so freely.', 'It takes generosity to celebrate the person beside you.'],
  ['Your curiosity', 'draws me in.', 'A good question can make an ordinary chat memorable.'],
  ['You make learning', 'feel less lonely.', 'A thoughtful teammate turns confusion into discovery.'],
  ['I trust your', 'honest opinion.', 'Appreciate the friend who can be honest with care.'],
  ['Your good news', 'makes me happy.', 'Give someone a moment to enjoy what went right.'],
  ['Thanks for taking', 'the first step.', 'One person reaching out can change a friendship.'],
  ['You bring out', 'my playful side.', 'A moment of silliness can make a hard week easier.'],
  ['You remember', 'what matters to me.', 'Being remembered in a small way can feel enormous.'],
  ['You cheer for me', 'even in small wins.', 'Some of the best support comes before anyone applauds.'],
  ['Your questions', 'make space for me.', 'A thoughtful follow-up can show someone they were heard.'],
  ['You turn mistakes', 'into chances.', 'Notice the people who let you recover with grace.'],
  ['You take time', 'to explain things.', 'Patient explanations can make a new place less intimidating.'],
  ['Thanks for inviting', 'me along.', 'A simple invitation might be exactly what someone needed.'],
  ['You help without', 'making it a favor.', 'Pay attention to the people who lend a hand so quietly.'],
  ['Your perspective', 'broadens mine.', 'Tell someone when their way of seeing things changed yours.'],
  ['It feels easy', 'to be honest with you.', 'A relationship grows when honesty feels safe.'],
  ['You celebrate', 'what makes me odd.', 'There is something special about being understood in detail.'],
  ['You gave me', 'a place to begin.', 'Thank a person who made your first day easier.'],
];

export function routineArtwork(job) {
  if (job.artwork) return job.artwork;
  const theme = themes.find(([first, second]) => first + ' ' + second === job.title);
  if (!theme) throw plannerError(409, 'This older draft has no saved artwork template.');
  const day = Math.floor(Date.parse(job.date + 'T00:00:00Z') / 86_400_000);
  return { lines: theme.slice(0, 2), variant: day + Number(job.id.split('-').at(-1)) };
}

// Built-in ideas, used when Groq is not available. Captions are the body text only:
// the fixed text and hashtags from the dashboard are added below them later.
function localIdeas(start) {
  return themes.map((_, index) => {
    const [first, second, note] = themes[(start + index) % themes.length];
    const title = first + ' ' + second;
    return {
      title, lines: [first, second], hook: note, more: [], hashtags: [], contentSource: 'local',
      captions: {
        instagram: title + '\n\n' + note,
        facebook: title + '\n\n' + note,
        threads: note + '\n\n' + title, x: title + ' ' + note,
        youtube: note,
      },
    };
  });
}

function openingLines(text) {
  if (text.length <= 26) return [text];
  const spaces = Array.from(text.matchAll(/ /g), match => match.index);
  if (!spaces.length) return [text];
  const middle = text.length / 2;
  const split = spaces.reduce((best, position) => Math.abs(position - middle) < Math.abs(best - middle) ? position : best);
  return [text.slice(0, split), text.slice(split + 1)];
}

function chooseCreative(date, website, history, ideas, count, offset = 0) {
  const calendarDay = Math.floor(Date.parse(date + 'T00:00:00Z') / 86_400_000);
  const start = ((calendarDay * 3 + offset) % themes.length + themes.length) % themes.length;
  const generated = ideas.map(idea => ({
    ...idea, contentSource: 'groq',
    captions: { ...idea.captions, facebook: idea.captions.facebook || idea.captions.instagram },
  }));
  const selected = uniquePosts([...generated, ...localIdeas(start)], history);
  if (selected.length < count) throw plannerError(409, 'The unused content library is low. Check Groq availability for more original drafts.');
  return { calendarDay, selected };
}

export function routinePosts(date, settings, website, history = [], ideas = []) {
  const { calendarDay, selected } = chooseCreative(date, website, history, ideas, settings.slots.length);
  return settings.slots.map((time, index) => {
    const { lines, title, hook, more, captions, contentSource, trend, hashtags } = selected[index];
    const videoSlot = (calendarDay % 3 + 3) % 3;
    const type = (index + 3 - videoSlot) % 3 < settings.videoCount ? 'video' : 'image';
    const scheduledAt = recurringInstant(date, time, settings.timeZone);
    const selectedCaptions = Object.fromEntries(availablePlatforms(type).map(key => [key, captions[key]]));
    const destination = settings.destination === 'all' || availablePlatforms(type).includes(settings.destination) ? settings.destination : 'all';
    return {
      id: 'routine-' + date + '-' + index, source: 'routine', date,
      time: localParts(Date.parse(scheduledAt), settings.timeZone).time, timeZone: settings.timeZone,
      scheduledAt, type, title, captions: selectedCaptions, destination, approved: false, state: 'scheduled',
      artwork: { lines, hook, opening: openingLines(hook), ...(more?.length ? { more } : {}), variant: calendarDay + index },
      contentSource, ...(trend ? { trend } : {}), ...(hashtags?.length ? { hashtags } : {}),
      ...(type === 'video' ? { durationSeconds: settings.durationSeconds } : {}),
    };
  });
}

export function storySettingsOf(library) {
  return { enabled: true, time: '18:00', timeZone: settingsOf(library).timeZone, ...library.storySettings };
}

export function validateStorySettings(payload) {
  if (!payload || typeof payload.enabled !== 'boolean' || typeof payload.time !== 'string' ||
      !validTime.test(payload.time) || !supportedZones.has(payload.timeZone)) {
    throw plannerError(400, 'Choose a valid Story time and time zone.');
  }
  return { enabled: payload.enabled, time: payload.time, timeZone: payload.timeZone };
}

export function storyDraft(date, settings, website, history = [], ideas = []) {
  const { calendarDay, selected: [creative] } = chooseCreative(date, website, history, ideas, 1, 3);
  const { lines, title, hook, captions, contentSource, trend, hashtags } = creative;
  return {
    id: 'story-' + date, source: 'story', type: 'image', destination: 'all',
    ...storySchedule(date, settings), title, captions: { instagram: captions.instagram, facebook: captions.facebook },
    approved: false, state: 'scheduled',
    artwork: { lines, hook, variant: calendarDay }, contentSource, ...(trend ? { trend } : {}),
    ...(hashtags?.length ? { hashtags } : {}),
  };
}

export function storySchedule(date, { time, timeZone }) {
  const scheduledAt = recurringInstant(date, time, timeZone);
  return { date, time: localParts(Date.parse(scheduledAt), timeZone).time, timeZone, scheduledAt };
}

export function nextRoutineDate(now, settings, days) {
  const { date: today } = localParts(now, settings.timeZone);
  if (!days?.[today]) return today;
  const tomorrow = new Date(Date.parse(today + 'T00:00:00Z') + 24 * hourMs).toISOString().slice(0, 10);
  if (days[tomorrow]) return null;
  const nextFirst = Date.parse(recurringInstant(tomorrow, settings.slots[0], settings.timeZone));
  const todayLast = Math.max(...days[today].map(job => Date.parse(job.scheduledAt)));
  return nextFirst - now <= 12 * hourMs || now >= todayLast ? tomorrow : null;
}

export function advanceJob(job, settings, now, operations = { stopped: false, platforms: {} }) {
  if (job.state === 'cancelled') return false;
  let state = 'scheduled';
  const compatible = deliveryRoutes(job).filter(route => !route.reason);
  const enabled = compatible.filter(route => operations.platforms[route.key] !== false);
  if (operations.stopped) state = 'paused';
  else if (!compatible.length) state = 'needs-compatible-media';
  else if (!enabled.length) state = 'platform-paused';
  else if (job.source === 'story' && settings.storiesEnabled === false) state = 'stories-paused';
  else if (!job.approved && job.source !== 'manual' && !settings.autoPublish) state = 'awaiting-approval';
  else if (Date.parse(job.scheduledAt) <= now) state = enabled.every(route => route.mode === 'manual') ? 'manual-ready' : 'waiting-connection';
  if (job.state === state) return false;
  job.state = state;
  return true;
}

export function describeJob(job, operations = { stopped: false, platforms: {} }) {
  const delivery = deliveryRoutes(job).map(route => ({
    ...route,
    state: route.reason ? 'skipped' : job.state === 'cancelled' ? 'cancelled' : operations.stopped ? 'paused'
      : operations.platforms[route.key] === false ? 'platform-paused'
      : route.mode === 'manual' && job.state === 'waiting-connection' ? 'manual-ready' : job.state,
  }));
  const destinations = delivery.filter(route => !route.reason).map(route => route.key);
  return {
    ...job, captions: withFacebookCaption(job.captions ?? {}), destinations, delivery,
    platformStates: Object.fromEntries(delivery.map(route => [route.key, route.state])),
  };
}
