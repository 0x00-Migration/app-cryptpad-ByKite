import path from 'node:path';
import { createCryptPadServer } from './app';

// Locate unified static web root (`.dopame-build/public` in source checkout or `../web` inside `.acde/backend/`).
const runtimeRoot = path.resolve(import.meta.dir, '../.dopame-build/public');
process.env.CRYPTPAD_RUNTIME_ROOT = runtimeRoot;
process.env.NODE_ENV = 'production';
process.env.PORT = process.env.PORT || '3000';
process.env.APP_URL = process.env.APP_URL || 'http://acde.local';

const handle = await createCryptPadServer({
  port: Number(process.env.PORT),
  host: process.env.HOST || '127.0.0.1',
  appDataDir: process.env.ACDE_APP_DATA || path.join(process.cwd(), '.work/app-data'),
  runtimeRoot,
  defaultOrigin: process.env.APP_URL,
});

console.log(`[cryptpad-dopame] listening on http://127.0.0.1:${handle.port}`);

const shutdown = async () => {
  await handle.close();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
