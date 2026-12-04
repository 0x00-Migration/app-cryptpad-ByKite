import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Express, Request, Response } from 'express';

export interface CryptPadPaths {
  data: string;
  block: string;
  blob: string;
  staging: string;
  pin: string;
  decree: string;
  base: string;
  archive: string;
  task: string;
}

export interface DopameApiContext {
  appDataDir: string;
  runtimeRoot: string;
  getEnv: () => Record<string, any>;
  startedAt: number;
}

export interface VaultBucketStats {
  name: string;
  files: number;
  bytes: number;
}

export interface VaultSnapshotManifest {
  id: string;
  label: string;
  note: string;
  createdAt: string;
  totalFiles: number;
  totalBytes: number;
  sha256: string;
  buckets: Record<string, { files: number; bytes: number }>;
}

export interface WorkspaceBookmark {
  id: string;
  title: string;
  appType: string;
  path: string;
  pinned: boolean;
  updatedAt: string;
}

export interface StarterTemplate {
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

const VAULT_BUCKETS = ['datastore', 'block', 'pins', 'blob', 'data'] as const;

const STARTER_TEMPLATES: StarterTemplate[] = [
  {
    id: 'pad-meeting-notes',
    title: 'Meeting Notes & Action Items',
    appType: 'pad',
    launchPath: '/pad/',
    category: 'Rich Text',
    summary: 'Structured agenda, decisions log, and assigned action items.',
    previewText: [
      'Meeting Notes',
      'Date: ' + new Date().toISOString().slice(0, 10),
      '',
      'Agenda',
      '- Review project milestones and open blockers',
      '- Confirm release checklist and ownership',
      '',
      'Decisions',
      '- Keep all collaborative drafts encrypted in local vault',
      '',
      'Action Items',
      '- [ ] Owner: Finalize spec and share link',
      '- [ ] Owner: Verify export snapshot before handoff',
    ].join('\n'),
  },
  {
    id: 'pad-technical-rfc',
    title: 'Technical Design RFC',
    appType: 'pad',
    launchPath: '/pad/',
    category: 'Rich Text',
    summary: 'Context, goals, architecture trade-offs, and rollout verification.',
    previewText: [
      'Technical Design RFC',
      '',
      '1. Context & Problem Statement',
      'Describe the user workflow and constraints this design addresses.',
      '',
      '2. Proposed Architecture',
      '- Component boundaries and data persistence model',
      '- Failure modes and recovery strategy',
      '',
      '3. Verification Plan',
      '- Unit tests, cold-restart durability, and multi-window sync checks',
    ].join('\n'),
  },
  {
    id: 'pad-weekly-brief',
    title: 'Weekly Team Status Brief',
    appType: 'pad',
    launchPath: '/pad/',
    category: 'Rich Text',
    summary: 'Shipped highlights, next week priorities, and active risks.',
    previewText: [
      'Weekly Status Brief',
      '',
      'Shipped This Week',
      '- Completed core deliverables and regression checks',
      '',
      'Next Week Priorities',
      '- Focus item #1',
      '- Focus item #2',
      '',
      'Risks & Help Needed',
      '- None currently blocking release',
    ].join('\n'),
  },
  {
    id: 'kanban-sprint-board',
    title: 'Sprint Delivery Board',
    appType: 'kanban',
    launchPath: '/kanban/',
    category: 'Kanban',
    summary: 'Backlog, In Progress, Review, and Done columns with starter cards.',
    previewText: 'Columns: Backlog | In Progress | Review | Done',
    kanbanColumns: [
      { title: 'Backlog', cards: ['Draft project charter', 'Audit storage snapshot'] },
      { title: 'In Progress', cards: ['Implement collaborative workflow'] },
      { title: 'Review', cards: ['Verify multi-window realtime sync'] },
      { title: 'Done', cards: ['Initialize encrypted workspace'] },
    ],
  },
  {
    id: 'kanban-bug-triage',
    title: 'Issue & Release Triage',
    appType: 'kanban',
    launchPath: '/kanban/',
    category: 'Kanban',
    summary: 'Track incoming issues from triage through fix verification.',
    previewText: 'Columns: Triage | Investigating | Fixing | Verified',
    kanbanColumns: [
      { title: 'Triage', cards: ['Reproduce reported edge case'] },
      { title: 'Investigating', cards: ['Inspect diagnostics log'] },
      { title: 'Fixing', cards: ['Patch regression and add test'] },
      { title: 'Verified', cards: ['Cold restart check passed'] },
    ],
  },
  {
    id: 'sheet-budget-tracker',
    title: 'Project Budget & SUM Tracker',
    appType: 'sheet',
    launchPath: '/sheet/',
    category: 'Spreadsheet',
    summary: 'Category expense table with ready-to-paste =SUM(B2:B5) formula.',
    previewText: 'Item\tAmount\nInfrastructure\t120\nDesign\t240\nTesting\t85\nTotal\t=SUM(B2:B4)',
    sheetRows: [
      ['Category', 'Planned', 'Actual'],
      ['Infrastructure', '120', '115'],
      ['Design', '240', '230'],
      ['Testing', '85', '85'],
      ['Total', '=SUM(B2:B4)', '=SUM(C2:C4)'],
    ],
  },
  {
    id: 'sheet-kpi-scorecard',
    title: 'Quarterly KPI Scorecard',
    appType: 'sheet',
    launchPath: '/sheet/',
    category: 'Spreadsheet',
    summary: 'Track Q1-Q4 targets with row totals and averages.',
    previewText: 'Metric\tQ1\tQ2\tTotal\nActive Docs\t12\t18\t=SUM(B2:C2)\nSnapshots\t4\t6\t=SUM(B3:C3)',
    sheetRows: [
      ['Metric', 'Q1', 'Q2', 'Total'],
      ['Active Docs', '12', '18', '=SUM(B2:C2)'],
      ['Snapshots', '4', '6', '=SUM(B3:C3)'],
      ['Total', '=SUM(B2:B3)', '=SUM(C2:C3)', '=SUM(D2:D3)'],
    ],
  },
];

function walkDirectoryStats(dir: string): { files: number; bytes: number } {
  if (!fs.existsSync(dir)) return { files: 0, bytes: 0 };
  let files = 0;
  let bytes = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        try {
          const st = fs.statSync(full);
          files++;
          bytes += st.size;
        } catch {
          // ignore transient file disappearances
        }
      }
    }
  }
  return { files, bytes };
}

function copyDirAndHash(
  srcDir: string,
  dstDir: string,
  hasher: crypto.Hash
): { files: number; bytes: number } {
  if (!fs.existsSync(srcDir)) return { files: 0, bytes: 0 };
  fs.mkdirSync(dstDir, { recursive: true });
  let files = 0;
  let bytes = 0;

  const visit = (rel: string) => {
    const absSrc = rel ? path.join(srcDir, rel) : srcDir;
    const entries = fs.readdirSync(absSrc, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name)
    );
    for (const entry of entries) {
      const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
      const from = path.join(srcDir, nextRel);
      const to = path.join(dstDir, nextRel);
      if (entry.isDirectory()) {
        fs.mkdirSync(to, { recursive: true });
        visit(nextRel);
      } else if (entry.isFile()) {
        const buf = fs.readFileSync(from);
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.writeFileSync(to, buf);
        hasher.update(nextRel);
        hasher.update(buf);
        files++;
        bytes += buf.length;
      }
    }
  };

  visit('');
  return { files, bytes };
}

function sanitizeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '');
}

function getSnapshotsRoot(appDataDir: string): string {
  const dir = path.join(appDataDir, 'dopame', 'snapshots');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function getBookmarksFile(appDataDir: string): string {
  const dir = path.join(appDataDir, 'dopame');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, 'bookmarks.json');
}

function readBookmarks(appDataDir: string): WorkspaceBookmark[] {
  const file = getBookmarksFile(appDataDir);
  if (!fs.existsSync(file)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeBookmarks(appDataDir: string, items: WorkspaceBookmark[]): void {
  const file = getBookmarksFile(appDataDir);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(items, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function createVaultSnapshot(
  appDataDir: string,
  label: string,
  note: string
): VaultSnapshotManifest {
  const snapshotsRoot = getSnapshotsRoot(appDataDir);
  const now = new Date();
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const suffix = crypto.randomBytes(3).toString('hex');
  const id = `snap-${stamp}-${suffix}`;
  const snapDir = path.join(snapshotsRoot, id);
  fs.mkdirSync(snapDir, { recursive: true });

  const hasher = crypto.createHash('sha256');
  const buckets: Record<string, { files: number; bytes: number }> = {};
  let totalFiles = 0;
  let totalBytes = 0;

  for (const bucket of VAULT_BUCKETS) {
    const src = path.join(appDataDir, bucket);
    const dst = path.join(snapDir, bucket);
    const stats = copyDirAndHash(src, dst, hasher);
    buckets[bucket] = stats;
    totalFiles += stats.files;
    totalBytes += stats.bytes;
  }

  const manifest: VaultSnapshotManifest = {
    id,
    label: label.trim() || `Vault Snapshot ${now.toISOString().slice(0, 16).replace('T', ' ')}`,
    note: note.trim(),
    createdAt: now.toISOString(),
    totalFiles,
    totalBytes,
    sha256: hasher.digest('hex'),
    buckets,
  };

  fs.writeFileSync(path.join(snapDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  return manifest;
}

function listVaultSnapshots(appDataDir: string): VaultSnapshotManifest[] {
  const snapshotsRoot = getSnapshotsRoot(appDataDir);
  const entries = fs.readdirSync(snapshotsRoot, { withFileTypes: true });
  const manifests: VaultSnapshotManifest[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const manifestPath = path.join(snapshotsRoot, entry.name, 'manifest.json');
    if (!fs.existsSync(manifestPath)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as VaultSnapshotManifest;
      manifests.push(parsed);
    } catch {
      // skip corrupted entry
    }
  }
  manifests.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return manifests;
}

export function registerDopameApi(app: Express, ctx: DopameApiContext): void {
  app.get('/api/dopame/diagnostics', (_req: Request, res: Response) => {
    const env = ctx.getEnv();
    const buckets: VaultBucketStats[] = [];
    let totalFiles = 0;
    let totalBytes = 0;

    for (const name of [...VAULT_BUCKETS, 'tasks']) {
      const st = walkDirectoryStats(path.join(ctx.appDataDir, name));
      buckets.push({ name, files: st.files, bytes: st.bytes });
      totalFiles += st.files;
      totalBytes += st.bytes;
    }

    const snapshots = listVaultSnapshots(ctx.appDataDir);
    const snapshotsBytes = snapshots.reduce((acc, s) => acc + s.totalBytes, 0);

    let wsTotal = 0;
    let wsUnique = 0;
    let activeChannels = 0;
    try {
      if (env?.Server) {
        const stats = env.Server.getSessionStats();
        wsTotal = stats?.total ?? 0;
        wsUnique = stats?.unique ?? 0;
        activeChannels = env.Server.getActiveChannelCount() ?? 0;
      }
    } catch {
      // Server may still be initializing
    }

    const ooVersions = Array.isArray(env?.onlyOffice?.availableVersions)
      ? env.onlyOffice.availableVersions
      : [];

    res.json({
      ok: true,
      app: 'cryptpad',
      version: env?.version || '2026.5.1',
      mode: 'single-process-local',
      uptimeSec: Math.max(0, Math.floor((Date.now() - ctx.startedAt) / 1000)),
      dataRoot: ctx.appDataDir,
      websocket: {
        ready: Boolean(env?.Server),
        path: '/cryptpad_websocket',
        activeConnections: wsTotal,
        uniqueSessions: wsUnique,
        activeChannels,
      },
      storage: {
        totalFiles,
        totalBytes,
        buckets,
        snapshotCount: snapshots.length,
        snapshotsBytes,
      },
      onlyOffice: {
        availableVersions: ooVersions,
        spreadsheetEnabled: ooVersions.length > 0,
      },
      runtime: {
        sameOriginSandbox: env?.httpUnsafeOrigin === env?.httpSafeOrigin,
        x2tConversionAvailable: false,
        externalTelemetryDisabled: true,
      },
    });
  });

  app.get('/api/dopame/snapshots', (_req: Request, res: Response) => {
    const snapshots = listVaultSnapshots(ctx.appDataDir);
    res.json({ ok: true, snapshots });
  });

  app.post('/api/dopame/snapshots', (req: Request, res: Response) => {
    const label = typeof req.body?.label === 'string' ? req.body.label.slice(0, 120) : '';
    const note = typeof req.body?.note === 'string' ? req.body.note.slice(0, 400) : '';
    try {
      const snapshot = createVaultSnapshot(ctx.appDataDir, label, note);
      res.status(201).json({ ok: true, snapshot });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to create snapshot',
      });
    }
  });

  app.post('/api/dopame/snapshots/:id/restore', (req: Request, res: Response) => {
    const id = sanitizeId(req.params.id || '');
    if (!id) {
      return void res.status(400).json({ ok: false, error: 'Invalid snapshot id' });
    }
    const snapDir = path.join(getSnapshotsRoot(ctx.appDataDir), id);
    const manifestPath = path.join(snapDir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) {
      return void res.status(404).json({ ok: false, error: 'Snapshot not found' });
    }

    try {
      // Create an automatic safety backup before restoring.
      const safetyBackup = createVaultSnapshot(
        ctx.appDataDir,
        `Auto-backup before restore (${id.slice(0, 20)})`,
        'Created automatically prior to vault snapshot restore'
      );

      for (const bucket of VAULT_BUCKETS) {
        const src = path.join(snapDir, bucket);
        const dst = path.join(ctx.appDataDir, bucket);
        if (!fs.existsSync(src)) continue;
        fs.rmSync(dst, { recursive: true, force: true });
        fs.mkdirSync(dst, { recursive: true });
        fs.cpSync(src, dst, { recursive: true });
      }

      const env = ctx.getEnv();
      if (env && typeof env.flushCache === 'function') {
        env.flushCache();
      }

      res.json({
        ok: true,
        restoredId: id,
        safetyBackupId: safetyBackup.id,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to restore snapshot',
      });
    }
  });

  app.delete('/api/dopame/snapshots/:id', (req: Request, res: Response) => {
    const id = sanitizeId(req.params.id || '');
    if (!id) {
      return void res.status(400).json({ ok: false, error: 'Invalid snapshot id' });
    }
    const snapDir = path.join(getSnapshotsRoot(ctx.appDataDir), id);
    if (!fs.existsSync(snapDir)) {
      return void res.status(404).json({ ok: false, error: 'Snapshot not found' });
    }
    fs.rmSync(snapDir, { recursive: true, force: true });
    res.json({ ok: true, deletedId: id });
  });

  app.get('/api/dopame/bookmarks', (_req: Request, res: Response) => {
    res.json({ ok: true, bookmarks: readBookmarks(ctx.appDataDir) });
  });

  app.post('/api/dopame/bookmarks', (req: Request, res: Response) => {
    const rawPath = typeof req.body?.path === 'string' ? req.body.path.trim() : '';
    if (!rawPath || !rawPath.startsWith('/')) {
      return void res.status(400).json({ ok: false, error: 'Bookmark path must start with /' });
    }
    const title =
      typeof req.body?.title === 'string' && req.body.title.trim()
        ? req.body.title.trim().slice(0, 140)
        : rawPath.split('#')[0] || 'CryptPad Document';
    const appType =
      typeof req.body?.appType === 'string' && req.body.appType.trim()
        ? req.body.appType.trim().slice(0, 32)
        : rawPath.replace(/^\//, '').split('/')[0] || 'drive';
    const pinned = Boolean(req.body?.pinned);

    const bookmarks = readBookmarks(ctx.appDataDir);
    const existingIdx = bookmarks.findIndex((b) => b.path === rawPath);
    const nowIso = new Date().toISOString();

    let saved: WorkspaceBookmark;
    if (existingIdx >= 0) {
      const prev = bookmarks[existingIdx]!;
      saved = {
        ...prev,
        title,
        appType,
        pinned: req.body?.pinned !== undefined ? pinned : prev.pinned,
        updatedAt: nowIso,
      };
      bookmarks.splice(existingIdx, 1);
      bookmarks.unshift(saved);
    } else {
      saved = {
        id: `bm-${crypto.randomBytes(6).toString('hex')}`,
        title,
        appType,
        path: rawPath,
        pinned,
        updatedAt: nowIso,
      };
      bookmarks.unshift(saved);
    }

    // Keep up to 30 entries (preserving pinned entries first)
    const pinnedList = bookmarks.filter((b) => b.pinned);
    const recentList = bookmarks.filter((b) => !b.pinned).slice(0, 20);
    const next = [...pinnedList, ...recentList];
    writeBookmarks(ctx.appDataDir, next);
    res.status(201).json({ ok: true, bookmark: saved, bookmarks: next });
  });

  app.delete('/api/dopame/bookmarks/:id', (req: Request, res: Response) => {
    const id = sanitizeId(req.params.id || '');
    const bookmarks = readBookmarks(ctx.appDataDir);
    const next = bookmarks.filter((b) => b.id !== id);
    if (next.length === bookmarks.length) {
      return void res.status(404).json({ ok: false, error: 'Bookmark not found' });
    }
    writeBookmarks(ctx.appDataDir, next);
    res.json({ ok: true, deletedId: id, bookmarks: next });
  });

  app.get('/api/dopame/templates', (_req: Request, res: Response) => {
    res.json({ ok: true, templates: STARTER_TEMPLATES });
  });
}
