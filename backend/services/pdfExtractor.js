import { GoogleGenAI } from "@google/genai";
import { pdf } from "pdf-to-img";
import sharp from "sharp";
import fs from "fs";

function cleanLatex(str) {
  if (!str) return "";
  return String(str)
    .replace(/\$\$([\s\S]+?)\$\$/g, "$$$1$$") // Convert $$...$$ to single $...$
    .replace(/\\\\([a-zA-Z]+)/g, "\\$1")      // Collapse \\frac -> \frac
    .replace(/([\^_])(\\[a-zA-Z]+)/g, "$1{$2}") // Fix 140^\circ -> 140^{\circ}
    .replace(/\\n/g, "\n")                    // Convert literal \n to newline
    .replace(/\u00A0/g, " ")                  // Normalize non-breaking spaces
    .trim();
}

const extractionSchema = {
  type: "object",
  properties: {
    questions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          questionNumber: { type: "integer" },
          subject: { type: "string", enum: ["Physics", "Chemistry", "Mathematics"] },
          type: { type: "string", enum: ["MCQ", "NUMERICAL"] },
          questionText: {
            type: "string",
            description: "Complete question statement including ALL sub-items (P, Q, R, S or I, II, III, IV) even if they continue onto the next page, with equations/formulas wrapped in single $ delimiters."
          },
          options: {
            type: "array",
            items: { type: "string" },
            description: "4 option strings for MCQ. Wrap math/formulas in single $...$ delimiters. Strip (1)/(A) labels. Empty array [] for NUMERICAL."
          },
          correctAnswer: {
            type: "string",
            description: "For MCQ: '0', '1', '2', or '3' (0-based index) if answer key is in PDF, else '0'. For NUMERICAL: exact numeric string if present, else '0'."
          },
          hasDiagram: {
            type: "boolean",
            description: "True if the question statement (including sub-items P, Q, R, S) includes or requires a figure, circuit, graph, or 2D chemical structure."
          },
          sourcePageNumber: {
            type: "integer",
            description: "1-based page number matching the labeled PAGE N image where the question starts."
          },
          diagramParts: {
            type: "array",
            items: {
              type: "object",
              properties: {
                pageNumber: { type: "integer" },
                box: {
                  type: "array",
                  items: { type: "integer" },
                  description: "Normalized bounding box [ymin, xmin, ymax, xmax] (0 to 1000 scale) measured on pageNumber."
                }
              },
              required: ["pageNumber", "box"]
            },
            description: "If hasDiagram is true, list 1 or more diagram regions belonging to the question body (e.g. 2 regions if P, Q are on Page N and R, S continue onto Page N+1). Empty array [] if hasDiagram is false."
          },
          hasOptionDiagrams: {
            type: "boolean",
            description: "True if the MCQ options (A, B, C, D) contain drawn 2D chemical ring/skeletal structures, graphs, circuits, or figures."
          },
          optionPageNumbers: {
            type: "array",
            items: { type: "integer" },
            description: "If hasOptionDiagrams is true, array of 4 1-based page numbers [pageA, pageB, pageC, pageD] matching the labeled PAGE N images where each option structure appears. Empty array [] if hasOptionDiagrams is false."
          },
          optionDiagramBoxes: {
            type: "array",
            items: {
              type: "array",
              items: { type: "integer" }
            },
            description: "If hasOptionDiagrams is true, array of 4 normalized bounding boxes [ymin, xmin, ymax, xmax] (0 to 1000 scale) for options A, B, C, D on their respective optionPageNumbers, tightly enclosing each option's entire chemical structure while staying strictly below page header lines and above footer lines. Empty array [] if hasOptionDiagrams is false."
          }
        },
        required: [
          "questionNumber",
          "subject",
          "type",
          "questionText",
          "options",
          "correctAnswer",
          "hasDiagram",
          "sourcePageNumber",
          "diagramParts",
          "hasOptionDiagrams",
          "optionPageNumbers",
          "optionDiagramBoxes"
        ]
      }
    }
  },
  required: ["questions"]
};

async function generateWithFallback(ai, contents, config) {
  const models = ["gemini-3.5-flash-lite", "gemini-2.5-flash-lite", "gemini-2.5-flash"];
  let lastError;

  for (const model of models) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        return await ai.models.generateContent({ model, contents, config });
      } catch (err) {
        lastError = err;
        const msg = String(err.message || "");
        const isTransient = msg.includes("503") || msg.includes("UNAVAILABLE") || msg.includes("429");
        if (!isTransient) throw err;
        console.warn(`Model ${model} busy (attempt ${attempt}), retrying...`);
        await new Promise((r) => setTimeout(r, attempt * 1500));
      }
    }
  }
  throw lastError;
}

/**
 * Crops one or more question-body diagram regions (even across a page break, e.g., P,Q on page N and R,S on page N+1)
 * and vertically stitches them into a single clean JPEG data URI.
 */
async function cropQuestionDiagramParts(diagramParts, pageBuffers, pageMetas) {
  if (!Array.isArray(diagramParts) || diagramParts.length === 0) return null;

  const partBuffers = [];

  for (const part of diagramParts) {
    const pageBuf = pageBuffers[part.pageNumber];
    const meta = pageMetas[part.pageNumber];
    const box = part.box;

    if (!pageBuf || !meta || !Array.isArray(box) || box.length !== 4) continue;

    const [rawY1, , rawY2] = box;
    const ymin = Math.min(rawY1, rawY2);
    const ymax = Math.max(rawY1, rawY2);

    // Clamp away top page header banner (~7.5%) and bottom page footer (~6%)
    const safePageTop = Math.round(meta.height * 0.075);
    const safePageBottom = Math.round(meta.height * 0.94);

    const padY = Math.round(meta.height * 0.055);
    const left = 0;
    const width = meta.width;
    const top = Math.max(safePageTop, Math.round((ymin / 1000) * meta.height) - padY);
    const bottom = Math.min(safePageBottom, Math.round((ymax / 1000) * meta.height) + padY);
    const height = bottom - top;

    if (width > 10 && height > 10) {
      const buf = await sharp(pageBuf)
        .extract({ left, top, width, height })
        .png()
        .toBuffer();
      partBuffers.push({ buf, width, height });
    }
  }

  if (partBuffers.length === 0) return null;

  if (partBuffers.length === 1) {
    const singleJpeg = await sharp(partBuffers[0].buf).jpeg({ quality: 88 }).toBuffer();
    return `data:image/jpeg;base64,${singleJpeg.toString("base64")}`;
  }

  // Vertically stitch multi-page question parts (e.g. P, Q on page 1 + R, S on page 2)
  const targetWidth = Math.max(...partBuffers.map((p) => p.width));
  const gap = 12;
  let currentTop = 0;
  const composites = [];

  for (const p of partBuffers) {
    composites.push({ input: p.buf, left: 0, top: currentTop });
    currentTop += p.height + gap;
  }

  const totalHeight = currentTop - gap;
  const stitchedBuf = await sharp({
    create: {
      width: targetWidth,
      height: totalHeight,
      channels: 3,
      background: { r: 255, g: 255, b: 255 }
    }
  })
    .composite(composites)
    .jpeg({ quality: 88 })
    .toBuffer();

  return `data:image/jpeg;base64,${stitchedBuf.toString("base64")}`;
}

/**
 * Two-pass smart crop for 2D option diagrams:
 * 1. Extracts a wide candidate window around Gemini's box (+6.5% Y, +7.5% X) so outer groups are never missed.
 * 2. Scans grayscale pixel rows/columns to ignore full-width header/footer border lines,
 *    measures the exact ink bounding box of the structure, and adds uniform white padding.
 */
async function cropAndAutoFitOptionBox(pageBuf, meta, box) {
  if (!Array.isArray(box) || box.length !== 4) return "";
  const [rawY1, rawX1, rawY2, rawX2] = box;

  const ymin = Math.min(rawY1, rawY2);
  const ymax = Math.max(rawY1, rawY2);
  const xmin = Math.min(rawX1, rawX2);
  const xmax = Math.max(rawX1, rawX2);

  const searchPadY = Math.max(55, Math.round(meta.height * 0.065));
  const searchPadX = Math.max(65, Math.round(meta.width * 0.075));

  const safePageTop = Math.round(meta.height * 0.075);
  const safePageBottom = Math.round(meta.height * 0.94);

  const roughLeft = Math.max(0, Math.round((xmin / 1000) * meta.width) - searchPadX);
  const roughRight = Math.min(meta.width, Math.round((xmax / 1000) * meta.width) + searchPadX);
  const roughTop = Math.max(safePageTop, Math.round((ymin / 1000) * meta.height) - searchPadY);
  const roughBottom = Math.min(safePageBottom, Math.round((ymax / 1000) * meta.height) + searchPadY);

  const roughWidth = roughRight - roughLeft;
  const roughHeight = roughBottom - roughTop;
  if (roughWidth <= 10 || roughHeight <= 10) return "";

  const { data: grayData, info } = await sharp(pageBuf)
    .extract({ left: roughLeft, top: roughTop, width: roughWidth, height: roughHeight })
    .grayscale()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const w = info.width;
  const h = info.height;
  const inkThreshold = 215;

  const rowDarkCounts = new Array(h).fill(0);
  for (let y = 0; y < h; y++) {
    let count = 0;
    const rowOffset = y * w;
    for (let x = 0; x < w; x++) {
      if (grayData[rowOffset + x] < inkThreshold) count++;
    }
    rowDarkCounts[y] = count;
  }

  let inkMinY = h;
  let inkMaxY = -1;
  let inkMinX = w;
  let inkMaxX = -1;

  for (let y = 0; y < h; y++) {
    if (rowDarkCounts[y] === 0 || rowDarkCounts[y] > w * 0.85) continue;

    const rowOffset = y * w;
    for (let x = 0; x < w; x++) {
      if (grayData[rowOffset + x] < inkThreshold) {
        if (y < inkMinY) inkMinY = y;
        if (y > inkMaxY) inkMaxY = y;
        if (x < inkMinX) inkMinX = x;
        if (x > inkMaxX) inkMaxX = x;
      }
    }
  }

  let finalLeft, finalTop, finalWidth, finalHeight;
  if (inkMaxY > inkMinY && inkMaxX > inkMinX) {
    const finalMargin = 22;
    finalLeft = Math.max(0, roughLeft + inkMinX - finalMargin);
    finalTop = Math.max(0, roughTop + inkMinY - finalMargin);
    const finalRight = Math.min(meta.width, roughLeft + inkMaxX + finalMargin);
    const finalBottom = Math.min(meta.height, roughTop + inkMaxY + finalMargin);
    finalWidth = finalRight - finalLeft;
    finalHeight = finalBottom - finalTop;
  } else {
    const fallbackPad = 32;
    finalLeft = Math.max(0, Math.round((xmin / 1000) * meta.width) - fallbackPad);
    finalTop = Math.max(safePageTop, Math.round((ymin / 1000) * meta.height) - fallbackPad);
    const finalRight = Math.min(meta.width, Math.round((xmax / 1000) * meta.width) + fallbackPad);
    const finalBottom = Math.min(safePageBottom, Math.round((ymax / 1000) * meta.height) + fallbackPad);
    finalWidth = finalRight - finalLeft;
    finalHeight = finalBottom - finalTop;
  }

  if (finalWidth <= 10 || finalHeight <= 10) return "";

  const croppedBuf = await sharp(pageBuf)
    .extract({ left: finalLeft, top: finalTop, width: finalWidth, height: finalHeight })
    .jpeg({ quality: 88 })
    .toBuffer();

  return `data:image/jpeg;base64,${croppedBuf.toString("base64")}`;
}

export async function extractQuestionsFromPDF(filePath) {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error("GEMINI_API_KEY is missing in backend/.env");
  }

  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  const pdfBase64 = fs.readFileSync(filePath, { encoding: "base64" });

  // Render all PDF pages to raster images FIRST so Gemini sees the exact pixel grid sharp will crop
  const pageBuffers = {};
  const pageMetas = {};
  const doc = await pdf(filePath, { scale: 2.0 });
  let pageNum = 1;
  for await (const pageImg of doc) {
    pageBuffers[pageNum] = pageImg;
    pageMetas[pageNum] = await sharp(pageImg).metadata();
    pageNum++;
  }
  const totalPages = pageNum - 1;

  const prompt = `
You are an expert NTA JEE Main exam digitizer. You are given both the original PDF and every rendered page image labeled "PAGE 1" through "PAGE ${totalPages}".
Extract every single question accurately, paying careful attention to questions that span across a page break.

Rules:
1. Classify subject strictly as "Physics", "Chemistry", or "Mathematics".
2. Classify type as "MCQ" (4 options) or "NUMERICAL" (numeric value answer).
3. Complete Cross-Page Question Extraction: Many questions contain 4 sub-statements/reactions/structures labeled (P), (Q), (R), (S) (or I, II, III, IV) inside the question body before the 4 MCQ options (1)-(4) or (A)-(D). If (P), (Q) are at the bottom of PAGE N and (R), (S) continue onto the top of PAGE N+1, you MUST extract ALL FOUR (P, Q, R, and S) into questionText and include BOTH pages in diagramParts! Never stop at (Q).
4. Wrap ONLY mathematical expressions, fractions, powers, Greek letters, and chemical formulas inside single dollar signs ($...$). NEVER use $$...$$. Always brace commands after ^ or _ (write "$140^{\\circ}$", NEVER "$140^\\circ$"). NEVER wrap full English sentences or multi-step reaction descriptions inside one giant $...$ or \\text{...}.
5. Strip leading option labels like "(1)", "(2)", "(A)", "(B)" from option strings.
6. If an answer key exists in the PDF, map correctAnswer ('0'-'3' for MCQ, or numeric string for NUMERICAL). Otherwise default to '0'.
7. Question Diagrams (Single or Multi-Page): If a question statement (including sub-items P, Q, R, S) has diagrams, circuits, graphs, or 2D chemical structures:
   - Set hasDiagram = true and set sourcePageNumber to the first PAGE N where it appears.
   - Populate diagramParts with { pageNumber, box: [ymin, xmin, ymax, xmax] } for EVERY page containing part of the question's diagrams/structures (e.g., if P, Q are on PAGE 10 and R, S are on PAGE 11, include one entry for PAGE 10 enclosing P, Q and one entry for PAGE 11 enclosing R, S, strictly excluding page headers/footers and final MCQ options).
8. Option 2D Structures / Diagrams: If MCQ options (A, B, C, D) contain drawn 2D chemical structures, ring diagrams, graphs, or figures:
   - Set hasOptionDiagrams = true.
   - Set optionPageNumbers to [pageA, pageB, pageC, pageD] matching the exact PAGE N image where each option structure is drawn.
   - Measure optionDiagramBoxes [ymin, xmin, ymax, xmax] (0-1000 scale) directly on each option's PAGE N image so the box completely encloses the ENTIRE 2D chemical structure from top-most substituent to bottom-most substituent and left-most atom to right-most atom, while strictly staying BELOW the top page header line and ABOVE the bottom page footer line.
   - NEVER write placeholder text like "Structure A" or "Diagram B" in options; leave the option text empty "" if it is purely a diagram.
9. For Match-the-Following questions with multiple columns (e.g., COLUMN-I, COLUMN-II, COLUMN-III or List-I, List-II), format each column header on its own line as "COLUMN-I (Title)", "COLUMN-II (Title)", etc., followed by each row item on a new line.
`;

  const contents = [
    {
      inlineData: {
        data: pdfBase64,
        mimeType: "application/pdf"
      }
    }
  ];

  for (let p = 1; p <= totalPages; p++) {
    contents.push({ text: `--- PAGE ${p} ---` });
    contents.push({
      inlineData: {
        data: pageBuffers[p].toString("base64"),
        mimeType: "image/png"
      }
    });
  }

  contents.push({ text: prompt });

  const response = await generateWithFallback(ai, contents, {
    responseMimeType: "application/json",
    responseSchema: extractionSchema,
    temperature: 0.1
  });

  const parsed = JSON.parse(response.text);

  const results = [];
  for (let idx = 0; idx < parsed.questions.length; idx++) {
    const q = parsed.questions[idx];
    let imageUrl = null;
    const optionImages = q.type === "MCQ" ? ["", "", "", ""] : [];

    // 1. Crop and stitch all question diagram parts across pages (handles P,Q on page N and R,S on page N+1)
    if (q.hasDiagram && Array.isArray(q.diagramParts) && q.diagramParts.length > 0) {
      try {
        imageUrl = await cropQuestionDiagramParts(q.diagramParts, pageBuffers, pageMetas);
      } catch (cropErr) {
        console.warn(`Diagram crop skipped for Q.${q.questionNumber}:`, cropErr.message);
      }
    }

    // 2. Two-stage crop + pixel-ink auto-fit for per-option 2D structures (A, B, C, D)
    if (q.type === "MCQ" && q.hasOptionDiagrams && Array.isArray(q.optionDiagramBoxes)) {
      for (let optIdx = 0; optIdx < 4; optIdx++) {
        try {
          const box = q.optionDiagramBoxes[optIdx];
          const optPage =
            Array.isArray(q.optionPageNumbers) && Number.isInteger(q.optionPageNumbers[optIdx])
              ? q.optionPageNumbers[optIdx]
              : q.sourcePageNumber;

          const optPageBuf = pageBuffers[optPage];
          const optMeta = pageMetas[optPage];

          if (Array.isArray(box) && box.length === 4 && optPageBuf && optMeta) {
            optionImages[optIdx] = await cropAndAutoFitOptionBox(optPageBuf, optMeta, box);
          }
        } catch (optCropErr) {
          console.warn(`Option ${optIdx + 1} crop skipped for Q.${q.questionNumber}:`, optCropErr.message);
        }
      }
    }

    const cleanedOptions =
      q.type === "MCQ"
        ? (q.options.length === 4 ? q.options : [...q.options, "", "", "", ""].slice(0, 4)).map(cleanLatex)
        : [];

    results.push({
      questionNumber: q.questionNumber || idx + 1,
      subject: q.subject,
      section: q.type === "MCQ" ? "A" : "B",
      type: q.type,
      questionText: cleanLatex(q.questionText),
      options: cleanedOptions,
      optionImages,
      correctAnswer: String(q.correctAnswer ?? "0").trim(),
      marksPositive: 4,
      marksNegative: -1,
      hasDiagram: Boolean(q.hasDiagram),
      sourcePageNumber: q.sourcePageNumber || 1,
      imageUrl
    });
  }

  return results;
}
