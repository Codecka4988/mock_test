import mongoose from "mongoose";

const ResponseSchema = new mongoose.Schema({
  questionId: { type: mongoose.Schema.Types.ObjectId, required: true },
  status: {
    type: String,
    enum: ["NOT_VISITED", "NOT_ANSWERED", "ANSWERED", "MARKED_REVIEW", "ANSWERED_MARKED_REVIEW"],
    default: "NOT_VISITED"
  },
  selectedAnswer: { type: String, default: null },
  timeSpentSeconds: { type: Number, default: 0 }
});

const AttemptSchema = new mongoose.Schema(
  {
    testId: { type: mongoose.Schema.Types.ObjectId, ref: "Test", required: true },
    candidateId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    startedAt: { type: Date, required: true, default: Date.now },
    submittedAt: { type: Date, default: null },
    isSubmitted: { type: Boolean, default: false },
    responses: [ResponseSchema],
    scoreSummary: {
      totalScore: { type: Number, default: 0 },
      maxScore: { type: Number, default: 0 },
      correctCount: { type: Number, default: 0 },
      incorrectCount: { type: Number, default: 0 },
      unattemptedCount: { type: Number, default: 0 },
      subjectWise: {
        Physics: {
          score: Number,
          correct: Number,
          incorrect: Number,
          unattempted: Number,
          timeSpentSeconds: { type: Number, default: 0 }
        },
        Chemistry: {
          score: Number,
          correct: Number,
          incorrect: Number,
          unattempted: Number,
          timeSpentSeconds: { type: Number, default: 0 }
        },
        Mathematics: {
          score: Number,
          correct: Number,
          incorrect: Number,
          unattempted: Number,
          timeSpentSeconds: { type: Number, default: 0 }
        }
      }
    }
  },
  { timestamps: true }
);

export default mongoose.model("Attempt", AttemptSchema);
