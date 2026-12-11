import { mkdir, copyFile } from 'node:fs/promises';
const vendor = new URL('../dist/vendor/', import.meta.url);
await mkdir(vendor, { recursive: true });
for (const path of ['pdf.mjs', 'pdf.worker.mjs']) {
  await copyFile(new URL('../node_modules/pdfjs-dist/build/' + path, import.meta.url), new URL(path, vendor));
}
await copyFile(new URL('../node_modules/pdfjs-dist/LICENSE', import.meta.url), new URL('PDFJS-LICENSE.txt', vendor));
