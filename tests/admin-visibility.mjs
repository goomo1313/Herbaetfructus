import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext, Script } from 'node:vm';
import test from 'node:test';

const html = readFileSync('index.html', 'utf8');
const inlineScripts = [...html.matchAll(/<script(?![^>]*\btype=["']application\/ld\+json["'])[^>]*>([\s\S]*?)<\/script>/gi)]
    .map(match => match[1]).filter(script => script.trim());
const appScript = inlineScripts.join('\n');

function createSite() {
    const classes = new Set();
    const document = {
        addEventListener() {},
        querySelectorAll() { return []; },
        getElementById() { return null; },
        body: {
            classList: {
                add(name) { classes.add(name); },
                remove(name) { classes.delete(name); },
                contains(name) { return classes.has(name); }
            }
        }
    };
    const context = createContext({
        window: { HERBA_CONFIG: {} },
        document,
        console: { warn() {}, error() {}, info() {} },
        localStorage: { getItem() { return null; } },
        setTimeout() {},
        alert() {}
    });
    runInContext(appScript, context);
    return { context, classes };
}

test('admin controls remain hidden until an authenticated session is restored', () => {
    assert.equal(inlineScripts.length, 1);
    assert.doesNotThrow(() => new Script(appScript));
    assert.match(html, /#adminBar\s*\{[^}]*display:\s*none/s);

    const { context, classes } = createSite();
    assert.equal(runInContext('adminAuthenticated', context), false);
    assert.equal(classes.has('admin-mode'), false);
});

test('restored admin session checks the exact configured user before enabling admin mode', () => {
    const start = appScript.indexOf('function restoreAdminSession');
    assert.ok(start >= 0, 'Admin session restoration function must exist');
    const end = appScript.indexOf('async function logoutAdmin', start);
    assert.ok(end > start, 'Admin session restoration function must have a clear boundary');
    const restore = appScript.slice(start, end);
    const identityCheck = restore.indexOf('userData.user.id !== adminAuthConfig.adminUserId');
    const enable = restore.indexOf('enableAdminMode(false)');
    assert.ok(identityCheck >= 0, 'Restored session must validate the configured admin UUID');
    assert.ok(enable > identityCheck, 'Admin mode may only be enabled after identity validation');
});
