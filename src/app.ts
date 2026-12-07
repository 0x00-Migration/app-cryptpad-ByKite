import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import Express from 'express';
import bodyParser from 'body-parser';
import cookieParser from 'cookie-parser';
import gzipStatic from 'connect-gzip-static';
import nThen from 'nthen';
import { registerDopameApi } from './dopame-api';

// Static imports from our prepared CryptPad runtime lib so Bun bundles all
// server modules directly into `.acde/backend/src/server.js`.
import loadConfig from '../.dopame-build/lib/load-config.js';
import Environment from '../.dopame-build/lib/env.js';
import Default from '../.dopame-build/lib/defaults.js';
import Logger from '../.dopame-build/lib/log.js';
import Util from '../.dopame-build/lib/common-util.js';
import AuthCommands from '../.dopame-build/lib/http-commands.js';
import MFA from '../.dopame-build/lib/storage/mfa.js';
import Sessions from '../.dopame-build/lib/storage/sessions.js';
import BlobStore from '../.dopame-build/lib/storage/blob.js';
import BlockStore from '../.dopame-build/lib/storage/block.js';
import CPCrypto from '../.dopame-build/lib/crypto.js';
import ApiServer from '../.dopame-build/lib/api.js';
import Quota from '../.dopame-build/lib/commands/quota.js';

export interface CreateCryptPadServerOptions {
  port?: number;
  host?: string;
  appDataDir?: string;
  runtimeRoot?: string;
  defaultOrigin?: string;
}

export interface CryptPadServerHandle {
  app: Express.Express;
  server: http.Server;
  env: Record<string, any>;
  port: number;
  close: () => Promise<void>;
}

const EXEMPT_OFFICE_CSP = [
  /^\/common\/onlyoffice\/.*\.html.*/,
  /^\/common\/onlyoffice\/dist\/.*\/sdkjs\/common\/spell\/spell\/spell\.js.*/,
  /^\/(sheet|presentation|doc)\/inner\.html.*/,
  /^\/unsafeiframe\/inner\.html.*$/,
];

function ensureStorageDirs(appDataDir: string): void {
  for (const sub of [
    'datastore',
    'block',
    'blob',
    'blobstage',
    'pins',
    'data',
    'data/archive',
    'data/logs',
    'tasks',
    'dopame',
    'dopame/snapshots',
  ]) {
    fs.mkdirSync(path.join(appDataDir, sub), { recursive: true });
  }
}

interface NetfluxRelayEnvelope {
  pid: number;
  ts: number;
  channelId: string;
  frame: unknown[];
}

function createNetfluxCrossProcessRelay(
  appDataDir: string,
  Env: Record<string, any>
): { publish: (channelId: string, frame: unknown[]) => void; stop: () => void } {
  const dopameDir = path.join(appDataDir, 'dopame');
  const relayFile = path.join(dopameDir, '.netflux-relay.jsonl');
  const maxBytes = 512 * 1024;
  const maxAgeMs = 15_000;
  let offset = 0;
  let remainder = '';
  let watcher: fs.FSWatcher | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let stopped = false;

  try {
    if (!fs.existsSync(relayFile)) {
      fs.writeFileSync(relayFile, '', 'utf8');
    }
    offset = fs.statSync(relayFile).size;
  } catch {
    offset = 0;
  }

  const deliverRemoteFrame = (msg: NetfluxRelayEnvelope) => {
    const server = Env.Server;
    if (!server || !msg.channelId || !Array.isArray(msg.frame) || msg.frame.length < 5) {
      return;
    }
    if (Env.channel_cache && Env.channel_cache[msg.channelId]) {
      delete Env.channel_cache[msg.channelId].index;
    }
    const members: string[] =
      typeof server.getChannelUserList === 'function' ? server.getChannelUserList(msg.channelId) || [] : [];
    if (members.length === 0) return;

    const senderId = msg.frame[1];
    if (typeof senderId !== 'string' || !senderId || senderId === Env.id) return;

    for (const userId of members) {
      if (!userId || userId === senderId) continue;
      // Netflux client deduplicates JOIN idempotently (netflux-client.js), ensuring peer presence before MSG.
      server.send(userId, [0, senderId, 'JOIN', msg.channelId]);
      server.send(userId, msg.frame);
    }
  };

  const drainNewLines = () => {
    if (stopped) return;
    try {
      const stat = fs.statSync(relayFile);
      if (stat.size < offset) {
        offset = 0;
        remainder = '';
      }
      if (stat.size === offset) return;
      const toRead = stat.size - offset;
      const buf = Buffer.allocUnsafe(toRead);
      const fd = fs.openSync(relayFile, 'r');
      try {
        fs.readSync(fd, buf, 0, toRead, offset);
      } finally {
        fs.closeSync(fd);
      }
      offset = stat.size;
      const text = remainder + buf.toString('utf8');
      const lines = text.split('\n');
      remainder = lines.pop() ?? '';
      const now = Date.now();
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const parsed = JSON.parse(line) as NetfluxRelayEnvelope;
          if (!parsed || parsed.pid === process.pid) continue;
          if (typeof parsed.ts === 'number' && now - parsed.ts > maxAgeMs) continue;
          deliverRemoteFrame(parsed);
        } catch {
          // ignore malformed line
        }
      }
    } catch {
      // ignore transient fs race during rotation
    }
  };

  try {
    watcher = fs.watch(dopameDir, (_event, filename) => {
      if (!filename || filename === '.netflux-relay.jsonl') {
        drainNewLines();
      }
    });
    watcher.on('error', () => {});
  } catch {
    // fallback to polling timer
  }

  pollTimer = setInterval(drainNewLines, 150);
  pollTimer.unref?.();

  return {
    publish(channelId, frame) {
      if (stopped || !channelId || !Array.isArray(frame)) return;
      try {
        try {
          const stat = fs.statSync(relayFile);
          if (stat.size > maxBytes) {
            fs.truncateSync(relayFile, 0);
            offset = 0;
          }
        } catch {
          // file will be created on append
        }
        const envelope: NetfluxRelayEnvelope = {
          pid: process.pid,
          ts: Date.now(),
          channelId,
          frame,
        };
        fs.appendFileSync(relayFile, JSON.stringify(envelope) + '\n', 'utf8');
      } catch {
        // non-fatal
      }
    },
    stop() {
      stopped = true;
      try {
        watcher?.close();
      } catch {
        // ignore
      }
      watcher = null;
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    },
  };
}

function deriveRequestOrigin(req: Express.Request, fallbackOrigin: string): string {
  const originHeader = req.headers.origin;
  if (typeof originHeader === 'string' && /^https?:\/\/[^/\s]+$/i.test(originHeader)) {
    return originHeader;
  }
  const referer = req.headers.referer;
  if (typeof referer === 'string') {
    try {
      const parsed = new URL(referer);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.origin;
      }
    } catch {
      // ignore invalid referer
    }
  }
  const forwardedProto = req.headers['x-forwarded-proto'];
  const proto =
    typeof forwardedProto === 'string' && forwardedProto.split(',')[0]?.trim()
      ? forwardedProto.split(',')[0]!.trim()
      : 'http';
  const forwardedHost = req.headers['x-forwarded-host'];
  if (typeof forwardedHost === 'string' && forwardedHost.split(',')[0]?.trim()) {
    return `${proto}://${forwardedHost.split(',')[0]!.trim()}`;
  }
  const host = req.headers.host;
  if (!host || typeof host !== 'string') {
    return fallbackOrigin;
  }
  // Under Dopame OS, the AF_UNIX bridge forwards browser requests from http://acde.local
  // with an internal loopback Host header (e.g. 127.0.0.1:3000 / localhost:3000).
  if (process.env.ACDE_APP_DATA && /^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(host)) {
    return fallbackOrigin;
  }
  return `${proto}://${host}`;
}

export async function createCryptPadServer(
  options: CreateCryptPadServerOptions = {}
): Promise<CryptPadServerHandle> {
  const startedAt = Date.now();
  const candidatePublicDirs = [
    options.runtimeRoot,
    process.env.CRYPTPAD_PUBLIC_ROOT,
    path.resolve(import.meta.dir, '../web'),
    path.resolve(import.meta.dir, '../../web'),
    path.resolve(process.cwd(), 'web'),
    path.resolve(process.cwd(), '../web'),
    path.resolve(import.meta.dir, '../.dopame-build/public'),
  ].filter((p): p is string => Boolean(p));
  const publicRoot =
    candidatePublicDirs.find((p) => fs.existsSync(path.join(p, 'index.html'))) ||
    candidatePublicDirs[candidatePublicDirs.length - 1]!;
  process.env.CRYPTPAD_PUBLIC_ROOT = publicRoot;
  process.env.CRYPTPAD_RUNTIME_ROOT = publicRoot;

  const appDataDir = path.resolve(
    options.appDataDir || process.env.ACDE_APP_DATA || path.join(process.cwd(), '.work/app-data')
  );
  ensureStorageDirs(appDataDir);

  const port = options.port ?? Number(process.env.PORT || 3000);
  const host = options.host || process.env.HOST || '127.0.0.1';
  const defaultOrigin = options.defaultOrigin || process.env.APP_URL || 'http://acde.local';

  // Configure CryptPad in single-process local Dopame OS mode with all state inside ACDE_APP_DATA.
  const runtimeConfig: Record<string, any> = {
    httpUnsafeOrigin: defaultOrigin,
    httpSafeOrigin: defaultOrigin,
    httpAddress: host,
    httpPort: port,
    websocketPort: port,
    maxWorkers: 1,
    filePath: path.join(appDataDir, 'datastore'),
    archivePath: path.join(appDataDir, 'data/archive'),
    pinPath: path.join(appDataDir, 'pins'),
    taskPath: path.join(appDataDir, 'tasks'),
    blockPath: path.join(appDataDir, 'block'),
    blobPath: path.join(appDataDir, 'blob'),
    blobStagingPath: path.join(appDataDir, 'blobstage'),
    decreePath: path.join(appDataDir, 'data'),
    base: path.join(appDataDir, 'data'),
    logPath: path.join(appDataDir, 'data/logs'),
    logToStdout: false,
    logLevel: 'warn',
    logFeedback: false,
    verbose: false,
    installMethod: 'dopame',
    removeDonateButton: true,
    blockDailyCheck: true,
    disableIntegratedTasks: false,
    disableIntegratedEviction: true,
    defaultStorageLimit: 2 * 1024 * 1024 * 1024, // 2 GB local workspace quota
    maxUploadSize: 100 * 1024 * 1024,
  };

  // Update the shared load-config object used by upstream modules.
  for (const key of Object.keys(loadConfig)) {
    delete loadConfig[key];
  }
  Object.assign(loadConfig, runtimeConfig);

  const Env: Record<string, any> = Environment.create(runtimeConfig);
  Env.proofsMigrated = true; // Fresh Dopame vault has no pre-2023 blob proofs to migrate
  Env.NO_SANDBOX = false;
  Env.httpSafeOrigin = defaultOrigin;
  Env.httpUnsafeOrigin = defaultOrigin;
  Env.enableEmbedding = true; // Dopame desktop mounts apps in managed window frames
  Env._cleanupIntervals = [] as ReturnType<typeof setInterval>[];

  // Express static MIME definition for WASM assets (OnlyOffice / codecs)
  (Express.static as any).mime?.define?.({ 'application/wasm': ['wasm'] });

  const app = Express();
  app.disable('x-powered-by');
  app.use(bodyParser.urlencoded({ extended: true }));
  app.use(cookieParser());

  // Health & Dopame OS extension REST APIs
  app.get('/health', (_req, res) => {
    res.json({
      ok: true,
      ready: Boolean(Env.Server),
      app: 'cryptpad',
      version: Env.version || '2026.5.1',
      uptimeSec: Math.max(0, Math.floor((Date.now() - startedAt) / 1000)),
    });
  });

  app.use('/api/dopame', Express.json({ limit: '2mb' }));
  registerDopameApi(app, {
    appDataDir,
    runtimeRoot: publicRoot,
    getEnv: () => Env,
    startedAt,
  });

  // Blob activity tracking + HEAD support
  app.use('/blob', (req, res, next) => {
    const url = req.url;
    if (typeof url === 'string' && Env.blobStore) {
      const s = url.split('/');
      if (s[1] && s[1].length === 2 && s[2] && s[2].length === Env.blobStore.BLOB_LENGTH) {
        Env.blobStore.updateActivity(s[2], () => {});
      }
    }
    if (req.method === 'HEAD') {
      Express.static(path.resolve(Env.paths.blob), {
        setHeaders: (response) => {
          response.set('Access-Control-Allow-Origin', '*');
          response.set('Access-Control-Allow-Headers', 'Content-Length');
          response.set('Access-Control-Expose-Headers', 'Content-Length');
        },
      })(req, res, next);
      return;
    }
    next();
  });

  // Dynamic per-request CSP & response headers matching the active host origin
  app.use((req, res, next) => {
    if (req.method === 'OPTIONS' && /\/blob\//.test(req.url)) {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'DNT,X-CustomHeader,Keep-Alive,User-Agent,X-Requested-With,If-Modified-Since,Cache-Control,Content-Type,Content-Range,Range,Access-Control-Allow-Origin'
      );
      res.setHeader('Access-Control-Max-Age', '1728000');
      res.setHeader('Content-Type', 'application/octet-stream; charset=utf-8');
      res.setHeader('Content-Length', '0');
      res.status(204).end();
      return;
    }

    const reqOrigin = deriveRequestOrigin(req, defaultOrigin);
    const reqEnv = {
      ...Env,
      httpUnsafeOrigin: reqOrigin,
      httpSafeOrigin: reqOrigin,
      protocol: reqOrigin.startsWith('https://') ? 'https:' : 'http:',
    };

    const isOffice = EXEMPT_OFFICE_CSP.some((re) => re.test(req.url));
    const isApi = /^\/api\/(broadcast|config|dopame)/.test(req.url) || req.url === '/health';

    const headers = Default.httpHeaders(reqEnv) as Record<string, string>;
    headers['Cross-Origin-Resource-Policy'] = 'cross-origin';
    if (!isApi) {
      headers['Content-Security-Policy'] = isOffice
        ? Default.padContentSecurity(reqEnv)
        : Default.contentSecurity(reqEnv);
    }

    for (const [k, v] of Object.entries(headers)) {
      if (typeof v === 'string') {
        res.setHeader(k, v);
      }
    }

    if (/[\?&]ver=[^/]+$/.test(req.url)) {
      res.setHeader('Cache-Control', 'max-age=31536000');
    } else {
      res.setHeader('Cache-Control', 'no-cache');
    }
    next();
  });

  // Static directories: unified flattened web root in .dopame-build/public (or .acde/web in packaged builds).
  // Dynamic /api/config, /api/broadcast, /api/instance, /api/logo, /extensions.js are registered first below
  // so standalone Express tests get dynamic origin config while Dopame OS serves public/ directly to iframes.
  const customizeDir = path.join(publicRoot, 'customize');
  const customizeDistDir = path.join(publicRoot, 'customize.dist');

  app.use(
    '/blob',
    Express.static(path.resolve(Env.paths.blob), {
      maxAge: '0d',
    })
  );

  app.use(
    '/datastore',
    (req, res, next) => {
      if (req.method === 'HEAD') {
        next();
      } else {
        res.status(403).end();
      }
    },
    Express.static(Env.paths.data, { maxAge: '0d' })
  );

  // Login block endpoint (supports MFA checks & 404 placeholder metadata)
  app.use('/block/', (req, res, next) => {
    const parsed = path.parse(req.url);
    const name = parsed.name;
    if (/placeholder\.txt(\?.+)?/.test(parsed.base)) {
      return void next();
    }
    if (typeof name !== 'string' || name.length !== 44) {
      return void res.status(404).json({ error: 'INVALID_ID' });
    }

    const authorization = req.headers.authorization;
    let mfaParams: any;
    nThen((w: any) => {
      MFA.read(Env, name, w((err: any, content: string) => {
        if (err && err.code === 'ENOENT') return;
        if (err) {
          Env.Log?.error('GET_BLOCK_METADATA', err);
          return void res.status(500).json({ code: 500, error: 'UNEXPECTED_ERROR' });
        }
        try {
          mfaParams = JSON.parse(content);
        } catch (err2) {
          w.abort();
          Env.Log?.error('INVALID_BLOCK_METADATA', err2);
          return void res.status(500).json({ code: 500, error: 'UNEXPECTED_ERROR' });
        }
      }));
    })
      .nThen((w: any) => {
        if (!mfaParams) {
          w.abort();
          next();
        }
      })
      .nThen((w: any) => {
        const s = req.url.split('/');
        const id = s[2];
        if (!(s[1]?.length === 2 && BlockStore.isValidKey(id))) return;
        BlockStore.isAvailable(Env, id, w((err: any, val: any) => {
          if (err || val !== false) return;
          w.abort();
          return BlockStore.readPlaceholder(Env, id, (reason: any) => {
            res.status(404).json({ reason, code: 404 });
          });
        }));
      })
      .nThen((w: any) => {
        const deny = () => {
          w.abort();
          res.status(401).json({
            sso: false,
            method: mfaParams && mfaParams.method,
            code: 401,
          });
        };
        if (!authorization) return void deny();
        const token = authorization.replace(/^Bearer\s+/, '').trim();
        if (!token) return void deny();

        Sessions.read(Env, name, token, (err: any, contentStr: string) => {
          if (err) return void deny();
          const content = Util.tryParse(contentStr);
          if (mfaParams && !content?.mfa) return void deny();
          if (content?.mfa?.exp && Date.now() > content.mfa.exp) {
            Sessions.delete(Env, name, token, () => {});
            return void deny();
          }
          next();
        });
      });
  });

  app.use('/block', Express.static(path.resolve(Env.paths.block), { maxAge: '0d' }));
  app.use('/block', (req, res, next) => {
    const s = req.url.split('/');
    if (s[1] && s[1].length === 2 && BlockStore.isValidKey(s[2])) {
      return void BlockStore.readPlaceholder(Env, s[2], (content: any) => {
        res.status(404).json({ reason: content, code: 404 });
      });
    }
    next();
  });

  const cacheString = () => (Env.FRESH_KEY ? '-' + Env.FRESH_KEY : '');

  // Dynamic /api/config derived from request origin + live browser self.location.origin
  app.get('/api/config', (req, res) => {
    const reqOrigin = deriveRequestOrigin(req, defaultOrigin);
    res.setHeader('Content-Type', 'text/javascript');
    const cfgJson = JSON.stringify(
      {
        requireConf: {
          waitSeconds: 600,
          urlArgs: 'ver=' + Env.version + cacheString(),
        },
        removeDonateButton: true,
        accounts_api: Env.accounts_api,
        websocketPath: Env.websocketPath,
        httpUnsafeOrigin: reqOrigin,
        adminEmail: Env.adminEmail,
        adminKeys: Env.admins,
        moderatorKeys: Env.moderators,
        inactiveTime: Env.inactiveTime,
        supportMailbox: Env.supportMailbox,
        supportMailboxKey: Env.supportMailboxKey,
        defaultStorageLimit: Env.defaultStorageLimit,
        maxUploadSize: Env.maxUploadSize,
        premiumUploadSize: Env.premiumUploadSize,
        restrictRegistration: Env.restrictRegistration,
        appsToDisable: Env.appsToDisable,
        restrictSsoRegistration: Env.restrictSsoRegistration,
        httpSafeOrigin: reqOrigin,
        enableEmbedding: true,
        fileHost: Env.fileHost,
        shouldUpdateNode: undefined,
        listMyInstance: false,
        sso: false,
        enforceMFA: Env.enforceMFA,
        onlyOffice: Env.onlyOffice,
      },
      null,
      '\t'
    );
    const payload = [
      'define(function(){',
      `var _cfg = ${cfgJson};`,
      `if (typeof self !== 'undefined' && self.location && self.location.origin && self.location.origin !== 'null') {`,
      `  _cfg.httpUnsafeOrigin = self.location.origin;`,
      `  _cfg.httpSafeOrigin = self.location.origin;`,
      `}`,
      'return _cfg;',
      '});',
    ].join('\n');
    res.send(payload);
  });

  app.get('/api/broadcast', (_req, res) => {
    res.setHeader('Content-Type', 'text/javascript');
    res.send(
      [
        'define(function(){',
        'return ' +
          JSON.stringify(
            {
              curvePublic: Env.curvePublic,
              lastBroadcastHash: Env.lastBroadcastHash,
              surveyURL: undefined,
              maintenance: undefined,
            },
            null,
            '\t'
          ),
        '});',
      ].join(';\n')
    );
  });

  app.get('/extensions.js', (_req, res) => {
    res.setHeader('Content-Type', 'text/javascript');
    res.send('define([], function () { return []; });');
  });

  app.get('/api/instance', (_req, res) => {
    res.setHeader('Content-Type', 'text/javascript');
    res.send(
      `define(function (){\n\treturn ${JSON.stringify(
        {
          color: Env.accentColor,
          name: { default: 'CryptPad (Dopame OS)' },
          description: { default: 'Local end-to-end encrypted collaborative office suite' },
          location: { default: 'Local' },
          notice: {},
        },
        null,
        '\t'
      )};\n});`
    );
  });

  app.get('/api/logo', (_req, res) => {
    const customLogo = path.join(customizeDir, 'CryptPad_logo_hero.svg');
    const distLogo = path.join(customizeDistDir, 'CryptPad_logo_hero.svg');
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('Content-Type', 'image/svg+xml');
    res.sendFile(fs.existsSync(customLogo) ? customLogo : distLogo);
  });

  // Serve unified static web root (fallback for standalone Express / tests)
  app.use(gzipStatic(publicRoot));
  app.use(Express.static(publicRoot));

  let cpcrypto: any;
  app.use('/upload-blob', Express.json({ limit: '500kb' }), (req, res) => {
    if (req.method !== 'POST') return void res.status(403).send();
    const { chunk, sig, edPublic } = req.body || {};
    if (!cpcrypto) return void res.status(500).send({ error: 'NOCRYPTO' });

    const forbidden = (reason: string) => void res.status(403).send({ error: reason });
    try {
      const sigu8 = Util.decodeBase64(sig);
      const vkey = Util.decodeBase64(edPublic);
      const ok = cpcrypto.open(sigu8, vkey);
      if (!ok) return forbidden('INVALID_KEY');
      const cookie = Util.encodeUTF8(sigu8.subarray(64));
      const safeKey = Util.escapeKeyCharacters(edPublic);
      Env.blobStore.checkUploadCookie(safeKey, (value: string) => {
        if (value !== cookie) return forbidden('INVALID_COOKIE');
        Env.blobStore.upload(safeKey, chunk, (err: any) => {
          if (err) return void res.status(500).send({ error: err });
          Env.blobStore.uploadCookie(safeKey, (err2: any, nextCookie: string) => {
            if (err2) return void res.status(500).send({ error: err2 });
            res.status(200).send({ cookie: nextCookie });
          });
        });
      });
    } catch (e: any) {
      return void res.status(500).send({ error: e?.message || 'UPLOAD_ERROR' });
    }
  });

  app.use(Express.json());
  app.post('/api/auth', (req, res, next) => {
    AuthCommands.handle(Env, req, res, next);
  });

  const four04Path = path.join(customizeDistDir, '404.html');
  const five00Path = path.join(customizeDistDir, '500.html');

  app.use((req, res) => {
    res.status(404);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (fs.existsSync(four04Path)) {
      fs.createReadStream(four04Path).pipe(res);
    } else {
      res.end('Not Found');
    }
  });

  app.use((err: any, _req: Express.Request, res: Express.Response, _next: Express.NextFunction) => {
    Env.Log?.error('EXPRESSJS_ROUTING', { error: err?.stack || String(err) });
    res.status(500);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (fs.existsSync(five00Path)) {
      fs.createReadStream(five00Path).pipe(res);
    } else {
      res.end('Internal Server Error');
    }
  });

  const server = http.createServer(app);
  Env.httpServer = server;

  // Provide in-process sendMessage so any upstream helper expecting worker IPC works natively.
  Env.sendMessage = (msg: any, cb: (err?: any, val?: any) => void) => {
    if (!msg) return cb?.('E_INVAL');
    if (msg.command === 'LOG') {
      Env.Log?.[msg.level]?.(msg.tag, msg.info);
      return cb?.();
    }
    if (msg.command === 'UPDATE_QUOTA') {
      return Quota.updateCachedLimits(Env, (err: any) => cb?.(err));
    }
    if (msg.command === 'GET_PROFILING_DATA') {
      return cb?.(undefined, Env.bytesWritten);
    }
    cb?.();
  };

  Env.broadcast = () => [];

  // Cross-process Netflux relay over ACDE_APP_DATA so multi-window realtime collaboration works
  // even when the OS runtime spawns separate backend sandboxes per window.
  const crossProcessRelay = createNetfluxCrossProcessRelay(appDataDir, Env);
  Env._publishCrossProcessFrame = crossProcessRelay.publish;

  // Initialize Logger, BlobStore, CPCrypto, HTTP listener, and ApiServer/Netflux WebSocket.
  await new Promise<void>((resolve, reject) => {
    nThen((w: any) => {
      Logger.create(runtimeConfig, w((log: any) => {
        Env.Log = log;
        runtimeConfig.log = log;
      }));
      BlobStore.create(
        {
          blobPath: runtimeConfig.blobPath,
          blobStagingPath: runtimeConfig.blobStagingPath,
          archivePath: runtimeConfig.archivePath,
          getSession: () => {},
        },
        w((err: any, blob: any) => {
          if (err) return reject(err);
          Env.blobStore = blob;
        })
      );
      CPCrypto.init(
        w((_err: any, cryptoImpl: any) => {
          cpcrypto = cryptoImpl;
        })
      );
    })
      .nThen((w: any) => {
        const done = w();
        server.once('error', reject);
        server.listen(port, host, () => {
          server.removeListener('error', reject);
          done();
        });
      })
      .nThen(() => {
        Env._onApiReady = () => resolve();
        try {
          ApiServer.create(Env);
        } catch (err) {
          reject(err);
        }
      });
  });

  const addr = server.address();
  const boundPort = typeof addr === 'object' && addr ? addr.port : port;

  const close = async () => {
    crossProcessRelay.stop();
    if (Array.isArray(Env._cleanupIntervals)) {
      for (const timer of Env._cleanupIntervals) {
        clearInterval(timer);
      }
      Env._cleanupIntervals.length = 0;
    }
    if (Env.intervals) {
      for (const key of Object.keys(Env.intervals)) {
        clearInterval(Env.intervals[key]);
      }
    }
    try {
      Env.Server?.wss?.close?.();
    } catch {
      // ignore ws close errors on shutdown
    }
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  };

  return { app, server, env: Env, port: boundPort, close };
}
