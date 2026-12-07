import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractZipSelective } from './zip-extract';

const ROOT_DIR = path.resolve(import.meta.dir, '..');
const UPSTREAM_DIR = path.join(ROOT_DIR, 'upstream');
const BUILD_DIR = path.join(ROOT_DIR, '.dopame-build');
const PUBLIC_DIR = path.join(BUILD_DIR, 'public');
const RUNTIME_DIR = path.join(BUILD_DIR, 'runtime');
const LIB_DIR = path.join(BUILD_DIR, 'lib');
const NODE_MODULES_DIR = path.join(ROOT_DIR, 'node_modules');

const OO_VERSION_TAG = 'v9.2.0.119+5';
const OO_EXTRACT_VERSION = `${OO_VERSION_TAG}-r2`;
const OO_DIR_NAME = 'v9';
const OO_DOWNLOAD_URL = `https://github.com/cryptpad/onlyoffice-editor/releases/download/${OO_VERSION_TAG}/onlyoffice-editor.zip`;
const OO_EXPECTED_SHA512 =
  '1f1184fb04cf72a7eb2a49a9740074b5419486c79e1fd713e1f8c09b8594a826050ae941fed6ac6a96807ba73cc751d7c807bd7e6b73de9e4f8e74cd5ed04cfa';

const FRONTEND_COMPONENTS = [
  'alertify.js',
  'bootstrap',
  'bootstrap-tokenfield',
  'chainpad',
  'chainpad-listmap',
  'chainpad-netflux',
  'ckeditor',
  'codemirror',
  'croppie',
  'file-saver',
  'hyper-json',
  'jquery',
  'json.sortify',
  'jszip',
  'dragula',
  'html2canvas',
  'localforage',
  'marked',
  'mathjax',
  'open-sans-fontface',
  'tweetnacl',
  'tweetnacl-util',
  'require-css',
  'requirejs',
  'requirejs-plugins',
  'scrypt-async',
  'sortablejs',
  'chainpad-crypto',
  'saferphore',
  'nthen',
  'netflux-websocket',
  'drawio',
  'pako',
  'x2js',
];

function replaceExact(content: string, target: string, replacement: string, label: string): string {
  if (!content.includes(target)) {
    throw new Error(`[prepare-cryptpad] Patch target not found (${label})`);
  }
  return content.replace(target, replacement);
}

function sha512File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha512');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

async function ensureOnlyOfficeZip(): Promise<string> {
  const customZip = process.env.CRYPTPAD_OO_ZIP;
  if (customZip && fs.existsSync(customZip)) {
    const digest = await sha512File(customZip);
    if (digest === OO_EXPECTED_SHA512) {
      return customZip;
    }
    throw new Error(`[prepare-cryptpad] CRYPTPAD_OO_ZIP SHA-512 mismatch: ${digest}`);
  }

  const cacheDir = path.join(os.homedir(), '.cache', 'cryptpad-dopame');
  fs.mkdirSync(cacheDir, { recursive: true });
  const cacheZip = path.join(cacheDir, `onlyoffice-${OO_VERSION_TAG}.zip`);

  if (fs.existsSync(cacheZip)) {
    const digest = await sha512File(cacheZip);
    if (digest === OO_EXPECTED_SHA512) {
      console.log(`[prepare-cryptpad] Reusing verified cached OnlyOffice ${OO_VERSION_TAG}`);
      return cacheZip;
    }
    console.warn(`[prepare-cryptpad] Cached OnlyOffice archive checksum mismatch; re-downloading...`);
    fs.rmSync(cacheZip, { force: true });
  }

  console.log(`[prepare-cryptpad] Downloading OnlyOffice ${OO_VERSION_TAG} from ${OO_DOWNLOAD_URL} ...`);
  const tmpZip = `${cacheZip}.download-${process.pid}`;
  const resp = await fetch(OO_DOWNLOAD_URL, { redirect: 'follow' });
  if (!resp.ok || !resp.body) {
    throw new Error(`[prepare-cryptpad] Failed to download OnlyOffice: HTTP ${resp.status}`);
  }

  const fileWriter = fs.createWriteStream(tmpZip);
  const hash = crypto.createHash('sha512');
  const reader = resp.body.getReader();
  let downloaded = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    const buf = Buffer.from(value);
    hash.update(buf);
    downloaded += buf.length;
    if (!fileWriter.write(buf)) {
      await new Promise<void>((res) => fileWriter.once('drain', res));
    }
  }
  await new Promise<void>((res, rej) => {
    fileWriter.end((err?: Error | null) => (err ? rej(err) : res()));
  });

  const digest = hash.digest('hex');
  if (digest !== OO_EXPECTED_SHA512) {
    fs.rmSync(tmpZip, { force: true });
    throw new Error(
      `[prepare-cryptpad] Downloaded OnlyOffice SHA-512 mismatch! expected=${OO_EXPECTED_SHA512}, actual=${digest}`
    );
  }

  fs.renameSync(tmpZip, cacheZip);
  console.log(
    `[prepare-cryptpad] Downloaded & verified OnlyOffice ${OO_VERSION_TAG} (${(downloaded / 1048576).toFixed(1)} MB)`
  );
  return cacheZip;
}

function shouldIncludeOnlyOfficeEntry(entryPath: string): boolean {
  // Strip ~459 MB of multi-language help GIFs/HTML
  if (entryPath.includes('/resources/help/') || entryPath.endsWith('/resources/help')) {
    return false;
  }
  // Keep en_US spellcheck dictionary, strip 50+ non-English large dictionaries (~180 MB)
  if (entryPath.startsWith('dictionaries/') && !entryPath.startsWith('dictionaries/en_US/')) {
    return false;
  }
  // Strip unused Brotli precompressed files & source maps (~66 MB)
  if (entryPath.endsWith('.br') || entryPath.endsWith('.map')) {
    return false;
  }
  // Strip Visio editor (not exposed by CryptPad) & IE legacy bundles (~30 MB)
  if (entryPath.startsWith('sdkjs/visio/') || entryPath.startsWith('web-apps/apps/visioeditor/')) {
    return false;
  }
  if (
    entryPath.includes('/main/ie/') ||
    entryPath.includes('/forms/ie/') ||
    entryPath.includes('/embed/ie/')
  ) {
    return false;
  }
  return true;
}

async function ensureOnlyOfficeExtracted(runtimeWwwDir: string): Promise<void> {
  const ooDistRoot = path.join(runtimeWwwDir, 'common', 'onlyoffice', 'dist');
  const ooTargetDir = path.join(ooDistRoot, OO_DIR_NAME);
  const versionMarker = path.join(ooTargetDir, '.version');

  if (fs.existsSync(versionMarker) && fs.readFileSync(versionMarker, 'utf8').trim() === OO_EXTRACT_VERSION) {
    console.log(`[prepare-cryptpad] OnlyOffice ${OO_EXTRACT_VERSION} already prepared in ${ooTargetDir}`);
  } else {
    const zipPath = await ensureOnlyOfficeZip();
    fs.rmSync(ooTargetDir, { recursive: true, force: true });
    fs.mkdirSync(ooTargetDir, { recursive: true });
    const start = Date.now();
    const res = extractZipSelective({
      zipPath,
      destDir: ooTargetDir,
      shouldInclude: shouldIncludeOnlyOfficeEntry,
    });
    fs.writeFileSync(versionMarker, `${OO_EXTRACT_VERSION}\n`, 'utf8');
    console.log(
      `[prepare-cryptpad] Extracted pruned OnlyOffice ${OO_VERSION_TAG}: ${res.extractedFiles} files (${(
        res.extractedBytes / 1048576
      ).toFixed(1)} MB), skipped ${res.skippedEntries} entries in ${Date.now() - start}ms`
    );
  }

  // Patch OnlyOffice index.html pages to skip ServiceWorker registration on plain HTTP origins
  // so WebKit/Chromium never logs SecurityError console.errors over http://acde.local.
  for (const editor of ['spreadsheeteditor', 'documenteditor', 'presentationeditor']) {
    const htmlPath = path.join(ooTargetDir, 'web-apps', 'apps', editor, 'main', 'index.html');
    if (!fs.existsSync(htmlPath)) continue;
    let html = fs.readFileSync(htmlPath, 'utf8');
    const swTarget = 'if("serviceWorker"in navigator&&!(window.location.origin.lastIndexOf("file://",0)===0))';
    const swReplacement = 'if(window.location.protocol==="https:"&&"serviceWorker"in navigator)';
    if (html.includes(swTarget)) {
      html = html.replace(swTarget, swReplacement);
      fs.writeFileSync(htmlPath, html, 'utf8');
    }
  }

  // Patch OnlyOffice SDK loadFileContent to decode inline data: URLs directly inside the nested
  // editor iframe (Dopame OS isolates Blob URLs per frame, so cross-frame blob: XHR fails with -4).
  const loadTarget =
    'function loadFileContent(url,callback,opt_responseType){asc_ajax({url:url,dataType:"text",responseType:opt_responseType,success:callback,error:function(){callback(null)}})}';
  const loadReplacement =
    'function loadFileContent(url,callback,opt_responseType){if(typeof url==="string"&&url.indexOf("data:")===0){try{var comma=url.indexOf(",");var raw=atob(url.slice(comma+1));if(opt_responseType==="arraybuffer"){var buf=new ArrayBuffer(raw.length);var view=new Uint8Array(buf);for(var i=0;i<raw.length;i++)view[i]=raw.charCodeAt(i);setTimeout(function(){callback({response:buf,status:200})},0)}else{setTimeout(function(){callback({response:raw,responseText:raw,status:200})},0)}return}catch(e){callback(null);return}}asc_ajax({url:url,dataType:"text",responseType:opt_responseType,success:callback,error:function(){callback(null)}})}';
  for (const kind of ['cell', 'word', 'slide']) {
    const sdkPath = path.join(ooTargetDir, 'sdkjs', kind, 'sdk-all-min.js');
    if (!fs.existsSync(sdkPath)) continue;
    const sdk = fs.readFileSync(sdkPath, 'utf8');
    if (sdk.includes(loadTarget)) {
      fs.writeFileSync(sdkPath, sdk.replace(loadTarget, loadReplacement), 'utf8');
    }
  }

  // Provide optional OnlyOffice catalog files locally so nested iframes never log 404 / no-network errors
  const themesJsonPath = path.join(ooTargetDir, 'themes.json');
  if (!fs.existsSync(themesJsonPath)) {
    fs.writeFileSync(themesJsonPath, JSON.stringify({ themes: [] }), 'utf8');
  }
  const pluginsJsonPath = path.join(ooTargetDir, 'plugins.json');
  if (!fs.existsSync(pluginsJsonPath)) {
    fs.writeFileSync(pluginsJsonPath, JSON.stringify({ pluginsData: [] }), 'utf8');
  }
  const formatsDir = path.join(ooTargetDir, 'web-apps', 'apps', 'common', 'main', 'resources', 'img', 'doc-formats');
  const formats25 = path.join(formatsDir, 'formats@2.5x.svg');
  const neutralSvg = path.join(formatsDir, 'neutral.svg');
  if (fs.existsSync(formatsDir) && !fs.existsSync(formats25)) {
    if (fs.existsSync(neutralSvg)) {
      fs.copyFileSync(neutralSvg, formats25);
    } else {
      fs.writeFileSync(formats25, '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"/>', 'utf8');
    }
  }
}

function copyFrontendComponents(runtimeWwwDir: string): void {
  const componentsDir = path.join(runtimeWwwDir, 'components');
  fs.mkdirSync(componentsDir, { recursive: true });
  for (const pkg of FRONTEND_COMPONENTS) {
    const src = path.join(NODE_MODULES_DIR, pkg);
    const dst = path.join(componentsDir, pkg);
    if (!fs.existsSync(src)) {
      throw new Error(`[prepare-cryptpad] Missing frontend dependency in node_modules: ${pkg}`);
    }
    fs.rmSync(dst, { recursive: true, force: true });
    fs.cpSync(src, dst, { recursive: true, dereference: true });
  }
  // Remove non-browser build/server artifacts inside drawio to slim package size
  for (const rel of ['drawio/etc', 'drawio/docs', 'drawio/src/main/webapp/WEB-INF']) {
    fs.rmSync(path.join(componentsDir, rel), { recursive: true, force: true });
  }
}

function buildCustomizePages(publicDir: string): void {
  const customizeDir = path.join(publicDir, 'customize');
  const customizeDistDir = path.join(publicDir, 'customize.dist');
  fs.mkdirSync(customizeDir, { recursive: true });

  // Custom application_config.js disabling external survey links
  fs.writeFileSync(
    path.join(customizeDir, 'application_config.js'),
    `(() => {
const factory = (AppConfig) => {
    AppConfig.surveyURL = "";
    AppConfig.imprint = false;
    AppConfig.privacy = false;
    AppConfig.terms = false;
    AppConfig.roadmap = false;
    AppConfig.source = false;
    return AppConfig;
};
if (typeof(module) !== 'undefined' && module.exports) {
    module.exports = factory(require('../www/common/application_config_internal.js'));
} else if ((typeof(define) !== 'undefined' && define !== null) && (define.amd !== null)) {
    define(['/common/application_config_internal.js'], factory);
}
})();
`,
    'utf8'
  );

  // Stamp outer pages with fresh preload version string (matching upstream scripts/build.js)
  const versionStr = String(Date.now());
  const appIndexes = [
    'sheet',
    'doc',
    'presentation',
    'pad',
    'kanban',
    'code',
    'form',
    'poll',
    'whiteboard',
    'diagram',
    'slide',
    'file',
    'calendar',
    'drive',
    'teams',
    'contacts',
    'notifications',
    'checkup',
    'profile',
    'settings',
    'support',
    'register',
    'login',
  ];

  const stampHtml = (html: string) =>
    html
      .replace(/pre-loading\.js\?ver=([^"]+)"/g, `pre-loading.js?ver=${versionStr}"`)
      .replace(/pre-loading\.css\?ver=([^"]+)"/g, `pre-loading.css?ver=${versionStr}"`);

  for (const app of appIndexes) {
    const file = path.join(publicDir, app, 'index.html');
    if (!fs.existsSync(file)) continue;
    fs.writeFileSync(file, stampHtml(fs.readFileSync(file, 'utf8')), 'utf8');
  }

  for (const mainHtml of ['index.html', 'contact.html', 'features.html', 'maintenance.html']) {
    const src = path.join(customizeDistDir, mainHtml);
    if (!fs.existsSync(src)) continue;
    fs.writeFileSync(path.join(publicDir, mainHtml), stampHtml(fs.readFileSync(src, 'utf8')), 'utf8');
  }

  // Static AMD endpoints inside public/ so Dopame OS child iframes (#sbox-iframe, OnlyOffice)
  // can load /api/config, /api/broadcast, /api/instance, /extensions.js directly from .acde/web/.
  const apiDir = path.join(publicDir, 'api');
  fs.mkdirSync(apiDir, { recursive: true });

  const staticCfg = {
    requireConf: {
      waitSeconds: 600,
      urlArgs: `ver=2026.5.1-${versionStr}`,
    },
    removeDonateButton: true,
    websocketPath: '/cryptpad_websocket',
    httpUnsafeOrigin: 'http://acde.local',
    httpSafeOrigin: 'http://acde.local',
    defaultStorageLimit: 2 * 1024 * 1024 * 1024,
    maxUploadSize: 100 * 1024 * 1024,
    premiumUploadSize: false,
    restrictRegistration: false,
    restrictSsoRegistration: false,
    enableEmbedding: true,
    listMyInstance: false,
    sso: false,
    onlyOffice: {
      availableVersions: [OO_DIR_NAME],
    },
  };
  fs.writeFileSync(
    path.join(apiDir, 'config'),
    [
      'define(function(){',
      `var _cfg = ${JSON.stringify(staticCfg, null, '\t')};`,
      `if (typeof self !== 'undefined' && self.location && self.location.origin && self.location.origin !== 'null') {`,
      `  _cfg.httpUnsafeOrigin = self.location.origin;`,
      `  _cfg.httpSafeOrigin = self.location.origin;`,
      `}`,
      'return _cfg;',
      '});',
    ].join('\n'),
    'utf8'
  );
  fs.writeFileSync(
    path.join(apiDir, 'broadcast'),
    'define(function(){\nreturn {"curvePublic":"","lastBroadcastHash":"","surveyURL":undefined,"maintenance":undefined};\n});\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(apiDir, 'instance'),
    `define(function (){\n\treturn ${JSON.stringify(
      {
        color: '#0087FF',
        name: { default: 'CryptPad (Dopame OS)' },
        description: { default: 'Local end-to-end encrypted collaborative office suite' },
        location: { default: 'Local' },
        notice: {},
      },
      null,
      '\t'
    )};\n});\n`,
    'utf8'
  );
  fs.writeFileSync(
    path.join(publicDir, 'extensions.js'),
    'define([], function () { return []; });\n',
    'utf8'
  );
  const logoSrc = path.join(customizeDistDir, 'CryptPad_logo_hero.svg');
  if (fs.existsSync(logoSrc)) {
    fs.copyFileSync(logoSrc, path.join(apiDir, 'logo'));
  }
}

function prepareBackendLib(): void {
  fs.rmSync(LIB_DIR, { recursive: true, force: true });
  fs.cpSync(path.join(UPSTREAM_DIR, 'lib'), LIB_DIR, { recursive: true });
  // lib/common-util.js, lib/keys.js, lib/common-hash.js require ../src/common/*
  const buildSrcCommon = path.join(BUILD_DIR, 'src', 'common');
  fs.rmSync(buildSrcCommon, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(buildSrcCommon), { recursive: true });
  fs.cpSync(path.join(UPSTREAM_DIR, 'src', 'common'), buildSrcCommon, { recursive: true });
  // env.js requires ../package.json for Env.version
  fs.copyFileSync(path.join(UPSTREAM_DIR, 'package.json'), path.join(BUILD_DIR, 'package.json'));

  // 1. lib/plugin-manager.js — zero dynamic require
  fs.writeFileSync(
    path.join(LIB_DIR, 'plugin-manager.js'),
    'module.exports = { _extensions: [], _styles: [] };\n',
    'utf8'
  );

  // 2. lib/load-config.js — mutable runtime config injected by src/app.ts
  fs.writeFileSync(
    path.join(LIB_DIR, 'load-config.js'),
    'const config = {};\nmodule.exports = config;\n',
    'utf8'
  );

  // 3. lib/env.js — locate OnlyOffice relative to CRYPTPAD_RUNTIME_ROOT, never process.cwd()
  {
    const envPath = path.join(LIB_DIR, 'env.js');
    let content = fs.readFileSync(envPath, 'utf8');
    content = replaceExact(
      content,
      `const getInstalledOOVersions = function() {
    if (!existsSync('www/common/onlyoffice/dist')) {
        return [];
    }

    return readdirSync('www/common/onlyoffice/dist');
};`,
      `const getInstalledOOVersions = function() {
    const candidates = [
        process.env.CRYPTPAD_PUBLIC_ROOT ? Path.join(process.env.CRYPTPAD_PUBLIC_ROOT, 'common/onlyoffice/dist') : '',
        process.env.CRYPTPAD_RUNTIME_ROOT ? Path.join(process.env.CRYPTPAD_RUNTIME_ROOT, 'common/onlyoffice/dist') : '',
        process.env.CRYPTPAD_RUNTIME_ROOT ? Path.join(process.env.CRYPTPAD_RUNTIME_ROOT, 'www/common/onlyoffice/dist') : '',
        Path.join(process.cwd(), 'www/common/onlyoffice/dist'),
    ].filter(Boolean);
    const ooRoot = candidates.find(function (dir) { return existsSync(dir); });
    if (!ooRoot) {
        return ['v9'];
    }

    return readdirSync(ooRoot).filter(function (name) {
        return name && !name.startsWith('.');
    });
};`,
      'env.js getInstalledOOVersions'
    );
    content = replaceExact(
      content,
      'shouldUpdateNode: !isRecentVersion(),',
      'shouldUpdateNode: false,',
      'env.js shouldUpdateNode'
    );
    fs.writeFileSync(envPath, content, 'utf8');
  }

  // 4. lib/workers/db-worker.js — wrap into in-process worker factory (zero child_process.fork)
  {
    const dbWorkerPath = path.join(LIB_DIR, 'workers', 'db-worker.js');
    let content = fs.readFileSync(dbWorkerPath, 'utf8');
    const splitMarker = 'const Env = {\n    Log: {},\n};';
    const splitIdx = content.indexOf(splitMarker);
    if (splitIdx === -1) {
      throw new Error('[prepare-cryptpad] Could not find Env marker in db-worker.js');
    }
    const header = content.slice(0, splitIdx);
    let body = content.slice(splitIdx);

    // Strip uncaughtException process.exit(1) handler so an error never terminates the app host
    body = replaceExact(
      body,
      `process.on('uncaughtException', function (err) {
    console.error('[%s] UNCAUGHT EXCEPTION IN DB WORKER', new Date());
    console.error(err);
    console.error("TERMINATING");
    process.exit(1);
});`,
      '// uncaughtException managed by single-process Dopame host',
      'db-worker.js uncaughtException'
    );

    // Redirect IPC calls to virtualProcess
    body = body.replaceAll("process.on('message',", "virtualProcess.on('message',");
    body = body.replaceAll('process.send(', 'virtualProcess.send(');

    const wrapped = `${header}
const { EventEmitter } = require('node:events');

module.exports.createInProcessWorker = function createInProcessWorker() {
    const toWorker = new EventEmitter();
    const toParent = new EventEmitter();
    const virtualProcess = {
        pid: process.pid,
        send: function (payload) {
            setImmediate(function () {
                toParent.emit('message', payload);
            });
        },
        on: function (event, handler) {
            toWorker.on(event, handler);
        },
    };

${body}

    return {
        pid: process.pid,
        send: function (msg) {
            const copy = msg && typeof msg === 'object' ? Object.assign({}, msg) : msg;
            setImmediate(function () {
                toWorker.emit('message', copy);
            });
        },
        on: function (event, handler) {
            toParent.on(event, handler);
        },
        kill: function () {
            toWorker.removeAllListeners();
            toParent.removeAllListeners();
        },
    };
};
`;
    fs.writeFileSync(dbWorkerPath, wrapped, 'utf8');
  }

  // 5. lib/workers/index.js — replace child_process.fork with createInProcessWorker
  {
    const workersIndexPath = path.join(LIB_DIR, 'workers', 'index.js');
    let content = fs.readFileSync(workersIndexPath, 'utf8');
    content = replaceExact(
      content,
      "const { fork } = require('child_process');",
      "const { createInProcessWorker } = require('./db-worker');",
      'workers/index.js import'
    );
    content = content.replaceAll('fork(DB_PATH)', 'createInProcessWorker()');
    fs.writeFileSync(workersIndexPath, content, 'utf8');
  }

  // 6. lib/api.js — skip legacy migrate-blob-proofs worker, mount WS on /cryptpad_websocket, notify ready, track intervals
  {
    const apiPath = path.join(LIB_DIR, 'api.js');
    let content = fs.readFileSync(apiPath, 'utf8');
    content = replaceExact(
      content,
      `}).nThen(function () {
    if (Env.proofsMigrated) { return; }
    const { Worker } = require('node:worker_threads');
    const Admin = require("./commands/admin-rpc");

    const worker = new Worker('./scripts/migrations/migrate-blob-proofs.js');`,
      `}).nThen(function () {
    if (Env.proofsMigrated || true) { return; }
    const Worker = function () { return { on: function () {}, postMessage: function () {} }; };
    const Admin = require("./commands/admin-rpc");
    const worker = new Worker();`,
      'api.js disable blob proofs worker'
    );
    content = replaceExact(
      content,
      'let Server = Env.Server = NetfluxSrv.create(new WebSocketServer({ server: Env.httpServer}))',
      'let Server = Env.Server = NetfluxSrv.create(new WebSocketServer({ server: Env.httpServer, path: "/cryptpad_websocket" }))',
      'api.js WebSocketServer path'
    );
    content = replaceExact(
      content,
      "            .on('channelMessage', historyKeeper.channelMessage)",
      `            .on('channelMessage', function (srv, channel, msgStruct, cb) {
                historyKeeper.channelMessage(srv, channel, msgStruct, function (err) {
                    if (!err && typeof Env._publishCrossProcessFrame === 'function' && channel && channel.id && Array.isArray(msgStruct)) {
                        Env._publishCrossProcessFrame(channel.id, msgStruct);
                    }
                    if (typeof cb === 'function') cb(err);
                });
            })`,
      'api.js cross-process Netflux relay hook'
    );
    content = replaceExact(
      content,
      '            .register(historyKeeper.id, historyKeeper.directMessage);',
      `            .register(historyKeeper.id, historyKeeper.directMessage);
        if (typeof Env._onApiReady === 'function') {
            Env._onApiReady(Env);
        }`,
      'api.js ready callback'
    );
    content = replaceExact(
      content,
      '        // Store max active WS during the last day (reset when sending ping if enabled)\n        setInterval(() => {',
      '        // Store max active WS during the last day (reset when sending ping if enabled)\n        const _t1 = setInterval(() => {',
      'api.js track interval 1'
    );
    content = replaceExact(
      content,
      '        }, 10000);\n        // Clean up active registered users and channels (possible memory leak)\n        setInterval(() => {',
      '        }, 10000);\n        if (Array.isArray(Env._cleanupIntervals)) Env._cleanupIntervals.push(_t1);\n        // Clean up active registered users and channels (possible memory leak)\n        const _t2 = setInterval(() => {',
      'api.js track interval 2'
    );
    content = replaceExact(
      content,
      '        }, 30000);\n\n    });',
      '        }, 30000);\n        if (Array.isArray(Env._cleanupIntervals)) Env._cleanupIntervals.push(_t2);\n\n    });',
      'api.js track interval 2 end'
    );
    fs.writeFileSync(apiPath, content, 'utf8');
  }

  // 7. lib/commands/admin-rpc.js — remove worker_threads reference & cwd-relative paths
  {
    const adminPath = path.join(LIB_DIR, 'commands', 'admin-rpc.js');
    let content = fs.readFileSync(adminPath, 'utf8');
    content = replaceExact(
      content,
      "    const worker = new Worker('./lib/archive-account.js');",
      "    return void cb('E_UNSUPPORTED_IN_LOCAL_MODE');",
      'admin-rpc.js archiveAccount worker'
    );
    content = replaceExact(
      content,
      "    const worker = new Worker('./lib/archive-account.js');",
      "    return void cb('E_UNSUPPORTED_IN_LOCAL_MODE');",
      'admin-rpc.js restoreAccount worker'
    );
    content = replaceExact(
      content,
      "getFolderSize('./', waitFor(",
      "getFolderSize(Env.paths.base, waitFor(",
      'admin-rpc.js getFolderSize'
    );
    content = replaceExact(
      content,
      "Fse.unlink('./customize/CryptPad_logo_hero.svg',",
      "Fse.unlink(require('node:path').join(Env.paths.base, 'CryptPad_logo_hero.svg'),",
      'admin-rpc.js unlink logo'
    );
    content = replaceExact(
      content,
      "Fse.mkdirp('customize', {},",
      "Fse.mkdirp(Env.paths.base, {},",
      'admin-rpc.js mkdirp customize'
    );
    content = replaceExact(
      content,
      "Fse.writeFile('./customize/CryptPad_logo_hero.svg',",
      "Fse.writeFile(require('node:path').join(Env.paths.base, 'CryptPad_logo_hero.svg'),",
      'admin-rpc.js write logo'
    );
    fs.writeFileSync(adminPath, content, 'utf8');
  }

  // 8. lib/defaults.js — allow acde: scripts and Dopame OS window framing (no restrictive frame-ancestors)
  {
    const defaultsPath = path.join(LIB_DIR, 'defaults.js');
    let content = fs.readFileSync(defaultsPath, 'utf8');
    content = replaceExact(
      content,
      "        Env.enableEmbedding?  `frame-ancestors 'self' ${Env.protocol} vector:`: `frame-ancestors 'self' ${domain}`,\n        `worker-src 'self'`,",
      "        `worker-src 'self' blob:`,",
      'defaults.js frame-ancestors and worker-src'
    );
    content = replaceExact(
      content,
      `Default.contentSecurity = function (Env) {
    return (Default.commonCSP(Env).join('; ') + "script-src 'self' resource: " + Env.httpUnsafeOrigin).replace(/\\s+/g, ' ');
};

Default.padContentSecurity = function (Env) {
    return (Default.commonCSP(Env).join('; ') + "script-src 'self' 'unsafe-eval' 'unsafe-inline' resource: " + Env.httpUnsafeOrigin).replace(/\\s+/g, ' ');
};`,
      `Default.contentSecurity = function (Env) {
    return (Default.commonCSP(Env).join('; ') + "script-src 'self' resource: acde: " + Env.httpUnsafeOrigin).replace(/\\s+/g, ' ');
};

Default.padContentSecurity = function (Env) {
    return (Default.commonCSP(Env).join('; ') + "script-src 'self' 'unsafe-eval' 'unsafe-inline' resource: acde: " + Env.httpUnsafeOrigin).replace(/\\s+/g, ' ');
};`,
      'defaults.js allow acde: in script-src'
    );
    fs.writeFileSync(defaultsPath, content, 'utf8');
  }
}

function patchFrontendRuntime(publicDir: string): void {
  const wwwDir = publicDir;

  // 0. Dopame OS DOM compatibility: libacde's DOMStringMap (el.dataset) omits Object.prototype.hasOwnProperty.
  //    Patch less.min.js directly AND install a safe DOMStringMap.prototype shim in pre-loading.js & sframe-boot.js.
  {
    const lessFile = path.join(wwwDir, 'lib', 'less.min.js');
    let lessContent = fs.readFileSync(lessFile, 'utf8');
    lessContent = replaceExact(
      lessContent,
      'if(t.dataset.hasOwnProperty(n))',
      'if(Object.prototype.hasOwnProperty.call(t.dataset,n))',
      'less.min.js dataset.hasOwnProperty'
    );
    fs.writeFileSync(lessFile, lessContent, 'utf8');

    const domShim = `/* Dopame OS DOM compatibility shim */
(function(){try{if(typeof DOMStringMap!=='undefined'&&DOMStringMap.prototype&&typeof DOMStringMap.prototype.hasOwnProperty!=='function'){DOMStringMap.prototype.hasOwnProperty=Object.prototype.hasOwnProperty;}}catch(e){}})();\n`;
    for (const preloadJs of [
      path.join(publicDir, 'customize', 'pre-loading.js'),
      path.join(publicDir, 'customize.dist', 'pre-loading.js'),
      path.join(publicDir, 'pre-loading.js'),
    ]) {
      if (!fs.existsSync(preloadJs)) continue;
      const preloadContent = fs.readFileSync(preloadJs, 'utf8');
      if (!preloadContent.includes('Dopame OS DOM compatibility shim')) {
        fs.writeFileSync(preloadJs, domShim + preloadContent, 'utf8');
      }
    }
    const sframeBootPath = path.join(wwwDir, 'common', 'sframe-boot.js');
    const bootContent = fs.readFileSync(sframeBootPath, 'utf8');
    if (!bootContent.includes('Dopame OS DOM compatibility shim')) {
      fs.writeFileSync(sframeBootPath, domShim + bootContent, 'utf8');
    }
  }

  // 1. sframe-common-outer.js:
  //    - allow Dopame desktop window framing (disable window.top !== window alert)
  //    - guard postMessage JSON.parse against non-JSON frames from Dopame shell
  //    - route same-origin window.open calls to in-window navigation
  //    - expose currentPad.href + currentTitle to window.__DOPAME_CRYPTPAD__
  {
    const file = path.join(wwwDir, 'common', 'sframe-common-outer.js');
    let content = fs.readFileSync(file, 'utf8');

    content = replaceExact(
      content,
      `        if (window.top !== window) {
            // this is triggered if the intance's HTTP headers have permitted the app
            // to be loaded within an iframe, but the instance admin has not explicitly
            // enabled embedding via the admin panel. Their checkup page should tell them
            // how to correct this (Access-Control-Allow-Origin and CSP frame-ancestors).
            if (!ApiConfig.enableEmbedding) {
                return void window.alert(Messages.error_embeddingDisabled);
            }
            // even where embedding is not forbidden it should still be limited
            // to apps that are explicitly permitted
            if (!embeddableApps.includes(window.location.pathname)) {
                return void window.alert(Messages.error_embeddingDisabledSpecific);
            }
        }`,
      `        // Dopame OS embeds apps inside desktop window frames; allow framing locally.`,
      'sframe-common-outer.js framing check'
    );

    content = replaceExact(
      content,
      `        var onMsg = function (msg) {
            var data = typeof(msg.data) === "string" ? JSON.parse(msg.data) : msg.data;
            if (!data || data.q !== 'READY') { return; }`,
      `        var onMsg = function (msg) {
            var data;
            try { data = typeof(msg.data) === "string" ? JSON.parse(msg.data) : msg.data; } catch (e) { return; }
            if (!data || data.q !== 'READY') { return; }`,
      'sframe-common-outer.js safe JSON.parse'
    );

    content = replaceExact(
      content,
      `                var openURL = function (url) {
                    if (!url) { return; }
                    var a = window.open(url);
                    if (!a) {
                        sframeChan.event('EV_POPUP_BLOCKED');
                    }
                };`,
      `                var openURL = function (url) {
                    if (!url) { return; }
                    try {
                        var parsedUrl = new URL(url, window.location.origin);
                        if (parsedUrl.origin === window.location.origin) {
                            window.location.href = parsedUrl.pathname + parsedUrl.search + parsedUrl.hash;
                            return;
                        }
                    } catch (e) {}
                    if (typeof window.__DOPAME_OPEN_EXTERNAL__ === 'function') {
                        window.__DOPAME_OPEN_EXTERNAL__(url);
                        return;
                    }
                    var a = window.open(url);
                    if (!a) {
                        sframeChan.event('EV_POPUP_BLOCKED');
                    }
                };`,
      'sframe-common-outer.js openURL same-window navigation'
    );

    content = replaceExact(
      content,
      `                var url = Utils.Hash.getNewPadURL(href, obj);
                window.open(url);`,
      `                var url = Utils.Hash.getNewPadURL(href, obj);
                window.location.href = url;`,
      'sframe-common-outer.js EV_MAKE_A_COPY'
    );

    content = replaceExact(
      content,
      `            sframeChan.on('EV_OPEN_VIEW_URL', function () {
                var url = Utils.Hash.hashToHref(hashes.viewHash, 'form');
                var a = window.open(url);
                if (!a) {
                    sframeChan.event('EV_POPUP_BLOCKED');
                }
            });`,
      `            sframeChan.on('EV_OPEN_VIEW_URL', function () {
                var url = Utils.Hash.hashToHref(hashes.viewHash, 'form');
                window.location.href = url;
            });`,
      'sframe-common-outer.js EV_OPEN_VIEW_URL'
    );

    content = replaceExact(
      content,
      `                document.title = newTitle;
                sframeChan.event('EV_IFRAME_TITLE', newTitle);
                if (SecureModal.modal) { SecureModal.modal.setTitle(newTitle); }`,
      `                document.title = newTitle;
                window.__DOPAME_CRYPTPAD__ = {
                    href: (currentPad && currentPad.href) || window.location.href,
                    title: currentTitle || newTitle,
                    pathname: window.location.pathname,
                    loggedIn: Boolean(Utils.LocalStore && Utils.LocalStore.isLoggedIn && Utils.LocalStore.isLoggedIn()),
                    username: (function () { try { return localStorage.getItem('User_name') || ''; } catch (e) { return ''; } }())
                };
                if (typeof window.__DOPAME_NOTIFY_STATE__ === 'function') {
                    window.__DOPAME_NOTIFY_STATE__(window.__DOPAME_CRYPTPAD__);
                }
                sframeChan.event('EV_IFRAME_TITLE', newTitle);
                if (SecureModal.modal) { SecureModal.modal.setTitle(newTitle); }`,
      'sframe-common-outer.js bridge state'
    );

    const appsWithTemplates = fs
      .readdirSync(wwwDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(wwwDir, entry.name, 'templates.js')))
      .map((entry) => entry.name);
    content = replaceExact(
      content,
      `            sframeChan.on('Q_CREATE_TEMPLATES', function (type, cb) {
                var templates;
                nThen(function (waitFor) {
                    var next = waitFor();
                    require([
                        '/'+type+'/templates.js'
                    ], function (Templates) {`,
      `            sframeChan.on('Q_CREATE_TEMPLATES', function (type, cb) {
                var templates;
                var builtinTemplateTypes = ${JSON.stringify(appsWithTemplates)};
                nThen(function (waitFor) {
                    if (builtinTemplateTypes.indexOf(type) === -1) { return; }
                    var next = waitFor();
                    require([
                        '/'+type+'/templates.js'
                    ], function (Templates) {`,
      'sframe-common-outer.js skip missing templates.js 404 probe'
    );

    fs.writeFileSync(file, content, 'utf8');
  }

  // 2. sframe-boot.js — safe JSON.parse on postMessage & allow local static .acde/web/ inner.html without eval-blocking CSP header
  {
    const file = path.join(wwwDir, 'common', 'sframe-boot.js');
    let content = fs.readFileSync(file, 'utf8');
    content = replaceExact(
      content,
      `if (!/^\\/(sheet|doc|presentation|unsafeiframe)/.test(window.location.pathname) && !caughtEval) {`,
      `if (false && !/^\\/(sheet|doc|presentation|unsafeiframe)/.test(window.location.pathname) && !caughtEval) {`,
      'sframe-boot.js disable eval panic for local static web root'
    );
    content = replaceExact(
      content,
      `    var onReply = function (msg) {
        var data = JSON.parse(msg.data);`,
      `    var onReply = function (msg) {
        var data;
        try { data = typeof msg.data === 'string' ? JSON.parse(msg.data) : msg.data; } catch (e) { return; }
        if (!data) { return; }`,
      'sframe-boot.js safe JSON.parse'
    );
    fs.writeFileSync(file, content, 'utf8');
  }

  // 3. sframe-common.js — same-origin links navigate directly instead of popup /bounce/
  {
    const file = path.join(wwwDir, 'common', 'sframe-common.js');
    let content = fs.readFileSync(file, 'utf8');
    content = replaceExact(
      content,
      `    funcs.openUnsafeURL = function (url) {
        var bounceHref = window.location.origin + '/bounce/#' + encodeURIComponent(url);
        window.open(bounceHref);
    };`,
      `    funcs.openUnsafeURL = function (url) {
        try {
            var parsed = new URL(url, window.location.origin);
            if (parsed.origin === window.location.origin) {
                funcs.gotoURL(parsed.pathname + parsed.search + parsed.hash);
                return;
            }
        } catch (e) {}
        var bounceHref = window.location.origin + '/bounce/#' + encodeURIComponent(url);
        funcs.gotoURL(bounceHref);
    };`,
      'sframe-common.js openUnsafeURL'
    );
    fs.writeFileSync(file, content, 'utf8');
  }

  // 4. onlyoffice/main.js & onlyoffice/ooiframe.js
  {
    const ooMain = path.join(wwwDir, 'common', 'onlyoffice', 'main.js');
    let content = fs.readFileSync(ooMain, 'utf8');
    content = replaceExact(
      content,
      'window.open(parsed.getUrl(opts));',
      'window.location.href = parsed.getUrl(opts);',
      'onlyoffice/main.js open version'
    );
    fs.writeFileSync(ooMain, content, 'utf8');

    const ooIframe = path.join(wwwDir, 'common', 'onlyoffice', 'ooiframe.js');
    let iframeContent = fs.readFileSync(ooIframe, 'utf8');
    iframeContent = replaceExact(
      iframeContent,
      `            var onMsg = function (msg) {
                var data = typeof(msg.data) === "object" ? msg.data : JSON.parse(msg.data);
                if (data.q !== 'READY') { return; }`,
      `            var onMsg = function (msg) {
                var data;
                try { data = typeof(msg.data) === "object" ? msg.data : JSON.parse(msg.data); } catch (e) { return; }
                if (!data || data.q !== 'READY') { return; }`,
      'onlyoffice/ooiframe.js safe JSON.parse'
    );
    iframeContent = replaceExact(
      iframeContent,
      `                var whenReady = function (msg) {
                    if (msg.source !== iframe) { return; }
                    var data = JSON.parse(msg.data);`,
      `                var whenReady = function (msg) {
                    if (msg.source !== iframe) { return; }
                    var data;
                    try { data = typeof(msg.data) === "string" ? JSON.parse(msg.data) : msg.data; } catch (e) { return; }`,
      'onlyoffice/ooiframe.js safe whenReady JSON.parse'
    );
    fs.writeFileSync(ooIframe, iframeContent, 'utf8');

    const commonUtil = path.join(wwwDir, 'common', 'common-util.js');
    if (fs.existsSync(commonUtil)) {
      let utilContent = fs.readFileSync(commonUtil, 'utf8');
      utilContent = replaceExact(
        utilContent,
        `    Util.find = function (map, path) {
        var l = path.length;
        for (var i = 0; i < l; i++) {
            if (typeof(map[path[i]]) === 'undefined') { return; }
            map = map[path[i]];
        }
        return map;
    };`,
        `    Util.find = function (map, path) {
        if (!map || typeof map !== 'object') { return; }
        var l = path.length;
        for (var i = 0; i < l; i++) {
            if (!map || typeof(map[path[i]]) === 'undefined') { return; }
            map = map[path[i]];
        }
        return map;
    };`,
        'common-util.js null-safe Util.find'
      );
      fs.writeFileSync(commonUtil, utilContent, 'utf8');
    }

    const ooInner = path.join(wwwDir, 'common', 'onlyoffice', 'inner.js');
    let ooInnerContent = fs.readFileSync(ooInner, 'utf8');
    ooInnerContent = replaceExact(
      ooInnerContent,
      `        var makeCheckpoint = function (force) {
            if (APP.cantCheckpoint) { return; } // TOO_LARGE`,
      `        var makeCheckpoint = function (force) {
            if (APP.cantCheckpoint) { return; } // TOO_LARGE
            if (!getEditor()) { return; }`,
      'onlyoffice/inner.js skip binary checkpoint when editor iframe is isolated'
    );
    ooInnerContent = replaceExact(
      ooInnerContent,
      `            if (type === "presentation" && (APP.themeChanged || APP.themeRemote) && b &&`,
      `            if (type === "presentation" && editor && (APP.themeChanged || APP.themeRemote) && b &&`,
      'onlyoffice/inner.js null-guard editor in handleLock'
    );
    ooInnerContent = replaceExact(
      ooInnerContent,
      `                if (APP.startNew) {
                    var w = getWindow();
                    if (lang === "fr") { lang = 'fr-fr'; }
                    var l = w.Common.util.LanguageInfo.getLocalLanguageCode(lang);
                    getEditor().asc_setDefaultLanguage(l);
                }`,
      `                if (APP.startNew) {
                    var w = getWindow();
                    if (w && w.Common && w.Common.util && w.Common.util.LanguageInfo && getEditor()) {
                        if (lang === "fr") { lang = 'fr-fr'; }
                        var l = w.Common.util.LanguageInfo.getLocalLanguageCode(lang);
                        getEditor().asc_setDefaultLanguage(l);
                    }
                }`,
      'onlyoffice/inner.js null-guard startNew editor language'
    );
    ooInnerContent = replaceExact(
      ooInnerContent,
      `            console.error('updated config', ooconfig);`,
      `            debug('updated config', ooconfig);`,
      'onlyoffice/inner.js silence debug console.error'
    );
    ooInnerContent = replaceExact(
      ooInnerContent,
      `            APP.docEditor = new window.DocsAPI.DocEditor("cp-app-oo-placeholder-a", APP.ooconfig);

            ooLoaded = true;
            if (content.version < 7) {
                makeChannel();
                return;
            }
            APP.docEditor.connectMockServer({
                onMessage: fromOOHandler,
                getParticipants: getParticipants,
                onAuth: onAuth,
                getImageURL: getImageURL,
                getInitialChanges: getInitialChanges,
            });`,
      `            const launchEditor = function (docUrl) {
                if (docUrl && APP.ooconfig && APP.ooconfig.document) {
                    APP.ooconfig.document.url = docUrl;
                }
                APP.docEditor = new window.DocsAPI.DocEditor("cp-app-oo-placeholder-a", APP.ooconfig);

                ooLoaded = true;
                if (content.version < 7) {
                    makeChannel();
                    return;
                }
                APP.docEditor.connectMockServer({
                    onMessage: fromOOHandler,
                    getParticipants: getParticipants,
                    onAuth: onAuth,
                    getImageURL: getImageURL,
                    getInitialChanges: getInitialChanges,
                });
            };
            if (blob && typeof FileReader !== 'undefined') {
                var docReader = new FileReader();
                docReader.onload = function () {
                    launchEditor(typeof docReader.result === 'string' ? docReader.result : APP.ooconfig.document.url);
                };
                docReader.onerror = function () {
                    launchEditor(APP.ooconfig.document.url);
                };
                docReader.readAsDataURL(blob);
            } else {
                launchEditor(APP.ooconfig.document.url);
            }`,
      'onlyoffice/inner.js data-URL document handoff for Dopame nested iframe'
    );
    fs.writeFileSync(ooInner, ooInnerContent, 'utf8');
  }

  // 4b. common/store-interface.js — filter WW_READY handshake string from Web Worker to avoid JSON.parse warn
  {
    const storeIface = path.join(wwwDir, 'common', 'store-interface.js');
    let content = fs.readFileSync(storeIface, 'utf8');
    content = replaceExact(
      content,
      `                worker.onmessage = function (ev) {
                    msgEv.fire(ev);
                };`,
      `                worker.onmessage = function (ev) {
                    if (ev.data === "WW_READY") {
                        return;
                    }
                    msgEv.fire(ev);
                };`,
      'store-interface.js ignore WW_READY'
    );
    fs.writeFileSync(storeIface, content, 'utf8');
  }

  // 4c. Rich Text (/pad/) — Dopame WebView isolates child iframe DOM (contentWindow.document is undefined),
  //     so adapt CKEditor 4 to an in-document contenteditable divarea while preserving upstream BODY HyperJSON wire format.
  {
    const wysiwygFile = path.join(wwwDir, 'pad', 'wysiwygarea-plugin.js');
    fs.writeFileSync(
      wysiwygFile,
      `define(['/api/config'], function () {
    CKEDITOR.plugins.registered.wysiwygarea.init = function (editor) {
        editor.addMode('wysiwyg', function (callback) {
            var editingBlock = CKEDITOR.dom.element.createFromHtml(
                '<div class="cke_wysiwyg_div cke_wysiwyg_frame cke_reset cke_enable_context_menu" hidefocus="true"></div>'
            );
            editingBlock.setAttribute('role', 'textbox');
            editingBlock.setAttribute('aria-multiline', 'true');
            editingBlock.setAttribute('aria-label', editor.title || 'Rich Text Editor');
            editingBlock.setAttribute('tabIndex', editor.tabIndex);
            var contentSpace = editor.ui.space('contents');
            contentSpace.append(editingBlock);
            var editable = editor.editable(editingBlock);
            editable.detach = CKEDITOR.tools.override(editable.detach, function (org) {
                return function () {
                    org.apply(this, arguments);
                    this.remove();
                };
            });
            editor.setData(editor.getData(1), callback);
            editor.fire('contentDom');
            setTimeout(function () {
                editor.fire('dataReady');
            }, 0);
        });
    };

    CKEDITOR.editor.prototype.addContentsCss = function (cssPath) {
        var cfg = this.config;
        var curContentsCss = cfg.contentsCss;
        if (!CKEDITOR.tools.isArray(curContentsCss)) {
            cfg.contentsCss = curContentsCss ? [curContentsCss] : [];
        }
        cfg.contentsCss.push(cssPath);
    };
});
`,
      'utf8'
    );

    const padInner = path.join(wwwDir, 'pad', 'inner.js');
    let padContent = fs.readFileSync(padInner, 'utf8');

    padContent = replaceExact(
      padContent,
      `    var hjsonToDom = function(H) {
        var dom = Hyperjson.toDOM(H);
        removeListeners(dom);
        return dom;
    };`,
      `    var hjsonToDom = function(H) {
        var target = H;
        if (Array.isArray(H) && H[0] === 'BODY' && window.inner && window.inner.tagName === 'DIV') {
            var attrs = Object.assign({}, H[1] || {});
            var preserve = ['class', 'style', 'role', 'aria-multiline', 'aria-label', 'title', 'tabindex', 'hidefocus'];
            for (var pi = 0; pi < preserve.length; pi++) {
                var attrName = preserve[pi];
                var attrVal = window.inner.getAttribute(attrName);
                if (attrVal !== null) {
                    attrs[attrName] = attrVal;
                }
            }
            target = ['DIV', attrs, H[2]];
        }
        var dom = Hyperjson.toDOM(target);
        removeListeners(dom);
        return dom;
    };`,
      'pad/inner.js hjsonToDom divarea wrapper'
    );

    padContent = replaceExact(
      padContent,
      `                if (info.node && info.node.tagName === 'BODY') {
                    if (info.diff.action === 'removeAttribute' && ['class', 'spellcheck'].indexOf(info.diff.name) !== -1) {
                        return true;
                    }
                }`,
      `                if (info.node && (info.node.tagName === 'BODY' || info.node === window.inner)) {
                    if (info.diff.action === 'removeAttribute' && ['class', 'spellcheck', 'style', 'role', 'aria-multiline', 'aria-label', 'tabindex', 'hidefocus'].indexOf(info.diff.name) !== -1) {
                        return true;
                    }
                }`,
      'pad/inner.js preDiffApply root attrs'
    );

    padContent = replaceExact(
      padContent,
      `                // Do not change the spellcheck value in view mode
                if (readOnly && info.node && info.node.tagName === 'BODY' &&
                    info.diff.action === 'modifyAttribute' && info.diff.name === 'spellcheck') {
                    return true;
                }
                // Do not change the contenteditable value in view mode
                if (readOnly && info.node && info.node.tagName === 'BODY' &&
                    info.diff.action === 'modifyAttribute' && info.diff.name === 'contenteditable') {
                    return true;
                }`,
      `                // Do not change the spellcheck value in view mode
                if (readOnly && info.node && (info.node.tagName === 'BODY' || info.node === window.inner) &&
                    info.diff.action === 'modifyAttribute' && info.diff.name === 'spellcheck') {
                    return true;
                }
                // Do not change the contenteditable value in view mode
                if (readOnly && info.node && (info.node.tagName === 'BODY' || info.node === window.inner) &&
                    info.diff.action === 'modifyAttribute' && info.diff.name === 'contenteditable') {
                    return true;
                }`,
      'pad/inner.js preDiffApply readOnly root'
    );

    padContent = replaceExact(
      padContent,
      `        var $html = $('html');
        var $faLink = $html.find('head link[href*="/components/components-font-awesome/css/font-awesome.min.css"]');
        if ($faLink.length) {
            $html.find('iframe').contents().find('head').append($faLink.clone());
        }

        var ml = editor._.magiclineBackdoor.that.line.$;
        [ml, ml.parentElement].forEach(function(el) {
            el.setAttribute('class', 'non-realtime');
        });

        window.editor = editor;

        var $iframe = $('html').find('iframe').contents();
        var ifrWindow = $html.find('iframe')[0].contentWindow;

        var customCss = '/customize/ckeditor-contents.css?' + window.CKEDITOR.CRYPTPAD_URLARGS;
        $iframe.find('head').append('<link href="' + customCss + '" type="text/css" rel="stylesheet" _fcktemp="true"/>');
        $('#cp-app-pad-editor').show();

        framework._.sfCommon.addShortcuts(ifrWindow);

        mkPrintButton(framework, editor, Ckeditor);

        var documentBody = ifrWindow.document.body;`,
      `        var ml = editor._.magiclineBackdoor && editor._.magiclineBackdoor.that && editor._.magiclineBackdoor.that.line && editor._.magiclineBackdoor.that.line.$;
        if (ml) {
            [ml, ml.parentElement].forEach(function(el) {
                if (el) { el.setAttribute('class', 'non-realtime'); }
            });
        }

        window.editor = editor;

        var $editableDiv = $contentContainer.find('.cke_wysiwyg_div');
        var $iframe = $editableDiv;
        var ifrWindow = window;

        $('#cp-app-pad-editor').show();

        framework._.sfCommon.addShortcuts(ifrWindow);

        mkPrintButton(framework, editor, Ckeditor);

        var documentBody = $editableDiv[0] || (editor.editable() && editor.editable().$);`,
      'pad/inner.js divarea editable resolution'
    );

    padContent = replaceExact(
      padContent,
      `                    var $iframe = $('iframe').contents();`,
      `                    var $iframe = $('#cke_1_contents .cke_wysiwyg_div');`,
      'pad/inner.js toc scroll target'
    );

    padContent = replaceExact(
      padContent,
      `            // Get scroll position
            var sTop = $iframe.scrollTop();
            var sTopMax = $iframe.innerHeight() - $('iframe').innerHeight();
            var scrollMax = Math.abs(sTop - sTopMax) < 1 && sTop;`,
      `            // Get scroll position
            var sTop = $iframe.scrollTop() || 0;
            var elScroll = $iframe[0];
            var sTopMax = elScroll ? Math.max(0, elScroll.scrollHeight - elScroll.clientHeight) : 0;
            var scrollMax = Math.abs(sTop - sTopMax) < 1 && sTop;`,
      'pad/inner.js scroll position divarea'
    );

    padContent = replaceExact(
      padContent,
      `            if (scrollMax) {
                $iframe.scrollTop($iframe.innerHeight());
            }`,
      `            if (scrollMax && $iframe[0]) {
                $iframe.scrollTop($iframe[0].scrollHeight);
            }`,
      'pad/inner.js scroll restore divarea'
    );

    padContent = replaceExact(
      padContent,
      `            var hjson = Hyperjson.fromDOM(inner, shouldSerialize, hjsonFilters);

            return hjson;`,
      `            var hjson = Hyperjson.fromDOM(inner, shouldSerialize, hjsonFilters);
            if (Array.isArray(hjson) && hjson[0] === 'DIV') {
                hjson[0] = 'BODY';
            }

            return hjson;`,
      'pad/inner.js serialize root as BODY'
    );

    padContent = replaceExact(
      padContent,
      `                $('iframe.cke_wysiwyg_frame').css('width', '');
                $('iframe.cke_wysiwyg_frame').css('height', '');`,
      `                $('.cke_wysiwyg_frame').css('width', '');
                $('.cke_wysiwyg_frame').css('height', '');`,
      'pad/inner.js maximize divarea'
    );

    padContent = replaceExact(
      padContent,
      `                if (data) {
                    $iframe.find('body').attr('spellcheck', true);
                }`,
      `                if (data) {
                    $inner.attr('spellcheck', true);
                }`,
      'pad/inner.js spellcheck divarea'
    );

    padContent = replaceExact(
      padContent,
      `        $('.cke_toolbox_main').find('.cke_button, .cke_combo_button').mousedown(function() {
            buttonScrollTop = $('iframe').contents().scrollTop();
            setTimeout(function() {
                $('iframe').contents().scrollTop(buttonScrollTop);
            });
        });`,
      `        $('.cke_toolbox_main').find('.cke_button, .cke_combo_button').mousedown(function() {
            buttonScrollTop = $iframe.scrollTop();
            setTimeout(function() {
                $iframe.scrollTop(buttonScrollTop);
            });
        });`,
      'pad/inner.js toolbar scroll preserve divarea'
    );

    padContent = replaceExact(
      padContent,
      `                var $iframe = $('iframe').contents();
                /*if (window.CryptPad_theme === 'dark') {
                    $iframe.find('html').addClass('cp-dark').css({
                        'background-color': '#323232', // grey_850
                        'color': '#EEEEEE' // dark text_col
                    });
                } else {
                    $iframe.find('html').css({
                        'background-color': '#FFF'
                    });
                }*/
                $iframe.find('html').css({
                    'background-color': '#FFF'
                });`,
      `                $('#cke_1_contents .cke_wysiwyg_div').css({
                    'background-color': '#FFF'
                });`,
      'pad/inner.js init background divarea'
    );

    fs.writeFileSync(padInner, padContent, 'utf8');

    // pad/cursor.js — treat inner div same as BODY
    const padCursor = path.join(wwwDir, 'pad', 'cursor.js');
    let padCursorContent = fs.readFileSync(padCursor, 'utf8');
    padCursorContent = replaceExact(
      padCursorContent,
      `if (r[t].el.nodeName.toUpperCase() === 'BODY') {`,
      `if (r[t].el.nodeName.toUpperCase() === 'BODY' || r[t].el === inner) {`,
      'pad/cursor.js inner root check'
    );
    fs.writeFileSync(padCursor, padCursorContent, 'utf8');

    // common/cursor.js — guard selection outside inner div in divarea mode
    const commonCursor = path.join(wwwDir, 'common', 'cursor.js');
    let commonCursorContent = fs.readFileSync(commonCursor, 'utf8');
    commonCursorContent = replaceExact(
      commonCursorContent,
      `                        while (current !== element) {
                            path.unshift(current);
                            current = current.parentNode;
                        }

                        if (current === element) { // Should always be the case
                            o[t] = offsetInNode(current, 0, path, inNode);
                        } else {
                            console.error('???');
                        }`,
      `                        while (current && current !== element) {
                            path.unshift(current);
                            current = current.parentNode;
                        }

                        if (current === element) {
                            o[t] = offsetInNode(current, 0, path, inNode);
                        }`,
      'common/cursor.js guard selection outside inner'
    );
    fs.writeFileSync(commonCursor, commonCursorContent, 'utf8');

    // pad/comments.js — place comment bubble next to .cke_wysiwyg_div
    const padComments = path.join(wwwDir, 'pad', 'comments.js');
    let padCommentsContent = fs.readFileSync(padComments, 'utf8');
    padCommentsContent = replaceExact(
      padCommentsContent,
      `Env.$contentContainer.find('iframe').before(h('div.cp-comment-bubble', button));`,
      `Env.$contentContainer.find('iframe, .cke_wysiwyg_div').first().before(h('div.cp-comment-bubble', button));`,
      'pad/comments.js divarea bubble anchor'
    );
    fs.writeFileSync(padComments, padCommentsContent, 'utf8');

    // pad/csp.js — use .cke_wysiwyg_div for scroll preservation and inline (unframed) panels when iframe DOM is isolated
    const padCsp = path.join(wwwDir, 'pad', 'csp.js');
    let padCspContent = fs.readFileSync(padCsp, 'utf8');
    padCspContent = replaceExact(
      padCspContent,
      `    var $iframe = $('iframe').contents().find('html');`,
      `    var $iframe = $('#cke_1_contents .cke_wysiwyg_div');`,
      'pad/csp.js divarea scroll container'
    );
    padCspContent = replaceExact(
      padCspContent,
      `                if ( this.isFramed ) {`,
      `                if ( this.isFramed ) {
                    var _probeIframe = this.document.getById( this.id + '_frame' );
                    var _probeDoc = null;
                    try { _probeDoc = _probeIframe && _probeIframe.getFrameDocument && _probeIframe.getFrameDocument(); } catch (e) { _probeDoc = null; }
                    if ( !_probeDoc || !_probeDoc.$ ) {
                        this.isFramed = false;
                        if ( _probeIframe ) { _probeIframe.remove(); }
                        holder = this.document.getById( this.id );
                        holder.setStyles({ background: '#ffffff', overflow: 'auto', maxHeight: '280px', padding: '4px' });
                        $(holder.$).on('click dragstart mouseover mouseout', '.cke_button, a.cke_colormore, a.cke_colorbox, .cke_colorauto, .cke_combo_button, .cke_panel_listItem a, a.cke_menubutton', function (e) {
                            e.preventDefault();
                            if (e.type === 'dragstart') { return false; }
                            var attr = $(e.currentTarget).attr('oon' + e.type);
                            if (!attr) { return; }
                            var reg = /CKEDITOR.tools.callFunction\\(([0-9]+),'?([^'"]+)'?(,'([^']+)')?\\);/;
                            var reg2 = /CKEDITOR.tools.callFunction\\(([0-9]+),'?([^'",]+)'?(,'([^']+)')?, this\\);/;
                            var match = attr.match(reg);
                            var lastArg;
                            if (!match) {
                                match = attr.match(reg2);
                                if (!match) { return; }
                                lastArg = this;
                            }
                            var f = match[1];
                            var el = match[2] !== 'null' ? match[2] : null;
                            var s = $iframe.scrollTop();
                            CKEDITOR.tools.callFunction(Number(f), el, match[4], lastArg);
                            $iframe.scrollTop(s);
                        });
                        this.isLoaded = true;
                        if (this.onLoad) { this.onLoad(); }
                        this._.holder = holder;
                        return holder;
                    }
                }
                if ( this.isFramed ) {`,
      'pad/csp.js unframed panel fallback'
    );
    fs.writeFileSync(padCsp, padCspContent, 'utf8');

    // customize/ckeditor-config.js — disable external versionCheck request
    const ckConfig = path.join(wwwDir, 'customize', 'ckeditor-config.js');
    if (fs.existsSync(ckConfig)) {
      let ckContent = fs.readFileSync(ckConfig, 'utf8');
      ckContent = replaceExact(
        ckContent,
        `    config.disableObjectResizing = true;`,
        `    config.disableObjectResizing = true;\n    config.versionCheck = false;`,
        'ckeditor-config.js disable versionCheck'
      );
      fs.writeFileSync(ckConfig, ckContent, 'utf8');
    }

    // pad/app-pad.less — style .cke_wysiwyg_div identically to the original editor page canvas
    const padLess = path.join(wwwDir, 'pad', 'app-pad.less');
    let padLessContent = fs.readFileSync(padLess, 'utf8');
    padLessContent = replaceExact(
      padLessContent,
      `        iframe {
            background-color: transparent;
            flex: 1;
            min-width: 0;
            order: 1;
        }`,
      `        iframe, .cke_wysiwyg_div {
            background-color: #ffffff;
            color: #1e293b;
            flex: 1;
            min-width: 0;
            order: 1;
            overflow-y: auto;
            padding: 24px 32px;
            box-sizing: border-box;
            outline: none;
            font-family: sans-serif, Arial, Verdana, "Trebuchet MS";
            font-size: 16px;
            line-height: 1.6;
            word-wrap: break-word;
            ul, ol {
                padding-left: 36px;
                margin: 8px 0;
            }
            p {
                margin: 0 0 10px 0;
            }
            blockquote {
                font-style: italic;
                border-left: 4px solid #cbd5e1;
                padding-left: 16px;
                margin: 8px 0;
            }
            .cp-cursor-position {
                cursor: default;
                background-color: #ef4444;
                padding: 0 1px;
                border: 2px solid #ef4444;
            }
        }`,
      'pad/app-pad.less divarea layout'
    );
    padLessContent = replaceExact(
      padLessContent,
      `            iframe {
                margin: 0 30px;
                max-width: 800px;
            }`,
      `            iframe, .cke_wysiwyg_div {
                margin: 0 30px;
                max-width: 800px;
            }`,
      'pad/app-pad.less divarea page width'
    );
    fs.writeFileSync(padLess, padLessContent, 'utf8');

    // pad/links.js — avoid window.open() in single-window WebView and support divarea scroll container
    const padLinks = path.join(wwwDir, 'pad', 'links.js');
    let padLinksContent = fs.readFileSync(padLinks, 'utf8');
    padLinksContent = replaceExact(
      padLinksContent,
      `            var bounceHref = window.location.origin + '/bounce/#' + encodeURIComponent(href);
            window.open(bounceHref);`,
      `            var bounceHref = window.location.origin + '/bounce/#' + encodeURIComponent(href);
            try { (window.top || window).location.href = bounceHref; } catch (e) { window.location.href = bounceHref; }`,
      'pad/links.js same-window open'
    );
    padLinksContent = replaceExact(
      padLinksContent,
      `        var $iframe = $('html').find('iframe').contents();`,
      `        var $iframe = $('#cke_1_contents .cke_wysiwyg_div');`,
      'pad/links.js divarea scroll container'
    );
    padLinksContent = replaceExact(
      padLinksContent,
      `                            var bounceHref = window.location.origin + '/bounce/#' + encodeURIComponent(href);
                            window.open(bounceHref);`,
      `                            var bounceHref = window.location.origin + '/bounce/#' + encodeURIComponent(href);
                            try { (window.top || window).location.href = bounceHref; } catch (e) { window.location.href = bounceHref; }`,
      'pad/links.js context menu same-window open'
    );
    fs.writeFileSync(padLinks, padLinksContent, 'utf8');
  }

  // 4c. common/inner/share.js & common/inner/sidebar-layout.js — eliminate remaining window.open() calls
  {
    const shareJs = path.join(wwwDir, 'common', 'inner', 'share.js');
    let shareContent = fs.readFileSync(shareJs, 'utf8');
    shareContent = replaceExact(
      shareContent,
      `                    if (opts.static) {
                        common.openUnsafeURL(v);
                        return true;
                    }
                    window.open(v);
                    return true;`,
      `                    if (opts.static) {
                        common.openUnsafeURL(v);
                        return true;
                    }
                    common.openURL(v);
                    return true;`,
      'common/inner/share.js route open through common.openURL'
    );
    fs.writeFileSync(shareJs, shareContent, 'utf8');

    const sidebarJs = path.join(wwwDir, 'common', 'inner', 'sidebar-layout.js');
    let sidebarContent = fs.readFileSync(sidebarJs, 'utf8');
    sidebarContent = replaceExact(
      sidebarContent,
      `            common = {
                openURL: url => {
                    window.open(url);
                },
                openUnsafeURL: url => {
                    window.open(ApiConfig.httpSafeOrigin + '/bounce/#' + encodeURIComponent(url));
                }
            };`,
      `            common = {
                openURL: url => {
                    try { (window.top || window).location.href = url; } catch (e) { window.location.href = url; }
                },
                openUnsafeURL: url => {
                    var target = ApiConfig.httpSafeOrigin + '/bounce/#' + encodeURIComponent(url);
                    try { (window.top || window).location.href = target; } catch (e) { window.location.href = target; }
                }
            };`,
      'common/inner/sidebar-layout.js same-window shim'
    );
    fs.writeFileSync(sidebarJs, sidebarContent, 'utf8');

    // common/common-login.js — avoid console.error(404) when checking whether a new username already exists during registration
    const commonLoginJs = path.join(wwwDir, 'common', 'common-login.js');
    let commonLoginContent = fs.readFileSync(commonLoginJs, 'utf8');
    commonLoginContent = replaceExact(
      commonLoginContent,
      `                    // Some other error?
                    if (err) {
                        console.error(err);
                        w.abort();
                        return void done();
                    }`,
      `                    if (err === 404 && isRegister) {
                        w.abort();
                        return void done();
                    }

                    // Some other error?
                    if (err) {
                        console.error(err);
                        w.abort();
                        return void done();
                    }`,
      'common/common-login.js silence expected 404 probe on new registration'
    );
    fs.writeFileSync(commonLoginJs, commonLoginContent, 'utf8');
  }

  // 4d. kanban/inner.js & kanban/app-kanban.less — expose kanban bridge, improve a11y labels, enlarge empty-column dropzone
  {
    const kanbanInner = path.join(wwwDir, 'kanban', 'inner.js');
    let kanbanContent = fs.readFileSync(kanbanInner, 'utf8');
    kanbanContent = replaceExact(
      kanbanContent,
      `        var addBoardDefault = document.getElementById('kanban-addboard');
        let $addBoard = $(addBoardDefault).attr('tabindex', 0);
        $(addBoardDefault).attr('title', Messages.kanban_addBoard);`,
      `        var addBoardDefault = document.getElementById('kanban-addboard');
        let $addBoard = $(addBoardDefault).attr('tabindex', 0).attr('role', 'button').attr('aria-label', Messages.kanban_addBoard || 'Add column');
        $(addBoardDefault).attr('title', Messages.kanban_addBoard);`,
      'kanban/inner.js addboard a11y'
    );
    kanbanContent = replaceExact(
      kanbanContent,
      `            var small = h('button.cp-kanban-view-small', Icons.get('kanban-minimize'));
            var big = h('button.cp-kanban-view', Icons.get('kanban-maximize'));`,
      `            var small = h('button.cp-kanban-view-small', { 'aria-label': 'Compact kanban cards', title: 'Compact kanban cards' }, Icons.get('kanban-minimize'));
            var big = h('button.cp-kanban-view', { 'aria-label': 'Expanded kanban cards', title: 'Expanded kanban cards' }, Icons.get('kanban-maximize'));`,
      'kanban/inner.js view toggle a11y'
    );
    kanbanContent = replaceExact(
      kanbanContent,
      `        addControls();

        return kanban;`,
      `        addControls();

        window.__DOPAME_KANBAN__ = {
            kanban: kanban,
            framework: framework,
            Util: Util,
            updateBoards: _updateBoards
        };

        return kanban;`,
      'kanban/inner.js expose __DOPAME_KANBAN__ bridge'
    );
    fs.writeFileSync(kanbanInner, kanbanContent, 'utf8');

    const kanbanLess = path.join(wwwDir, 'kanban', 'app-kanban.less');
    let kanbanLessContent = fs.readFileSync(kanbanLess, 'utf8');
    kanbanLessContent = replaceExact(
      kanbanLessContent,
      `            min-height: 38px; // Size of one card`,
      `            min-height: 64px; // Larger dropzone for reliable drag-and-drop into empty columns`,
      'kanban/app-kanban.less larger empty column dropzone'
    );
    fs.writeFileSync(kanbanLess, kanbanLessContent, 'utf8');
  }

  // 5. bounce/main.js — replace blocking window.alert / window.confirm with non-blocking DOM prompt
  {
    const bounceMain = path.join(wwwDir, 'bounce', 'main.js');
    fs.writeFileSync(
      bounceMain,
      `define(['/api/config'], function (ApiConfig) {
    var renderNotice = function (title, body, targetHref) {
        document.body.innerHTML = '';
        var wrap = document.createElement('main');
        wrap.style.cssText = 'max-width:520px;margin:72px auto;padding:24px;font-family:sans-serif;border:1px solid #cbd5e1;border-radius:10px;background:#ffffff;color:#0f172a;';
        var h1 = document.createElement('h1');
        h1.textContent = title;
        h1.style.cssText = 'margin:0 0 10px;font-size:18px;';
        var p = document.createElement('p');
        p.textContent = body;
        p.style.cssText = 'margin:0 0 18px;font-size:14px;color:#475569;word-break:break-all;';
        var actions = document.createElement('div');
        actions.style.cssText = 'display:flex;gap:8px;';
        var backBtn = document.createElement('a');
        backBtn.href = '/drive/';
        backBtn.textContent = 'Return to Drive';
        backBtn.style.cssText = 'padding:8px 14px;border-radius:6px;background:#f1f5f9;color:#0f172a;text-decoration:none;font-size:13px;';
        actions.appendChild(backBtn);
        if (targetHref) {
            var goBtn = document.createElement('a');
            goBtn.href = targetHref;
            goBtn.rel = 'noopener noreferrer';
            goBtn.textContent = 'Continue to External Link';
            goBtn.style.cssText = 'padding:8px 14px;border-radius:6px;background:#0077e6;color:#ffffff;text-decoration:none;font-size:13px;';
            actions.appendChild(goBtn);
        }
        wrap.appendChild(h1);
        wrap.appendChild(p);
        wrap.appendChild(actions);
        document.body.appendChild(wrap);
    };

    var host;
    var target;
    try {
        host = new URL('', ApiConfig.httpUnsafeOrigin);
        var bounceTo = decodeURIComponent(window.location.hash.slice(1));
        target = new URL(bounceTo, ApiConfig.httpUnsafeOrigin);
    } catch (err) {
        return void renderNotice('Invalid link', 'The requested URL could not be parsed.');
    }

    if (['javascript:', 'vbscript:', 'data:', 'blob:'].includes(target.protocol)) {
        return void renderNotice('Blocked unsafe URL', target.href);
    }

    if (target.host === host.host) {
        window.location.href = target.pathname + target.search + target.hash;
        return;
    }

    renderNotice('Leaving local CryptPad workspace', target.href, target.href);
});
`,
      'utf8'
    );
  }
}

async function buildAndInjectDopameClient(publicDir: string): Promise<void> {
  // Place Dopame ES modules into .dopame-build/public/dopame/ so acdev packages them into
  // .acde/web/dopame/ (served as local files for acde:actions / acde:open / acde:window and scanned by acdev check).
  const publicDopameDir = path.join(publicDir, 'dopame');
  fs.rmSync(publicDopameDir, { recursive: true, force: true });
  fs.mkdirSync(publicDopameDir, { recursive: true });

  // Build TypeScript client shell marking acde:* modules external (provided by Dopame WebView)
  const buildResult = await Bun.build({
    entrypoints: [path.join(ROOT_DIR, 'src', 'client-extensions', 'dopameShell.ts')],
    outdir: publicDopameDir,
    naming: 'shell.js',
    target: 'browser',
    format: 'esm',
    minify: false,
    external: ['acde:actions', 'acde:open', 'acde:window'],
  });
  if (!buildResult.success) {
    for (const log of buildResult.logs) {
      console.error(log);
    }
    throw new Error('[prepare-cryptpad] Failed to build dopameShell.ts');
  }

  fs.copyFileSync(
    path.join(ROOT_DIR, 'src', 'client-extensions', 'dopameShell.css'),
    path.join(publicDopameDir, 'shell.css')
  );

  // Inner iframe accessibility enhancer: ensure unlabeled icon buttons get clear aria-labels
  // from title / data-original-title / FontAwesome icon class names for System Agent inspect.
  fs.writeFileSync(
    path.join(publicDopameDir, 'inner-a11y.js'),
    `(function () {
  var FA_MAP = {
    'fa-bold': 'Bold',
    'fa-italic': 'Italic',
    'fa-underline': 'Underline',
    'fa-list-ul': 'Bulleted list',
    'fa-list-ol': 'Numbered list',
    'fa-plus': 'Add',
    'fa-plus-circle': 'Add item',
    'fa-trash': 'Delete',
    'fa-trash-o': 'Delete',
    'fa-times': 'Close',
    'fa-close': 'Close',
    'fa-check': 'Confirm',
    'fa-cog': 'Settings',
    'fa-gear': 'Settings',
    'fa-share-alt': 'Share',
    'fa-user': 'User menu',
    'fa-search': 'Search',
    'fa-pencil': 'Rename',
    'fa-edit': 'Edit',
    'fa-history': 'History',
    'fa-download': 'Download',
    'fa-upload': 'Upload',
    'fa-folder': 'Folder',
    'fa-file-o': 'File',
    'fa-bars': 'Menu',
    'fa-ellipsis-v': 'More options',
    'fa-ellipsis-h': 'More options',
    'fa-sign-out': 'Log out',
    'fa-question-circle': 'Help',
    'fa-bell': 'Notifications',
    'fa-lock': 'Access control',
    'fa-key': 'Encryption key',
    'fa-arrows': 'Drag mode',
    'fa-hand-paper-o': 'Select mode',
    'fa-tags': 'Filter by tags',
    'fa-columns': 'Columns',
    'fa-table': 'Table',
    'fa-sticky-note-o': 'Note',
    'cptools-kanban-minimize': 'Compact kanban cards',
    'cptools-kanban-maximize': 'Expanded kanban cards',
    'cptools-kanban-add-top': 'Add card to top',
    'cptools-kanban-add-bottom': 'Add card to bottom',
    'cptools-add': 'Add'
  };

  function labelNode(el) {
    if (!el || el.nodeType !== 1) return;
    if (el.getAttribute('aria-label') || el.getAttribute('aria-labelledby')) return;
    var text = (el.textContent || '').trim();
    if (text.length > 0) return;
    var hint = el.getAttribute('title') || el.getAttribute('data-original-title') || el.getAttribute('data-title') || '';
    if (!hint) {
      var icon = el.querySelector('i[class*="fa-"], span[class*="fa-"], i[class*="cptools-"]');
      if (icon) {
        var classes = String(icon.className || '').split(/\\s+/);
        for (var i = 0; i < classes.length; i++) {
          if (FA_MAP[classes[i]]) { hint = FA_MAP[classes[i]]; break; }
          if (classes[i].indexOf('cptools-') === 0) {
            hint = classes[i].replace(/^cptools-/, '').replace(/-/g, ' ');
            break;
          }
        }
      }
    }
    if (hint) {
      el.setAttribute('aria-label', hint.trim());
    }
  }

  function scan() {
    var nodes = document.querySelectorAll('button, a[role="button"], .cp-toolbar-button, .cp-dropdown-button, .cke_button, .kanban-title-button, #kanban-addboard');
    for (var i = 0; i < nodes.length; i++) {
      labelNode(nodes[i]);
    }
  }

  var stateTimer = null;
  function collectAndSendState() {
    if (!window.parent || window.parent === window) return;
    try {
      var pathname = window.location.pathname || '';
      var appType = pathname.replace(/^\\//, '').split('/')[0] || 'home';
      if (appType === 'secureiframe' || appType === 'unsafeiframe') return;
      var titleEl = document.querySelector('.cp-toolbar-title-value, .cp-toolbar-title-edit input, .cp-toolbar-title input');
      var title = titleEl ? (titleEl.value || titleEl.textContent || '').trim() : '';
      if (!title) {
        var titleWrap = document.querySelector('.cp-toolbar-title');
        if (titleWrap) {
          var firstSpan = titleWrap.querySelector('span:not(.cp-toolbar-title-saved):not(.cp-toolbar-title-readonly)');
          title = firstSpan ? (firstSpan.textContent || '').trim() : '';
        }
      }
      var saveEl = document.querySelector('.cp-toolbar-title-saved, .cp-toolbar-save-status, .cp-toolbar-title .cp-toolbar-saving');
      var saveStatus = saveEl ? (saveEl.textContent || '').trim() : '';
      var userEl = document.querySelector('.cp-toolbar-user-name, .cp-user-name');
      var username = userEl ? (userEl.textContent || '').trim() : '';
      var payload = {
        appType: appType,
        title: title,
        saveStatus: saveStatus,
        username: username
      };

      var padDiv = document.querySelector('#cke_1_contents .cke_wysiwyg_div');
      if (padDiv) {
        payload.padReady = padDiv.getAttribute('contenteditable') === 'true';
        payload.padText = (padDiv.innerText || padDiv.textContent || '').trim().slice(0, 2000);
        payload.padHtml = (padDiv.innerHTML || '').slice(0, 4000);
        payload.padHasBold = Boolean(padDiv.querySelector('strong, b'));
        payload.padHasList = Boolean(padDiv.querySelector('ul li, ol li'));
      }
      if (document.querySelector('.cp-creation-button-selected')) {
        payload.hasCreationScreen = true;
      }

      var kanbanBoards = document.querySelectorAll('.kanban-board');
      if (kanbanBoards.length > 0) {
        var cols = [];
        for (var bi = 0; bi < kanbanBoards.length; bi++) {
          var b = kanbanBoards[bi];
          var headerTitle = b.querySelector('.kanban-title-board');
          var colTitle = headerTitle ? (headerTitle.textContent || '').trim() : '';
          var items = b.querySelectorAll('.kanban-item');
          var cards = [];
          for (var ci = 0; ci < items.length; ci++) {
            var itemTitle = items[ci].querySelector('.cp-kanban-item-title, .cp-kanban-item-body') || items[ci];
            var txt = (itemTitle.textContent || '').trim();
            if (txt) cards.push(txt);
          }
          cols.push({ title: colTitle, cards: cards });
        }
        payload.kanbanColumns = cols;
      }

      if (appType === 'drive') {
        var driveNodes = document.querySelectorAll('.cp-app-drive-element');
        var itemsList = [];
        for (var di = 0; di < driveNodes.length; di++) {
          var nameEl = driveNodes[di].querySelector('.cp-app-drive-element-name') || driveNodes[di];
          var dtxt = (nameEl.textContent || '').trim();
          if (dtxt) itemsList.push(dtxt);
        }
        payload.driveItemCount = itemsList.length;
        payload.driveItems = itemsList.slice(0, 50);
      }

      window.parent.postMessage({ type: 'DOPAME_INNER_STATE', payload: payload }, window.location.origin);
    } catch (e) {}
  }

  function scheduleState() {
    if (stateTimer) return;
    stateTimer = setTimeout(function () {
      stateTimer = null;
      collectAndSendState();
    }, 350);
  }

  function serializeKanbanModel(kanban) {
    var boards = (kanban && kanban.options && kanban.options.boards) || {};
    var list = Array.isArray(boards.list) ? boards.list : [];
    var data = boards.data || {};
    var items = boards.items || {};
    var cols = [];
    for (var i = 0; i < list.length; i++) {
      var bid = list[i];
      var b = data[bid] || data[String(bid)];
      if (!b) continue;
      var cardTitles = [];
      var itemIds = Array.isArray(b.item) ? b.item : [];
      for (var j = 0; j < itemIds.length; j++) {
        var it = items[itemIds[j]] || items[String(itemIds[j])];
        if (it && it.title) cardTitles.push(String(it.title));
      }
      cols.push({ id: b.id, title: String(b.title || ''), cards: cardTitles });
    }
    return cols;
  }

  function escapeHtmlText(str) {
    return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function whenPadUnlocked(cb) {
    var attempts = 0;
    (function check() {
      var padNode = window.inner || document.querySelector('#cke_1_contents .cke_wysiwyg_div');
      if (padNode && padNode.getAttribute('contenteditable') === 'true') {
        return void cb(padNode);
      }
      attempts++;
      if (attempts >= 120) {
        return void cb(padNode || null);
      }
      setTimeout(check, 100);
    })();
  }

  function insertHtmlIntoPad(html) {
    var padNode = window.inner || document.querySelector('#cke_1_contents .cke_wysiwyg_div');
    if (!padNode) return false;
    var tmp = document.createElement('div');
    tmp.innerHTML = html;
    if (
      padNode.children.length === 1 &&
      padNode.firstElementChild &&
      padNode.firstElementChild.tagName === 'P' &&
      !(padNode.textContent || '').trim()
    ) {
      padNode.innerHTML = '';
    }
    while (tmp.firstChild) {
      padNode.appendChild(tmp.firstChild);
    }
    try {
      if (window.editor) {
        window.editor.fire('change');
        window.editor.fire('cp-wc');
      }
    } catch (e) {}
    if (window.APP && window.APP.framework && typeof window.APP.framework.localChange === 'function') {
      window.APP.framework.localChange();
    }
    scheduleState();
    return true;
  }

  window.addEventListener('message', function (ev) {
    if (ev.origin !== window.location.origin) return;
    var msg = ev.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'DOPAME_APPLY_TEMPLATE' && msg.template) {
      var tpl = msg.template;
      var ok = false;
      try {
        if (tpl.appType === 'pad' && (window.inner || document.querySelector('#cke_1_contents .cke_wysiwyg_div'))) {
          var lines = String(tpl.previewText || '').split(/\\r?\\n/);
          var htmlParts = [];
          var inList = false;
          for (var li = 0; li < lines.length; li++) {
            var line = lines[li].trim();
            if (!line) {
              if (inList) { htmlParts.push('</ul>'); inList = false; }
              continue;
            }
            var esc = escapeHtmlText(line);
            if (/^##\\s+/.test(line)) {
              if (inList) { htmlParts.push('</ul>'); inList = false; }
              htmlParts.push('<h2>' + esc.replace(/^##\\s+/, '') + '</h2>');
            } else if (/^#\\s+/.test(line)) {
              if (inList) { htmlParts.push('</ul>'); inList = false; }
              htmlParts.push('<h1>' + esc.replace(/^#\\s+/, '') + '</h1>');
            } else if (/^[-*]\\s+/.test(line)) {
              if (!inList) { htmlParts.push('<ul>'); inList = true; }
              htmlParts.push('<li>' + esc.replace(/^[-*]\\s+/, '') + '</li>');
            } else {
              if (inList) { htmlParts.push('</ul>'); inList = false; }
              htmlParts.push('<p>' + esc + '</p>');
            }
          }
          if (inList) { htmlParts.push('</ul>'); }
          var padHtmlPayload = htmlParts.join('');
          whenPadUnlocked(function () {
            var applied = insertHtmlIntoPad(padHtmlPayload);
            window.parent.postMessage({ type: 'DOPAME_TEMPLATE_APPLIED', ok: applied }, window.location.origin);
          });
          return;
        } else if (tpl.appType === 'kanban' && Array.isArray(tpl.kanbanColumns) && window.__DOPAME_KANBAN__ && window.__DOPAME_KANBAN__.kanban) {
          var kb = window.__DOPAME_KANBAN__;
          var nextBoards = { list: [], data: {}, items: {} };
          var nextId = 100;
          for (var ci = 0; ci < tpl.kanbanColumns.length; ci++) {
            var colSpec = tpl.kanbanColumns[ci];
            var colId = nextId++;
            var cardIds = [];
            var specCards = Array.isArray(colSpec.cards) ? colSpec.cards : [];
            for (var cj = 0; cj < specCards.length; cj++) {
              var cardId = nextId++;
              nextBoards.items[cardId] = { id: cardId, title: String(specCards[cj]) };
              cardIds.push(cardId);
            }
            nextBoards.list.push(colId);
            nextBoards.data[colId] = { id: colId, title: String(colSpec.title || 'Column'), item: cardIds };
          }
          kb.kanban.options.boards = nextBoards;
          kb.updateBoards(kb.framework, kb.kanban, nextBoards, false);
          kb.kanban.onChange();
          ok = true;
          scheduleState();
        }
      } catch (e) {}
      window.parent.postMessage({ type: 'DOPAME_TEMPLATE_APPLIED', ok: ok }, window.location.origin);
      return;
    }

    if (msg.type === 'DOPAME_RPC_REQUEST' && msg.requestId) {
      var reply = function (payload) {
        window.parent.postMessage(
          Object.assign({ type: 'DOPAME_RPC_REPLY', requestId: msg.requestId }, payload),
          window.location.origin
        );
      };
      try {
        if (msg.method === 'edit_rich_text') {
          var padNode = window.inner || document.querySelector('#cke_1_contents .cke_wysiwyg_div');
          if (!padNode) {
            return void reply({
              ok: false,
              error: { code: 'NOT_ON_RICH_TEXT', message: 'Open a Rich Text (/pad/) document before calling edit_rich_text.' }
            });
          }
          var p = msg.params || {};
          var parts = [];
          if (typeof p.heading === 'string' && p.heading.trim()) {
            parts.push('<h2>' + escapeHtmlText(p.heading.trim()) + '</h2>');
          }
          if (typeof p.text === 'string' && p.text.trim()) {
            parts.push('<p>' + escapeHtmlText(p.text.trim()) + '</p>');
          }
          if (typeof p.boldText === 'string' && p.boldText.trim()) {
            parts.push('<p><strong>' + escapeHtmlText(p.boldText.trim()) + '</strong></p>');
          }
          if (Array.isArray(p.bulletItems) && p.bulletItems.length > 0) {
            var liHtml = [];
            for (var bi = 0; bi < p.bulletItems.length; bi++) {
              var itemStr = String(p.bulletItems[bi] || '').trim();
              if (itemStr) liHtml.push('<li>' + escapeHtmlText(itemStr) + '</li>');
            }
            if (liHtml.length > 0) {
              parts.push('<ul>' + liHtml.join('') + '</ul>');
            }
          }
          if (parts.length === 0) {
            return void reply({
              ok: false,
              error: { code: 'EMPTY_CONTENT', message: 'Provide at least one of heading, text, boldText, or bulletItems.' }
            });
          }
          var rpcHtml = parts.join('');
          whenPadUnlocked(function (readyPad) {
            var targetPad = readyPad || padNode;
            insertHtmlIntoPad(rpcHtml);
            reply({
              ok: true,
              output: {
                insertedBlocks: parts.length,
                padText: (targetPad.innerText || targetPad.textContent || '').trim().slice(0, 2000),
                padHasBold: Boolean(targetPad.querySelector('strong, b')),
                padHasList: Boolean(targetPad.querySelector('ul li, ol li'))
              }
            });
          });
          return;
        }

        if (msg.method === 'manage_kanban') {
          var kctx = window.__DOPAME_KANBAN__;
          if (!kctx || !kctx.kanban) {
            return void reply({
              ok: false,
              error: { code: 'NOT_ON_KANBAN', message: 'Open a Kanban (/kanban/) board before calling manage_kanban.' }
            });
          }
          var kanban = kctx.kanban;
          var Util = kctx.Util;
          var kp = msg.params || {};
          var op = String(kp.operation || '');
          var boards = kanban.options.boards || { list: [], data: {}, items: {} };

          var findBoardByTitle = function (title) {
            var needle = String(title || '').trim().toLowerCase();
            if (!needle) return null;
            var list = Array.isArray(boards.list) ? boards.list : [];
            for (var i = 0; i < list.length; i++) {
              var b = boards.data[list[i]] || boards.data[String(list[i])];
              if (b && String(b.title || '').trim().toLowerCase() === needle) return b;
            }
            for (var j = 0; j < list.length; j++) {
              var b2 = boards.data[list[j]] || boards.data[String(list[j])];
              if (b2 && String(b2.title || '').trim().toLowerCase().indexOf(needle) !== -1) return b2;
            }
            return null;
          };

          if (op === 'add_column') {
            var newColTitle = String(kp.columnTitle || '').trim() || 'New column';
            var newColId = Util.createRandomInteger();
            while (kanban.getBoardJSON(newColId)) {
              newColId = Util.createRandomInteger();
            }
            kanban.addBoard({ id: newColId, title: newColTitle, item: [] });
            kanban.onChange();
            scheduleState();
            return void reply({
              ok: true,
              output: { operation: op, columnId: newColId, columnTitle: newColTitle, columns: serializeKanbanModel(kanban) }
            });
          }

          if (op === 'add_card') {
            var cardTitle = String(kp.cardTitle || '').trim();
            if (!cardTitle) {
              return void reply({ ok: false, error: { code: 'MISSING_CARD_TITLE', message: 'cardTitle is required for add_card.' } });
            }
            var targetCol = kp.columnTitle ? findBoardByTitle(kp.columnTitle) : null;
            if (!targetCol && !kp.columnTitle && Array.isArray(boards.list) && boards.list.length > 0) {
              targetCol = boards.data[boards.list[0]] || boards.data[String(boards.list[0])];
            }
            if (!targetCol) {
              return void reply({ ok: false, error: { code: 'COLUMN_NOT_FOUND', message: 'Column not found: ' + String(kp.columnTitle || '') } });
            }
            var newCardId = Util.createRandomInteger();
            while (kanban.getItemJSON(newCardId)) {
              newCardId = Util.createRandomInteger();
            }
            kanban.addElement(targetCol.id, { id: newCardId, title: cardTitle });
            scheduleState();
            return void reply({
              ok: true,
              output: { operation: op, cardId: newCardId, cardTitle: cardTitle, columnTitle: targetCol.title, columns: serializeKanbanModel(kanban) }
            });
          }

          if (op === 'move_card') {
            var moveTitle = String(kp.cardTitle || '').trim().toLowerCase();
            var destTitle = String(kp.targetColumn || '').trim();
            if (!moveTitle || !destTitle) {
              return void reply({ ok: false, error: { code: 'MISSING_MOVE_ARGS', message: 'cardTitle and targetColumn are required for move_card.' } });
            }
            var destBoard = findBoardByTitle(destTitle);
            if (!destBoard) {
              return void reply({ ok: false, error: { code: 'COLUMN_NOT_FOUND', message: 'Target column not found: ' + destTitle } });
            }
            var srcBoardId = null;
            var foundCardId = null;
            var bList = Array.isArray(boards.list) ? boards.list : [];
            for (var si = 0; si < bList.length && foundCardId === null; si++) {
              var sb = boards.data[bList[si]] || boards.data[String(bList[si])];
              if (!sb || !Array.isArray(sb.item)) continue;
              for (var sj = 0; sj < sb.item.length; sj++) {
                var cid = sb.item[sj];
                var itm = boards.items[cid] || boards.items[String(cid)];
                if (itm && String(itm.title || '').trim().toLowerCase() === moveTitle) {
                  srcBoardId = sb.id;
                  foundCardId = Number(cid);
                  break;
                }
              }
            }
            if (foundCardId === null) {
              return void reply({ ok: false, error: { code: 'CARD_NOT_FOUND', message: 'Card not found: ' + String(kp.cardTitle || '') } });
            }
            kanban.moveItem(srcBoardId, foundCardId, destBoard, (destBoard.item || []).length);
            kctx.updateBoards(kctx.framework, kanban, kanban.options.boards, false);
            kanban.onChange();
            scheduleState();
            return void reply({
              ok: true,
              output: { operation: op, cardId: foundCardId, targetColumn: destBoard.title, columns: serializeKanbanModel(kanban) }
            });
          }

          return void reply({ ok: false, error: { code: 'UNKNOWN_OPERATION', message: 'Unsupported manage_kanban operation: ' + op } });
        }

        reply({ ok: false, error: { code: 'UNKNOWN_METHOD', message: 'Unknown RPC method: ' + String(msg.method || '') } });
      } catch (err) {
        reply({ ok: false, error: { code: 'RPC_EXCEPTION', message: err && err.message ? err.message : String(err) } });
      }
    }
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { scan(); scheduleState(); }, { once: true });
  } else {
    scan();
    scheduleState();
  }

  var observer = new MutationObserver(function () { scan(); scheduleState(); });
  if (document.documentElement) {
    observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  }
  setInterval(collectAndSendState, 2000);
})();
`,
    'utf8'
  );

  // Inject Dopame shell stylesheet & module script into outer shell HTML pages
  const outerInject =
    '    <link href="/dopame/shell.css" rel="stylesheet" type="text/css">\n    <script type="module" src="/dopame/shell.js"></script>\n</head>';
  const innerInject = '    <script defer src="/dopame/inner-a11y.js"></script>\n</head>';

  const injectDirHtml = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    const stack = [dir];
    while (stack.length > 0) {
      const current = stack.pop()!;
      for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) {
          // Never rewrite inside OnlyOffice or vendor components directories
          if (
            full.includes(`${path.sep}onlyoffice${path.sep}dist`) ||
            full.includes(`${path.sep}components${path.sep}`)
          ) {
            continue;
          }
          stack.push(full);
        } else if (entry.isFile() && entry.name.endsWith('.html')) {
          let html = fs.readFileSync(full, 'utf8');
          if (!html.includes('</head>')) continue;
          if (entry.name === 'inner.html') {
            if (!html.includes('/dopame/inner-a11y.js')) {
              html = html.replace('</head>', innerInject);
              fs.writeFileSync(full, html, 'utf8');
            }
          } else {
            // Outer shell pages only (skip feedback.html, offline.html, iframe helpers)
            if (
              entry.name === 'index.html' ||
              entry.name === 'features.html' ||
              entry.name === 'contact.html'
            ) {
              if (!html.includes('/dopame/shell.js')) {
                html = html.replace('</head>', outerInject);
                fs.writeFileSync(full, html, 'utf8');
              }
            }
          }
        }
      }
    }
  };

  injectDirHtml(publicDir);
}

async function main(): Promise<void> {
  if (!fs.existsSync(path.join(UPSTREAM_DIR, 'package.json'))) {
    throw new Error(
      '[prepare-cryptpad] Missing upstream/ submodule. Clone with --recurse-submodules or run `git submodule update --init --depth 1`.'
    );
  }

  fs.mkdirSync(BUILD_DIR, { recursive: true });

  // 1. Preserve already-extracted OnlyOffice v9 across re-runs (checking both public/ and legacy runtime/)
  const publicOoDir = path.join(PUBLIC_DIR, 'common', 'onlyoffice', 'dist');
  const legacyOoDir = path.join(RUNTIME_DIR, 'www', 'common', 'onlyoffice', 'dist');
  const tempOoDir = path.join(BUILD_DIR, '.oo-preserve');
  let preservedOo = false;
  for (const candidate of [publicOoDir, legacyOoDir]) {
    if (fs.existsSync(path.join(candidate, OO_DIR_NAME, '.version'))) {
      fs.rmSync(tempOoDir, { recursive: true, force: true });
      fs.renameSync(candidate, tempOoDir);
      preservedOo = true;
      break;
    }
  }

  // Remove legacy duplicated .dopame-build/runtime directory so backend stays lean
  fs.rmSync(RUNTIME_DIR, { recursive: true, force: true });

  // 2. Assemble unified static web root directly inside .dopame-build/public/ (packaged into .acde/web/)
  //    so Dopame OS serves all top-level pages, #sbox-iframe inner.html, and nested OnlyOffice iframes natively.
  fs.rmSync(PUBLIC_DIR, { recursive: true, force: true });
  fs.mkdirSync(PUBLIC_DIR, { recursive: true });

  // 2a. Copy upstream/www/ (dereference symlinks so acdev build never sees out-of-package links)
  fs.cpSync(path.join(UPSTREAM_DIR, 'www'), PUBLIC_DIR, { recursive: true, dereference: true });

  if (preservedOo) {
    fs.mkdirSync(path.dirname(publicOoDir), { recursive: true });
    fs.renameSync(tempOoDir, publicOoDir);
  }

  // 2b. Overlay upstream/src/common/ into public/common/
  fs.cpSync(path.join(UPSTREAM_DIR, 'src', 'common'), path.join(PUBLIC_DIR, 'common'), {
    recursive: true,
    force: true,
  });

  // 2c. Populate public/customize.dist/, public/customize/, and top-level customize.dist files
  const upstreamCustomizeDist = path.join(UPSTREAM_DIR, 'customize.dist');
  fs.cpSync(upstreamCustomizeDist, path.join(PUBLIC_DIR, 'customize.dist'), { recursive: true });
  fs.cpSync(upstreamCustomizeDist, path.join(PUBLIC_DIR, 'customize'), { recursive: true });
  for (const entry of fs.readdirSync(upstreamCustomizeDist, { withFileTypes: true })) {
    if (entry.isFile()) {
      fs.copyFileSync(
        path.join(upstreamCustomizeDist, entry.name),
        path.join(PUBLIC_DIR, entry.name)
      );
    }
  }

  // 2d. Copy app icon into public root
  fs.copyFileSync(path.join(ROOT_DIR, 'icon.svg'), path.join(PUBLIC_DIR, 'icon.svg'));

  // 3. Copy 34 frontend vendor components into public/components/
  copyFrontendComponents(PUBLIC_DIR);

  // 4. Ensure OnlyOffice v9 is extracted & pruned into public/common/onlyoffice/dist/v9/
  await ensureOnlyOfficeExtracted(PUBLIC_DIR);

  // 5. Build stamped outer pages, customize/application_config.js, and static AMD /api/* files
  buildCustomizePages(PUBLIC_DIR);

  // 6. Prepare single-process patched backend lib/
  prepareBackendLib();

  // 7. Patch frontend runtime (DOMStringMap shim, less.min.js, framing, same-window nav, bridge state, safe postMessage)
  patchFrontendRuntime(PUBLIC_DIR);

  // 8. Compile & inject Dopame OS client shell + inner a11y script
  await buildAndInjectDopameClient(PUBLIC_DIR);

  console.log('[prepare-cryptpad] CryptPad 2026.5.1 runtime prepared successfully.');
}

await main();
