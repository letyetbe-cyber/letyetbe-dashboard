import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const script = join(import.meta.dirname, 'render-share-card.ps1');
export const sampleCompliment = 'You make the people around you feel seen, and that matters more than you know. Thank you for bringing that kindness with you.';
export const shareTemplates = [
  { id: 'black', name: 'Black' },
  { id: 'purple', name: 'Purple' },
  { id: 'blue', name: 'Blue' },
];

export function templateSettings(library) {
  return shareTemplates.map(template => ({
    ...template, enabled: library.shareTemplates?.[template.id] !== false,
  }));
}

export function routineImageTemplate(library, variant) {
  const choices = [null, ...templateSettings(library).filter(template => template.enabled).map(template => template.id)];
  return choices[Math.abs(variant) % choices.length];
}

// Line breaks are kept (one at a time), so a post's two artwork lines sit on their own rows.
export function complimentText(value) {
  const text = typeof value === 'string' ? value.trim().replace(/[^\S\n]+/g, ' ').replace(/ ?\n\s*/g, '\n') : '';
  if (!text || text.length > 320 || /[\u0000-\u0009\u000b-\u001f\u007f]/.test(text)) {
    throw Object.assign(new Error('Enter a compliment of 1 to 320 characters.'), { status: 400 });
  }
  return text;
}

// style (Custom, from system-design.mjs cardStyle) replaces the theme's colours, fonts and texts.
export async function writeShareCard({ folder, template, text, delivery = 'transparent', signal, style = null }) {
  const quote = complimentText(text);
  const scratch = await mkdtemp(join(folder, 'share-'));
  const input = join(scratch, 'quote.json');
  const file = delivery === 'feed' ? 'included.jpg' : delivery === 'story' ? 'story.jpg' : 'share.png';
  const output = delivery === 'transparent' ? join(scratch, file) : join(folder, file);
  try {
    await writeFile(input, JSON.stringify({ quote, ...(style ? { style } : {}) }), { encoding: 'utf8', flag: 'wx' });
    await run('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned',
      '-File', script, '-InputFile', input, '-OutputFile', output,
      '-Theme', template ?? 'black', '-Delivery', delivery,
    ], { windowsHide: true, timeout: 40_000, signal });
    return delivery === 'transparent' ? await readFile(output) : file;
  } finally {
    await rm(input, { force: true });
    if (delivery === 'transparent') await rm(output, { force: true });
    await rmdir(scratch);
  }
}

const samplePreviews = new Map();
export function templatePreview(folder, template, text = sampleCompliment) {
  if (text !== sampleCompliment) return writeShareCard({ folder, template, text });
  if (!samplePreviews.has(template)) {
    const preview = writeShareCard({ folder, template, text });
    samplePreviews.set(template, preview);
    preview.catch(() => samplePreviews.delete(template));
  }
  return samplePreviews.get(template);
}
