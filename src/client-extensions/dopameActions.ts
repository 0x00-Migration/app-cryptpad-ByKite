/// <reference types="@acde/api/app" />

export interface DopameCryptPadState {
  href: string;
  path: string;
  pathname: string;
  title: string;
  appType: string;
  loggedIn: boolean;
  username: string;
}

interface AcdeActionResult {
  ok?: boolean;
  output?: unknown;
  error?: { code: string; message: string };
}

interface AcdeActionsModule {
  handle: (name: string, fn: (input: Record<string, any>) => Promise<AcdeActionResult> | AcdeActionResult) => void;
}

interface AcdeOpenModule {
  open?: (
    appId: string,
    request?: Record<string, unknown> | null,
    options?: { parent?: number; modal?: boolean; newWindow?: boolean; size?: readonly [number, number] }
  ) => Promise<unknown>;
  default?: (
    appId: string,
    request?: Record<string, unknown> | null,
    options?: { parent?: number; modal?: boolean; newWindow?: boolean; size?: readonly [number, number] }
  ) => Promise<unknown>;
}

interface AcdeWindowModule {
  on?: (event: string, fn: (payload: any) => void) => void;
  default?: {
    on?: (event: string, fn: (payload: any) => void) => void;
  };
}

const APP_ROUTES: Record<string, string> = {
  home: '/',
  drive: '/drive/',
  pad: '/pad/',
  sheet: '/sheet/',
  kanban: '/kanban/',
  doc: '/doc/',
  presentation: '/presentation/',
  code: '/code/',
  diagram: '/diagram/',
  whiteboard: '/whiteboard/',
  form: '/form/',
  settings: '/settings/',
  register: '/register/',
  login: '/login/',
  profile: '/profile/',
};

export function readCurrentState(): DopameCryptPadState {
  const w = window as unknown as Record<string, any>;
  const bridge = w.__DOPAME_CRYPTPAD__ || {};
  const pathname = window.location.pathname || '/';
  const rawHref = typeof bridge.href === 'string' && bridge.href ? bridge.href : window.location.href;
  let relativePath = pathname + (window.location.search || '') + (window.location.hash || '');
  try {
    const parsed = new URL(rawHref, window.location.origin);
    relativePath = parsed.pathname + parsed.search + parsed.hash;
  } catch {
    // keep fallback
  }

  const seg = pathname.replace(/^\//, '').split('/')[0] || 'home';
  const username =
    (typeof bridge.username === 'string' && bridge.username) ||
    (() => {
      try {
        return window.localStorage.getItem('User_name') || '';
      } catch {
        return '';
      }
    })();
  const loggedIn =
    typeof bridge.loggedIn === 'boolean'
      ? bridge.loggedIn
      : (() => {
          try {
            return Boolean(
              window.localStorage.getItem('Block_hash') ||
                window.localStorage.getItem('User_hash') ||
                window.localStorage.getItem('User_name')
            );
          } catch {
            return false;
          }
        })();

  const title =
    (typeof bridge.title === 'string' && bridge.title.trim()) ||
    document.title.replace(/\s*-\s*CryptPad\s*$/i, '').trim() ||
    seg;

  return {
    href: rawHref,
    path: relativePath,
    pathname,
    title,
    appType: seg,
    loggedIn,
    username,
  };
}

export function resolveNavigationTarget(appOrPath: string): string | null {
  const trimmed = (appOrPath || '').trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/')) {
    return trimmed;
  }
  const lowered = trimmed.toLowerCase();
  if (APP_ROUTES[lowered]) {
    return APP_ROUTES[lowered]!;
  }
  return null;
}

export async function openCryptPadWindow(targetPath?: string): Promise<{ openedVia: string; path: string; window?: number; error?: string }> {
  const state = readCurrentState();
  const resolved = targetPath ? resolveNavigationTarget(targetPath) || '/drive/' : state.path || '/drive/';

  let mod: AcdeOpenModule | null = null;
  try {
    mod = (await import('acde:open')) as unknown as AcdeOpenModule;
  } catch {
    mod = null;
  }

  const openFn = mod?.open || mod?.default;
  if (typeof openFn === 'function') {
    try {
      const res = (await openFn(
        'cryptpad',
        { kind: 'open-path', path: resolved },
        { newWindow: true }
      )) as { window?: number; instance?: number } | undefined;
      return { openedVia: 'acde:open', path: resolved, window: res?.window };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn('[dopame] acde:open failed:', msg);
      return { openedVia: 'error', path: resolved, error: msg };
    }
  }

  const popup = window.open(resolved, '_blank');
  if (popup) {
    return { openedVia: 'window.open', path: resolved };
  }
  return { openedVia: 'blocked', path: resolved };
}

export async function handleIncomingWindowRequests(
  onStatusToast?: (msg: string) => void
): Promise<void> {
  const applyRequest = (req: any) => {
    if (!req || typeof req !== 'object') return;
    if (req.kind === 'open-path' && typeof req.path === 'string' && req.path.startsWith('/')) {
      const current = readCurrentState().path;
      if (current !== req.path) {
        onStatusToast?.(`Opening ${req.path.split('#')[0]}...`);
        window.location.href = req.path;
      }
    }
  };

  try {
    const mod = (await import('acde:window')) as unknown as AcdeWindowModule & { window?: AcdeWindowModule };
    const winApi = mod.default || mod.window || mod;
    if (typeof winApi.on === 'function') {
      winApi.on('request', applyRequest);
    }
  } catch {
    // running outside Dopame shell (e.g. standalone local browser)
  }
}

let rpcSeq = 0;

function callInnerRpc(
  method: string,
  params: Record<string, any>,
  timeoutMs = 5000
): Promise<AcdeActionResult> {
  return new Promise((resolve) => {
    const iframe = document.getElementById('sbox-iframe') as HTMLIFrameElement | null;
    if (!iframe?.contentWindow) {
      resolve({
        error: {
          code: 'EDITOR_NOT_READY',
          message: 'CryptPad sandboxed editor iframe is not mounted on the current page.',
        },
      });
      return;
    }

    const requestId = `rpc-${Date.now()}-${++rpcSeq}`;
    let settled = false;

    const cleanup = () => {
      window.removeEventListener('message', onMessage);
      window.clearTimeout(timer);
    };

    const onMessage = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin) return;
      const msg = ev.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type !== 'DOPAME_RPC_REPLY' || msg.requestId !== requestId) return;
      if (settled) return;
      settled = true;
      cleanup();
      if (msg.ok) {
        resolve({ ok: true, output: msg.output });
      } else {
        resolve({
          error: {
            code: String(msg.error?.code || 'RPC_FAILED'),
            message: String(msg.error?.message || 'Inner editor command failed'),
          },
        });
      }
    };

    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({
        error: {
          code: 'RPC_TIMEOUT',
          message: `Timed out waiting for CryptPad editor response to ${method}.`,
        },
      });
    }, timeoutMs);

    window.addEventListener('message', onMessage);
    iframe.contentWindow.postMessage(
      { type: 'DOPAME_RPC_REQUEST', requestId, method, params },
      window.location.origin
    );
  });
}

export async function registerCryptPadActions(): Promise<void> {
  let actions: AcdeActionsModule | undefined;
  try {
    const mod = (await import('acde:actions')) as unknown as {
      default?: AcdeActionsModule;
      actions?: AcdeActionsModule;
      handle?: AcdeActionsModule['handle'];
    };
    actions = mod.actions || mod.default || (typeof mod.handle === 'function' ? { handle: mod.handle } : undefined);
  } catch {
    return;
  }
  if (!actions || typeof actions.handle !== 'function') {
    return;
  }

  actions.handle('get_workspace_status', async () => {
    const state = readCurrentState();
    const w = window as unknown as Record<string, any>;
    const innerState = w.__DOPAME_INNER_STATE__ || null;
    try {
      const res = await fetch('/api/dopame/diagnostics');
      const diag = await res.json();
      return { ok: true, output: { state, innerState, diagnostics: diag } };
    } catch (err) {
      return {
        ok: true,
        output: { state, innerState, diagnosticsError: err instanceof Error ? err.message : String(err) },
      };
    }
  });

  actions.handle('navigate_app', async (input) => {
    const target = resolveNavigationTarget(String(input?.target || ''));
    if (!target) {
      return {
        error: {
          code: 'INVALID_TARGET',
          message: 'Target must be a CryptPad app name (drive, pad, sheet, kanban, settings, register, login) or a path starting with /.',
        },
      };
    }
    setTimeout(() => {
      window.location.href = target;
    }, 30);
    return { ok: true, output: { navigatedTo: target } };
  });

  actions.handle('open_new_window', async (input) => {
    const requested = typeof input?.path === 'string' && input.path.trim() ? input.path.trim() : undefined;
    const result = await openCryptPadWindow(requested);
    return { ok: true, output: result };
  });

  actions.handle('list_bookmarks', async () => {
    const res = await fetch('/api/dopame/bookmarks');
    const data = await res.json();
    if (!res.ok) {
      return { error: { code: 'BOOKMARKS_FAILED', message: data?.error || 'Failed to read bookmarks' } };
    }
    return { ok: true, output: { bookmarks: data.bookmarks || [] } };
  });

  actions.handle('save_bookmark', async (input) => {
    const current = readCurrentState();
    const targetPath =
      typeof input?.path === 'string' && input.path.startsWith('/') ? input.path : current.path;
    const title =
      typeof input?.title === 'string' && input.title.trim() ? input.title.trim() : current.title;
    const pinned = input?.pinned !== undefined ? Boolean(input.pinned) : true;
    const res = await fetch('/api/dopame/bookmarks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: targetPath, title, appType: current.appType, pinned }),
    });
    const data = await res.json();
    if (!res.ok) {
      return { error: { code: 'SAVE_BOOKMARK_FAILED', message: data?.error || 'Failed to save bookmark' } };
    }
    return { ok: true, output: { bookmark: data.bookmark } };
  });

  actions.handle('list_templates', async (input) => {
    const res = await fetch('/api/dopame/templates');
    const data = await res.json();
    const all = Array.isArray(data?.templates) ? data.templates : [];
    const filter = typeof input?.appType === 'string' ? input.appType.trim().toLowerCase() : '';
    const filtered = filter ? all.filter((t: any) => t.appType === filter) : all;
    return { ok: true, output: { templates: filtered } };
  });

  actions.handle('launch_template', async (input) => {
    const templateId = String(input?.templateId || '').trim();
    const res = await fetch('/api/dopame/templates');
    const data = await res.json();
    const tpl = (data?.templates || []).find((t: any) => t.id === templateId);
    if (!tpl) {
      return { error: { code: 'TEMPLATE_NOT_FOUND', message: `Unknown templateId: ${templateId}` } };
    }
    try {
      window.localStorage.setItem(
        'dopame_staged_template',
        JSON.stringify({ ...tpl, stagedAt: Date.now() })
      );
    } catch {
      // ignore storage errors
    }
    if (input?.navigate !== false) {
      setTimeout(() => {
        window.location.href = tpl.launchPath;
      }, 30);
    }
    return { ok: true, output: { template: tpl, launchedPath: tpl.launchPath } };
  });

  actions.handle('create_vault_snapshot', async (input) => {
    const label = typeof input?.label === 'string' ? input.label : '';
    const note = typeof input?.note === 'string' ? input.note : '';
    const res = await fetch('/api/dopame/snapshots', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label, note }),
    });
    const data = await res.json();
    if (!res.ok) {
      return { error: { code: 'SNAPSHOT_CREATE_FAILED', message: data?.error || 'Failed to create snapshot' } };
    }
    return { ok: true, output: { snapshot: data.snapshot } };
  });

  actions.handle('list_vault_snapshots', async () => {
    const res = await fetch('/api/dopame/snapshots');
    const data = await res.json();
    if (!res.ok) {
      return { error: { code: 'SNAPSHOT_LIST_FAILED', message: data?.error || 'Failed to list snapshots' } };
    }
    return { ok: true, output: { snapshots: data.snapshots || [] } };
  });

  actions.handle('inspect_diagnostics', async () => {
    const res = await fetch('/api/dopame/diagnostics');
    const data = await res.json();
    if (!res.ok) {
      return { error: { code: 'DIAGNOSTICS_FAILED', message: 'Failed to inspect diagnostics' } };
    }
    return { ok: true, output: data };
  });

  actions.handle('edit_rich_text', async (input) => {
    const hasHeading = typeof input?.heading === 'string' && input.heading.trim().length > 0;
    const hasText = typeof input?.text === 'string' && input.text.trim().length > 0;
    const hasBold = typeof input?.boldText === 'string' && input.boldText.trim().length > 0;
    const hasList = Array.isArray(input?.bulletItems) && input.bulletItems.some((x: unknown) => String(x || '').trim().length > 0);
    if (!hasHeading && !hasText && !hasBold && !hasList) {
      return {
        error: {
          code: 'EMPTY_CONTENT',
          message: 'Provide at least one of heading, text, boldText, or bulletItems.',
        },
      };
    }
    return callInnerRpc('edit_rich_text', input || {});
  });

  actions.handle('manage_kanban', async (input) => {
    const operation = String(input?.operation || '').trim();
    if (operation !== 'add_column' && operation !== 'add_card' && operation !== 'move_card') {
      return {
        error: {
          code: 'INVALID_OPERATION',
          message: 'operation must be add_column, add_card, or move_card.',
        },
      };
    }
    return callInnerRpc('manage_kanban', input || {});
  });

  actions.handle('restore_vault_snapshot', async (input) => {
    const snapshotId = String(input?.snapshotId || '').trim();
    if (!snapshotId) {
      return {
        error: {
          code: 'INVALID_SNAPSHOT_ID',
          message: 'snapshotId is required.',
        },
      };
    }
    const res = await fetch(`/api/dopame/snapshots/${encodeURIComponent(snapshotId)}/restore`, {
      method: 'POST',
    });
    const data = await res.json();
    if (!res.ok) {
      return {
        error: {
          code: 'SNAPSHOT_RESTORE_FAILED',
          message: data?.error || 'Failed to restore vault snapshot',
        },
      };
    }
    return { ok: true, output: data };
  });
}
