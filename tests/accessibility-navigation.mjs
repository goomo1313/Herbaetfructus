import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync('index.html', 'utf8');
const cssFiles = ['site-polish.css', 'site-enhancements.css', 'catalogue-ui.css']
    .map(path => readFileSync(path, 'utf8'));

test('keyboard users can skip repeated navigation and reach the main content', () => {
    assert.match(html, /<a\s+href="#mainContainer"[^>]*class="skip-to-content"[^>]*>\s*Preskočiť na hlavný obsah\s*<\/a>/i);
    assert.match(html, /<main\s+id="mainContainer"[^>]*tabindex="-1"/i);
});

test('the skip link has a visible keyboard-focus treatment', () => {
    const css = cssFiles.join('\n');
    assert.match(css, /\.skip-to-content\s*\{/);
    assert.match(css, /\.skip-to-content:focus(?:-visible)?\s*\{/);
});

test('the primary content landmark remains unique', () => {
    assert.equal((html.match(/<main\b/gi) || []).length, 1);
    assert.equal((html.match(/id="mainContainer"/g) || []).length, 1);
});
