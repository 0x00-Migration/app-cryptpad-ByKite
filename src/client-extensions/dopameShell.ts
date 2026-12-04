import {
  handleIncomingWindowRequests,
  readCurrentState,
  registerCryptPadActions,
} from './dopameActions';
import { DopameCryptPadHub } from './dopameHub';

// Only mount inside outer CryptPad shell pages (never inside sandboxed inner.html iframes)
const isInnerSandbox = /\/inner\.html$/.test(window.location.pathname) || /\/onlyoffice\//.test(window.location.pathname);

if (!isInnerSandbox) {
  const hub = new DopameCryptPadHub();

  const w = window as unknown as Record<string, any>;
  w.__DOPAME_HUB__ = hub;
  w.__DOPAME_TOAST__ = (msg: string) => hub.showToast(msg);
  w.__DOPAME_OPEN_EXTERNAL__ = (url: string) => {
    hub.showToast(`External link: ${url}`);
  };

  let lastRecordedKey = '';
  const recordRecentVisit = (explicitTitle?: string) => {
    const state = readCurrentState();
    // Only auto-record actual encrypted documents (which contain a # secret hash)
    if (!state.path.includes('#') || state.path.endsWith('#')) return;
    const title = (explicitTitle || state.title || state.appType || '').trim();
    const recordKey = `${state.path}::${title}`;
    if (recordKey === lastRecordedKey) return;
    lastRecordedKey = recordKey;
    fetch('/api/dopame/bookmarks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        path: state.path,
        title: title && title !== 'CryptPad' ? title : state.appType,
        appType: state.appType,
      }),
    }).catch(() => {});
  };

  w.__DOPAME_NOTIFY_STATE__ = () => {
    recordRecentVisit();
  };

  window.addEventListener('message', (ev) => {
    if (ev.origin !== window.location.origin) return;
    const msg = ev.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'DOPAME_INNER_STATE' && msg.payload) {
      const innerAppType = String(msg.payload.appType || '');
      if (innerAppType === 'secureiframe' || innerAppType === 'unsafeiframe') return;
      w.__DOPAME_INNER_STATE__ = msg.payload;
      hub.updateInnerStatus(msg.payload);
      if (typeof msg.payload.title === 'string' && msg.payload.title.trim()) {
        recordRecentVisit(msg.payload.title.trim());
      }
    } else if (msg.type === 'DOPAME_TEMPLATE_APPLIED') {
      if (msg.ok) {
        hub.dismissStagedBanner();
      }
      hub.showToast(msg.ok ? 'Inserted starter template into document' : 'Unable to insert template automatically');
    }
  });

  // Subscribe to incoming window requests immediately so a 2nd window jumps straight to target path
  void handleIncomingWindowRequests((msg) => hub.showToast(msg));

  const boot = () => {
    hub.mount();
    void registerCryptPadActions();
    window.setTimeout(() => recordRecentVisit(), 2500);
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
}
