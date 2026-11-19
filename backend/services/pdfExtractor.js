import { GoogleGenAI } from "@google/genai";
import { pdf } from "pdf-to-img";
import sharp from "sharp";
import fs from "fs";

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
            description: "True if the question includes or requires a figure, circuit, graph, or chemical diagram."
          },
          sourcePageNumber: {
            type: "integer",
            description: "1-based page number in the PDF where this question appears."
          },
          diagramBox: {
            type: "array",
            items: { type: "integer" },
            description: "If hasDiagram is true, normalized bounding box [ymin, xmin, ymax, xmax] (0 to 1000 scale) tightly enclosing ONLY the diagram/figure on sourcePageNumber. Empty array [] if no diagram."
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
          "diagramBox"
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
3. Wrap ALL mathematical expressions, fractions, powers, Greek letters, and chemical formulas in BOTH questionText AND every item of options inside single dollar signs ($...$). Example: "$\\frac{57}{140}MR^2$".
4. Strip leading option labels like "(1)", "(2)", "(A)", "(B)" from option strings.
5. If an answer key exists in the PDF, map correctAnswer ('0'-'3' for MCQ, or numeric string for NUMERICAL). Otherwise default to '0'.
6. If a question has a diagram, circuit, graph, or figure: set hasDiagram = true, provide the 1-based sourcePageNumber, and return diagramBox as [ymin, xmin, ymax, xmax] on a 0-1000 normalized scale tightly enclosing the figure (include small padding so labels aren't cut off).
7. NEVER wrap English words (like "and", "mass", "is", "of", "the", "then") inside $...$ delimiters. Wrap ONLY mathematical variables, numbers with units/symbols, and equations individually (e.g. write "$2a$ and mass $M$", NEVER "$2a and mass M$").
8. For Match-the-Following questions with multiple columns (e.g., COLUMN-I, COLUMN-II, COLUMN-III or List-I, List-II), format each column header on its own line as "COLUMN-I (Title)", "COLUMN-II (Title)", etc., followed by each row item on a new line.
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

  // Render PDF pages to images only if at least one question has a diagram
  const needsPageImages = parsed.questions.some(
    (q) => q.hasDiagram && Array.isArray(q.diagramBox) && q.diagramBox.length === 4
  );

  const pageBuffers = {};
  if (needsPageImages) {
    const doc = await pdf(filePath, { scale: 2.0 });
    let pageNum = 1;
    for await (const pageImg of doc) {
      pageBuffers[pageNum] = pageImg;
      pageNum++;
    }
  }

  const results = [];
  for (let idx = 0; idx < parsed.questions.length; idx++) {
    const q = parsed.questions[idx];
    let imageUrl = null;

    if (q.hasDiagram && Array.isArray(q.diagramBox) && q.diagramBox.length === 4 && pageBuffers[q.sourcePageNumber]) {
      try {
        const pageBuf = pageBuffers[q.sourcePageNumber];
        const meta = await sharp(pageBuf).metadata();
        const [rawY1, , rawY2] = q.diagramBox;

        const ymin = Math.min(rawY1, rawY2);
        const ymax = Math.max(rawY1, rawY2);

        // Add 3.5% vertical padding while keeping full horizontal page width
        const padY = Math.round(meta.height * 0.035);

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

    results.push({
      questionNumber: q.questionNumber || idx + 1,
      subject: q.subject,
      section: q.type === "MCQ" ? "A" : "B",
      type: q.type,
      questionText: q.questionText,
      options:
        q.type === "MCQ"
          ? q.options.length === 4
            ? q.options
            : [...q.options, "", "", "", ""].slice(0, 4)
          : [],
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