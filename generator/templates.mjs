// Your own templates from the dashboard's Templates page: the text is written into the box you drew.
import { execFile } from 'node:child_process';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const script = join(import.meta.dirname, 'render-template.ps1');

// The fonts the dashboard offers (for templates and the system design). They all come with Windows, so GitHub's
// Windows runner has them.
export const templateFonts = ['Georgia', 'Segoe UI', 'Trebuchet MS', 'Impact', 'Palatino Linotype', 'Verdana'];
// The biggest the text may get, in pixels of a 1080-wide picture. Smaller sizes are used when the text needs it.
export const templateSizes = { large: 120, medium: 84, small: 60 };
// The size of what is posted: Posts are 4:5, Stories and Reels 9:16.
export const templateFrames = { post: [1080, 1350], story: [1080, 1920], reel: [1080, 1920] };

// Draws each screen ({ name, lines }) into folder. With background (a picture), each screen is the template
// with the text on it; without, a transparent picture of the text only, laid over a video template.
export async function renderTemplateScreens({ template, kind, folder, screens, background = null, signal }) {
  const [width, height] = templateFrames[kind];
  const specFile = join(folder, 'template-spec.json');
  await writeFile(specFile, JSON.stringify({
    width, height, background, box: template.box, color: template.color, font: template.font, bold: template.bold,
    align: template.align, maxSize: templateSizes[template.size] ?? templateSizes.large, shadow: template.shadow, screens,
  }));
  try {
    await run('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned',
      '-File', script, '-SpecFile', specFile, '-OutputDir', folder,
    ], { windowsHide: true, timeout: 120_000, signal });
  } finally {
    await rm(specFile, { force: true });
  }
}
