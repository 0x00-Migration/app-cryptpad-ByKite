import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { createCryptPadServer, type CryptPadServerHandle } from '../src/app';

const tempDirs: string[] = [];
const handles: CryptPadServerHandle[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cryptpad-dopame-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (handles.length > 0) {
    const h = handles.pop()!;
    await h.close();
  }
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe('CryptPad Dopame Single-Process Backend', () => {
  test('boots cleanly, serves dynamic /api/config, CSP headers, OnlyOffice v9, and /cryptpad_websocket', async () => {
    const dataDir = makeTempDir();
    const srv = await createCryptPadServer({
      port: 0,
      host: '127.0.0.1',
      appDataDir: dataDir,
    });
    handles.push(srv);

    const base = `http://127.0.0.1:${srv.port}`;

    // 1. /health
    const healthRes = await fetch(`${base}/health`);
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as Record<string, any>;
    expect(health.ok).toBe(true);
    expect(health.ready).toBe(true);
    expect(health.app).toBe('cryptpad');

    // 2. Dynamic /api/config matches request origin and detects OnlyOffice v9
    const cfgRes = await fetch(`${base}/api/config`);
    expect(cfgRes.status).toBe(200);
    const cfgText = await cfgRes.text();
    let cfg: any = null;
    new Function('define', cfgText)((fn: () => any) => {
      cfg = fn();
    });
    expect(cfg).toBeTruthy();
    expect(cfg.httpUnsafeOrigin).toBe(base);
    expect(cfg.httpSafeOrigin).toBe(base);
    expect(cfg.enableEmbedding).toBe(true);
    expect(cfg.onlyOffice?.availableVersions).toContain('v9');

    // 3. /drive/ CSP allows acde: without unsafe-eval and includes Dopame workbench shell
    const driveRes = await fetch(`${base}/drive/`);
    expect(driveRes.status).toBe(200);
    const driveCsp = driveRes.headers.get('content-security-policy') || '';
    expect(driveCsp).toContain('acde:');
    expect(driveCsp).not.toContain('unsafe-eval');
    expect(driveCsp).not.toContain('frame-ancestors');
    const driveHtml = await driveRes.text();
    expect(driveHtml).toContain('/dopame/shell.js');
    expect(driveHtml).toContain('/dopame/shell.css');

    // 4. /sheet/inner.html allows unsafe-eval for OnlyOffice and loads inner-a11y.js
    const sheetInnerRes = await fetch(`${base}/sheet/inner.html`);
    expect(sheetInnerRes.status).toBe(200);
    const sheetCsp = sheetInnerRes.headers.get('content-security-policy') || '';
    expect(sheetCsp).toContain('unsafe-eval');
    const sheetHtml = await sheetInnerRes.text();
    expect(sheetHtml).toContain('/dopame/inner-a11y.js');

    // 5. OnlyOffice v9 api.js is served locally
    const ooApiRes = await fetch(`${base}/common/onlyoffice/dist/v9/web-apps/apps/api/documents/api.js`);
    expect(ooApiRes.status).toBe(200);

    // 6. Direct WebSocket connection on /cryptpad_websocket receives Netflux welcome frame
    const firstMsg = await new Promise<string>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/cryptpad_websocket`);
      const timer = setTimeout(() => {
        ws.terminate();
        reject(new Error('WebSocket welcome frame timed out'));
      }, 8000);
      ws.on('message', (data) => {
        clearTimeout(timer);
        ws.close();
        resolve(data.toString());
      });
      ws.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
    expect(firstMsg).toContain('IDENT');
  }, 20000);

  test('persists Dopame vault snapshots, bookmarks, templates, and diagnostics across cold restart', async () => {
    const dataDir = makeTempDir();

    // Seed a synthetic encrypted channel file inside ACDE_APP_DATA/datastore to verify snapshot integrity
    const seedFile = path.join(dataDir, 'datastore', 'ab', 'abcdef0123456789');
    fs.mkdirSync(path.dirname(seedFile), { recursive: true });
    fs.writeFileSync(seedFile, 'cp|encrypted-seed-v1\n', 'utf8');

    const srv1 = await createCryptPadServer({
      port: 0,
      host: '127.0.0.1',
      appDataDir: dataDir,
    });
    const base1 = `http://127.0.0.1:${srv1.port}`;

    // Diagnostics
    const diagRes = await fetch(`${base1}/api/dopame/diagnostics`);
    expect(diagRes.status).toBe(200);
    const diag = (await diagRes.json()) as Record<string, any>;
    expect(diag.ok).toBe(true);
    expect(diag.onlyOffice.spreadsheetEnabled).toBe(true);
    expect(diag.storage.totalFiles).toBeGreaterThanOrEqual(1);

    // Templates
    const tplRes = await fetch(`${base1}/api/dopame/templates`);
    const tplData = (await tplRes.json()) as { templates: Array<{ appType: string }> };
    expect(tplData.templates.some((t) => t.appType === 'pad')).toBe(true);
    expect(tplData.templates.some((t) => t.appType === 'kanban')).toBe(true);
    expect(tplData.templates.some((t) => t.appType === 'sheet')).toBe(true);

    // Create vault snapshot
    const snapRes = await fetch(`${base1}/api/dopame/snapshots`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: 'Checkpoint Alpha', note: 'Before test mutation' }),
    });
    expect(snapRes.status).toBe(201);
    const snapPayload = (await snapRes.json()) as { snapshot: { id: string; sha256: string } };
    expect(snapPayload.snapshot.id).toMatch(/^snap-/);
    expect(snapPayload.snapshot.sha256).toHaveLength(64);

    // Save bookmark
    const bmRes = await fetch(`${base1}/api/dopame/bookmarks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        path: '/pad/#2/pad/edit/demo-channel/demo-key/',
        title: 'Architecture Spec',
        appType: 'pad',
        pinned: true,
      }),
    });
    expect(bmRes.status).toBe(201);

    // Mutate datastore after snapshot, then cold restart server
    fs.writeFileSync(seedFile, 'cp|mutated-v2\n', 'utf8');
    await srv1.close();

    const srv2 = await createCryptPadServer({
      port: 0,
      host: '127.0.0.1',
      appDataDir: dataDir,
    });
    handles.push(srv2);
    const base2 = `http://127.0.0.1:${srv2.port}`;

    // Verify bookmark persisted across restart
    const bmListRes = await fetch(`${base2}/api/dopame/bookmarks`);
    const bmList = (await bmListRes.json()) as { bookmarks: Array<{ title: string; pinned: boolean }> };
    expect(bmList.bookmarks.some((b) => b.title === 'Architecture Spec' && b.pinned)).toBe(true);

    // Verify snapshot persisted across restart and restores original datastore file
    const snapListRes = await fetch(`${base2}/api/dopame/snapshots`);
    const snapList = (await snapListRes.json()) as { snapshots: Array<{ id: string; label: string }> };
    expect(snapList.snapshots.some((s) => s.id === snapPayload.snapshot.id)).toBe(true);

    const restoreRes = await fetch(
      `${base2}/api/dopame/snapshots/${encodeURIComponent(snapPayload.snapshot.id)}/restore`,
      { method: 'POST' }
    );
    expect(restoreRes.status).toBe(200);
    const restoreBody = (await restoreRes.json()) as { ok: boolean; safetyBackupId: string };
    expect(restoreBody.ok).toBe(true);
    expect(restoreBody.safetyBackupId).toMatch(/^snap-/);
    expect(fs.readFileSync(seedFile, 'utf8')).toBe('cp|encrypted-seed-v1\n');
  }, 20000);
});
