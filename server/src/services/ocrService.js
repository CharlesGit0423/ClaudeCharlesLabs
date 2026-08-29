import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { createWorker } from 'tesseract.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Section 6 ("Swiss Secrecy") calls for the OCR language model to be provisioned
// on-premise rather than fetched from a public CDN at runtime. If it's present locally,
// we use it and no network call is made. Otherwise we fall back to tesseract.js's
// default behavior of downloading the (public, static) language model from its CDN on
// first use — this is a one-time model-file fetch, never the scanned document itself,
// but it is still outbound traffic a strict on-premise deployment would disallow.
const TESSDATA_DIR = process.env.TESSDATA_DIR || path.join(__dirname, '..', '..', 'tessdata');

// pdf.js's flat per-item text stream carries no paragraph markers, so we recover
// paragraph structure ourselves: measure the vertical gap between consecutive lines
// and emit a blank line when it's a multiple of the local line height — the standard
// heuristic for reconstructing paragraph breaks from PDF text-item positions.
function joinTextItemsAsParagraphs(items) {
  let text = '';
  let lastY = null;
  let lastHeight = null;
  for (const item of items) {
    if (!('str' in item)) continue; // skip marked-content markers
    const y = item.transform[5];
    const height = Math.abs(item.transform[3]) || 10;
    if (lastY === null) {
      text += item.str;
    } else {
      const gap = lastY - y;
      if (gap > lastHeight * 1.8) {
        text += '\n\n' + item.str;
      } else if (Math.abs(gap) > 0.5) {
        text += '\n' + item.str;
      } else {
        text += item.str;
      }
    }
    lastY = y;
    lastHeight = height;
  }
  return text;
}

async function extractPdfText(filePath) {
  const data = new Uint8Array(fs.readFileSync(filePath));
  const doc = await getDocument({ data, isEvalSupported: false }).promise;
  const pageTexts = [];
  for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
    const page = await doc.getPage(pageNum);
    const content = await page.getTextContent();
    pageTexts.push(joinTextItemsAsParagraphs(content.items));
  }
  await doc.destroy();
  return pageTexts.join('\n\n');
}

// F-431 to F-434: ingestion handles born-digital PDFs directly (text layer extraction),
// and scans/photos (JPG/PNG/TIFF) via OCR. All recognition runs in-process/on-host —
// the document itself is never sent anywhere; see the TESSDATA_DIR note above for the
// one exception (a one-time public language-model download, only when no on-premise
// model is provisioned). A real deployment would additionally run OpenCV
// deskew/perspective-correction and a trained YOLO layout model ahead of OCR; that
// computer-vision stage is out of scope here and text is extracted directly instead.
export async function extractText(filePath, mimeType) {
  if (mimeType === 'application/pdf') {
    return extractPdfText(filePath);
  }

  if (mimeType.startsWith('image/')) {
    const hasLocalModel =
      fs.existsSync(path.join(TESSDATA_DIR, 'eng.traineddata.gz')) ||
      fs.existsSync(path.join(TESSDATA_DIR, 'eng.traineddata'));

    const worker = hasLocalModel
      ? await createWorker('eng', 1, { langPath: TESSDATA_DIR, cachePath: TESSDATA_DIR })
      : await createWorker('eng'); // downloads the language model from tesseract.js's CDN on first use
    try {
      const {
        data: { text },
      } = await worker.recognize(filePath);
      return text;
    } finally {
      await worker.terminate();
    }
  }

  throw new Error(`Unsupported mime type for OCR: ${mimeType}`);
}

// Split extracted text into clause-sized chunks for the comparison engine.
// Paragraphs (blank-line separated) approximate the "static clause paragraphs"
// the YOLO layout model would otherwise segment.
export function splitIntoClauses(text) {
  return text
    .split(/\r?\n\s*\r?\n/)
    .map((c) => c.trim())
    .filter((c) => c.length > 0);
}
