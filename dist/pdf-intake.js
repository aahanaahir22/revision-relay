const MAX_BYTES = 2 * 1024 * 1024;
const MAX_PAGES = 8;

export function pageLines(items) {
  const rows = [];
  let parts = [];
  let previousY;
  const flush = () => {
    const row = parts.join(' ').replace(/\s+/g, ' ').trim();
    if (row) rows.push(row);
    parts = [];
  };
  for (const item of items) {
    if (typeof item.str !== 'string') continue;
    const y = item.transform?.[5];
    if (parts.length && Number.isFinite(y) && Number.isFinite(previousY) && Math.abs(y - previousY) > 3) flush();
    if (item.str.trim()) parts.push(item.str.trim());
    previousY = y;
    if (item.hasEOL) flush();
  }
  flush();
  return rows;
}

export async function readPdf(file) {
  if (!/\.pdf$/i.test(file.name) || file.size < 1 || file.size > MAX_BYTES) throw new Error('Choose a PDF under 2 MB.');
  const pdfjs = await import('./vendor/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.mjs', import.meta.url).href;
  const task = pdfjs.getDocument({
    data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false,
    disableFontFace: true, useSystemFonts: false, stopAtErrors: true, enableXfa: false, useWorkerFetch: false
  });
  let timeout;
  try {
    return await Promise.race([
      (async () => {
        const pdf = await task.promise;
        if (pdf.numPages > MAX_PAGES) throw new Error('The PDF exceeds the eight-page review limit.');
        const raw = [];
        const pdfLines = [];
        let length = 0;
        for (let number = 1; number <= pdf.numPages; number++) {
          const page = await pdf.getPage(number);
          const rows = pageLines((await page.getTextContent({ disableNormalization: true })).items);
          if (!rows.length) throw new Error('A page has no usable text. Paste the extracted text or use the CSV template.');
          for (const [index, text] of rows.entries()) {
            length += text.length + 1;
            if (length > 6000) throw new Error('Extracted PDF text exceeds 6,000 characters.');
            raw.push(text);
            pdfLines.push({ page: number, line: index + 1 });
          }
        }
        return { text: raw.join('\n'), pdfLines };
      })(),
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error('PDF extraction timed out. Try a shorter file or paste the text.')), 9000);
      })
    ]);
  } catch (error) {
    if (error.name === 'PasswordException') throw new Error('This PDF is encrypted. Use a text copy you can open.');
    if (error.name === 'InvalidPDFException') throw new Error('This PDF could not be read. Check the file or use pasted text.');
    throw error;
  } finally {
    clearTimeout(timeout);
    await task.destroy();
  }
}
