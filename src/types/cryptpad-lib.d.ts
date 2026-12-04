declare module '../.dopame-build/lib/*' {
  const mod: any;
  export default mod;
}
declare module 'connect-gzip-static' {
  import type { RequestHandler } from 'express';
  export default function gzipStatic(root: string, options?: Record<string, unknown>): RequestHandler;
}
declare module 'cookie-parser' {
  import type { RequestHandler } from 'express';
  export default function cookieParser(secret?: string | string[], options?: Record<string, unknown>): RequestHandler;
}
declare module 'nthen' {
  const nThen: any;
  export default nThen;
}
