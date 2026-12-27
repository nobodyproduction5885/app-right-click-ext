import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const css = fs.readFileSync(new URL('../packages/workbench/src/workbench.css', import.meta.url), 'utf8');
const lightBlock = css.match(/^:root\{([^}]+)\}/)?.[1];
const darkBlock = css.match(/@media\(prefers-color-scheme:dark\)\{:root\{([^}]+)\}/)?.[1];
assert(lightBlock && darkBlock, 'Workbench must have explicit light/dark root token blocks.');

function tokens(source) {
  return new Map([...source.matchAll(/--([\w-]+):([^;}]+)/g)].map(([, name, value]) => [name, value.trim()]));
}
const light = tokens(lightBlock);
const dark = new Map([...light, ...tokens(darkBlock)]);
function luminance(hex) {
  assert.match(hex, /^#[0-9a-f]{6}$/i, 'Contrast tokens must use explicit six-digit hex values.');
  const channels = [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16) / 255)
    .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}
function contrast(a, b) {
  const first = luminance(a), second = luminance(b);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

const textPairs = [
  ['ink', 'bg'], ['ink', 'panel'], ['ink', 'nav-selected'],
  ['ink', 'row-selected'], ['muted', 'bg'], ['muted', 'sidebar'],
  ['subtle', 'panel'], ['subtle', 'sidebar'], ['link', 'panel'],
  ['status', 'row-selected'], ['pending', 'row-selected'],
  ['danger', 'panel'], ['placeholder', 'panel'],
  ['disabled', 'disabled-bg'], ['privacy', 'panel'],
];

test('system light and dark palettes provide legible text and disabled/primary controls', () => {
  for (const [scheme, palette] of [['light', light], ['dark', dark]]) {
    for (const [foreground, background] of textPairs) {
      const fg = palette.get(foreground), bg = palette.get(background);
      assert(fg && bg, `${scheme}: missing --${foreground} or --${background}`);
      const ratio = contrast(fg, bg);
      assert(ratio >= 4.5, `${scheme} --${foreground} on --${background} contrast is ${ratio.toFixed(2)} (<4.5)`);
    }
    const primaryContrast = contrast('#ffffff', palette.get('accent'));
    assert(primaryContrast >= 4.5, `${scheme} primary button contrast is ${primaryContrast.toFixed(2)}`);
    const disabledPrimary = contrast('#ffffff', palette.get('disabled-primary'));
    assert(disabledPrimary >= 4.5, `${scheme} disabled primary contrast is ${disabledPrimary.toFixed(2)}`);
  }
});

test('system theme variables actually drive root text/background and control states', () => {
  assert.match(css, /^:root\{[^}]*color:var\(--ink\);background:var\(--bg\);/);
  assert.match(css, /@media\(prefers-color-scheme:dark\)\{:root\{[^}]*color-scheme:dark/);
  assert.match(css, /button:disabled\{[^}]*opacity:1;[^}]*color:var\(--disabled\)/);
  assert.match(css, /\.input::placeholder\{color:var\(--placeholder\)\}/);
  assert.match(css, /\.nav-item\.active\{[^}]*color:var\(--ink\)/);
  assert.match(css, /\.capture-row\.selected\{[^}]*background:var\(--row-selected\)/);
  assert.match(css, /@media\(forced-colors:active\)/);
});
