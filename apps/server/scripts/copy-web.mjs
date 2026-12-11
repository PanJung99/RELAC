import { cp } from 'node:fs/promises';

await cp(
  new URL('../../web/dist/', import.meta.url),
  new URL('../dist/web/', import.meta.url),
  { recursive: true },
);
