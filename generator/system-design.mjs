// The look of the system designs (the dashboard's Templates page, "System design").
//   auto:   the system picks the colours, fonts and layout itself, the way it always has.
//   custom: your colour themes, fonts, text box and brand texts. The system still writes the text and takes
//           turns through your themes; the drawing scripts get a ready "style" with every colour worked out.
// The dashboard (index.html) has the same defaults and the same colour sums for its preview.
import { templateFonts } from './templates.mjs';

export const designLayouts = ['card', 'bigtext', 'both']; // quote card, big text, or both taking turns
export const defaultThemes = [
  { name: 'Night', top: '#352360', bottom: '#100D18', text: '#FFFFFF', accent: '#D9CFEF' },
  { name: 'Purple', top: '#A175F4', bottom: '#321966', text: '#FFFFFF', accent: '#DFD3F7' },
  { name: 'Blue', top: '#6584EE', bottom: '#25235F', text: '#FFFFFF', accent: '#CFDAFA' },
  { name: 'Plum', top: '#513487', bottom: '#21143C', text: '#FFF7F8', accent: '#F7BED3' },
  { name: 'Blush', top: '#FCEDEB', bottom: '#EBDDFB', text: '#361D52', accent: '#714088' },
];
export const designDefaults = {
  layouts: { post: 'both', story: 'card' },
  cardFont: 'Segoe UI', cardBold: true, bigFont: 'Georgia', bigBold: false, smallFont: 'Segoe UI',
  box: { color: '#FFFFFF', opacity: 100, text: '#211A2A', quotes: true },
  label: 'A kind word for me', brand: 'letyetbe', tagline: 'kind words, nearby', decorations: true,
};
export const maxThemes = 8;
const hex = /^#[0-9a-f]{6}$/i;
const limits = { label: 30, brand: 24, tagline: 40 };

// A colour between a and b: t = 0 is a, t = 1 is b.
export function mixColor(a, b, t) {
  const parts = value => [1, 3, 5].map(index => parseInt(value.slice(index, index + 2), 16));
  const [x, y] = [parts(a), parts(b)];
  return '#' + x.map((value, index) => Math.round(value + (y[index] - value) * t).toString(16).padStart(2, '0')).join('').toUpperCase();
}

const cleanText = (value, fallback, max) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : fallback;

// settings.json's systemDesign, checked. Anything unusable falls back to the original look, with a warning
// when Custom is chosen (in Auto none of it is used).
export function readSystemDesign(raw, warn = () => {}) {
  const custom = raw?.mode === 'custom';
  const note = message => { if (custom) warn('System design: ' + message); };
  const themes = [];
  for (const theme of Array.isArray(raw?.themes) ? raw.themes.slice(0, maxThemes) : []) {
    const name = cleanText(theme?.name, '', 30) || 'Theme ' + (themes.length + 1);
    if (!['top', 'bottom', 'text', 'accent'].every(key => hex.test(theme?.[key] ?? ''))) {
      note(`the colour theme "${name}" needs four colours such as #6C47D9. It was left out.`);
      continue;
    }
    themes.push({ name, top: theme.top.toUpperCase(), bottom: theme.bottom.toUpperCase(), text: theme.text.toUpperCase(), accent: theme.accent.toUpperCase() });
  }
  if (!themes.length) {
    if (raw?.themes !== undefined) note('no colour theme could be used, so the original themes are used.');
    themes.push(...defaultThemes.map(theme => ({ ...theme })));
  }
  const font = (value, fallback, label) => {
    if (value === undefined) return fallback;
    if (templateFonts.includes(value)) return value;
    note(`the ${label} font "${value}" is not one of ${templateFonts.join(', ')}. ${fallback} is used.`);
    return fallback;
  };
  const layout = type => designLayouts.includes(raw?.layouts?.[type]) ? raw.layouts[type] : designDefaults.layouts[type];
  const box = raw?.box ?? {};
  const opacity = Number(box.opacity);
  return {
    mode: custom ? 'custom' : 'auto',
    themes,
    layouts: { post: layout('post'), story: layout('story') },
    cardFont: font(raw?.cardFont, designDefaults.cardFont, 'quote card'),
    cardBold: typeof raw?.cardBold === 'boolean' ? raw.cardBold : designDefaults.cardBold,
    bigFont: font(raw?.bigFont, designDefaults.bigFont, 'big text'),
    bigBold: typeof raw?.bigBold === 'boolean' ? raw.bigBold : designDefaults.bigBold,
    smallFont: font(raw?.smallFont, designDefaults.smallFont, 'brand text'),
    box: {
      color: hex.test(box.color ?? '') ? box.color.toUpperCase() : designDefaults.box.color,
      opacity: Number.isFinite(opacity) ? Math.round(Math.min(100, Math.max(0, opacity))) : designDefaults.box.opacity,
      text: hex.test(box.text ?? '') ? box.text.toUpperCase() : designDefaults.box.text,
      quotes: typeof box.quotes === 'boolean' ? box.quotes : designDefaults.box.quotes,
    },
    // An empty text is left out of the picture.
    label: cleanText(raw?.label, designDefaults.label, limits.label),
    brand: cleanText(raw?.brand, designDefaults.brand, limits.brand),
    tagline: cleanText(raw?.tagline, designDefaults.tagline, limits.tagline),
    decorations: typeof raw?.decorations === 'boolean' ? raw.decorations : designDefaults.decorations,
  };
}

// What render-share-card.ps1 needs for the quote card.
export function cardStyle(design, theme) {
  return {
    top: theme.top, mid: mixColor(theme.top, theme.bottom, 0.5), bottom: theme.bottom, accent: theme.accent, heart: theme.accent,
    ink: theme.text, font: design.cardFont, bold: design.cardBold, smallFont: design.smallFont,
    boxColor: design.box.color, boxAlpha: Math.round(design.box.opacity * 2.55), boxText: design.box.text, quotes: design.box.quotes,
    label: design.label, brand: design.brand, tagline: design.tagline, decorations: design.decorations,
  };
}

// What render-sample.ps1 needs for the big text design (Reels, and Posts and Stories set to Big text).
export function bigStyle(design, theme) {
  return {
    first: theme.top, last: theme.bottom, text: theme.text, accent: theme.accent, line: mixColor(theme.text, theme.top, 0.6),
    font: design.bigFont, bold: design.bigBold, smallFont: design.smallFont, brand: design.brand, decorations: design.decorations,
  };
}

// The theme and layout for one post in Custom. variant counts up from post to post and day to day, so the
// themes take turns, and with "both" the two layouts take turns through every theme.
export function systemChoice(design, kind, variant) {
  const type = { video: 'reel', image: 'post', story: 'story' }[kind];
  const turn = Math.abs(Math.trunc(Number(variant) || 0));
  const count = design.themes.length;
  const theme = design.themes[turn % count];
  const setting = type === 'reel' ? 'bigtext' : design.layouts[type];
  const layout = setting === 'both' ? ((turn + Math.floor(turn / count)) % 2 ? 'bigtext' : 'card') : setting;
  return { layout, theme: theme.name, card: cardStyle(design, theme), big: bigStyle(design, theme) };
}
