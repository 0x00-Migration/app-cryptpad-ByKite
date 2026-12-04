import { openCryptPadWindow, readCurrentState } from './dopameActions';

type DrawerTab = 'switcher' | 'templates' | 'snapshots' | 'diagnostics' | null;

interface BookmarkItem {
  id: string;
  title: string;
  appType: string;
  path: string;
  pinned: boolean;
  updatedAt: string;
}

interface SnapshotItem {
  id: string;
  label: string;
  note: string;
  createdAt: string;
  totalFiles: number;
  totalBytes: number;
  sha256: string;
}

interface TemplateItem {
  id: string;
  title: string;
  appType: 'pad' | 'kanban' | 'sheet';
  launchPath: string;
  category: string;
  summary: string;
  previewText: string;
  kanbanColumns?: Array<{ title: string; cards: string[] }>;
  sheetRows?: string[][];
}

interface DiagnosticsPayload {
  version: string;
  mode: string;
  uptimeSec: number;
  dataRoot: string;
  websocket: {
    ready: boolean;
    path: string;
    activeConnections: number;
    uniqueSessions: number;
    activeChannels: number;
  };
  storage: {
    totalFiles: number;
    totalBytes: number;
    buckets: Array<{ name: string; files: number; bytes: number }>;
    snapshotCount: number;
    snapshotsBytes: number;
  };
  onlyOffice: {
    availableVersions: string[];
    spreadsheetEnabled: boolean;
  };
  runtime: {
    sameOriginSandbox: boolean;
    x2tConversionAvailable: boolean;
    externalTelemetryDisabled: boolean;
  };
}

const ICONS = {
  shield: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>`,
  drive: `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z"/></svg>`,
  pad: `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/></svg>`,
  sheet: `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="3" y1="15" x2="21" y2="15"/><line x1="9" y1="3" x2="9" y2="21"/></svg>`,
  kanban: `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="5" height="18" rx="1"/><rect x="10" y="3" width="5" height="12" rx="1"/><rect x="17" y="3" width="4" height="15" rx="1"/></svg>`,
  window: `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><path d="M12 12v5"/><path d="M9.5 14.5h5"/></svg>`,
  templates: `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/></svg>`,
  backup: `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`,
  activity: `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>`,
  bookmark: `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>`,
  close: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`,
};

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function escapeHtml(text: string): string {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export class DopameCryptPadHub {
  private rootEl: HTMLElement;
  private drawerBackdropEl: HTMLElement;
  private drawerPanelEl: HTMLElement;
  private drawerBodyEl: HTMLElement;
  private drawerTitleEl: HTMLElement;
  private toastEl: HTMLElement;
  private activeTab: DrawerTab = null;
  private toastTimer: number | undefined;
  private stagedBannerEl: HTMLElement | null = null;
  private innerStatusEl: HTMLElement | null = null;

  constructor() {
    this.rootEl = document.createElement('header');
    this.rootEl.id = 'dopame-cp-bar';
    this.rootEl.className = 'dcp-bar';
    this.rootEl.setAttribute('role', 'banner');
    this.rootEl.setAttribute('aria-label', 'CryptPad Dopame Workbench');

    this.drawerBackdropEl = document.createElement('div');
    this.drawerBackdropEl.className = 'dcp-backdrop';
    this.drawerBackdropEl.hidden = true;
    this.drawerBackdropEl.addEventListener('click', () => this.closeDrawer());

    this.drawerPanelEl = document.createElement('aside');
    this.drawerPanelEl.id = 'dopame-cp-drawer';
    this.drawerPanelEl.className = 'dcp-drawer';
    this.drawerPanelEl.setAttribute('role', 'dialog');
    this.drawerPanelEl.setAttribute('aria-modal', 'true');
    this.drawerPanelEl.setAttribute('aria-labelledby', 'dcp-drawer-title');
    this.drawerPanelEl.hidden = true;

    const drawerHeader = document.createElement('div');
    drawerHeader.className = 'dcp-drawer-header';

    this.drawerTitleEl = document.createElement('h2');
    this.drawerTitleEl.id = 'dcp-drawer-title';
    this.drawerTitleEl.className = 'dcp-drawer-title';

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'dcp-icon-btn';
    closeBtn.setAttribute('aria-label', 'Close workbench drawer');
    closeBtn.innerHTML = ICONS.close;
    closeBtn.addEventListener('click', () => this.closeDrawer());

    drawerHeader.append(this.drawerTitleEl, closeBtn);

    this.drawerBodyEl = document.createElement('div');
    this.drawerBodyEl.className = 'dcp-drawer-body';

    this.drawerPanelEl.append(drawerHeader, this.drawerBodyEl);

    this.toastEl = document.createElement('div');
    this.toastEl.id = 'dopame-cp-toast';
    this.toastEl.className = 'dcp-toast';
    this.toastEl.setAttribute('role', 'status');
    this.toastEl.setAttribute('aria-live', 'polite');
    this.toastEl.hidden = true;
  }

  public mount(): void {
    if (document.getElementById('dopame-cp-bar')) return;

    document.body.classList.add('dopame-shell-active');
    this.renderTopBar();
    document.body.prepend(this.rootEl);
    document.body.append(this.drawerBackdropEl, this.drawerPanelEl, this.toastEl);

    this.syncTheme();
    window.setInterval(() => this.syncTheme(), 1200);

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.activeTab) {
        this.closeDrawer();
      }
    });

    this.maybeShowStagedTemplateBanner();
  }

  public showToast(message: string): void {
    this.toastEl.textContent = message;
    this.toastEl.hidden = false;
    if (this.toastTimer) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.hidden = true;
    }, 3200);
  }

  public updateInnerStatus(payload: Record<string, any>): void {
    if (!this.innerStatusEl) return;
    const parts: string[] = [];
    if (typeof payload.saveStatus === 'string' && payload.saveStatus.trim()) {
      parts.push(payload.saveStatus.trim());
    }
    if (typeof payload.username === 'string' && payload.username.trim()) {
      parts.push(payload.username.trim());
    }
    if (typeof payload.driveItemCount === 'number') {
      parts.push(`${payload.driveItemCount} files`);
    } else if (Array.isArray(payload.kanbanColumns) && payload.kanbanColumns.length > 0) {
      const cardTotal = payload.kanbanColumns.reduce(
        (acc: number, c: any) => acc + (Array.isArray(c.cards) ? c.cards.length : 0),
        0
      );
      parts.push(`${payload.kanbanColumns.length} cols · ${cardTotal} cards`);
    }
    const text = parts.join(' · ');
    this.innerStatusEl.textContent = text;
    this.innerStatusEl.hidden = !text;
  }

  private syncTheme(): void {
    let dark = false;
    try {
      const stored = window.localStorage.getItem('CRYPTPAD_STORE|colortheme');
      if (stored === 'dark' || stored === '"dark"') {
        dark = true;
      } else if (!stored && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
        dark = true;
      }
    } catch {
      // ignore storage errors
    }
    const mode = dark ? 'dark' : 'light';
    this.rootEl.dataset.theme = mode;
    this.drawerPanelEl.dataset.theme = mode;
    this.toastEl.dataset.theme = mode;
    if (this.stagedBannerEl) this.stagedBannerEl.dataset.theme = mode;
  }

  private renderTopBar(): void {
    const pathname = window.location.pathname || '/';
    const isActive = (prefix: string) => pathname === prefix || pathname.startsWith(prefix);

    this.rootEl.innerHTML = `
      <div class="dcp-bar-left">
        <a class="dcp-brand" href="/drive/" aria-label="CryptPad Drive Home">
          <span class="dcp-brand-icon">${ICONS.shield}</span>
          <span class="dcp-brand-text">CryptPad</span>
        </a>
        <nav class="dcp-nav" aria-label="Workspace Apps">
          <a class="dcp-nav-link ${isActive('/drive') ? 'is-active' : ''}" href="/drive/" aria-label="Open Drive">
            ${ICONS.drive}<span>Drive</span>
          </a>
          <a class="dcp-nav-link ${isActive('/pad') ? 'is-active' : ''}" href="/pad/" aria-label="New Rich Text Document">
            ${ICONS.pad}<span>Rich Text</span>
          </a>
          <a class="dcp-nav-link ${isActive('/sheet') ? 'is-active' : ''}" href="/sheet/" aria-label="New Spreadsheet">
            ${ICONS.sheet}<span>Sheet</span>
          </a>
          <a class="dcp-nav-link ${isActive('/kanban') ? 'is-active' : ''}" href="/kanban/" aria-label="New Kanban Board">
            ${ICONS.kanban}<span>Kanban</span>
          </a>
        </nav>
      </div>
      <div class="dcp-bar-right" role="toolbar" aria-label="Workbench Tools">
        <span class="dcp-live-status" id="dcp-live-status" role="status" aria-label="Active Document Sync Status" hidden></span>
        <button type="button" class="dcp-tool-btn" data-action="switcher" aria-label="Workspace Switcher and Bookmarks">
          ${ICONS.bookmark}<span class="dcp-tool-label">Docs</span>
        </button>
        <button type="button" class="dcp-tool-btn" data-action="templates" aria-label="Document Starter Templates">
          ${ICONS.templates}<span class="dcp-tool-label">Templates</span>
        </button>
        <button type="button" class="dcp-tool-btn" data-action="snapshots" aria-label="Local Vault Backups">
          ${ICONS.backup}<span class="dcp-tool-label">Vault Backup</span>
        </button>
        <button type="button" class="dcp-tool-btn" data-action="diagnostics" aria-label="Storage and Sync Diagnostics">
          ${ICONS.activity}<span class="dcp-tool-label">Health</span>
        </button>
        <button type="button" class="dcp-tool-btn dcp-tool-btn--primary" data-action="new-window" aria-label="Open Current Document in New Window">
          ${ICONS.window}<span class="dcp-tool-label">New Window</span>
        </button>
      </div>
    `;

    this.innerStatusEl = this.rootEl.querySelector<HTMLElement>('#dcp-live-status');
    this.rootEl.querySelectorAll<HTMLButtonElement>('button[data-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const action = btn.dataset.action;
        if (action === 'new-window') {
          void this.handleNewWindow();
        } else if (
          action === 'switcher' ||
          action === 'templates' ||
          action === 'snapshots' ||
          action === 'diagnostics'
        ) {
          this.toggleDrawer(action);
        }
      });
    });
  }

  private async handleNewWindow(): Promise<void> {
    const res = await openCryptPadWindow();
    if (res.openedVia === 'acde:open' || res.openedVia === 'window.open') {
      this.showToast(`Opened ${res.path.split('#')[0]} in a new window`);
    } else if (res.error) {
      this.showToast('Second window requires a Dopame Desktop session');
    } else {
      this.showToast('Unable to open a second window in this browser context');
    }
  }

  public toggleDrawer(tab: Exclude<DrawerTab, null>): void {
    if (this.activeTab === tab) {
      this.closeDrawer();
      return;
    }
    this.activeTab = tab;
    this.drawerBackdropEl.hidden = false;
    this.drawerPanelEl.hidden = false;
    this.innerStatusEl = this.rootEl.querySelector<HTMLElement>('#dcp-live-status');
    this.rootEl.querySelectorAll<HTMLButtonElement>('button[data-action]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.action === tab);
    });

    if (tab === 'switcher') {
      this.drawerTitleEl.textContent = 'Bookmarks & Multi-Window Switcher';
      void this.renderSwitcherTab();
    } else if (tab === 'templates') {
      this.drawerTitleEl.textContent = 'Document Starter Templates';
      void this.renderTemplatesTab();
    } else if (tab === 'snapshots') {
      this.drawerTitleEl.textContent = 'Local Encrypted Vault Backups';
      void this.renderSnapshotsTab();
    } else if (tab === 'diagnostics') {
      this.drawerTitleEl.textContent = 'Storage & Live Sync Diagnostics';
      void this.renderDiagnosticsTab();
    }
  }

  public closeDrawer(): void {
    this.activeTab = null;
    this.drawerBackdropEl.hidden = true;
    this.drawerPanelEl.hidden = true;
    this.innerStatusEl = this.rootEl.querySelector<HTMLElement>('#dcp-live-status');
    this.rootEl.querySelectorAll<HTMLButtonElement>('button[data-action]').forEach((btn) => {
      btn.classList.remove('is-active');
    });
  }

  private async renderSwitcherTab(): Promise<void> {
    this.drawerBodyEl.innerHTML = `<p class="dcp-muted">Loading workspace bookmarks...</p>`;
    const current = readCurrentState();
    let bookmarks: BookmarkItem[] = [];
    try {
      const res = await fetch('/api/dopame/bookmarks');
      const data = await res.json();
      bookmarks = Array.isArray(data.bookmarks) ? data.bookmarks : [];
    } catch {
      // keep empty
    }

    const canPinCurrent = current.path && current.path.length > 1;
    const rowsHtml =
      bookmarks.length === 0
        ? `<div class="dcp-empty">No pinned or recent documents yet. Open any document or pin this view below.</div>`
        : bookmarks
            .map(
              (bm) => `
          <div class="dcp-card" data-bookmark-id="${escapeHtml(bm.id)}">
            <div class="dcp-card-head">
              <div class="dcp-card-title">${escapeHtml(bm.title)}</div>
              <span class="dcp-badge">${escapeHtml(bm.appType)}</span>
            </div>
            <div class="dcp-card-meta">${escapeHtml(bm.path.split('#')[0] || bm.path)} · ${escapeHtml(bm.updatedAt.slice(0, 16).replace('T', ' '))}</div>
            <div class="dcp-card-actions">
              <a class="dcp-btn dcp-btn--secondary" href="${escapeHtml(bm.path)}">Open Here</a>
              <button type="button" class="dcp-btn dcp-btn--primary" data-open-win="${escapeHtml(bm.path)}">New Window</button>
              <button type="button" class="dcp-btn dcp-btn--ghost" data-del-bm="${escapeHtml(bm.id)}" aria-label="Remove bookmark ${escapeHtml(bm.title)}">Remove</button>
            </div>
          </div>`
            )
            .join('');

    this.drawerBodyEl.innerHTML = `
      <div class="dcp-section">
        <div class="dcp-section-label">Current View</div>
        <div class="dcp-card">
          <div class="dcp-card-head">
            <div class="dcp-card-title">${escapeHtml(current.title || current.pathname)}</div>
            <span class="dcp-badge">${escapeHtml(current.appType)}</span>
          </div>
          <div class="dcp-card-meta">${current.loggedIn ? `Signed in as ${escapeHtml(current.username || 'Account')}` : 'Guest / Not signed in'}</div>
          <div class="dcp-card-actions">
            <button type="button" class="dcp-btn dcp-btn--primary" id="dcp-pin-current" ${canPinCurrent ? '' : 'disabled'}>Pin Current Page</button>
            <button type="button" class="dcp-btn dcp-btn--secondary" id="dcp-pop-current">Open in 2nd Window</button>
          </div>
        </div>
      </div>
      <div class="dcp-section">
        <div class="dcp-section-label">Pinned & Recent Documents (${bookmarks.length})</div>
        <div class="dcp-stack">${rowsHtml}</div>
      </div>
    `;

    this.drawerBodyEl.querySelector('#dcp-pin-current')?.addEventListener('click', async () => {
      const latest = readCurrentState();
      const res = await fetch('/api/dopame/bookmarks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          path: latest.path,
          title: latest.title || latest.pathname,
          appType: latest.appType,
          pinned: true,
        }),
      });
      if (res.ok) {
        this.showToast(`Pinned "${latest.title || latest.pathname}"`);
        await this.renderSwitcherTab();
      }
    });

    this.drawerBodyEl.querySelector('#dcp-pop-current')?.addEventListener('click', () => {
      void this.handleNewWindow();
    });

    this.drawerBodyEl.querySelectorAll<HTMLButtonElement>('[data-open-win]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const p = btn.dataset.openWin;
        if (!p) return;
        await openCryptPadWindow(p);
        this.showToast('Opened document in new window');
      });
    });

    this.drawerBodyEl.querySelectorAll<HTMLButtonElement>('[data-del-bm]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.delBm;
        if (!id) return;
        await fetch(`/api/dopame/bookmarks/${encodeURIComponent(id)}`, { method: 'DELETE' });
        await this.renderSwitcherTab();
      });
    });
  }

  private async renderTemplatesTab(): Promise<void> {
    this.drawerBodyEl.innerHTML = `<p class="dcp-muted">Loading starter templates...</p>`;
    let templates: TemplateItem[] = [];
    try {
      const res = await fetch('/api/dopame/templates');
      const data = await res.json();
      templates = Array.isArray(data.templates) ? data.templates : [];
    } catch {
      // keep empty
    }

    const cards = templates
      .map(
        (tpl) => `
      <div class="dcp-card" data-template-id="${escapeHtml(tpl.id)}">
        <div class="dcp-card-head">
          <div class="dcp-card-title">${escapeHtml(tpl.title)}</div>
          <span class="dcp-badge">${escapeHtml(tpl.category)}</span>
        </div>
        <p class="dcp-card-desc">${escapeHtml(tpl.summary)}</p>
        <pre class="dcp-code-preview">${escapeHtml(tpl.previewText)}</pre>
        <div class="dcp-card-actions">
          <button type="button" class="dcp-btn dcp-btn--primary" data-launch-tpl="${escapeHtml(tpl.id)}">Launch ${escapeHtml(tpl.category)}</button>
          <button type="button" class="dcp-btn dcp-btn--secondary" data-copy-tpl="${escapeHtml(tpl.id)}">Copy Starter Text</button>
        </div>
      </div>`
      )
      .join('');

    this.drawerBodyEl.innerHTML = `
      <p class="dcp-intro">Choose a structured starter template to launch a new Rich Text document, Kanban board, or Spreadsheet with starter content staged for one-click copy.</p>
      <div class="dcp-stack">${cards}</div>
    `;

    this.drawerBodyEl.querySelectorAll<HTMLButtonElement>('[data-launch-tpl]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tpl = templates.find((t) => t.id === btn.dataset.launchTpl);
        if (!tpl) return;
        try {
          window.localStorage.setItem(
            'dopame_staged_template',
            JSON.stringify({ ...tpl, stagedAt: Date.now() })
          );
        } catch {
          // ignore
        }
        window.location.href = tpl.launchPath;
      });
    });

    this.drawerBodyEl.querySelectorAll<HTMLButtonElement>('[data-copy-tpl]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const tpl = templates.find((t) => t.id === btn.dataset.copyTpl);
        if (!tpl) return;
        try {
          await navigator.clipboard.writeText(tpl.previewText);
          this.showToast(`Copied "${tpl.title}" starter content`);
        } catch {
          this.showToast('Clipboard copy unavailable; open Launch to view staged guide');
        }
      });
    });
  }

  private async renderSnapshotsTab(): Promise<void> {
    this.drawerBodyEl.innerHTML = `<p class="dcp-muted">Loading local vault snapshots...</p>`;
    let snapshots: SnapshotItem[] = [];
    try {
      const res = await fetch('/api/dopame/snapshots');
      const data = await res.json();
      snapshots = Array.isArray(data.snapshots) ? data.snapshots : [];
    } catch {
      // keep empty
    }

    const listHtml =
      snapshots.length === 0
        ? `<div class="dcp-empty">No vault snapshots yet. Create one before major edits to save a SHA-256 verified point-in-time backup inside local app data.</div>`
        : snapshots
            .map(
              (snap) => `
          <div class="dcp-card" data-snapshot-id="${escapeHtml(snap.id)}">
            <div class="dcp-card-head">
              <div class="dcp-card-title">${escapeHtml(snap.label)}</div>
              <span class="dcp-badge">${escapeHtml(formatBytes(snap.totalBytes))}</span>
            </div>
            <div class="dcp-card-meta">${escapeHtml(snap.createdAt.slice(0, 19).replace('T', ' '))} · ${snap.totalFiles} files · SHA-256 ${escapeHtml(snap.sha256.slice(0, 12))}</div>
            ${snap.note ? `<p class="dcp-card-desc">${escapeHtml(snap.note)}</p>` : ''}
            <div class="dcp-card-actions">
              <button type="button" class="dcp-btn dcp-btn--secondary" data-restore-snap="${escapeHtml(snap.id)}">Restore Vault</button>
              <button type="button" class="dcp-btn dcp-btn--danger" data-delete-snap="${escapeHtml(snap.id)}">Delete</button>
            </div>
          </div>`
            )
            .join('');

    this.drawerBodyEl.innerHTML = `
      <form class="dcp-form" id="dcp-snap-form">
        <label class="dcp-field">
          <span>Snapshot Label</span>
          <input type="text" id="dcp-snap-label" placeholder="e.g. Pre-release checkpoint" maxlength="120" />
        </label>
        <label class="dcp-field">
          <span>Optional Note</span>
          <input type="text" id="dcp-snap-note" placeholder="What changed in this workspace?" maxlength="300" />
        </label>
        <button type="submit" class="dcp-btn dcp-btn--primary" id="dcp-snap-submit">Create Encrypted Vault Snapshot</button>
      </form>
      <div class="dcp-section">
        <div class="dcp-section-label">Saved Snapshots (${snapshots.length})</div>
        <div class="dcp-stack">${listHtml}</div>
      </div>
    `;

    const form = this.drawerBodyEl.querySelector<HTMLFormElement>('#dcp-snap-form');
    form?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const labelInput = this.drawerBodyEl.querySelector<HTMLInputElement>('#dcp-snap-label');
      const noteInput = this.drawerBodyEl.querySelector<HTMLInputElement>('#dcp-snap-note');
      const res = await fetch('/api/dopame/snapshots', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          label: labelInput?.value || '',
          note: noteInput?.value || '',
        }),
      });
      if (res.ok) {
        this.showToast('Encrypted vault snapshot created');
        await this.renderSnapshotsTab();
      } else {
        this.showToast('Failed to create vault snapshot');
      }
    });

    this.drawerBodyEl.querySelectorAll<HTMLButtonElement>('[data-restore-snap]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.restoreSnap;
        if (!id) return;
        const res = await fetch(`/api/dopame/snapshots/${encodeURIComponent(id)}/restore`, {
          method: 'POST',
        });
        if (res.ok) {
          this.showToast('Vault restored (auto safety backup saved). Reloading...');
          window.setTimeout(() => window.location.reload(), 600);
        } else {
          this.showToast('Vault restore failed');
        }
      });
    });

    this.drawerBodyEl.querySelectorAll<HTMLButtonElement>('[data-delete-snap]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.deleteSnap;
        if (!id) return;
        const res = await fetch(`/api/dopame/snapshots/${encodeURIComponent(id)}`, {
          method: 'DELETE',
        });
        if (res.ok) {
          this.showToast('Snapshot deleted');
          await this.renderSnapshotsTab();
        }
      });
    });
  }

  private async renderDiagnosticsTab(): Promise<void> {
    this.drawerBodyEl.innerHTML = `<p class="dcp-muted">Inspecting local CryptPad backend...</p>`;
    try {
      const res = await fetch('/api/dopame/diagnostics');
      const d = (await res.json()) as DiagnosticsPayload;
      const bucketRows = (d.storage?.buckets || [])
        .map(
          (b) => `
          <tr>
            <td><code>${escapeHtml(b.name)}</code></td>
            <td class="dcp-num">${b.files}</td>
            <td class="dcp-num">${escapeHtml(formatBytes(b.bytes))}</td>
          </tr>`
        )
        .join('');

      this.drawerBodyEl.innerHTML = `
        <div class="dcp-kpi-grid">
          <div class="dcp-kpi">
            <span class="dcp-kpi-label">Realtime WS</span>
            <strong class="dcp-kpi-val">${d.websocket.ready ? 'Connected' : 'Starting'}</strong>
            <span class="dcp-kpi-sub">${d.websocket.activeConnections} conn · ${d.websocket.activeChannels} ch</span>
          </div>
          <div class="dcp-kpi">
            <span class="dcp-kpi-label">Vault Storage</span>
            <strong class="dcp-kpi-val">${escapeHtml(formatBytes(d.storage.totalBytes))}</strong>
            <span class="dcp-kpi-sub">${d.storage.totalFiles} encrypted files</span>
          </div>
          <div class="dcp-kpi">
            <span class="dcp-kpi-label">OnlyOffice Engine</span>
            <strong class="dcp-kpi-val">${d.onlyOffice.spreadsheetEnabled ? escapeHtml(d.onlyOffice.availableVersions.join(', ')) : 'Missing'}</strong>
            <span class="dcp-kpi-sub">Sheets / Docs / Slides</span>
          </div>
          <div class="dcp-kpi">
            <span class="dcp-kpi-label">Snapshots</span>
            <strong class="dcp-kpi-val">${d.storage.snapshotCount}</strong>
            <span class="dcp-kpi-sub">${escapeHtml(formatBytes(d.storage.snapshotsBytes))}</span>
          </div>
        </div>
        <div class="dcp-section">
          <div class="dcp-section-label">Storage Breakdown (ACDE_APP_DATA)</div>
          <table class="dcp-table">
            <thead>
              <tr><th>Directory</th><th class="dcp-num">Files</th><th class="dcp-num">Size</th></tr>
            </thead>
            <tbody>${bucketRows}</tbody>
          </table>
        </div>
        <div class="dcp-section">
          <div class="dcp-section-label">Local Dopame OS Runtime Notes</div>
          <ul class="dcp-notes">
            <li>Mode: <strong>Single-process local server</strong> (CryptPad ${escapeHtml(d.version)}, uptime ${d.uptimeSec}s)</li>
            <li>Same-origin sandbox (<code>http://acde.local</code>): active for local WebView compatibility</li>
            <li>External telemetry &amp; version pings: <strong>disabled</strong></li>
            <li>Office format conversion (<code>x2t</code> WASM): unavailable without <code>SharedArrayBuffer</code>; use native <code>.bin</code> import/export</li>
          </ul>
          <button type="button" class="dcp-btn dcp-btn--secondary" id="dcp-diag-refresh">Refresh Diagnostics</button>
        </div>
      `;

      this.drawerBodyEl.querySelector('#dcp-diag-refresh')?.addEventListener('click', () => {
        void this.renderDiagnosticsTab();
      });
    } catch {
      this.drawerBodyEl.innerHTML = `<div class="dcp-empty">Unable to reach /api/dopame/diagnostics.</div>`;
    }
  }

  public dismissStagedBanner(): void {
    try {
      window.localStorage.removeItem('dopame_staged_template');
    } catch {
      // ignore
    }
    this.stagedBannerEl?.remove();
    this.stagedBannerEl = null;
  }

  private maybeShowStagedTemplateBanner(): void {
    let raw: string | null = null;
    try {
      raw = window.localStorage.getItem('dopame_staged_template');
    } catch {
      return;
    }
    if (!raw) return;
    let tpl: (TemplateItem & { stagedAt?: number }) | null = null;
    try {
      tpl = JSON.parse(raw) as TemplateItem & { stagedAt?: number };
    } catch {
      return;
    }
    if (tpl?.stagedAt && Date.now() - tpl.stagedAt > 5 * 60 * 1000) {
      try {
        window.localStorage.removeItem('dopame_staged_template');
      } catch {
        // ignore
      }
      return;
    }
    if (!tpl || !window.location.pathname.startsWith(tpl.launchPath)) return;

    const banner = document.createElement('div');
    banner.id = 'dopame-cp-template-banner';
    banner.className = 'dcp-staged-banner';
    banner.setAttribute('role', 'region');
    banner.setAttribute('aria-label', 'Staged Starter Template');
    const canInsert = tpl.appType === 'pad' || tpl.appType === 'kanban';
    const insertLabel = tpl.appType === 'kanban' ? 'Insert into Board' : 'Insert into Document';
    banner.innerHTML = `
      <div class="dcp-staged-head">
        <strong>Template Ready: ${escapeHtml(tpl.title)}</strong>
        <div class="dcp-staged-actions">
          ${canInsert ? `<button type="button" class="dcp-btn dcp-btn--primary" id="dcp-staged-insert">${insertLabel}</button>` : ''}
          <button type="button" class="dcp-btn ${canInsert ? 'dcp-btn--secondary' : 'dcp-btn--primary'}" id="dcp-staged-copy">Copy Starter Text</button>
          <button type="button" class="dcp-btn dcp-btn--ghost" id="dcp-staged-dismiss">Dismiss</button>
        </div>
      </div>
      <pre class="dcp-code-preview">${escapeHtml(tpl.previewText)}</pre>
    `;
    this.stagedBannerEl = banner;
    document.body.append(banner);
    this.syncTheme();

    banner.querySelector('#dcp-staged-insert')?.addEventListener('click', () => {
      const iframe = document.getElementById('sbox-iframe') as HTMLIFrameElement | null;
      if (iframe?.contentWindow) {
        iframe.contentWindow.postMessage(
          { type: 'DOPAME_APPLY_TEMPLATE', template: tpl },
          window.location.origin
        );
        try {
          window.localStorage.removeItem('dopame_staged_template');
        } catch {
          // ignore
        }
      } else {
        this.showToast('Editor is still loading; please wait a moment and try again');
      }
    });

    banner.querySelector('#dcp-staged-copy')?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(tpl!.previewText);
        this.showToast(`Copied "${tpl!.title}" to clipboard — paste into editor`);
      } catch {
        this.showToast('Copy blocked; select the starter text above directly');
      }
    });

    banner.querySelector('#dcp-staged-dismiss')?.addEventListener('click', () => {
      try {
        window.localStorage.removeItem('dopame_staged_template');
      } catch {
        // ignore
      }
      banner.remove();
      this.stagedBannerEl = null;
    });
  }
}
