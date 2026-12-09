import * as pdfjsLib from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

function canvasToJpegDataUrl(canvas, quality = 0.88) {
  return canvas.toDataURL("image/jpeg", quality);
}

function cropQuestionDiagramPartsClient(diagramParts, pageCanvases) {
  if (!Array.isArray(diagramParts) || diagramParts.length === 0) return null;

  const slices = [];

  for (const part of diagramParts) {
    const srcCanvas = pageCanvases[part.pageNumber];
    const box = part.box;
    if (!srcCanvas || !Array.isArray(box) || box.length !== 4) continue;

    const [rawY1, , rawY2] = box;
    const ymin = Math.min(rawY1, rawY2);
    const ymax = Math.max(rawY1, rawY2);

    const w = srcCanvas.width;
    const h = srcCanvas.height;

    const safePageTop = Math.round(h * 0.075);
    const safePageBottom = Math.round(h * 0.94);
    const padY = Math.round(h * 0.065);

    const top = Math.max(safePageTop, Math.round((ymin / 1000) * h) - padY);
    const bottom = Math.min(safePageBottom, Math.round((ymax / 1000) * h) + padY);
    const cropH = bottom - top;

    if (w > 10 && cropH > 10) {
      const sliceCanvas = document.createElement("canvas");
      sliceCanvas.width = w;
      sliceCanvas.height = cropH;
      const ctx = sliceCanvas.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, w, cropH);
      ctx.drawImage(srcCanvas, 0, top, w, cropH, 0, 0, w, cropH);
      slices.push(sliceCanvas);
    }
  }

  if (slices.length === 0) return null;
  if (slices.length === 1) return canvasToJpegDataUrl(slices[0]);

  // Vertically stitch cross-page parts (e.g. P, Q on Page N + R, S on Page N+1)
  const gap = 14;
  const maxW = Math.max(...slices.map((c) => c.width));
  const totalH = slices.reduce((sum, c) => sum + c.height, 0) + gap * (slices.length - 1);

  const stitched = document.createElement("canvas");
  stitched.width = maxW;
  stitched.height = totalH;
  const sCtx = stitched.getContext("2d");
  sCtx.fillStyle = "#ffffff";
  sCtx.fillRect(0, 0, maxW, totalH);

  let yCursor = 0;
  for (const s of slices) {
    sCtx.drawImage(s, 0, yCursor);
    yCursor += s.height + gap;
  }

  return canvasToJpegDataUrl(stitched);
}

function cropAndAutoFitOptionBoxClient(srcCanvas, box) {
  if (!srcCanvas || !Array.isArray(box) || box.length !== 4) return "";

  const [rawY1, rawX1, rawY2, rawX2] = box;
  const ymin = Math.min(rawY1, rawY2);
  const ymax = Math.max(rawY1, rawY2);
  const xmin = Math.min(rawX1, rawX2);
  const xmax = Math.max(rawX1, rawX2);

  const pageW = srcCanvas.width;
  const pageH = srcCanvas.height;

  const searchPadY = Math.max(55, Math.round(pageH * 0.065));
  const searchPadX = Math.max(65, Math.round(pageW * 0.075));

  const safePageTop = Math.round(pageH * 0.075);
  const safePageBottom = Math.round(pageH * 0.94);

  const roughLeft = Math.max(0, Math.round((xmin / 1000) * pageW) - searchPadX);
  const roughRight = Math.min(pageW, Math.round((xmax / 1000) * pageW) + searchPadX);
  const roughTop = Math.max(safePageTop, Math.round((ymin / 1000) * pageH) - searchPadY);
  const roughBottom = Math.min(safePageBottom, Math.round((ymax / 1000) * pageH) + searchPadY);

  const roughW = roughRight - roughLeft;
  const roughH = roughBottom - roughTop;
  if (roughW <= 10 || roughH <= 10) return "";

  const ctx = srcCanvas.getContext("2d", { willReadFrequently: true });
  const imgData = ctx.getImageData(roughLeft, roughTop, roughW, roughH).data;
  const inkThreshold = 215;

  const rowDarkCounts = new Array(roughH).fill(0);
  for (let y = 0; y < roughH; y++) {
    let count = 0;
    const rowStart = y * roughW * 4;
    for (let x = 0; x < roughW; x++) {
      const idx = rowStart + x * 4;
      const lum = 0.299 * imgData[idx] + 0.587 * imgData[idx + 1] + 0.114 * imgData[idx + 2];
      if (lum < inkThreshold) count++;
    }
    rowDarkCounts[y] = count;
  }

  let inkMinY = roughH;
  let inkMaxY = -1;
  let inkMinX = roughW;
  let inkMaxX = -1;

  for (let y = 0; y < roughH; y++) {
    if (rowDarkCounts[y] === 0 || rowDarkCounts[y] > roughW * 0.85) continue;
    const rowStart = y * roughW * 4;
    for (let x = 0; x < roughW; x++) {
      const idx = rowStart + x * 4;
      const lum = 0.299 * imgData[idx] + 0.587 * imgData[idx + 1] + 0.114 * imgData[idx + 2];
      if (lum < inkThreshold) {
        if (y < inkMinY) inkMinY = y;
        if (y > inkMaxY) inkMaxY = y;
        if (x < inkMinX) inkMinX = x;
        if (x > inkMaxX) inkMaxX = x;
      }
    }
  }

  let finalLeft, finalTop, finalW, finalH;
  if (inkMaxY > inkMinY && inkMaxX > inkMinX) {
    const margin = 24;
    finalLeft = Math.max(0, roughLeft + inkMinX - margin);
    finalTop = Math.max(0, roughTop + inkMinY - margin);
    const finalRight = Math.min(pageW, roughLeft + inkMaxX + margin);
    const finalBottom = Math.min(pageH, roughTop + inkMaxY + margin);
    finalW = finalRight - finalLeft;
    finalH = finalBottom - finalTop;
  } else {
    const pad = 34;
    finalLeft = Math.max(0, Math.round((xmin / 1000) * pageW) - pad);
    finalTop = Math.max(safePageTop, Math.round((ymin / 1000) * pageH) - pad);
    const finalRight = Math.min(pageW, Math.round((xmax / 1000) * pageW) + pad);
    const finalBottom = Math.min(safePageBottom, Math.round((ymax / 1000) * pageH) + pad);
    finalW = finalRight - finalLeft;
    finalH = finalBottom - finalTop;
  }

  if (finalW <= 10 || finalH <= 10) return "";

  const outCanvas = document.createElement("canvas");
  outCanvas.width = finalW;
  outCanvas.height = finalH;
  const outCtx = outCanvas.getContext("2d");
  outCtx.fillStyle = "#ffffff";
  outCtx.fillRect(0, 0, finalW, finalH);
  outCtx.drawImage(srcCanvas, finalLeft, finalTop, finalW, finalH, 0, 0, finalW, finalH);

  return canvasToJpegDataUrl(outCanvas);
}

export async function populateDiagramsFromPdf(pdfFile, extractedQuestions) {
  const neededPages = new Set();
  for (const q of extractedQuestions) {
    if (q.hasDiagram && Array.isArray(q.diagramParts)) {
      for (const p of q.diagramParts) {
        if (Number.isInteger(p?.pageNumber)) neededPages.add(p.pageNumber);
      }
    }
    if (q.type === "MCQ" && q.hasOptionDiagrams) {
      if (Array.isArray(q.optionPageNumbers)) {
        for (const p of q.optionPageNumbers) {
          if (Number.isInteger(p)) neededPages.add(p);
        }
      }
      if (Number.isInteger(q.sourcePageNumber)) neededPages.add(q.sourcePageNumber);
    }
  }

  if (neededPages.size === 0) return extractedQuestions;

  const arrayBuffer = await pdfFile.arrayBuffer();
  const pdfDoc = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
  const pageCanvases = {};

  for (const pageNum of neededPages) {
    if (pageNum < 1 || pageNum > pdfDoc.numPages) continue;
    const page = await pdfDoc.getPage(pageNum);
    const viewport = page.getViewport({ scale: 2.0 });
    const canvas = document.createElement("canvas");
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    const context = canvas.getContext("2d");
    await page.render({ canvasContext: context, viewport }).promise;
    pageCanvases[pageNum] = canvas;
  }

  return extractedQuestions.map((q) => {
    let imageUrl = q.imageUrl || null;
    const optionImages = Array.isArray(q.optionImages) ? [...q.optionImages] : ["", "", "", ""];

    if (q.hasDiagram && Array.isArray(q.diagramParts) && q.diagramParts.length > 0) {
      imageUrl = cropQuestionDiagramPartsClient(q.diagramParts, pageCanvases);
    }

    if (q.type === "MCQ" && q.hasOptionDiagrams && Array.isArray(q.optionDiagramBoxes)) {
      for (let optIdx = 0; optIdx < 4; optIdx++) {
        const box = q.optionDiagramBoxes[optIdx];
        const optPage =
          Array.isArray(q.optionPageNumbers) && Number.isInteger(q.optionPageNumbers[optIdx])
            ? q.optionPageNumbers[optIdx]
            : q.sourcePageNumber;

        if (Array.isArray(box) && box.length === 4 && pageCanvases[optPage]) {
          optionImages[optIdx] = cropAndAutoFitOptionBoxClient(pageCanvases[optPage], box);
        }
      }
    }

    return {
      ...q,
      imageUrl,
      optionImages
    };
  });
}

function stripBoilerplateAndWatermarks(rawText) {
  return rawText
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => {
      if (!line) return false;
      // Strip coaching headers, footers, watermarks, and repetitive exam instructions
      if (/^(narayana|allen|resonance|fiitjee|sri chaitanya|aakash|motion|competishun|vedantu|pw|physics wallah)/i.test(line)) return false;
      if (/^page\.?\s*no\.?\s*\d+$/i.test(line)) return false;
      if (/^(jr_iit|sr_iit|co\s*sc|jee-main_gtm|max\.?\s*marks\s*:)/i.test(line)) return false;
      if (/^(this section contains|out of which only one option|marking scheme\s*:)/i.test(line)) return false;
      if (/^@?[a-z0-9_]+xd$/i.test(line)) return false;
      return true;
    })
    .join("\n")
    .trim();
}

export async function renderPdfPageAsBase64(pdfFile, pageNumber, scale = 1.6) {
  const arrayBuffer = await pdfFile.arrayBuffer();
  const pdfDoc = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
  if (pageNumber < 1 || pageNumber > pdfDoc.numPages) return "";
  const page = await pdfDoc.getPage(pageNumber);
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport }).promise;
  return canvas.toDataURL("image/jpeg", 0.85).split(",")[1];
}

export async function extractPagesTextFromPdf(pdfFile) {
  const arrayBuffer = await pdfFile.arrayBuffer();
  const pdfDoc = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
  const pages = [];

  for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
    const page = await pdfDoc.getPage(pageNum);
    const textContent = await page.getTextContent();
    const pageHeight = page.getViewport({ scale: 1.0 }).height;
    let lastY = null;
    const lines = [];
    let currentLine = [];

    for (const item of textContent.items) {
      const y = Math.round(item.transform[5]);
      // Skip top running header & bottom footer bands on vector PDFs
      if (y > pageHeight * 0.935 || y < pageHeight * 0.06) continue;

      if (lastY !== null && Math.abs(y - lastY) > 6) {
        lines.push(currentLine.join(" "));
        currentLine = [];
      }
      currentLine.push(item.str);
      lastY = y;
    }
    if (currentLine.length > 0) lines.push(currentLine.join(" "));

    const extractedText = stripBoilerplateAndWatermarks(lines.join("\n"));

    if (extractedText.length >= 40) {
      pages.push({ pageNumber: pageNum, text: extractedText });
    } else {
      const viewport = page.getViewport({ scale: 1.5 });
      const canvas = document.createElement("canvas");
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport }).promise;
      const imageBase64 = canvas.toDataURL("image/jpeg", 0.82).split(",")[1];
      pages.push({ pageNumber: pageNum, text: "", imageBase64 });
    }
  }

  return pages;
}
