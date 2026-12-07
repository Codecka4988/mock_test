import mongoose from "mongoose";

const QuestionSchema = new mongoose.Schema({
  questionNumber: { type: Number, required: true },
  subject: { type: String, enum: ["Physics", "Chemistry", "Mathematics"], required: true },
  chapter: { type: String, default: "General", trim: true },
  topic: { type: String, default: "Miscellaneous", trim: true },
  section: { type: String, enum: ["A", "B"], required: true }, // A = MCQ, B = Numerical
  type: { type: String, enum: ["MCQ", "NUMERICAL"], required: true },
  questionText: { type: String, required: true },
  imageUrl: { type: String, default: null }, // Base64 data URI or hosted URL
  options: [{ type: String }], // 4 strings for MCQ, empty for NUMERICAL
  optionImages: {
    type: [String], // 4 Base64 data URIs or hosted URLs for MCQ options, empty for NUMERICAL
    default: []
  },
  correctAnswer: { type: String, required: true }, // "0"|"1"|"2"|"3" for MCQ, numeric string for NUMERICAL
  marksPositive: { type: Number, default: 4 },
  marksNegative: { type: Number, default: -1 },
  hasDiagram: { type: Boolean, default: false },
  sourcePageNumber: { type: Number, default: 1 }
});

const TestSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true },
    durationSeconds: { type: Number, default: 10800 }, // 3 hours = 10800s
    isPublished: { type: Boolean, default: false },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    questions: [QuestionSchema]
  },
  { timestamps: true }
);

export default mongoose.model("Test", TestSchema);
