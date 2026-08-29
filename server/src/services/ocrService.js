import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { createWorker } from 'tesseract.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// tesseract.js defaults to fetching its language model from a public CDN on first use.
// Section 6 ("Swiss Secrecy") forbids any document/model traffic leaving the bank's
// perimeter, so we instead require the model to be pre-provisioned on disk and point
// tesseract.js at it directly — no network call is made from this process either way.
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
// and scans/photos (JPG/PNG/TIFF) via OCR. All processing runs in-process/on-host —
// no document or extracted text is sent to any external/public API, per section 6
// "Swiss Secrecy" requirement. A real deployment would additionally run OpenCV
// deskew/perspective-correction and a trained YOLO layout model ahead of OCR; that
// computer-vision stage is out of scope here and text is extracted directly instead.
export async function extractText(filePath, mimeType) {
  if (mimeType === 'application/pdf') {
    return extractPdfText(filePath);
  }

  if (mimeType.startsWith('image/')) {
    const modelFile = path.join(TESSDATA_DIR, 'eng.traineddata.gz');
    if (!fs.existsSync(modelFile) && !fs.existsSync(path.join(TESSDATA_DIR, 'eng.traineddata'))) {
      throw new Error(
        `OCR language model not found in ${TESSDATA_DIR}. Provision it once, on-premise, per README.md ` +
          `("AI Document Processing" setup) before ingesting scans/photos.`
      );
    }

    const worker = await createWorker('eng', 1, { langPath: TESSDATA_DIR, cachePath: TESSDATA_DIR });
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
