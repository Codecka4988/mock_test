import express from "express";
import multer from "multer";
import fs from "fs";
import Test from "../models/Test.js";
import Attempt from "../models/Attempt.js";
import { authenticate, requireAdmin } from "../middleware/auth.js"; 
import { extractQuestionsFromPDF, extractAnswerKeyFromPages } from "../services/pdfExtractor.js";

const router = express.Router();
const upload = multer({
  dest: "uploads/",
  limits: {
    fileSize: 25 * 1024 * 1024,
    fieldSize: 25 * 1024 * 1024
  },
  fileFilter: (req, file, cb) => {
    if (file.mimetype === "application/pdf") cb(null, true);
    else cb(new Error("Only PDF files are allowed"));
  }
});

// Step 0: Pre-extract Answer Key from final page(s) into memory
router.post("/extract-answer-key", authenticate, requireAdmin, upload.none(), async (req, res) => {
  if (!req.body.pages) {
    return res.status(400).json({ error: "Pages payload is required" });
  }
  try {
    const pages = JSON.parse(req.body.pages);
    const answerKey = await extractAnswerKeyFromPages(pages);
    res.json({ answerKey });
  } catch (err) {
    res.status(500).json({ error: `Answer key extraction failed: ${err.message}` });
  }
});

// Step 1: Extract questions via Gemini from browser-extracted text/image pages (or PDF fallback)
router.post("/extract-pdf", authenticate, requireAdmin, upload.single("pdf"), async (req, res) => {
  if (!req.file && !req.body.pages) {
    return res.status(400).json({ error: "Extracted PDF pages or PDF file is required" });
  }
  try {
    const input = req.body.pages ? JSON.parse(req.body.pages) : req.file.path;
    let questions;
    try {
      questions = await extractQuestionsFromPDF(input);
    } catch (firstErr) {
      const isRecitation = String(firstErr.message || "").includes("RECITATION");
      if (isRecitation && Array.isArray(input) && input.some((p) => Boolean(p.imageBase64))) {
        const imageOnlyPages = input.map((p) => ({
          ...p,
          text: ""
        }));
        questions = await extractQuestionsFromPDF(imageOnlyPages);
      } else {
        throw firstErr;
      }
    }
    res.json({ questions });
  } catch (err) {
    res.status(500).json({ error: `Extraction failed: ${err.message}` });
  } finally {
    if (req.file?.path) {
      fs.unlink(req.file.path, () => {});
    }
  }
});

// Step 2: Save and publish verified test
router.post("/tests", authenticate, requireAdmin, async (req, res) => {
  try {
    const { title, durationMinutes, questions, isPublished } = req.body;
    if (!title || !Array.isArray(questions) || questions.length === 0) {
      return res.status(400).json({ error: "Title and at least one question are required" });
    }
    const normalizedQuestions = questions.map((q, index) => ({
      ...q,
      questionNumber: index + 1,
      questionText:
        String(q.questionText || "").trim() ||
        (q.imageUrl ? "Refer to the diagram below." : ""),
      chapter: String(q.chapter || "General").trim() || "General",
      topic: String(q.topic || "Miscellaneous").trim() || "Miscellaneous",
      section: q.type === "MCQ" ? "A" : "B",
      options: q.type === "MCQ" ? q.options : [],
      optionImages:
        q.type === "MCQ"
          ? Array.isArray(q.optionImages)
            ? [...q.optionImages, "", "", "", ""].slice(0, 4)
            : ["", "", "", ""]
          : []
    }));

    const test = await Test.create({
      title,
      durationSeconds: (Number(durationMinutes) || 180) * 60,
      isPublished: Boolean(isPublished),
      createdBy: req.user.id,
      questions: normalizedQuestions
    });
    res.status(201).json({ test });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// List all tests for admin
router.get("/tests", authenticate, requireAdmin, async (req, res) => {
  try {
    const tests = await Test.find().select("-questions.correctAnswer").sort({ createdAt: -1 });
    res.json({ tests });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Toggle publish status
router.patch("/tests/:id/publish", authenticate, requireAdmin, async (req, res) => {
  try {
    const test = await Test.findById(req.params.id);
    if (!test) return res.status(404).json({ error: "Test not found" });
    test.isPublished = !test.isPublished;
    await test.save();
    res.json({ test });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Permanently delete a test, its embedded questions/diagrams, and all linked candidate attempts
router.delete("/tests/:id", authenticate, requireAdmin, async (req, res) => {
  try {
    const deletedTest = await Test.findByIdAndDelete(req.params.id);
    if (!deletedTest) {
      return res.status(404).json({ error: "Test not found" });
    }

    const deletedAttempts = await Attempt.deleteMany({ testId: req.params.id });

    res.json({
      message: "Test and all associated content permanently deleted",
      deletedTestId: req.params.id,
      deletedAttemptsCount: deletedAttempts.deletedCount
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
