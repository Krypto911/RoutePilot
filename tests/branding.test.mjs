/*
The contents of this file are subject to the Common Public Attribution License Version
1.0 (the “License”); you may not use this file except in compliance with the License.
You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The
License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have
been added to cover use of software over a computer network and provide for limited
attribution for the Original Developer. In addition, Exhibit A has been modified to be
consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT
WARRANTY OF ANY KIND, either express or implied. See the License for the specific
language governing rights and limitations under the License.
The Original Code is RoutePilot.
The Initial Developer of the Original Code is Krypto911. All portions of the code
written by Krypto911 are Copyright (c) 2026 Krypto911. All Rights Reserved.
*/
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../app/index.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../app/styles.css', import.meta.url), 'utf8');

test('shared shell uses local accessible logo and PNG favicon without image recoloring', () => {
  const logos = [...html.matchAll(/<img\b[^>]*src="\.\/assets\/routepilot-logo\.png"[^>]*>/g)];
  assert.ok(logos.length >= 1);
  for (const [tag] of logos) assert.match(tag, /alt="RoutePilot"/);
  assert.match(html, /<link[^>]+rel="icon"[^>]+type="image\/png"[^>]+href="\.\/assets\/favicon\.png"/);
  assert.doesNotMatch(html, /class="brand-mark"/);
  assert.match(html, /RoutePilot created by Krypto911/);
  assert.match(html, /href="https:\/\/github.com\/Krypto911"/);
  assert.match(css, /\.brand-logo\s*\{[^}]*height:\s*auto/);
  assert.doesNotMatch(css, /\bfilter\s*:/);
  for (const name of ['routepilot-logo.png','favicon.png']) {
    const bytes = readFileSync(new URL(`../app/assets/${name}`, import.meta.url));
    assert.deepEqual([...bytes.subarray(0,8)], [137,80,78,71,13,10,26,10]);
  }
});

function luminance(hex) {
  const values = hex.match(/[\da-f]{2}/gi).map(value => parseInt(value,16)/255).map(value => value <= .04045 ? value/12.92 : ((value+.055)/1.055)**2.4);
  return values[0]*.2126+values[1]*.7152+values[2]*.0722;
}
function contrast(a,b) { const x=luminance(a), y=luminance(b); return (Math.max(x,y)+.05)/(Math.min(x,y)+.05); }

test('brand primary supports normal-size white text and body copy remains readable', () => {
  const variable = name => css.match(new RegExp(`--${name}:\\s*(#[\\da-f]{6})`, 'i'))?.[1];
  const primary=variable('primary'), surface=variable('surface'), body=variable('body');
  assert.ok(primary && surface && body);
  assert.ok(contrast(primary,surface) >= 4.5);
  assert.ok(contrast(body,surface) >= 4.5);
  assert.match(css, /button\s*\{[^}]*background:\s*var\(--primary\)/);
});
