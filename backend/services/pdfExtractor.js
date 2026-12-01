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
            description: "Complete question statement with all equations and symbols wrapped in single $ delimiters."
          },
          options: {
            type: "array",
            items: { type: "string" },
            description: "4 option strings for MCQ. Wrap all math/formulas in single $...$ delimiters. Strip (1)/(A) labels. Empty array [] for NUMERICAL."
          },
          correctAnswer: {
            type: "string",
            description: "For MCQ: '0', '1', '2', or '3' (0-based index) if answer key is in PDF, else '0'. For NUMERICAL: exact numeric string if present, else '0'."
          },
          hasDiagram: {
            type: "boolean",
            description: "True if the question statement includes or requires a figure, circuit, graph, or 2D chemical structure."
          },
          sourcePageNumber: {
            type: "integer",
            description: "1-based page number in the PDF where the question statement/diagram appears."
          },
          diagramBox: {
            type: "array",
            items: { type: "integer" },
            description: "If hasDiagram is true, normalized bounding box [ymin, xmin, ymax, xmax] (0 to 1000 scale) enclosing the ENTIRE question diagram/reaction/structure including all top and bottom functional groups on sourcePageNumber. Empty array [] if no diagram."
          },
          hasOptionDiagrams: {
            type: "boolean",
            description: "True if the MCQ options (A, B, C, D) contain drawn 2D chemical ring/skeletal structures, graphs, circuits, or figures."
          },
          optionPageNumbers: {
            type: "array",
            items: { type: "integer" },
            description: "If hasOptionDiagrams is true, array of 4 1-based page numbers [pageA, pageB, pageC, pageD] indicating which PDF page each option diagram is located on (handles questions split across a page break). Empty array [] if hasOptionDiagrams is false."
          },
          optionDiagramBoxes: {
            type: "array",
            items: {
              type: "array",
              items: { type: "integer" }
            },
            description: "If hasOptionDiagrams is true, array of 4 normalized bounding boxes [ymin, xmin, ymax, xmax] (0 to 1000 scale) for options A, B, C, D on their respective optionPageNumbers, enclosing the ENTIRE chemical structure/figure from top substituent to bottom substituent (excluding page headers/footers). Empty array [] if hasOptionDiagrams is false."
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
          "diagramBox",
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

async function cropOptionBox(pageBuf, meta, box) {
  if (!Array.isArray(box) || box.length !== 4) return "";
  const [rawY1, rawX1, rawY2, rawX2] = box;

  const ymin = Math.min(rawY1, rawY2);
  const ymax = Math.max(rawY1, rawY2);
  const xmin = Math.min(rawX1, rawX2);
  const xmax = Math.max(rawX1, rawX2);

  // Generous clearance so top/bottom substituents (-OH, -CH3, -OCH3) and side chains are never clipped
  const padY = Math.max(28, Math.round(meta.height * 0.032));
  const padX = Math.max(36, Math.round(meta.width * 0.045));

  const left = Math.max(0, Math.round((xmin / 1000) * meta.width) - padX);
  const right = Math.min(meta.width, Math.round((xmax / 1000) * meta.width) + padX);
  const top = Math.max(0, Math.round((ymin / 1000) * meta.height) - padY);
  const bottom = Math.min(meta.height, Math.round((ymax / 1000) * meta.height) + padY);

  const width = right - left;
  const height = bottom - top;

  if (width <= 10 || height <= 10) return "";

  const croppedBuf = await sharp(pageBuf)
    .extract({ left, top, width, height })
    .jpeg({ quality: 85 })
    .toBuffer();

  return `data:image/jpeg;base64,${croppedBuf.toString("base64")}`;
}

export async function extractQuestionsFromPDF(filePath) {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error("GEMINI_API_KEY is missing in backend/.env");
  }

  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  const pdfBase64 = fs.readFileSync(filePath, { encoding: "base64" });

  const prompt = `
You are an expert NTA JEE Main exam digitizer. Extract every single question from the attached PDF accurately.
Rules:
1. Classify subject strictly as "Physics", "Chemistry", or "Mathematics".
2. Classify type as "MCQ" (4 options) or "NUMERICAL" (numeric value answer).
3. Wrap ALL mathematical expressions, fractions, powers, Greek letters, and chemical formulas in BOTH questionText AND every item of options inside single dollar signs ($...$). NEVER use $$...$$. Example: "$\\frac{57}{140}MR^2$". Always brace commands after ^ or _ (write "$140^{\\circ}$", NEVER "$140^\\circ$").
4. Strip leading option labels like "(1)", "(2)", "(A)", "(B)" from option strings.
5. If an answer key exists in the PDF, map correctAnswer ('0'-'3' for MCQ, or numeric string for NUMERICAL). Otherwise default to '0'.
6. If a question statement has a diagram, circuit, graph, or 2D chemical reaction/structure: set hasDiagram = true, provide the 1-based sourcePageNumber, and return diagramBox as [ymin, xmin, ymax, xmax] (0-1000 scale) enclosing the ENTIRE reaction/figure from the highest atom/group to the lowest atom/group (do NOT include options A-D or page headers/footers).
7. If MCQ options (A, B, C, D) contain drawn 2D chemical structures, ring diagrams, graphs, or figures:
   - Set hasOptionDiagrams = true.
   - Return optionPageNumbers with the exact 1-based page number [pageA, pageB, pageC, pageD] for EACH of the 4 options individually (critical when options A-C are at the bottom of one page and option D wraps onto the top of the next page!).
   - Return optionDiagramBoxes with 4 [ymin, xmin, ymax, xmax] bounding boxes (0-1000 scale) on their respective optionPageNumbers, completely enclosing each option's entire chemical structure from top substituent to bottom substituent while strictly EXCLUDING page header banners (e.g. "IIT Academy", "APEX & STAR") and footer lines.
   - NEVER write placeholder text like "Structure A" or "Diagram B" in options; leave the option text empty "" if it is purely a diagram.
8. NEVER wrap English words (like "and", "mass", "is", "of", "the", "then") inside $...$ delimiters. Wrap ONLY mathematical variables, numbers with units/symbols, and equations individually (e.g. write "$2a$ and mass $M$", NEVER "$2a and mass M$").
9. For Match-the-Following questions with multiple columns (e.g., COLUMN-I, COLUMN-II, COLUMN-III or List-I, List-II), format each column header on its own line as "COLUMN-I (Title)", "COLUMN-II (Title)", etc., followed by each row item on a new line.
`;

  const response = await generateWithFallback(
    ai,
    [
      {
        inlineData: {
          data: pdfBase64,
          mimeType: "application/pdf"
        }
      },
      { text: prompt }
    ],
    {
      responseMimeType: "application/json",
      responseSchema: extractionSchema,
      temperature: 0.1
    }
  );

  const parsed = JSON.parse(response.text);

  // Render PDF pages to images if any question or option needs a diagram crop
  const needsPageImages = parsed.questions.some(
    (q) =>
      (q.hasDiagram && Array.isArray(q.diagramBox) && q.diagramBox.length === 4) ||
      (q.hasOptionDiagrams && Array.isArray(q.optionDiagramBoxes) && q.optionDiagramBoxes.length > 0)
  );

  const pageBuffers = {};
  const pageMetas = {};
  if (needsPageImages) {
    const doc = await pdf(filePath, { scale: 2.0 });
    let pageNum = 1;
    for await (const pageImg of doc) {
      pageBuffers[pageNum] = pageImg;
      pageMetas[pageNum] = await sharp(pageImg).metadata();
      pageNum++;
    }
  }

  const results = [];
  for (let idx = 0; idx < parsed.questions.length; idx++) {
    const q = parsed.questions[idx];
    let imageUrl = null;
    const optionImages = q.type === "MCQ" ? ["", "", "", ""] : [];

    const pageBuf = pageBuffers[q.sourcePageNumber];
    const meta = pageMetas[q.sourcePageNumber];

    // 1. Crop main question diagram
    if (q.hasDiagram && Array.isArray(q.diagramBox) && q.diagramBox.length === 4 && pageBuf && meta) {
      try {
        const [rawY1, , rawY2] = q.diagramBox;
        const ymin = Math.min(rawY1, rawY2);
        const ymax = Math.max(rawY1, rawY2);

        // Generous 5.5% vertical padding so top/bottom substituents on reactions are never clipped
        const padY = Math.round(meta.height * 0.055);
        const left = 0;
        const width = meta.width;
        const top = Math.max(0, Math.round((ymin / 1000) * meta.height) - padY);
        const bottom = Math.min(meta.height, Math.round((ymax / 1000) * meta.height) + padY);
        const height = bottom - top;

        if (width > 10 && height > 10) {
          const croppedBuf = await sharp(pageBuf)
            .extract({ left, top, width, height })
            .jpeg({ quality: 85 })
            .toBuffer();
          imageUrl = `data:image/jpeg;base64,${croppedBuf.toString("base64")}`;
        }
      } catch (cropErr) {
        console.warn(`Diagram crop skipped for Q.${q.questionNumber}:`, cropErr.message);
      }
    }

    // 2. Crop per-option diagrams (A, B, C, D) using per-option page numbers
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
            optionImages[optIdx] = await cropOptionBox(optPageBuf, optMeta, box);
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
