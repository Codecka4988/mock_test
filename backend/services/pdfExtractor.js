import { GoogleGenAI } from "@google/genai";
import { PDFDocument } from "pdf-lib";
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
          chapter: {
            type: "string",
            description: "Standard NCERT/JEE chapter name (e.g. 'Electrostatics', 'Chemical Thermodynamics', 'Definite Integration')."
          },
          topic: {
            type: "string",
            description: "Specific subtopic tested by the question (e.g. 'Gauss Law & Flux', 'Entropy Change', 'Properties of Definite Integrals')."
          },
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
            description: "1-based page number where the question starts."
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
                  description: "Normalized bounding box [ymin, xmin, ymax, xmax] (0 to 1000 scale) on pageNumber."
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
            description: "If hasOptionDiagrams is true, array of 4 1-based page numbers [pageA, pageB, pageC, pageD] where each option structure appears. Empty array [] if hasOptionDiagrams is false."
          },
          optionDiagramBoxes: {
            type: "array",
            items: {
              type: "array",
              items: { type: "integer" }
            },
            description: "If hasOptionDiagrams is true, array of 4 normalized bounding boxes [ymin, xmin, ymax, xmax] (0 to 1000 scale) for options A, B, C, D on their respective optionPageNumbers, enclosing each option's entire chemical structure while staying strictly below page header lines and above footer lines. Empty array [] if hasOptionDiagrams is false."
          }
        },
        required: [
          "questionNumber",
          "subject",
          "chapter",
          "topic",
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

const answerKeySchema = {
  type: "object",
  properties: {
    answers: {
      type: "array",
      items: {
        type: "object",
        properties: {
          questionNumber: { type: "integer" },
          answer: {
            type: "string",
            description:
              "For MCQ: '0' for (1)/(A), '1' for (2)/(B), '2' for (3)/(C), '3' for (4)/(D). For NUMERICAL: exact numeric value string (e.g. '5', '12.5')."
          }
        },
        required: ["questionNumber", "answer"]
      }
    }
  },
  required: ["answers"]
};

async function generateWithFallback(ai, contents, config) {
  const models = [
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
    "gemini-3.8-flash",
    "gemini-3-flash",
    "gemini-4-hydrogen"
  ];
  let lastError;
  let recitationRetried = false;

  for (const model of models) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const temp = recitationRetried ? 0.8 : attempt === 1 ? 0.4 : 0.65;
        const response = await ai.models.generateContent({
          model,
          contents,
          config: {
            systemInstruction:
              "You are a STEM assessment digitizer. Normalize physics, chemistry, and mathematics practice problems into clean KaTeX-formatted JSON for an interactive student practice portal, preserving all numerical values, equations, and diagram coordinates.",
            ...config,
            temperature: temp
          }
        });
        const rawText =
          response?.text ||
          response?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") ||
          "";

        if (!rawText || !rawText.trim()) {
          const finishReason = response?.candidates?.[0]?.finishReason || "EMPTY";
          throw new Error(`Empty model response (finishReason: ${finishReason})`);
        }

        return JSON.parse(rawText);
      } catch (err) {
        lastError = err;
        const msg = String(err.message || "");
        const lowerMsg = msg.toLowerCase();
        const isRecitation = msg.includes("RECITATION");
        const isNotFound =
          msg.includes("404") ||
          msg.includes("NOT_FOUND") ||
          lowerMsg.includes("no longer available");
        const isQuotaZero = msg.includes("429") && msg.includes("limit: 0");
        const isTransient =
          msg.includes("503") ||
          msg.includes("UNAVAILABLE") ||
          msg.includes("429") ||
          msg.includes("500") ||
          lowerMsg.includes("overloaded") ||
          lowerMsg.includes("fetch failed") ||
          lowerMsg.includes("econnreset") ||
          lowerMsg.includes("etimedout") ||
          lowerMsg.includes("enotfound") ||
          lowerMsg.includes("socket") ||
          lowerMsg.includes("network") ||
          msg.includes("Empty model response") ||
          err instanceof SyntaxError;

        console.warn(`Model ${model} error (attempt ${attempt}):`, msg.slice(0, 220));

        if (isRecitation) {
          // Allow one higher-temperature pass before failing fast to image-only fallback
          if (!recitationRetried && attempt === 1) {
            recitationRetried = true;
            continue;
          }
          throw new Error("RECITATION filter triggered on PDF text layer");
        }

        if (isNotFound || isQuotaZero) {
          break; // Immediately skip unavailable or zero-quota model
        }

        if (!isTransient) throw err;

        const delayMs = attempt * 2500 + Math.floor(Math.random() * 1000);
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }
  }
  throw lastError;
}

export async function extractAnswerKeyFromPages(pages) {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error("GEMINI_API_KEY is missing in backend/.env");
  }
  if (!Array.isArray(pages) || pages.length === 0) return {};

  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  const contentParts = [];

  for (const p of pages) {
    if (p.imageBase64) {
      contentParts.push({ text: `[PAGE ${p.pageNumber}]` });
      contentParts.push({
        inlineData: {
          data: String(p.imageBase64).replace(/^data:image\/\w+;base64,/, ""),
          mimeType: "image/jpeg"
        }
      });
    } else {
      contentParts.push({ text: `[PAGE ${p.pageNumber}]\n${p.text}` });
    }
  }

  contentParts.push({
    text: `
Extract the complete Answer Key mapping from these pages (reading across all columns for Physics, Chemistry, and Mathematics).

Strict Conversion Rules:
1. Read every Question Number (1 to 75 or 1 to 90) and its corresponding Key/Answer.
2. For MCQ keys labeled (1), 1, (A), or A -> output "0".
3. For MCQ keys labeled (2), 2, (B), or B -> output "1".
4. For MCQ keys labeled (3), 3, (C), or C -> output "2".
5. For MCQ keys labeled (4), 4, (D), or D -> output "3".
6. For Numerical/Integer questions (e.g., Q.21 -> 5, Q.22 -> 14.5, Q.46 -> 0), output the exact numeric string as written (do NOT subtract 1 from numerical answers!).
7. If there is no answer key on these pages, return {"answers": []}.
`
  });

  const parsed = await generateWithFallback(ai, contentParts, {
    responseMimeType: "application/json",
    responseSchema: answerKeySchema
  });

  const keyMap = {};
  for (const item of parsed?.answers || []) {
    if (Number.isInteger(item.questionNumber) && item.answer !== undefined) {
      keyMap[item.questionNumber] = String(item.answer).trim();
    }
  }
  return keyMap;
}

export async function extractQuestionsFromPDF(input) {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error("GEMINI_API_KEY is missing in backend/.env");
  }

  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

  // Path A: Browser-extracted pages array (text for vector PDFs, compact JPEG for scanned PDFs)
  if (Array.isArray(input)) {
    const hasImages = input.some((p) => Boolean(p.imageBase64));
    const CHUNK_SIZE = hasImages ? 2 : 4;
    const allQuestions = [];

    for (let i = 0; i < input.length; i += CHUNK_SIZE) {
      const slice = input.slice(i, i + CHUNK_SIZE);
      const contentParts = [];

      for (const p of slice) {
        if (p.imageBase64) {
          contentParts.push({ text: `[PAGE ${p.pageNumber}]` });
          contentParts.push({
            inlineData: {
              data: String(p.imageBase64).replace(/^data:image\/\w+;base64,/, ""),
              mimeType: "image/jpeg"
            }
          });
        } else {
          contentParts.push({ text: `[PAGE ${p.pageNumber}]\n${p.text}` });
        }
      }

      const prompt = `
Convert the STEM practice problems in these pages into normalized KaTeX JSON, paying careful attention to questions that span across a page break.

Rules:
1. Classify subject strictly as "Physics", "Chemistry", or "Mathematics", and tag its exact NCERT/JEE "chapter" and specific "topic".
2. Classify type as "MCQ" (4 options) or "NUMERICAL" (numeric value answer).
3. Complete Cross-Page Question Extraction: Many questions contain 4 sub-statements/reactions/structures labeled (P), (Q), (R), (S) (or I, II, III, IV) inside the question body before the 4 MCQ options (1)-(4) or (A)-(D). If (P), (Q) are at the bottom of page N and (R), (S) continue onto the top of page N+1, you MUST include ALL FOUR (P, Q, R, and S) in questionText and include BOTH pages in diagramParts! Never stop at (Q).
4. Wrap ONLY mathematical expressions, fractions, powers, Greek letters, and chemical formulas inside single dollar signs ($...$). NEVER use $$...$$. Always brace commands after ^ or _ (write "$140^{\\circ}$", NEVER "$140^\\circ$"). NEVER wrap full English sentences or multi-step reaction descriptions inside one giant $...$ or \\text{...}.
5. Strip leading option labels like "(1)", "(2)", "(A)", "(B)" from option strings.
6. If an answer key exists in the pages, map correctAnswer ('0'-'3' for MCQ, or numeric string for NUMERICAL). Otherwise default to '0'.
7. Question Diagrams (Single or Multi-Page): If a question statement (including sub-items P, Q, R, S) has diagrams, circuits, graphs, or 2D chemical structures:
  - Set hasDiagram = true and set sourcePageNumber to the exact 1-based [PAGE N] number where it appears.
  - Populate diagramParts with [{ pageNumber: <page>, box: [ymin, xmin, ymax, xmax] }] (0-1000 scale, using the exact [PAGE N] number) for every page containing part of the question's diagrams/structures (strictly excluding page headers/footers and final MCQ options).
8. Option 2D Structures / Diagrams: If MCQ options (A, B, C, D) contain drawn 2D chemical structures, ring diagrams, graphs, or figures:
  - Set hasOptionDiagrams = true.
  - Set optionPageNumbers to [pageA, pageB, pageC, pageD] matching the exact 1-based [PAGE N] number where each option structure is drawn.
  - Measure optionDiagramBoxes [ymin, xmin, ymax, xmax] (0-1000 scale) on each option's page so the box completely encloses the ENTIRE 2D chemical structure from top-most substituent to bottom-most substituent and left-most atom to right-most atom, while strictly staying BELOW the top page header line and ABOVE the bottom page footer line.
  - NEVER write placeholder text like "Structure A" or "Diagram B" in options; leave the option text empty "" if it is purely a diagram.
9. For Match-the-Following questions with multiple columns (e.g., COLUMN-I, COLUMN-II, COLUMN-III or List-I, List-II), format each column header on its own line as "COLUMN-I (Title)", "COLUMN-II (Title)", etc., followed by each row item on a new line.
10. If this slice contains only instructions or an answer key with no questions, return {"questions": []}.
`;

      contentParts.push({ text: prompt });

      const parsed = await generateWithFallback(
        ai,
        contentParts,
        {
          responseMimeType: "application/json",
          responseSchema: extractionSchema
        }
      );

      for (const q of parsed?.questions || []) {
        const pageNum = q.sourcePageNumber || slice[0]?.pageNumber || 1;
        const rawOpts = Array.isArray(q.options) ? q.options : [];
        const cleanedOptions =
          q.type === "MCQ"
            ? (rawOpts.length === 4 ? rawOpts : [...rawOpts, "", "", "", ""].slice(0, 4)).map(cleanLatex)
            : [];

        allQuestions.push({
          questionNumber: q.questionNumber || allQuestions.length + 1,
          subject: q.subject,
          chapter: String(q.chapter || "General").trim() || "General",
          topic: String(q.topic || "Miscellaneous").trim() || "Miscellaneous",
          section: q.type === "MCQ" ? "A" : "B",
          type: q.type,
          questionText: cleanLatex(q.questionText),
          options: cleanedOptions,
          optionImages: q.type === "MCQ" ? ["", "", "", ""] : [],
          correctAnswer: String(q.correctAnswer ?? "0").trim(),
          marksPositive: 4,
          marksNegative: -1,
          hasDiagram: Boolean(q.hasDiagram),
          sourcePageNumber: pageNum,
          diagramParts: Array.isArray(q.diagramParts) && q.diagramParts.length > 0
            ? q.diagramParts
            : q.hasDiagram
              ? [{ pageNumber: pageNum, box: [120, 40, 880, 960] }]
              : [],
          hasOptionDiagrams: Boolean(q.hasOptionDiagrams),
          optionPageNumbers: Array.isArray(q.optionPageNumbers) ? q.optionPageNumbers : [],
          optionDiagramBoxes: Array.isArray(q.optionDiagramBoxes) ? q.optionDiagramBoxes : [],
          imageUrl: null
        });
      }

      if (i + CHUNK_SIZE < input.length) {
        await new Promise((r) => setTimeout(r, 1200));
      }
    }

    if (input.length === 1 && allQuestions.length === 0) {
      throw new Error(`Page ${input[0].pageNumber} returned 0 questions`);
    }

    return allQuestions;
  }

  // Path B: Fallback if raw PDF filePath is passed directly
  const rawBytes = fs.readFileSync(input);
  const srcDoc = await PDFDocument.load(rawBytes);
  const totalPages = srcDoc.getPageCount();

  const CHUNK_SIZE = 3;
  const allQuestions = [];

  for (let startIdx = 0; startIdx < totalPages; startIdx += CHUNK_SIZE) {
    const endIdx = Math.min(startIdx + CHUNK_SIZE, totalPages);
    const chunkDoc = await PDFDocument.create();
    const pageIndices = [];
    for (let i = startIdx; i < endIdx; i++) pageIndices.push(i);

    const copiedPages = await chunkDoc.copyPages(srcDoc, pageIndices);
    copiedPages.forEach((p) => chunkDoc.addPage(p));
    const chunkBase64 = Buffer.from(await chunkDoc.save()).toString("base64");

    const pageOffset = startIdx;

    const prompt = `
Convert the STEM practice problems in this PDF slice (which corresponds to original PDF pages ${startIdx + 1} to ${endIdx}) into normalized KaTeX JSON with diagram bounding boxes, paying careful attention to questions that span across a page break.

Rules:
1. Classify subject strictly as "Physics", "Chemistry", or "Mathematics", and tag its exact NCERT/JEE "chapter" and specific "topic".
2. Classify type as "MCQ" (4 options) or "NUMERICAL" (numeric value answer).
3. Complete Cross-Page Question Extraction: Many questions contain 4 sub-statements/reactions/structures labeled (P), (Q), (R), (S) (or I, II, III, IV) inside the question body before the 4 MCQ options (1)-(4) or (A)-(D). If (P), (Q) are at the bottom of page N and (R), (S) continue onto the top of page N+1, you MUST include ALL FOUR (P, Q, R, and S) in questionText and include BOTH pages in diagramParts! Never stop at (Q).
4. Wrap ONLY mathematical expressions, fractions, powers, Greek letters, and chemical formulas inside single dollar signs ($...$). NEVER use $$...$$. Always brace commands after ^ or _ (write "$140^{\\circ}$", NEVER "$140^\\circ$"). NEVER wrap full English sentences or multi-step reaction descriptions inside one giant $...$ or \\text{...}.
5. Strip leading option labels like "(1)", "(2)", "(A)", "(B)" from option strings.
6. If an answer key exists in the PDF, map correctAnswer ('0'-'3' for MCQ, or numeric string for NUMERICAL). Otherwise default to '0'.
7. Question Diagrams (Single or Multi-Page): If a question statement (including sub-items P, Q, R, S) has diagrams, circuits, graphs, or 2D chemical structures:
  - Set hasDiagram = true and set sourcePageNumber to the first 1-based page number WITHIN THIS SLICE (1 to ${endIdx - startIdx}) where it appears.
  - Populate diagramParts with { pageNumber, box: [ymin, xmin, ymax, xmax] } (0-1000 scale, using 1-based pageNumber WITHIN THIS SLICE) for EVERY page containing part of the question's diagrams/structures (strictly excluding page headers/footers and final MCQ options).
8. Option 2D Structures / Diagrams: If MCQ options (A, B, C, D) contain drawn 2D chemical structures, ring diagrams, graphs, or figures:
  - Set hasOptionDiagrams = true.
  - Set optionPageNumbers to [pageA, pageB, pageC, pageD] matching the exact 1-based page number WITHIN THIS SLICE (1 to ${endIdx - startIdx}) where each option structure is drawn.
  - Measure optionDiagramBoxes [ymin, xmin, ymax, xmax] (0-1000 scale) on each option's page so the box completely encloses the ENTIRE 2D chemical structure from top-most substituent to bottom-most substituent and left-most atom to right-most atom, while strictly staying BELOW the top page header line and ABOVE the bottom page footer line.
  - NEVER write placeholder text like "Structure A" or "Diagram B" in options; leave the option text empty "" if it is purely a diagram.
9. For Match-the-Following questions with multiple columns (e.g., COLUMN-I, COLUMN-II, COLUMN-III or List-I, List-II), format each column header on its own line as "COLUMN-I (Title)", "COLUMN-II (Title)", etc., followed by each row item on a new line.
10. If this slice contains only instructions or an answer key with no questions, return {"questions": []}.
`;

    const parsed = await generateWithFallback(
      ai,
      [
        {
          inlineData: {
            data: chunkBase64,
            mimeType: "application/pdf"
          }
        },
        { text: prompt }
      ],
      {
        responseMimeType: "application/json",
        responseSchema: extractionSchema
      }
    );

    for (const q of parsed?.questions || []) {
      const globalSourcePage = (q.sourcePageNumber || 1) + pageOffset;

      const globalDiagramParts = Array.isArray(q.diagramParts)
        ? q.diagramParts.map((part) => ({
            pageNumber: (part.pageNumber || 1) + pageOffset,
            box: part.box
          }))
        : [];

      const globalOptionPages = Array.isArray(q.optionPageNumbers)
        ? q.optionPageNumbers.map((p) => (Number.isInteger(p) ? p + pageOffset : globalSourcePage))
        : [];

      const rawOpts = Array.isArray(q.options) ? q.options : [];
      const cleanedOptions =
        q.type === "MCQ"
          ? (rawOpts.length === 4 ? rawOpts : [...rawOpts, "", "", "", ""].slice(0, 4)).map(cleanLatex)
          : [];

      allQuestions.push({
        questionNumber: q.questionNumber || allQuestions.length + 1,
        subject: q.subject,
        chapter: String(q.chapter || "General").trim() || "General",
        topic: String(q.topic || "Miscellaneous").trim() || "Miscellaneous",
        section: q.type === "MCQ" ? "A" : "B",
        type: q.type,
        questionText: cleanLatex(q.questionText),
        options: cleanedOptions,
        optionImages: q.type === "MCQ" ? ["", "", "", ""] : [],
        correctAnswer: String(q.correctAnswer ?? "0").trim(),
        marksPositive: 4,
        marksNegative: -1,
        hasDiagram: Boolean(q.hasDiagram),
        sourcePageNumber: globalSourcePage,
        diagramParts: globalDiagramParts,
        hasOptionDiagrams: Boolean(q.hasOptionDiagrams),
        optionPageNumbers: globalOptionPages,
        optionDiagramBoxes: Array.isArray(q.optionDiagramBoxes) ? q.optionDiagramBoxes : [],
        imageUrl: null
      });
    }

    if (endIdx < totalPages) {
      await new Promise((r) => setTimeout(r, 1500));
    }
  }

  return allQuestions;
}
