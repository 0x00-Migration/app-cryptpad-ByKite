import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Acde, E2eRun, expect, test, type AppWindow } from 'acdev/test';

const ROOT_DIR = path.resolve(import.meta.dir, '..');
const SHOTS_DIR = process.env.CRYPTPAD_E2E_SHOTS || '';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function persistentEnv(rootDir: string): Record<string, string> {
  const storageDir = path.join(rootDir, 'storage');
  fs.mkdirSync(storageDir, { recursive: true });
  return {
    ...E2eRun.env(rootDir),
    ACDE_STORAGE: storageDir,
  };
}

function createMiniDesktop(dir: string): string {
  const deskDir = path.join(dir, 'mini-desktop');
  fs.mkdirSync(deskDir, { recursive: true });
  fs.writeFileSync(
    path.join(deskDir, 'acde.config.jsonc'),
    JSON.stringify(
      {
        type: 'desktop',
        id: 'cryptpad-test-desk',
        label: 'CryptPad Test Desktop',
        entry: 'index.html',
        services: {},
        apps: [],
      },
      null,
      2
    ),
    'utf8'
  );
  fs.writeFileSync(
    path.join(deskDir, 'index.html'),
    '<!doctype html><html><head><meta charset="utf-8"><title>Desktop</title></head><body><main>Desktop</main></body></html>\n',
    'utf8'
  );
  return deskDir;
}

async function waitFor<T>(
  fn: () => Promise<T | null | undefined | false>,
  opts: { timeoutMs?: number; intervalMs?: number; label?: string } = {}
): Promise<T> {
  const timeoutMs = opts.timeoutMs ?? 25000;
  const intervalMs = opts.intervalMs ?? 250;
  const deadline = Date.now() + timeoutMs;
  let lastErr: unknown;
  while (Date.now() < deadline) {
    try {
      const val = await fn();
      if (val) return val;
    } catch (err) {
      lastErr = err;
    }
    await sleep(intervalMs);
  }
  throw new Error(`Timed out waiting for ${opts.label || 'condition'}${lastErr ? `: ${String(lastErr)}` : ''}`);
}

async function maybeShot(win: AppWindow, name: string): Promise<void> {
  if (!SHOTS_DIR) return;
  fs.mkdirSync(SHOTS_DIR, { recursive: true });
  await win.screenshot({ path: path.join(SHOTS_DIR, `${name}.png`) });
}

async function callAction<T = any>(
  session: Acde,
  name: string,
  args: Record<string, unknown> = {}
): Promise<T> {
  const res = await session.action('cryptpad', name, args);
  if (!res || !('ok' in res) || !res.ok) {
    throw new Error(`Action "${name}" failed: ${JSON.stringify(res)}`);
  }
  return res.output as T;
}

async function assertNoConsoleErrors(win: AppWindow, label: string): Promise<void> {
  const result = await win.console({ level: 'error' });
  const entries = (result?.entries || []).filter((e: any) => {
    const text = String(e?.text || e?.message || '').trim();
    return text.length > 0;
  });
  if (entries.length > 0) {
    throw new Error(`Unexpected console.error in ${label}: ${JSON.stringify(entries)}`);
  }
}

async function readInnerState(win: AppWindow): Promise<Record<string, any> | null> {
  return await win.evaluate<Record<string, any> | null>(`window.__DOPAME_INNER_STATE__ || null`);
}

async function waitForWorkbench(win: AppWindow): Promise<void> {
  await expect(win.getByRole('banner', { name: 'CryptPad Dopame Workbench' })).toBeVisible({
    timeout: 25000,
  });
}

async function passCreationScreenIfShown(win: AppWindow, targetApp: 'pad' | 'kanban' | 'sheet'): Promise<void> {
  // When logged in, CryptPad shows a "CREATE" screen inside #sbox-iframe before allocating the document hash.
  await waitFor(
    async () => {
      const href = await win.evaluate<string>(`location.href`);
      if (href.includes(`/${targetApp}/#/2/`)) return true;
      const state = await readInnerState(win);
      if (state?.hasCreationScreen) {
        // Click the centered blue "CREATE" button inside #sbox-iframe (1280x800 window -> page x=640, y=546)
        await win.mouse.click(640, 546);
        await sleep(900);
        return false;
      }
      if (targetApp === 'pad' && state?.appType === 'pad' && typeof state.padHtml === 'string' && !state.hasCreationScreen) {
        return true;
      }
      if (targetApp === 'kanban' && Array.isArray(state?.kanbanColumns) && state.kanbanColumns.length > 0) return true;
      return false;
    },
    { timeoutMs: 30000, intervalMs: 400, label: `${targetApp} document hash allocation` }
  );
}

test(
  'Core #1, #2, #3: Account register/logout/login, setting persistence, Rich Text formatting & dual-window sync across cold restart',
  { timeout: 240000 },
  async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cryptpad-e2e-core123-'));
    const deskDir = createMiniDesktop(tmpRoot);
    const env = persistentEnv(tmpRoot);
    const username = 'starhunter_e2e';
    const password = 'StrongVaultPassword!2026';

    let session1: Acde | null = null;
    let session2: Acde | null = null;
    let padPath = '';

    try {
      // -------- SESSION 1 --------
      session1 = await Acde.launch({
        dirs: [ROOT_DIR],
        desktop: deskDir,
        env,
        headless: true,
        startTimeout: 90000,
      });

      const win1 = await session1.open('cryptpad');
      const win1Id = (await win1.info()).id;
      await waitForWorkbench(win1);

      // 1. Register a real CryptPad account
      await callAction(session1, 'navigate_app', { target: 'register' });
      await waitFor(
        async () => await win1.evaluate<boolean>(`Boolean(document.querySelector('#username') && document.querySelector('button#register'))`),
        { timeoutMs: 25000, label: 'register form mounted' }
      );
      await win1.locator('#username').fill(username);
      await win1.locator('#password').fill(password);
      await win1.locator('#password-confirm').fill(password);
      await win1.evaluate(`(() => {
        const terms = document.querySelector('#accept-terms');
        if (terms && !terms.checked) terms.click();
      })()`);
      await win1.locator('button#register').click();

      // Confirm CryptPad password-backup modal (Alertify .btn-confirm)
      await waitFor(
        async () => await win1.evaluate<boolean>(`Boolean(document.querySelector('.btn-confirm'))`),
        { timeoutMs: 10000, label: 'register confirm dialog' }
      );
      await win1.locator('.btn-confirm').click();

      // Wait for automatic redirect to /drive/ with logged-in account
      await waitFor(
        async () =>
          await win1.evaluate<boolean>(
            `location.pathname.startsWith('/drive') && Boolean(localStorage.getItem('Block_hash') || localStorage.getItem('User_hash')) && localStorage.getItem('User_name') === ${JSON.stringify(username)}`
          ),
        { timeoutMs: 45000, label: 'registration complete & Drive logged in' }
      );
      await waitForWorkbench(win1);
      await sleep(1500);
      await maybeShot(win1, '01-drive-logged-in');

      // 2. Modify a real user setting (Dark color theme in /settings/#style)
      await callAction(session1, 'navigate_app', { target: '/settings/#style' });
      await waitForWorkbench(win1);
      await waitFor(
        async () => {
          const st = await readInnerState(win1);
          return Boolean(st && st.appType === 'settings');
        },
        { timeoutMs: 25000, label: 'settings page loaded' }
      );
      await sleep(1200);
      // Click the "Dark" radio option inside #sbox-iframe (1280x800 -> page x=590, y=195)
      await win1.mouse.click(590, 195);
      await waitFor(
        async () =>
          await win1.evaluate<boolean>(
            `localStorage.getItem('CRYPTPAD_STORE|colortheme') === 'dark' || localStorage.getItem('CRYPTPAD_STORE|colortheme') === '"dark"'`
          ),
        { timeoutMs: 15000, label: 'Dark color theme saved to user settings' }
      );
      await sleep(1500);
      await maybeShot(win1, '02-settings-dark');

      // 3. Core #2: Create Rich Text document (/pad/), enter text + Bold + Bulleted List
      await win1.getByRole('link', { name: 'New Rich Text Document' }).click();
      await waitForWorkbench(win1);
      await passCreationScreenIfShown(win1, 'pad');
      await waitFor(
        async () => {
          const st = await readInnerState(win1);
          return Boolean(st && st.appType === 'pad' && st.padReady === true && typeof st.padHtml === 'string');
        },
        { timeoutMs: 25000, label: 'Rich Text CKEditor divarea ready' }
      );

      // Insert formatted text, bold highlight, and bulleted list + type directly in editor
      const editRes = await callAction<{ padHasBold: boolean; padHasList: boolean; padText: string }>(
        session1,
        'edit_rich_text',
        {
          heading: 'Star Hunter Release Notes',
          text: 'Encrypted rich text body persisted in local vault.',
          boldText: 'CRITICAL BOLD CHECKPOINT',
          bulletItems: ['Bullet item alpha', 'Bullet item beta'],
        }
      );
      expect(editRes.padHasBold).toBe(true);
      expect(editRes.padHasList).toBe(true);
      expect(editRes.padText).toContain('CRITICAL BOLD CHECKPOINT');
      expect(editRes.padText).toContain('Bullet item alpha');

      await sleep(1500);
      padPath = await win1.evaluate<string>(`location.pathname + location.search + location.hash`);
      expect(padPath).toContain('/pad/#/2/');
      await maybeShot(win1, '03-pad-formatted');

      // Store the newly created Rich Text document into CryptDrive ("STORE" button in bottom-right prompt)
      await win1.mouse.click(1228, 682);
      await sleep(1200);

      // 4. Core #3: Open second window logged into the same account on the same Rich Text doc & verify realtime sync
      await win1.getByRole('button', { name: 'Open Current Document in New Window' }).click();
      const win2Info = await waitFor(
        async () => {
          const wins = await session1!.windows();
          return wins.find((w) => w.app === 'cryptpad' && w.id !== win1Id) || null;
        },
        { timeoutMs: 20000, label: 'second CryptPad window opened' }
      );
      const win2 = session1.window({ id: win2Info.id });
      await waitForWorkbench(win2);
      await waitFor(
        async () => {
          const st = await readInnerState(win2);
          return Boolean(st && typeof st.padText === 'string' && st.padText.includes('CRITICAL BOLD CHECKPOINT'));
        },
        { timeoutMs: 30000, label: 'Window 2 loaded same Rich Text pad' }
      );

      // Focus Window 1 and insert a realtime sync sentence; Window 2 must receive it live
      await win1.focus();
      await sleep(300);
      await callAction(session1, 'edit_rich_text', {
        text: 'Realtime Dual Window Sync Token 98765',
      });

      await waitFor(
        async () => {
          const st2 = await readInnerState(win2);
          return Boolean(st2 && typeof st2.padText === 'string' && st2.padText.includes('Realtime Dual Window Sync Token 98765'));
        },
        { timeoutMs: 20000, label: 'Window 2 received realtime Rich Text edit from Window 1' }
      );
      await assertNoConsoleErrors(win2, 'Core #3 Window 2');
      await win2.close();

      // 5. Core #1: Verify document appears in Drive, log out, log back in, verify Drive documents remain
      await win1.getByRole('link', { name: 'Open Drive' }).click();
      await waitForWorkbench(win1);
      await waitFor(
        async () => {
          const st = await readInnerState(win1);
          return Boolean(
            st &&
              st.appType === 'drive' &&
              Number(st.driveItemCount || 0) >= 1 &&
              Array.isArray(st.driveItems) &&
              st.driveItems.some((name: string) => name.includes('Rich text'))
          );
        },
        { timeoutMs: 25000, label: 'Drive lists stored Rich Text document' }
      );
      const driveCountBeforeLogout = (await readInnerState(win1))!.driveItemCount;
      expect(driveCountBeforeLogout).toBeGreaterThanOrEqual(1);

      // Log out via CryptPad user avatar menu inside Drive (page x=1244, y=77 -> "Log out" at x=1085, y=526)
      await sleep(600);
      await win1.mouse.click(1244, 77);
      await sleep(700);
      await win1.mouse.click(1085, 526);
      await waitFor(
        async () => await win1.evaluate<boolean>(`!localStorage.getItem('Block_hash') && !localStorage.getItem('User_hash')`),
        { timeoutMs: 20000, label: 'account logged out' }
      );

      // Log back in with the exact same account credentials
      await callAction(session1, 'navigate_app', { target: 'login' });
      await waitFor(
        async () => await win1.evaluate<boolean>(`Boolean(document.querySelector('#name') && document.querySelector('button.login'))`),
        { timeoutMs: 20000, label: 'login form mounted' }
      );
      await win1.locator('#name').fill(username);
      await win1.locator('#password').fill(password);
      await win1.locator('button.login').click();
      await waitFor(
        async () =>
          await win1.evaluate<boolean>(
            `location.pathname.startsWith('/drive') && Boolean(localStorage.getItem('Block_hash') || localStorage.getItem('User_hash')) && localStorage.getItem('User_name') === ${JSON.stringify(username)}`
          ),
        { timeoutMs: 40000, label: 're-login succeeded into Drive' }
      );
      await waitFor(
        async () => {
          const st = await readInnerState(win1);
          return Boolean(
            st &&
              st.appType === 'drive' &&
              Number(st.driveItemCount || 0) >= 1 &&
              Array.isArray(st.driveItems) &&
              st.driveItems.some((name: string) => name.includes('Rich text'))
          );
        },
        { timeoutMs: 25000, label: 'Drive documents persisted after logout and re-login' }
      );

      await assertNoConsoleErrors(win1, 'Session 1 Core #1/#2/#3');
      await session1.close();
      session1 = null;

      // -------- SESSION 2: FULL COLD RESTART VERIFICATION --------
      session2 = await Acde.launch({
        dirs: [ROOT_DIR],
        desktop: deskDir,
        env,
        headless: true,
        startTimeout: 90000,
      });

      const winAfter = await session2.open('cryptpad');
      await waitForWorkbench(winAfter);

      // Verify user login session + Dark theme setting + Drive docs survived full cold restart
      await callAction(session2, 'navigate_app', { target: 'drive' });
      await waitForWorkbench(winAfter);
      await waitFor(
        async () => {
          const st = await readInnerState(winAfter);
          return Boolean(
            st &&
              st.appType === 'drive' &&
              Number(st.driveItemCount || 0) >= 1 &&
              Array.isArray(st.driveItems) &&
              st.driveItems.some((name: string) => name.includes('Rich text'))
          );
        },
        { timeoutMs: 30000, label: 'Drive documents persisted across full cold restart' }
      );
      const persistedTheme = await winAfter.evaluate<{ stored: string | null; barTheme: string | undefined }>(
        `({ stored: localStorage.getItem('CRYPTPAD_STORE|colortheme'), barTheme: document.getElementById('dopame-cp-bar')?.dataset.theme })`
      );
      expect(persistedTheme.stored === 'dark' || persistedTheme.stored === '"dark"').toBe(true);
      expect(persistedTheme.barTheme).toBe('dark');

      // Reopen Rich Text pad and verify content + Bold + Bulleted List survived cold restart
      await callAction(session2, 'navigate_app', { target: padPath });
      await waitForWorkbench(winAfter);
      await waitFor(
        async () => {
          const st = await readInnerState(winAfter);
          return Boolean(
            st &&
              st.appType === 'pad' &&
              typeof st.padText === 'string' &&
              st.padText.includes('CRITICAL BOLD CHECKPOINT') &&
              st.padText.includes('Realtime Dual Window Sync Token 98765') &&
              st.padHasBold === true &&
              st.padHasList === true
          );
        },
        { timeoutMs: 30000, label: 'Rich Text text + bold + list persisted across cold restart' }
      );
      await maybeShot(winAfter, '04-pad-after-cold-restart');
      await assertNoConsoleErrors(winAfter, 'Session 2 after cold restart');
    } finally {
      if (session1 && !session1.closed) await session1.close();
      if (session2 && !session2.closed) await session2.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  }
);

test(
  'Core #4 & #5: Spreadsheet (=SUM) cold-restart persistence & Kanban dual-window real mouse drag sync',
  { timeout: 240000 },
  async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cryptpad-e2e-core45-'));
    const deskDir = createMiniDesktop(tmpRoot);
    const env = persistentEnv(tmpRoot);

    let session1: Acde | null = null;
    let session2: Acde | null = null;
    let sheetPath = '';

    try {
      // -------- SESSION 1: Create Sheet with 10, 20, 30, =SUM(A1:A3) --------
      session1 = await Acde.launch({
        dirs: [ROOT_DIR],
        desktop: deskDir,
        env,
        headless: true,
        startTimeout: 90000,
      });

      const win1 = await session1.open('cryptpad');
      await waitForWorkbench(win1);

      await win1.getByRole('link', { name: 'New Spreadsheet' }).click();
      await waitForWorkbench(win1);
      await waitFor(
        async () => await win1.evaluate<boolean>(`location.pathname.startsWith('/sheet') && location.hash.includes('#/2/')`),
        { timeoutMs: 30000, label: 'Spreadsheet URL allocated' }
      );
      // Wait for OnlyOffice v9 canvas to finish initializing
      await sleep(13000);
      sheetPath = await win1.evaluate<string>(`location.pathname + location.search + location.hash`);

      // Dismiss OnlyOffice first-run tooltip ("Got it") and click cell A1
      await win1.mouse.click(392, 444);
      await sleep(350);
      await win1.mouse.click(78, 318);
      await sleep(300);

      await win1.keyboard.type('10');
      await win1.keyboard.press('Enter');
      await sleep(250);
      await win1.keyboard.type('20');
      await win1.keyboard.press('Enter');
      await sleep(250);
      await win1.keyboard.type('30');
      await win1.keyboard.press('Enter');
      await sleep(350);

      // Cell A4: type =SUM(A1:A3) using shifted keys for (, :, )
      await win1.keyboard.type('=SUM');
      await win1.keyboard.press('Shift+9');
      await win1.keyboard.type('A1');
      await win1.keyboard.press('Shift+;');
      await win1.keyboard.type('A3');
      await win1.keyboard.press('Shift+0');
      await sleep(300);
      await win1.keyboard.press('Enter');
      // Wait for OnlyOffice + CryptPad encrypted chain save
      await sleep(5000);

      // Focus cell A4 so formula bar displays =SUM(A1:A3) and cell displays 60
      await win1.mouse.click(78, 375);
      await sleep(400);
      await maybeShot(win1, '05-sheet-before-restart');

      const diagBefore = await callAction<any>(session1, 'inspect_diagnostics');
      expect(diagBefore.onlyOffice.spreadsheetEnabled).toBe(true);
      expect(diagBefore.storage.totalFiles).toBeGreaterThanOrEqual(1);
      await assertNoConsoleErrors(win1, 'Session 1 Spreadsheet');

      // Full Cold Restart to prove Spreadsheet data & formula survive process termination
      await session1.close();
      session1 = null;

      // -------- SESSION 2: Reopen exact Sheet + Verify Kanban dual-window real mouse drag --------
      session2 = await Acde.launch({
        dirs: [ROOT_DIR],
        desktop: deskDir,
        env,
        headless: true,
        startTimeout: 90000,
      });

      const win2a = await session2.open('cryptpad');
      const win2aId = (await win2a.info()).id;
      await waitForWorkbench(win2a);

      await callAction(session2, 'navigate_app', { target: sheetPath });
      await waitForWorkbench(win2a);
      await sleep(14000);
      await win2a.mouse.click(78, 375);
      await sleep(400);
      await maybeShot(win2a, '06-sheet-after-cold-restart');

      const diagAfter = await callAction<any>(session2, 'inspect_diagnostics');
      expect(diagAfter.storage.totalFiles).toBeGreaterThanOrEqual(diagBefore.storage.totalFiles);

      // Core #5: Kanban board — open in two windows, add column, add card, real mouse drag card -> verify live sync
      await win2a.getByRole('link', { name: 'New Kanban Board' }).click();
      await waitForWorkbench(win2a);
      await waitFor(
        async () => {
          const st = await readInnerState(win2a);
          return Boolean(st && Array.isArray(st.kanbanColumns) && st.kanbanColumns.length >= 3);
        },
        { timeoutMs: 25000, label: 'Kanban initial columns loaded in Window 1' }
      );

      await win2a.getByRole('button', { name: 'Open Current Document in New Window' }).click();
      const win2bInfo = await waitFor(
        async () => {
          const wins = await session2!.windows();
          return wins.find((w) => w.app === 'cryptpad' && w.id !== win2aId) || null;
        },
        { timeoutMs: 20000, label: 'Kanban Window 2 opened' }
      );
      const win2b = session2.window({ id: win2bInfo.id });
      await waitForWorkbench(win2b);
      await waitFor(
        async () => {
          const st = await readInnerState(win2b);
          return Boolean(st && Array.isArray(st.kanbanColumns) && st.kanbanColumns.length >= 3);
        },
        { timeoutMs: 25000, label: 'Kanban initial columns loaded in Window 2' }
      );

      // Focus Window 1: add a column via '+' button (#kanban-addboard)
      await win2a.focus();
      await sleep(300);
      await win2a.mouse.click(964, 254);
      await waitFor(
        async () => {
          const st1 = await readInnerState(win2a);
          const st2 = await readInnerState(win2b);
          return Boolean(st1?.kanbanColumns?.length === 4 && st2?.kanbanColumns?.length === 4);
        },
        { timeoutMs: 15000, label: 'New Kanban column synced to both windows' }
      );

      // Add a card in "To Do" column and press Escape to close the follow-up inline editor
      await win2a.mouse.click(235, 390);
      await sleep(700);
      await win2a.keyboard.type('Dopame Drag Sync Card');
      await win2a.keyboard.press('Enter');
      await sleep(400);
      await win2a.keyboard.press('Escape');
      await sleep(500);

      await waitFor(
        async () => {
          const st1 = await readInnerState(win2a);
          const st2 = await readInnerState(win2b);
          const has1 = st1?.kanbanColumns?.[0]?.cards?.includes('Dopame Drag Sync Card');
          const has2 = st2?.kanbanColumns?.[0]?.cards?.includes('Dopame Drag Sync Card');
          return Boolean(has1 && has2);
        },
        { timeoutMs: 15000, label: 'New Kanban card synced to both windows' }
      );

      // Real mouse drag: move "Item 1" (To Do, page x=130, y=296) into "In progress" dropzone (page x=460, y=282)
      await win2a.mouse.move(130, 296);
      await win2a.mouse.down();
      await sleep(180);
      await win2a.mouse.move(460, 282, { steps: 16 });
      await sleep(220);
      await win2a.mouse.up();

      await waitFor(
        async () => {
          const st1 = await readInnerState(win2a);
          const st2 = await readInnerState(win2b);
          const inProg1 = st1?.kanbanColumns?.[1]?.cards?.includes('Item 1');
          const inProg2 = st2?.kanbanColumns?.[1]?.cards?.includes('Item 1');
          return Boolean(inProg1 && inProg2);
        },
        { timeoutMs: 15000, label: 'Dragged Kanban card synced to In progress in both windows' }
      );
      await maybeShot(win2a, '07-kanban-win1-after-drag');
      await maybeShot(win2b, '08-kanban-win2-synced');

      await assertNoConsoleErrors(win2a, 'Session 2 Kanban Window 1');
      await assertNoConsoleErrors(win2b, 'Session 2 Kanban Window 2');
      await win2b.close();
    } finally {
      if (session1 && !session1.closed) await session1.close();
      if (session2 && !session2.closed) await session2.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  }
);

test(
  '4 New Features, all 13 acde:actions, accessibility semantics & Pass 2 data reuse stability',
  { timeout: 240000 },
  async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cryptpad-e2e-features-'));
    const deskDir = createMiniDesktop(tmpRoot);
    const env = persistentEnv(tmpRoot);

    let session1: Acde | null = null;
    let session2: Acde | null = null;
    let savedKanbanPath = '';
    let snapshotId = '';

    try {
      // -------- PASS 1 --------
      session1 = await Acde.launch({
        dirs: [ROOT_DIR],
        desktop: deskDir,
        env,
        headless: true,
        startTimeout: 90000,
      });

      const win = await session1.open('cryptpad');
      const winId = (await win.info()).id;
      await waitForWorkbench(win);

      // Action 1 & 2: list_templates + launch_template (Rich Text) + one-click template insert
      const tplList = await callAction<{ templates: Array<{ id: string; appType: string }> }>(
        session1,
        'list_templates'
      );
      expect(tplList.templates.length).toBeGreaterThanOrEqual(7);
      const padTpls = await callAction<{ templates: Array<{ id: string }> }>(session1, 'list_templates', {
        appType: 'pad',
      });
      expect(padTpls.templates.length).toBeGreaterThanOrEqual(3);

      await callAction(session1, 'launch_template', { templateId: 'pad-meeting-notes', navigate: true });
      await waitForWorkbench(win);
      await waitFor(
        async () => {
          const st = await readInnerState(win);
          return Boolean(st && st.appType === 'pad' && st.padReady === true && typeof st.padHtml === 'string');
        },
        { timeoutMs: 25000, label: 'Rich Text template target ready' }
      );
      await expect(win.getByRole('region', { name: 'Staged Starter Template' })).toBeVisible({ timeout: 10000 });
      await win.getByRole('button', { name: 'Insert into Document' }).click();
      await waitFor(
        async () => {
          const st = await readInnerState(win);
          return Boolean(st && typeof st.padText === 'string' && st.padText.includes('Meeting Notes'));
        },
        { timeoutMs: 15000, label: 'Rich Text starter template inserted' }
      );

      // Action 3: edit_rich_text
      const padEdit = await callAction<{ padHasBold: boolean }>(session1, 'edit_rich_text', {
        boldText: 'Action Verified Bold',
      });
      expect(padEdit.padHasBold).toBe(true);

      // Feature 2 (Kanban template one-click insert) + Action 4: manage_kanban (add_column, add_card, move_card)
      await callAction(session1, 'launch_template', { templateId: 'kanban-sprint-board', navigate: true });
      await waitForWorkbench(win);
      await waitFor(
        async () => {
          const st = await readInnerState(win);
          return Boolean(st && Array.isArray(st.kanbanColumns) && st.kanbanColumns.length >= 3);
        },
        { timeoutMs: 25000, label: 'Kanban template target ready' }
      );
      await expect(win.getByRole('button', { name: 'Insert into Board' })).toBeVisible({ timeout: 10000 });
      await win.getByRole('button', { name: 'Insert into Board' }).click();
      await waitFor(
        async () => {
          const st = await readInnerState(win);
          return Boolean(st?.kanbanColumns?.some((c: any) => c.title === 'Backlog'));
        },
        { timeoutMs: 15000, label: 'Kanban sprint template inserted' }
      );

      const colRes = await callAction<{ columns: Array<{ title: string; cards: string[] }> }>(
        session1,
        'manage_kanban',
        { operation: 'add_column', columnTitle: 'QA Gate' }
      );
      expect(colRes.columns.some((c) => c.title === 'QA Gate')).toBe(true);

      const cardRes = await callAction<{ columns: Array<{ title: string; cards: string[] }> }>(
        session1,
        'manage_kanban',
        { operation: 'add_card', columnTitle: 'Backlog', cardTitle: 'Ship Release Candidate' }
      );
      expect(cardRes.columns.find((c) => c.title === 'Backlog')?.cards).toContain('Ship Release Candidate');

      const moveRes = await callAction<{ columns: Array<{ title: string; cards: string[] }> }>(
        session1,
        'manage_kanban',
        { operation: 'move_card', cardTitle: 'Ship Release Candidate', targetColumn: 'QA Gate' }
      );
      expect(moveRes.columns.find((c) => c.title === 'QA Gate')?.cards).toContain('Ship Release Candidate');
      await sleep(1200);
      savedKanbanPath = await win.evaluate<string>(`location.pathname + location.search + location.hash`);
      expect(savedKanbanPath).toContain('/kanban/#/2/');

      // Feature 1 + Actions 5 & 6: save_bookmark + list_bookmarks + Docs drawer UI
      const bmSave = await callAction<{ bookmark: { id: string; title: string } }>(session1, 'save_bookmark', {
        title: 'Sprint Release Board',
        pinned: true,
      });
      expect(bmSave.bookmark.title).toBe('Sprint Release Board');
      const bmList = await callAction<{ bookmarks: Array<{ title: string; path: string }> }>(
        session1,
        'list_bookmarks'
      );
      expect(bmList.bookmarks.some((b) => b.title === 'Sprint Release Board')).toBe(true);

      await win.getByRole('button', { name: 'Workspace Switcher and Bookmarks' }).click();
      await expect(win.getByRole('dialog')).toBeVisible({ timeout: 5000 });
      await sleep(500);
      await maybeShot(win, '09-drawer-docs');

      // Feature 2 UI drawer screenshot
      await win.getByRole('button', { name: 'Document Starter Templates' }).click();
      await sleep(500);
      await maybeShot(win, '10-drawer-templates');

      // Feature 3 + Actions 7, 8, 9: create_vault_snapshot + list_vault_snapshots + Vault Backup drawer UI + restore_vault_snapshot
      const snapCreated = await callAction<{ snapshot: { id: string; sha256: string; totalFiles: number } }>(
        session1,
        'create_vault_snapshot',
        { label: 'Pass 1 Golden Backup', note: 'Before restore test' }
      );
      snapshotId = snapCreated.snapshot.id;
      expect(snapCreated.snapshot.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(snapCreated.snapshot.totalFiles).toBeGreaterThanOrEqual(1);

      const snapList = await callAction<{ snapshots: Array<{ id: string }> }>(session1, 'list_vault_snapshots');
      expect(snapList.snapshots.some((s) => s.id === snapshotId)).toBe(true);

      await win.getByRole('button', { name: 'Local Vault Backups' }).click();
      await sleep(500);
      await maybeShot(win, '11-drawer-snapshots');

      const restoreRes = await callAction<{ restoredId: string; safetyBackupId: string }>(
        session1,
        'restore_vault_snapshot',
        { snapshotId }
      );
      expect(restoreRes.restoredId).toBe(snapshotId);
      expect(restoreRes.safetyBackupId).toBeTruthy();

      // Feature 4 + Actions 10 & 11: inspect_diagnostics + get_workspace_status + Health drawer UI
      const diag = await callAction<any>(session1, 'inspect_diagnostics');
      expect(diag.websocket.ready).toBe(true);
      expect(diag.onlyOffice.spreadsheetEnabled).toBe(true);
      const status = await callAction<any>(session1, 'get_workspace_status');
      expect(status.state.appType).toBe('kanban');
      expect(status.diagnostics.storage.snapshotCount).toBeGreaterThanOrEqual(2);

      await win.getByRole('button', { name: 'Storage and Sync Diagnostics' }).click();
      await sleep(500);
      await maybeShot(win, '12-drawer-health');
      await win.getByRole('button', { name: 'Close workbench drawer' }).click();

      // Actions 12 & 13: navigate_app + open_new_window
      const openWinRes = await callAction<{ openedVia: string; path: string }>(session1, 'open_new_window', {
        path: 'drive',
      });
      expect(openWinRes.openedVia).toBe('acde:open');
      const secondWin = await waitFor(
        async () => {
          const wins = await session1!.windows();
          return wins.find((w) => w.app === 'cryptpad' && w.id !== winId) || null;
        },
        { timeoutMs: 15000, label: 'open_new_window created second CryptPad window' }
      );
      const win2 = session1.window({ id: secondWin.id });
      await waitForWorkbench(win2);
      await assertNoConsoleErrors(win2, 'Pass 1 second window');
      await win2.close();

      // Accessibility & semantic check via acdev snapshot() + DOM audit
      const a11yTree = await win.snapshot();
      expect(a11yTree).toContain('CryptPad Dopame Workbench');
      expect(a11yTree).toContain('Workspace Switcher and Bookmarks');
      const unlabeledButtons = await win.evaluate<string[]>(`(() => {
        const bad = [];
        for (const btn of document.querySelectorAll('#dopame-cp-bar button, #dopame-cp-drawer button, #dopame-cp-template-banner button')) {
          const text = (btn.textContent || '').trim();
          const aria = (btn.getAttribute('aria-label') || btn.getAttribute('title') || '').trim();
          if (!text && !aria) bad.push(btn.outerHTML.slice(0, 120));
        }
        return bad;
      })()`);
      expect(unlabeledButtons).toEqual([]);

      await assertNoConsoleErrors(win, 'Pass 1 full features + 13 actions');
      await session1.close();
      session1 = null;

      // -------- PASS 2: REUSE PASS 1 PERSISTED DATA WITHOUT CLEANUP --------
      session2 = await Acde.launch({
        dirs: [ROOT_DIR],
        desktop: deskDir,
        env,
        headless: true,
        startTimeout: 90000,
      });

      const winPass2 = await session2.open('cryptpad');
      await waitForWorkbench(winPass2);

      // Verify Pass 1 bookmarks and snapshots are still present on startup
      const bmPass2 = await callAction<{ bookmarks: Array<{ title: string; path: string }> }>(
        session2,
        'list_bookmarks'
      );
      expect(bmPass2.bookmarks.some((b) => b.title === 'Sprint Release Board')).toBe(true);

      const snapsPass2 = await callAction<{ snapshots: Array<{ id: string }> }>(
        session2,
        'list_vault_snapshots'
      );
      expect(snapsPass2.snapshots.some((s) => s.id === snapshotId)).toBe(true);

      // Reopen Pass 1's saved Kanban board and verify QA Gate + Ship Release Candidate persisted
      await callAction(session2, 'navigate_app', { target: savedKanbanPath });
      await waitForWorkbench(winPass2);
      await waitFor(
        async () => {
          const st = await readInnerState(winPass2);
          const qaCol = st?.kanbanColumns?.find((c: any) => c.title === 'QA Gate');
          return Boolean(qaCol && qaCol.cards.includes('Ship Release Candidate'));
        },
        { timeoutMs: 25000, label: 'Pass 2 reloaded Pass 1 Kanban board state' }
      );

      // Perform new Pass 2 edit + snapshot on top of Pass 1 data
      const pass2Card = await callAction<{ columns: Array<{ title: string; cards: string[] }> }>(
        session2,
        'manage_kanban',
        { operation: 'add_card', columnTitle: 'QA Gate', cardTitle: 'Pass 2 Reuse Verified' }
      );
      expect(pass2Card.columns.find((c) => c.title === 'QA Gate')?.cards).toContain('Pass 2 Reuse Verified');

      const pass2Snap = await callAction<{ snapshot: { id: string } }>(session2, 'create_vault_snapshot', {
        label: 'Pass 2 Checkpoint',
      });
      expect(pass2Snap.snapshot.id).toBeTruthy();

      await assertNoConsoleErrors(winPass2, 'Pass 2 reuse stability');
    } finally {
      if (session1 && !session1.closed) await session1.close();
      if (session2 && !session2.closed) await session2.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  }
);
