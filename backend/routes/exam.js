import express from "express";
import Test from "../models/Test.js";
import Attempt from "../models/Attempt.js";
import { authenticate } from "../middleware/auth.js";

const router = express.Router();

// Get all published tests + candidate's previous attempts
router.get("/tests", authenticate, async (req, res) => {
  try {
    const tests = await Test.find({ isPublished: true }).select("title durationSeconds questions.subject createdAt");
    const attempts = await Attempt.find({ candidateId: req.user.id }).select("testId isSubmitted scoreSummary startedAt submittedAt");
    res.json({ tests, attempts });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Start or resume an exam attempt (NEVER sends correctAnswer to client)
router.post("/tests/:testId/start", authenticate, async (req, res) => {
  try {
    const test = await Test.findById(req.params.testId).select("-questions.correctAnswer");
    if (!test || !test.isPublished) {
      return res.status(404).json({ error: "Test not found or not published" });
    }

    let attempt = await Attempt.findOne({ testId: test._id, candidateId: req.user.id, isSubmitted: false });

    if (!attempt) {
      const initialResponses = test.questions.map((q, idx) => ({
        questionId: q._id,
        status: idx === 0 ? "NOT_ANSWERED" : "NOT_VISITED",
        selectedAnswer: null,
        timeSpentSeconds: 0
      }));
      attempt = await Attempt.create({
        testId: test._id,
        candidateId: req.user.id,
        startedAt: new Date(),
        responses: initialResponses
      });
    }

    const elapsedSeconds = Math.floor((Date.now() - new Date(attempt.startedAt).getTime()) / 1000);
    const remainingSeconds = Math.max(0, test.durationSeconds - elapsedSeconds);

    res.json({ test, attempt, remainingSeconds });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Sync single question response state (Save & Next, Mark for Review, Clear, Visited) + dwell time
router.patch("/attempts/:attemptId/response", authenticate, async (req, res) => {
  try {
    const { questionId, status, selectedAnswer, timeSpentSeconds } = req.body;
    const attempt = await Attempt.findOne({ _id: req.params.attemptId, candidateId: req.user.id });
    if (!attempt || attempt.isSubmitted) {
      return res.status(400).json({ error: "Active attempt not found" });
    }

    const respItem = attempt.responses.find((r) => String(r.questionId) === String(questionId));
    if (!respItem) {
      return res.status(404).json({ error: "Question not in attempt" });
    }

    respItem.status = status;
    respItem.selectedAnswer = selectedAnswer ?? null;
    if (typeof timeSpentSeconds === "number" && timeSpentSeconds >= 0) {
      respItem.timeSpentSeconds = Math.max(respItem.timeSpentSeconds || 0, Math.round(timeSpentSeconds));
    }
    await attempt.save();

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Submit and auto-grade using exact NTA JEE Main evaluation rules
router.post("/attempts/:attemptId/submit", authenticate, async (req, res) => {
  try {
    const attempt = await Attempt.findOne({ _id: req.params.attemptId, candidateId: req.user.id });
    if (!attempt) return res.status(404).json({ error: "Attempt not found" });
    if (attempt.isSubmitted) return res.json({ attempt });

    const test = await Test.findById(attempt.testId);
    if (!test) return res.status(404).json({ error: "Test not found" });

    // Merge final question dwell-time map if provided on submit
    const finalQuestionTimes = req.body?.questionTimes;
    if (finalQuestionTimes && typeof finalQuestionTimes === "object") {
      for (const resp of attempt.responses) {
        const qKey = String(resp.questionId);
        if (typeof finalQuestionTimes[qKey] === "number" && finalQuestionTimes[qKey] >= 0) {
          resp.timeSpentSeconds = Math.max(resp.timeSpentSeconds || 0, Math.round(finalQuestionTimes[qKey]));
        }
      }
    }

    const subjectWise = {
      Physics: { score: 0, correct: 0, incorrect: 0, unattempted: 0 },
      Chemistry: { score: 0, correct: 0, incorrect: 0, unattempted: 0 },
      Mathematics: { score: 0, correct: 0, incorrect: 0, unattempted: 0 }
    };

    let totalScore = 0;
    let maxScore = 0;
    let correctCount = 0;
    let incorrectCount = 0;
    let unattemptedCount = 0;

    for (const q of test.questions) {
      maxScore += q.marksPositive;
      const resp = attempt.responses.find((r) => String(r.questionId) === String(q._id));

      // NTA Rule: Only ANSWERED and ANSWERED_MARKED_REVIEW are evaluated
      const isEvaluated =
        resp &&
        (resp.status === "ANSWERED" || resp.status === "ANSWERED_MARKED_REVIEW") &&
        resp.selectedAnswer !== null &&
        String(resp.selectedAnswer).trim() !== "";

      if (!isEvaluated) {
        unattemptedCount++;
        subjectWise[q.subject].unattempted++;
        continue;
      }

      let isCorrect = false;
      if (q.type === "MCQ") {
        isCorrect = String(resp.selectedAnswer).trim() === String(q.correctAnswer).trim();
      } else {
        // Numerical comparison (handles float equivalence like 4.5 == 4.50)
        const candVal = parseFloat(resp.selectedAnswer);
        const keyVal = parseFloat(q.correctAnswer);
        isCorrect = !Number.isNaN(candVal) && !Number.isNaN(keyVal)
          ? Math.abs(candVal - keyVal) < 1e-4
          : String(resp.selectedAnswer).trim() === String(q.correctAnswer).trim();
      }

      if (isCorrect) {
        totalScore += q.marksPositive;
        correctCount++;
        subjectWise[q.subject].score += q.marksPositive;
        subjectWise[q.subject].correct++;
      } else {
        totalScore += q.marksNegative; // marksNegative is -1
        incorrectCount++;
        subjectWise[q.subject].score += q.marksNegative;
        subjectWise[q.subject].incorrect++;
      }
    }

    attempt.isSubmitted = true;
    attempt.submittedAt = new Date();
    attempt.scoreSummary = {
      totalScore,
      maxScore,
      correctCount,
      incorrectCount,
      unattemptedCount,
      subjectWise
    };

    await attempt.save();
    res.json({ attempt });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Detailed scorecard & answer key review after submission
router.get("/attempts/:attemptId/result", authenticate, async (req, res) => {
  try {
    const attempt = await Attempt.findOne({ _id: req.params.attemptId, candidateId: req.user.id });
    if (!attempt || !attempt.isSubmitted) {
      return res.status(400).json({ error: "Submitted attempt not found" });
    }
    const test = await Test.findById(attempt.testId);
    res.json({ attempt, test });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
