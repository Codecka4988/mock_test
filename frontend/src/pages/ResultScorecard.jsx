import React, { useEffect, useMemo, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import axios from "axios";
import LatexRenderer from "../components/LatexRenderer.jsx";
import { API_BASE } from "../config.js";

const OVERTIME_THRESHOLD_SEC = 300; // Strictly > 5 minutes

function formatDuration(secs) {
  const s = Math.max(0, Math.round(Number(secs) || 0));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return mins > 0 ? `${mins}m ${String(rem).padStart(2, "0")}s` : `${rem}s`;
}

export default function ResultScorecard({ user }) {
  const { attemptId } = useParams();
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [questionFilter, setQuestionFilter] = useState("ALL"); // ALL | INCORRECT | UNATTEMPTED | OVERTIME

  useEffect(() => {
    const token = localStorage.getItem("nta_token");
    setError("");
    axios
      .get(`${API_BASE}/api/exam/attempts/${attemptId}/result`, {
        headers: { Authorization: `Bearer ${token}` }
      })
      .then((res) => setData(res.data))
      .catch((err) => {
        setError(
          err.response?.data?.error ||
            "Could not load scorecard. Make sure the test is submitted and you are logged in as the candidate."
        );
      });
  }, [attemptId]);

  const analytics = useMemo(() => {
    if (!data) return null;
    const { attempt, test } = data;
    const respMap = new Map(
      (attempt.responses || []).map((r) => [String(r.questionId), r])
    );

    const enriched = test.questions.map((q) => {
      const resp = respMap.get(String(q._id));
      const evaluated =
        resp &&
        (resp.status === "ANSWERED" || resp.status === "ANSWERED_MARKED_REVIEW") &&
        resp.selectedAnswer !== null &&
        String(resp.selectedAnswer).trim() !== "";

      const chosen = evaluated ? resp.selectedAnswer : "Not Evaluated";
      let isCorrect = false;
      if (evaluated) {
        if (q.type === "MCQ") {
          isCorrect = String(chosen).trim() === String(q.correctAnswer).trim();
        } else {
          const candVal = parseFloat(chosen);
          const keyVal = parseFloat(q.correctAnswer);
          isCorrect =
            !Number.isNaN(candVal) && !Number.isNaN(keyVal)
              ? Math.abs(candVal - keyVal) < 1e-4
              : String(chosen).trim() === String(q.correctAnswer).trim();
        }
      }

      const timeSpentSeconds = Number(resp?.timeSpentSeconds) || 0;
      const isOvertime = timeSpentSeconds > OVERTIME_THRESHOLD_SEC;

      return {
        question: q,
        resp,
        evaluated,
        chosen,
        isCorrect,
        timeSpentSeconds,
        isOvertime
      };
    });

    // Time metrics
    let totalTimeSec = 0;
    let correctTimeSec = 0;
    let incorrectTimeSec = 0;
    let unattemptedTimeSec = 0;
    let overtimeCount = 0;
    const sectionTimeSec = {
      Physics: 0,
      Chemistry: 0,
      Mathematics: 0
    };

    // Topic breakdown map
    const topicMap = new Map();

    for (const item of enriched) {
      const { question: q, evaluated, isCorrect, timeSpentSeconds, isOvertime } = item;
      totalTimeSec += timeSpentSeconds;
      if (Object.prototype.hasOwnProperty.call(sectionTimeSec, q.subject)) {
        sectionTimeSec[q.subject] += timeSpentSeconds;
      }
      if (isOvertime) overtimeCount++;

      if (!evaluated) {
        unattemptedTimeSec += timeSpentSeconds;
      } else if (isCorrect) {
        correctTimeSec += timeSpentSeconds;
      } else {
        incorrectTimeSec += timeSpentSeconds;
      }

      const chapter = (q.chapter || "General").trim();
      const topic = (q.topic || "Miscellaneous").trim();
      const key = `${q.subject}|||${chapter}|||${topic}`;

      if (!topicMap.has(key)) {
        topicMap.set(key, {
          subject: q.subject,
          chapter,
          topic,
          total: 0,
          correct: 0,
          incorrect: 0,
          unattempted: 0,
          netScore: 0,
          totalTimeSec: 0,
          overtimeCount: 0
        });
      }

      const entry = topicMap.get(key);
      entry.total += 1;
      entry.totalTimeSec += timeSpentSeconds;
      if (isOvertime) entry.overtimeCount += 1;

      if (!evaluated) {
        entry.unattempted += 1;
      } else if (isCorrect) {
        entry.correct += 1;
        entry.netScore += q.marksPositive || 4;
      } else {
        entry.incorrect += 1;
        entry.netScore += q.marksNegative ?? -1;
      }
    }

    const topicRows = Array.from(topicMap.values()).map((t) => {
      const attempted = t.correct + t.incorrect;
      const accuracy = attempted > 0 ? Math.round((t.correct / attempted) * 100) : null;
      const avgTimeSec = t.total > 0 ? Math.round(t.totalTimeSec / t.total) : 0;
      const isWeak =
        (attempted > 0 && accuracy < 50) ||
        t.incorrect >= 2 ||
        (attempted === 0 && t.total >= 2);
      return { ...t, attempted, accuracy, avgTimeSec, isWeak };
    });

    // Sort weak topics first (lowest netScore / accuracy)
    topicRows.sort((a, b) => {
      if (a.isWeak !== b.isWeak) return a.isWeak ? -1 : 1;
      return a.netScore - b.netScore;
    });

    const weakTopics = topicRows.filter((t) => t.isWeak);
    const { scoreSummary } = attempt;

    for (const subj of ["Physics", "Chemistry", "Mathematics"]) {
      const storedSec = scoreSummary?.subjectWise?.[subj]?.timeSpentSeconds;
      if (sectionTimeSec[subj] === 0 && typeof storedSec === "number" && storedSec > 0) {
        sectionTimeSec[subj] = storedSec;
      }
    }

    return {
      enriched,
      topicRows,
      weakTopics,
      overtimeCount,
      totalTimeSec,
      sectionTimeSec,
      avgTimeAll: enriched.length ? Math.round(totalTimeSec / enriched.length) : 0,
      avgTimeCorrect: scoreSummary.correctCount
        ? Math.round(correctTimeSec / scoreSummary.correctCount)
        : 0,
      avgTimeIncorrect: scoreSummary.incorrectCount
        ? Math.round(incorrectTimeSec / scoreSummary.incorrectCount)
        : 0,
      avgTimeUnattempted: scoreSummary.unattemptedCount
        ? Math.round(unattemptedTimeSec / scoreSummary.unattemptedCount)
        : 0
    };
  }, [data]);

  if (error) {
    return (
      <div className="p-10 text-center space-y-3">
        <div className="text-red-700 font-bold">{error}</div>
        <button
          onClick={() => navigate("/")}
          className="bg-[#337ab7] text-white px-4 py-1.5 rounded text-xs font-bold"
        >
          Back to Dashboard
        </button>
      </div>
    );
  }

  if (!data || !analytics) return <div className="p-10 text-center">Generating NTA Scorecard...</div>;

  const { attempt, test } = data;
  const { scoreSummary } = attempt;

  const filteredQuestions = analytics.enriched.filter((item) => {
    if (questionFilter === "INCORRECT") return item.evaluated && !item.isCorrect;
    if (questionFilter === "UNATTEMPTED") return !item.evaluated;
    if (questionFilter === "OVERTIME") return item.isOvertime;
    return true;
  });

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

          {/* Time Management Summary Bar */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mt-4 text-center text-xs">
            <div className="bg-slate-50 border border-slate-200 p-3 rounded">
              <div className="text-gray-500 font-semibold">Avg Time / Question</div>
              <div className="text-base font-extrabold text-slate-800 mt-0.5">
                {formatDuration(analytics.avgTimeAll)}
              </div>
            </div>
            <div className="bg-emerald-50/70 border border-emerald-200 p-3 rounded">
              <div className="text-gray-500 font-semibold">Avg Time (Correct)</div>
              <div className="text-base font-extrabold text-emerald-700 mt-0.5">
                {formatDuration(analytics.avgTimeCorrect)}
              </div>
            </div>
            <div className="bg-rose-50/70 border border-rose-200 p-3 rounded">
              <div className="text-gray-500 font-semibold">Avg Time (Incorrect)</div>
              <div className="text-base font-extrabold text-rose-700 mt-0.5">
                {formatDuration(analytics.avgTimeIncorrect)}
              </div>
            </div>
            <div
              className={`border p-3 rounded ${
                analytics.overtimeCount > 0
                  ? "bg-amber-50 border-amber-300"
                  : "bg-gray-50 border-gray-200"
              }`}
            >
              <div className="text-gray-600 font-semibold">Overtime Qs (&gt; 5 min)</div>
              <div
                className={`text-base font-extrabold mt-0.5 ${
                  analytics.overtimeCount > 0 ? "text-amber-800" : "text-gray-700"
                }`}
              >
                {analytics.overtimeCount} {analytics.overtimeCount === 1 ? "Question" : "Questions"}
              </div>
            </div>
          </div>

          {/* Section-Wise Time Spent Breakdown */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mt-3 text-xs">
            {["Physics", "Chemistry", "Mathematics"].map((subj) => {
              const secSpent = analytics.sectionTimeSec[subj] || 0;
              const pct =
                analytics.totalTimeSec > 0
                  ? Math.round((secSpent / analytics.totalTimeSec) * 100)
                  : 0;
              return (
                <div key={subj} className="bg-indigo-50/50 border border-indigo-200 p-3 rounded">
                  <div className="flex justify-between items-center">
                    <span className="font-bold text-gray-800">{subj} Time</span>
                    <span className="text-[11px] font-semibold text-indigo-800 bg-indigo-100 px-2 py-0.5 rounded">
                      {pct}%
                    </span>
                  </div>
                  <div className="text-base font-extrabold text-[#1b365d] mt-1 font-mono">
                    {formatDuration(secSpent)}
                  </div>
                  <div className="w-full bg-indigo-100 h-1.5 rounded-full mt-1.5 overflow-hidden">
                    <div
                      className="bg-[#337ab7] h-full rounded-full"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          {/* Subject-wise Breakdown Table */}
          <table className="w-full mt-6 border-collapse border border-gray-300 text-sm text-center">
            <thead className="bg-gray-200">
              <tr>
                <th className="border border-gray-300 p-2 text-left">Subject</th>
                <th className="border border-gray-300 p-2">Correct</th>
                <th className="border border-gray-300 p-2">Incorrect</th>
                <th className="border border-gray-300 p-2">Unattempted</th>
                <th className="border border-gray-300 p-2">Time Spent</th>
                <th className="border border-gray-300 p-2">Net Score</th>
              </tr>
            </thead>
            <tbody>
              {["Physics", "Chemistry", "Mathematics"].map((subj) => {
                const s = scoreSummary.subjectWise?.[subj] || { score: 0, correct: 0, incorrect: 0, unattempted: 0 };
                const secSpent = analytics.sectionTimeSec[subj] || 0;
                return (
                  <tr key={subj}>
                    <td className="border border-gray-300 p-2 text-left font-bold">{subj}</td>
                    <td className="border border-gray-300 p-2 text-green-700 font-semibold">{s.correct}</td>
                    <td className="border border-gray-300 p-2 text-red-700 font-semibold">{s.incorrect}</td>
                    <td className="border border-gray-300 p-2">{s.unattempted}</td>
                    <td className="border border-gray-300 p-2 font-mono text-xs font-semibold text-slate-700">
                      {formatDuration(secSpent)}
                    </td>
                    <td className="border border-gray-300 p-2 font-bold">{s.score}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Weak Topics & Chapter-Topic Diagnostic Section */}
        <div className="bg-white border border-gray-300 rounded shadow-sm p-6 space-y-4">
          <div className="flex flex-wrap justify-between items-center gap-2">
            <div>
              <h3 className="text-base font-bold text-gray-900">Chapter &amp; Topic-Wise Diagnostic</h3>
              <p className="text-xs text-gray-500">
                Topics with &lt; 50% accuracy or multiple negative marks are flagged for revision
              </p>
            </div>
            {analytics.weakTopics.length > 0 && (
              <span className="bg-red-100 text-red-800 border border-red-300 text-xs font-bold px-3 py-1 rounded">
                {analytics.weakTopics.length} Weak {analytics.weakTopics.length === 1 ? "Topic" : "Topics"} Identified
              </span>
            )}
          </div>

          {analytics.weakTopics.length > 0 && (
            <div className="bg-red-50/70 border border-red-200 rounded p-3.5 space-y-2">
              <div className="text-xs font-extrabold uppercase text-red-800">
                Priority Weak Topics to Revise
              </div>
              <div className="flex flex-wrap gap-2">
                {analytics.weakTopics.map((wt, i) => (
                  <span
                    key={i}
                    className="bg-white border border-red-300 text-red-900 text-xs px-2.5 py-1 rounded shadow-2xs"
                  >
                    <strong>{wt.subject}:</strong> {wt.chapter} → <span className="underline">{wt.topic}</span>{" "}
                    ({wt.correct}/{wt.total} correct, Avg {formatDuration(wt.avgTimeSec)})
                  </span>
                ))}
              </div>
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full border-collapse border border-gray-300 text-xs text-center">
              <thead className="bg-gray-200 text-gray-700">
                <tr>
                  <th className="border border-gray-300 p-2 text-left">Subject</th>
                  <th className="border border-gray-300 p-2 text-left">Chapter</th>
                  <th className="border border-gray-300 p-2 text-left">Topic</th>
                  <th className="border border-gray-300 p-2">Qs</th>
                  <th className="border border-gray-300 p-2">Correct</th>
                  <th className="border border-gray-300 p-2">Incorrect</th>
                  <th className="border border-gray-300 p-2">Accuracy</th>
                  <th className="border border-gray-300 p-2">Avg Time</th>
                  <th className="border border-gray-300 p-2">Status</th>
                </tr>
              </thead>
              <tbody>
                {analytics.topicRows.map((row, idx) => (
                  <tr key={idx} className={row.isWeak ? "bg-red-50/40" : "hover:bg-gray-50"}>
                    <td className="border border-gray-300 p-2 text-left font-bold">{row.subject}</td>
                    <td className="border border-gray-300 p-2 text-left">{row.chapter}</td>
                    <td className="border border-gray-300 p-2 text-left font-medium">{row.topic}</td>
                    <td className="border border-gray-300 p-2">{row.total}</td>
                    <td className="border border-gray-300 p-2 text-green-700 font-semibold">{row.correct}</td>
                    <td className="border border-gray-300 p-2 text-red-700 font-semibold">{row.incorrect}</td>
                    <td className="border border-gray-300 p-2 font-semibold">
                      {row.accuracy !== null ? `${row.accuracy}%` : "—"}
                    </td>
                    <td className="border border-gray-300 p-2 font-mono">{formatDuration(row.avgTimeSec)}</td>
                    <td className="border border-gray-300 p-2">
                      {row.isWeak ? (
                        <span className="bg-red-100 text-red-800 px-2 py-0.5 rounded font-bold">Weak</span>
                      ) : row.attempted > 0 ? (
                        <span className="bg-green-100 text-green-800 px-2 py-0.5 rounded font-bold">Strong</span>
                      ) : (
                        <span className="bg-gray-200 text-gray-700 px-2 py-0.5 rounded font-semibold">Skipped</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Question-by-Question Response Sheet & Answer Key */}
        <div className="bg-white border border-gray-300 rounded shadow-sm p-6 space-y-4">
          <div className="flex flex-wrap justify-between items-center gap-3">
            <h3 className="text-base font-bold text-gray-900">Recorded Response Sheet &amp; Provisional Answer Key</h3>

            <div className="flex flex-wrap gap-1.5 text-xs">
              {[
                { id: "ALL", label: `All (${analytics.enriched.length})` },
                { id: "INCORRECT", label: `Incorrect (${scoreSummary.incorrectCount})` },
                { id: "UNATTEMPTED", label: `Unattempted (${scoreSummary.unattemptedCount})` },
                { id: "OVERTIME", label: `Overtime > 5m (${analytics.overtimeCount})` }
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setQuestionFilter(tab.id)}
                  className={`px-3 py-1 rounded font-bold border ${
                    questionFilter === tab.id
                      ? "bg-[#1b365d] text-white border-[#1b365d]"
                      : "bg-gray-50 text-gray-700 border-gray-300 hover:bg-gray-100"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {filteredQuestions.length === 0 ? (
            <div className="text-sm text-gray-500 py-6 text-center border border-dashed rounded">
              No questions match this filter.
            </div>
          ) : (
            filteredQuestions.map(({ question: q, resp, evaluated, chosen, isCorrect, timeSpentSeconds, isOvertime }) => (
              <div
                key={q._id}
                className={`border rounded p-4 text-sm space-y-3 ${
                  isOvertime ? "border-amber-400 bg-amber-50/20" : "border-gray-300"
                }`}
              >
                <div className="flex flex-wrap justify-between items-center gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold">
                      Q.{q.questionNumber} [{q.subject} - Section {q.section}]
                    </span>
                    {(q.chapter || q.topic) && (
                      <span className="bg-blue-50 text-blue-800 border border-blue-200 px-2 py-0.5 rounded text-xs font-semibold">
                        {q.chapter || "General"}{q.topic ? ` • ${q.topic}` : ""}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <span
                      className={`px-2 py-0.5 rounded text-xs font-mono font-bold ${
                        isOvertime
                          ? "bg-amber-100 text-amber-900 border border-amber-300"
                          : "bg-slate-100 text-slate-700"
                      }`}
                    >
                      ⏱ {formatDuration(timeSpentSeconds)}
                      {isOvertime ? " (OVERTIME > 5m)" : ""}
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
                  <div>
                    <span className="font-bold text-gray-600">Time Spent:</span>{" "}
                    <span className={isOvertime ? "text-amber-800 font-bold" : ""}>
                      {formatDuration(timeSpentSeconds)}
                    </span>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
