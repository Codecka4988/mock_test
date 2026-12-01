import React, { useEffect, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import axios from "axios";
import LatexRenderer from "../components/LatexRenderer.jsx";
import { API_BASE } from "../config.js";

export default function ResultScorecard({ user }) {
  const { attemptId } = useParams();
  const navigate = useNavigate();
  const [data, setData] = useState(null);

  useEffect(() => {
    const token = localStorage.getItem("nta_token");
    axios
      .get(`${API_BASE}/api/exam/attempts/${attemptId}/result`, {
        headers: { Authorization: `Bearer ${token}` }
      })
      .then((res) => setData(res.data));
  }, [attemptId]);

  if (!data) return <div className="p-10 text-center">Generating NTA Scorecard...</div>;

  const { attempt, test } = data;
  const { scoreSummary } = attempt;

  return (
    <div className="min-h-screen bg-gray-100 select-text pb-12">
      <header className="bg-[#1b365d] text-white px-6 py-3 flex justify-between items-center">
        <div>
          <h1 className="text-lg font-bold">NATIONAL TESTING AGENCY — JEE (Main) Scorecard</h1>
          <p className="text-xs text-blue-200">
            Candidate: {user.name} | Roll No: {user.rollNumber}
          </p>
        </div>
        <button onClick={() => navigate("/")} className="bg-[#337ab7] px-4 py-1.5 rounded text-xs font-bold">
          Back to Dashboard
        </button>
      </header>

      <div className="max-w-5xl mx-auto p-6 space-y-6">
        {/* Overall Summary Cards */}
        <div className="bg-white border border-gray-300 rounded shadow-sm p-6">
          <h2 className="text-lg font-bold text-gray-900 mb-4">{test.title} — Performance Summary</h2>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-center">
            <div className="bg-blue-50 border border-blue-200 p-4 rounded">
              <div className="text-xs text-gray-600 font-semibold">Total Marks Obtained</div>
              <div className="text-2xl font-extrabold text-blue-900 mt-1">
                {scoreSummary.totalScore} / {scoreSummary.maxScore}
              </div>
            </div>
            <div className="bg-green-50 border border-green-200 p-4 rounded">
              <div className="text-xs text-gray-600 font-semibold">Correct Answers (+4)</div>
              <div className="text-2xl font-extrabold text-green-700 mt-1">{scoreSummary.correctCount}</div>
            </div>
            <div className="bg-red-50 border border-red-200 p-4 rounded">
              <div className="text-xs text-gray-600 font-semibold">Incorrect Answers (-1)</div>
              <div className="text-2xl font-extrabold text-red-700 mt-1">{scoreSummary.incorrectCount}</div>
            </div>
            <div className="bg-gray-50 border border-gray-200 p-4 rounded">
              <div className="text-xs text-gray-600 font-semibold">Unattempted (0)</div>
              <div className="text-2xl font-extrabold text-gray-700 mt-1">{scoreSummary.unattemptedCount}</div>
            </div>
          </div>

          {/* Subject-wise Breakdown Table */}
          <table className="w-full mt-6 border-collapse border border-gray-300 text-sm text-center">
            <thead className="bg-gray-200">
              <tr>
                <th className="border border-gray-300 p-2 text-left">Subject</th>
                <th className="border border-gray-300 p-2">Correct</th>
                <th className="border border-gray-300 p-2">Incorrect</th>
                <th className="border border-gray-300 p-2">Unattempted</th>
                <th className="border border-gray-300 p-2">Net Score</th>
              </tr>
            </thead>
            <tbody>
              {["Physics", "Chemistry", "Mathematics"].map((subj) => {
                const s = scoreSummary.subjectWise?.[subj] || { score: 0, correct: 0, incorrect: 0, unattempted: 0 };
                return (
                  <tr key={subj}>
                    <td className="border border-gray-300 p-2 text-left font-bold">{subj}</td>
                    <td className="border border-gray-300 p-2 text-green-700 font-semibold">{s.correct}</td>
                    <td className="border border-gray-300 p-2 text-red-700 font-semibold">{s.incorrect}</td>
                    <td className="border border-gray-300 p-2">{s.unattempted}</td>
                    <td className="border border-gray-300 p-2 font-bold">{s.score}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Question-by-Question Response Sheet & Answer Key */}
        <div className="bg-white border border-gray-300 rounded shadow-sm p-6 space-y-4">
          <h3 className="text-base font-bold text-gray-900">Recorded Response Sheet & Provisional Answer Key</h3>
          {test.questions.map((q) => {
            const resp = attempt.responses.find((r) => String(r.questionId) === String(q._id));
            const evaluated =
              resp && (resp.status === "ANSWERED" || resp.status === "ANSWERED_MARKED_REVIEW");
            const chosen = evaluated ? resp.selectedAnswer : "Not Evaluated";
            const isCorrect = evaluated && String(chosen).trim() === String(q.correctAnswer).trim();

            return (
              <div key={q._id} className="border border-gray-300 rounded p-4 text-sm space-y-3">
                <div className="flex justify-between items-center">
                  <span className="font-bold">
                    Q.{q.questionNumber} [{q.subject} - Section {q.section}]
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded text-xs font-bold ${
                      !evaluated
                        ? "bg-gray-200 text-gray-700"
                        : isCorrect
                        ? "bg-green-100 text-green-800"
                        : "bg-red-100 text-red-800"
                    }`}
                  >
                    {!evaluated ? "Unattempted (0)" : isCorrect ? "Correct (+4)" : "Incorrect (-1)"}
                  </span>
                </div>

                <div>
                  <LatexRenderer text={q.questionText} />
                </div>
                {q.imageUrl && <img src={q.imageUrl} alt="Diagram" className="max-h-40 border" />}

                {q.type === "MCQ" && Array.isArray(q.options) && q.options.length > 0 && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 pt-1">
                    {q.options.map((opt, idx) => {
                      const optImg = q.optionImages?.[idx];
                      const isKeyOption = String(idx) === String(q.correctAnswer).trim();
                      const isChosenOption = evaluated && String(idx) === String(chosen).trim();

                      return (
                        <div
                          key={idx}
                          className={`flex items-start gap-2.5 p-2.5 rounded border text-xs ${
                            isKeyOption
                              ? "bg-green-50 border-green-500"
                              : isChosenOption
                              ? "bg-red-50 border-red-400"
                              : "bg-white border-gray-200"
                          }`}
                        >
                          <span className="font-bold text-gray-700">({idx + 1})</span>
                          <div className="flex flex-col gap-1.5 text-gray-900">
                            {opt && <LatexRenderer text={opt} />}
                            {optImg && (
                              <img
                                src={optImg}
                                alt={`Option (${idx + 1}) structure`}
                                className="max-h-24 w-auto object-contain border border-gray-200 rounded bg-white p-1"
                              />
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                <div className="text-xs bg-gray-50 p-2.5 rounded border flex flex-wrap gap-6">
                  <div>
                    <span className="font-bold text-gray-600">Status:</span> {resp?.status}
                  </div>
                  <div>
                    <span className="font-bold text-gray-600">Your Option/Value:</span>{" "}
                    {q.type === "MCQ" && evaluated ? `Option (${Number(chosen) + 1})` : chosen}
                  </div>
                  <div>
                    <span className="font-bold text-green-700">Correct Answer:</span>{" "}
                    {q.type === "MCQ" ? `Option (${Number(q.correctAnswer) + 1})` : q.correctAnswer}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
