import React, { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import axios from "axios";
import { API_BASE } from "../config.js";

export default function CandidateDashboard({ user, onLogout }) {
  const [tests, setTests] = useState([]);
  const [attempts, setAttempts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const navigate = useNavigate();

  useEffect(() => {
    const token = localStorage.getItem("nta_token");
    if (!token) {
      onLogout();
      return;
    }

    setLoading(true);
    setError("");
    axios
      .get(`${API_BASE}/api/exam/tests`, { headers: { Authorization: `Bearer ${token}` } })
      .then(({ data }) => {
        setTests(data.tests || []);
        setAttempts(data.attempts || []);
      })
      .catch((err) => {
        if (err.response?.status === 401) {
          onLogout();
          return;
        }
        setError(err.response?.data?.error || "Failed to load tests. Please refresh the page.");
      })
      .finally(() => {
        setLoading(false);
      });
  }, [onLogout]);

  const getAttemptForTest = (testId) => attempts.find((a) => String(a.testId) === String(testId));

  return (
    <div className="min-h-screen bg-gray-100">
      <header className="bg-[#1b365d] text-white px-6 py-3 flex justify-between items-center">
        <div>
          <h1 className="text-lg font-bold">NTA JEE (Main) — Candidate Examination Portal</h1>
          <p className="text-xs text-blue-200">
            Candidate: {user.name} | Roll No: {user.rollNumber}
          </p>
        </div>
        <button onClick={onLogout} className="bg-red-600 hover:bg-red-700 px-3 py-1.5 rounded text-xs font-semibold">
          Logout
        </button>
      </header>

      <div className="max-w-4xl mx-auto p-6 space-y-4">
        <h2 className="text-lg font-bold text-gray-800">Available JEE Main Mock Tests</h2>

        {loading && (
          <div className="bg-white border p-6 rounded text-sm text-gray-600">
            Loading available mock tests...
          </div>
        )}

        {!loading && error && (
          <div className="bg-red-50 border border-red-300 p-4 rounded text-sm text-red-800 font-medium">
            {error}
          </div>
        )}

        {!loading && !error && tests.length === 0 && (
          <div className="bg-white border p-6 rounded text-sm text-gray-600">
            No tests published yet. Ask an Admin to upload a question paper PDF.
          </div>
        )}

        {tests.map((t) => {
          const existing = getAttemptForTest(t._id);
          return (
            <div key={t._id} className="bg-white border border-gray-300 rounded p-5 flex justify-between items-center shadow-sm">
              <div>
                <h3 className="font-bold text-base text-gray-900">{t.title}</h3>
                <p className="text-xs text-gray-600 mt-1">
                  Total Questions: {t.questions.length} | Duration: {Math.round(t.durationSeconds / 60)} Minutes | Marking: +4 / -1
                </p>
              </div>

              {existing?.isSubmitted ? (
                <div className="flex items-center gap-3">
                  <span className="text-sm font-bold text-green-700">
                    Score: {existing.scoreSummary.totalScore} / {existing.scoreSummary.maxScore}
                  </span>
                  <button
                    onClick={() => navigate(`/result/${existing._id}`)}
                    className="bg-[#337ab7] hover:bg-[#286090] text-white px-4 py-2 rounded text-xs font-semibold"
                  >
                    View NTA Scorecard
                  </button>
                </div>
              ) : (
                <button
                  onClick={() => navigate(`/exam/${t._id}`)}
                  className="bg-green-600 hover:bg-green-700 text-white px-5 py-2 rounded text-sm font-bold"
                >
                  {existing ? "Resume Test" : "Start Test"}
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
