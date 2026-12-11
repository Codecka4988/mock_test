import React, { useEffect, useState, useRef } from "react";
import { useParams, useNavigate } from "react-router-dom";
import axios from "axios";
import LatexRenderer from "../components/LatexRenderer.jsx";
import VirtualNumpad from "../components/VirtualNumpad.jsx";
import QuestionPalette from "../components/QuestionPalette.jsx";
import { API_BASE } from "../config.js";

export default function ExamInterface({ user }) {
  const { testId } = useParams();
  const navigate = useNavigate();
  const token = localStorage.getItem("nta_token");
  const authHeaders = { Authorization: `Bearer ${token}` };

  const [testInfo, setTestInfo] = useState(null);
  const [test, setTest] = useState(null);
  const [attemptId, setAttemptId] = useState(null);
  const [responsesMap, setResponsesMap] = useState({});
  const [currentIndex, setCurrentIndex] = useState(0);
  const [draftAnswer, setDraftAnswer] = useState("");
  const [secondsLeft, setSecondsLeft] = useState(10800);
  const [startingExam, setStartingExam] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Fullscreen & Lockdown states
  const [examStartedInFullscreen, setExamStartedInFullscreen] = useState(false);
  const [fullscreenViolation, setFullscreenViolation] = useState(false);
  const [violationCount, setViolationCount] = useState(0);
  const [graceSeconds, setGraceSeconds] = useState(10);

  const submittingRef = useRef(false);
  const endTimeRef = useRef(null);
  const responsesMapRef = useRef({});
  const currentIndexRef = useRef(0);
  const draftAnswerRef = useRef("");
  const testRef = useRef(null);
  const attemptIdRef = useRef(null);

  // Per-question dwell time tracking refs
  const questionTimesRef = useRef({});
  const activeQuestionStartRef = useRef(null);
  const activeQuestionIdRef = useRef(null);

  useEffect(() => {
    currentIndexRef.current = currentIndex;
  }, [currentIndex]);

  useEffect(() => {
    draftAnswerRef.current = draftAnswer;
  }, [draftAnswer]);

  const flushActiveQuestionTime = () => {
    const qId = activeQuestionIdRef.current;
    const startTs = activeQuestionStartRef.current;
    if (!qId || !startTs) return questionTimesRef.current;

    const elapsed = Math.max(0, Math.round((Date.now() - startTs) / 1000));
    questionTimesRef.current[qId] = (questionTimesRef.current[qId] || 0) + elapsed;
    activeQuestionStartRef.current = Date.now();
    return questionTimesRef.current;
  };

  const enterFullscreen = async () => {
    const elem = document.documentElement;
    if (elem.requestFullscreen) {
      await elem.requestFullscreen();
    } else if (elem.webkitRequestFullscreen) {
      await elem.webkitRequestFullscreen();
    }
  };

  const exitFullscreenSafely = async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      }
    } catch {
      // Ignore if already exited
    }
  };

  // Load test preview metadata for the fullscreen gate WITHOUT starting the exam timer
  useEffect(() => {
    axios
      .get(`${API_BASE}/api/exam/tests/${testId}/info`, { headers: authHeaders })
      .then(({ data }) => {
        setTestInfo(data.test);
        setSecondsLeft(Math.max(0, Number(data.remainingSeconds) || 0));
      })
      .catch(() => navigate("/"));
  }, [testId]);

  // System-Clock Synchronized Timer (never pauses on tab switch, sleep, or background throttling)
  useEffect(() => {
    if (!examStartedInFullscreen || !attemptId || !endTimeRef.current) return;

    const syncClock = () => {
      const remaining = Math.max(0, Math.ceil((endTimeRef.current - Date.now()) / 1000));
      setSecondsLeft(remaining);
      if (remaining <= 0) {
        handleFinalSubmit(true);
      }
    };

    syncClock();
    const interval = setInterval(syncClock, 250);
    document.addEventListener("visibilitychange", syncClock);

    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", syncClock);
    };
  }, [examStartedInFullscreen, attemptId]);

  // Fullscreen Lockdown Listener & Browser Exit Guard
  useEffect(() => {
    if (!examStartedInFullscreen) return;

    const handleFullscreenChange = () => {
      if (submittingRef.current) return;
      if (!document.fullscreenElement) {
        // Pause question dwell timer while warning modal is active
        flushActiveQuestionTime();
        activeQuestionStartRef.current = null;
        setFullscreenViolation(true);
        setGraceSeconds(10);
        setViolationCount((prev) => prev + 1);
      } else {
        setFullscreenViolation(false);
        if (activeQuestionIdRef.current && !activeQuestionStartRef.current) {
          activeQuestionStartRef.current = Date.now();
        }
      }
    };

    const handleBeforeUnload = (e) => {
      if (!submittingRef.current) {
        e.preventDefault();
        e.returnValue = "You cannot leave the exam without submitting.";
        return e.returnValue;
      }
    };

    const handleContextMenu = (e) => e.preventDefault();

    document.addEventListener("fullscreenchange", handleFullscreenChange);
    window.addEventListener("beforeunload", handleBeforeUnload);
    document.addEventListener("contextmenu", handleContextMenu);

    return () => {
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
      window.removeEventListener("beforeunload", handleBeforeUnload);
      document.removeEventListener("contextmenu", handleContextMenu);
    };
  }, [examStartedInFullscreen]);

  // 10-Second Grace Countdown if Candidate Exits Fullscreen
  useEffect(() => {
    if (!fullscreenViolation || submittingRef.current) return;

    const timer = setInterval(() => {
      setGraceSeconds((prev) => {
        if (prev <= 1) {
          clearInterval(timer);
          handleFinalSubmit(true);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => clearInterval(timer);
  }, [fullscreenViolation]);

  // 10-Minute Keep-Alive & Active Dwell-Time Sync (prevents backend cold-start on Submit)
  useEffect(() => {
    if (!examStartedInFullscreen || !attemptId) return;

    const keepAlive = setInterval(() => {
      if (submittingRef.current) return;
      const activeTest = testRef.current;
      const currentQ = activeTest?.questions?.[currentIndexRef.current];
      if (!currentQ) return;

      const updatedTimes = flushActiveQuestionTime();
      const saved = responsesMapRef.current[currentQ._id];

      axios
        .patch(
          `${API_BASE}/api/exam/attempts/${attemptId}/response`,
          {
            questionId: currentQ._id,
            status: saved?.status || "NOT_ANSWERED",
            selectedAnswer: saved?.selectedAnswer ?? null,
            timeSpentSeconds: updatedTimes[currentQ._id] || 0
          },
          { headers: authHeaders }
        )
        .catch(() => {
          // Silent background ping; ignore transient network blips
        });
    }, 10 * 60 * 1000); // Every 10 minutes

    return () => clearInterval(keepAlive);
  }, [examStartedInFullscreen, attemptId]);

  const handleLaunchFullscreen = async () => {
    try {
      await enterFullscreen();
    } catch {
      alert("Fullscreen permission is mandatory to attempt this exam. Please allow fullscreen in your browser.");
      return;
    }

    // If re-entering fullscreen after a warning, just resume without re-calling /start
    if (attemptIdRef.current) {
      setExamStartedInFullscreen(true);
      setFullscreenViolation(false);
      if (activeQuestionIdRef.current) {
        activeQuestionStartRef.current = Date.now();
      }
      return;
    }

    // First-time agreement & fullscreen entry: now start the attempt & anchor the timer
    setStartingExam(true);
    try {
      const { data } = await axios.post(
        `${API_BASE}/api/exam/tests/${testId}/start`,
        {},
        { headers: authHeaders }
      );

      testRef.current = data.test;
      attemptIdRef.current = data.attempt._id;
      setTest(data.test);
      setAttemptId(data.attempt._id);

      // Anchor deadline to real system wall-clock time
      const initialRemaining = Math.max(0, Number(data.remainingSeconds) || 0);
      endTimeRef.current = Date.now() + initialRemaining * 1000;
      setSecondsLeft(initialRemaining);

      const map = {};
      const times = {};
      data.attempt.responses.forEach((r) => {
        map[r.questionId] = { status: r.status, selectedAnswer: r.selectedAnswer };
        times[r.questionId] = Number(r.timeSpentSeconds) || 0;
      });
      responsesMapRef.current = map;
      setResponsesMap(map);
      questionTimesRef.current = times;

      const firstQ = data.test.questions[0];
      if (firstQ) {
        const initialAns = map[firstQ._id]?.selectedAnswer || "";
        draftAnswerRef.current = initialAns;
        setDraftAnswer(initialAns);
        activeQuestionIdRef.current = firstQ._id;
        activeQuestionStartRef.current = Date.now();
      }

      setExamStartedInFullscreen(true);
      setFullscreenViolation(false);

      if (initialRemaining <= 0) {
        handleFinalSubmit(true);
      }
    } catch {
      await exitFullscreenSafely();
      navigate("/");
    } finally {
      setStartingExam(false);
    }
  };

  const formatTime = (secs) => {
    const h = String(Math.floor(secs / 3600)).padStart(2, "0");
    const m = String(Math.floor((secs % 3600) / 60)).padStart(2, "0");
    const s = String(secs % 60).padStart(2, "0");
    return `${h}:${m}:${s}`;
  };

  const syncQuestionState = async (questionId, status, selectedAnswer) => {
    flushActiveQuestionTime();
    const timeSpentSeconds = questionTimesRef.current[questionId] || 0;

    responsesMapRef.current = {
      ...responsesMapRef.current,
      [questionId]: { status, selectedAnswer }
    };
    setResponsesMap(responsesMapRef.current);

    await axios.patch(
      `${API_BASE}/api/exam/attempts/${attemptId}/response`,
      { questionId, status, selectedAnswer, timeSpentSeconds },
      { headers: authHeaders }
    );
  };

  const goToQuestion = async (targetIndex, skipCurrentSync = false) => {
    if (!test || targetIndex < 0 || targetIndex >= test.questions.length) return;
    flushActiveQuestionTime();

    if (!skipCurrentSync) {
      const currentQ = test.questions[currentIndex];
      const currentSaved = responsesMapRef.current[currentQ._id];

      if (!currentSaved || currentSaved.status === "NOT_VISITED") {
        await syncQuestionState(currentQ._id, "NOT_ANSWERED", null);
      } else {
        await syncQuestionState(currentQ._id, currentSaved.status, currentSaved.selectedAnswer);
      }
    }

    const nextQ = test.questions[targetIndex];
    activeQuestionIdRef.current = nextQ._id;
    activeQuestionStartRef.current = Date.now();

    const nextSaved = responsesMapRef.current[nextQ._id];
    if (!nextSaved || nextSaved.status === "NOT_VISITED") {
      await syncQuestionState(nextQ._id, "NOT_ANSWERED", nextSaved?.selectedAnswer || null);
    }

    setCurrentIndex(targetIndex);
    setDraftAnswer(responsesMapRef.current[nextQ._id]?.selectedAnswer || "");
  };

  // Button 1: Save & Next
  const handleSaveAndNext = async () => {
    const q = test.questions[currentIndex];
    const hasAns = draftAnswer !== null && String(draftAnswer).trim() !== "";
    const newStatus = hasAns ? "ANSWERED" : "NOT_ANSWERED";
    await syncQuestionState(q._id, newStatus, hasAns ? String(draftAnswer) : null);

    if (currentIndex + 1 < test.questions.length) {
      await goToQuestion(currentIndex + 1, true);
    }
  };

  // Button 2: Clear Response
  const handleClearResponse = async () => {
    const q = test.questions[currentIndex];
    setDraftAnswer("");
    await syncQuestionState(q._id, "NOT_ANSWERED", null);
  };

  // Button 3: Save & Mark for Review
  const handleSaveAndMarkForReview = async () => {
    const q = test.questions[currentIndex];
    const hasAns = draftAnswer !== null && String(draftAnswer).trim() !== "";
    if (!hasAns) {
      alert("Please select or enter an answer before clicking 'Save & Mark for Review'.");
      return;
    }
    await syncQuestionState(q._id, "ANSWERED_MARKED_REVIEW", String(draftAnswer));
    if (currentIndex + 1 < test.questions.length) {
      await goToQuestion(currentIndex + 1, true);
    }
  };

  // Button 4: Mark for Review & Next
  const handleMarkForReviewAndNext = async () => {
    const q = test.questions[currentIndex];
    const hasAns = draftAnswer !== null && String(draftAnswer).trim() !== "";
    const newStatus = hasAns ? "ANSWERED_MARKED_REVIEW" : "MARKED_REVIEW";
    await syncQuestionState(q._id, newStatus, hasAns ? String(draftAnswer) : null);

    if (currentIndex + 1 < test.questions.length) {
      await goToQuestion(currentIndex + 1, true);
    }
  };

  const handleSubjectTabClick = (subject) => {
    const idx = test.questions.findIndex((q) => q.subject === subject);
    if (idx !== -1) goToQuestion(idx);
  };

  const handleFinalSubmit = async (auto = false) => {
    if (submittingRef.current) return;
    if (!auto && !window.confirm("Are you sure you want to submit the exam? No changes will be allowed after submission.")) {
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    setFullscreenViolation(false);

    const activeAttemptId = attemptIdRef.current || attemptId;
    const activeTest = testRef.current || test;
    const finalTimes = { ...flushActiveQuestionTime() };

    try {
      // Flush any unsaved draft answer on the currently active question before final submission
      const currentQ = activeTest?.questions?.[currentIndexRef.current];
      const currentDraft = draftAnswerRef.current;
      const hasDraft = currentDraft !== null && String(currentDraft).trim() !== "";
      if (currentQ && activeAttemptId && hasDraft) {
        const existing = responsesMapRef.current[currentQ._id];
        if (!existing || String(existing.selectedAnswer ?? "") !== String(currentDraft)) {
          const nextStatus =
            existing?.status === "MARKED_REVIEW" || existing?.status === "ANSWERED_MARKED_REVIEW"
              ? "ANSWERED_MARKED_REVIEW"
              : "ANSWERED";
          await axios.patch(
            `${API_BASE}/api/exam/attempts/${activeAttemptId}/response`,
            {
              questionId: currentQ._id,
              status: nextStatus,
              selectedAnswer: String(currentDraft),
              timeSpentSeconds: finalTimes[currentQ._id] || 0
            },
            { headers: authHeaders }
          );
        }
      }

      await axios.post(
        `${API_BASE}/api/exam/attempts/${activeAttemptId}/submit`,
        { questionTimes: finalTimes },
        { headers: authHeaders }
      );
      await exitFullscreenSafely();
      navigate(`/result/${activeAttemptId}`);
    } catch {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  if (!testInfo) return <div className="p-10 text-center font-bold text-lg">Loading NTA CBT Environment...</div>;

  // Mandatory Fullscreen Entry Gate
  if (!examStartedInFullscreen || !test) {
    return (
      <div className="h-screen w-screen bg-[#1b365d] flex items-center justify-center p-6 select-none">
        <div className="max-w-lg w-full bg-white rounded-lg shadow-2xl border border-gray-300 p-7 space-y-5 text-center">
          <div className="text-xs font-extrabold uppercase tracking-wider text-blue-700">
            NTA CBT Proctored Examination Mode
          </div>
          <h1 className="text-2xl font-extrabold text-gray-900">{testInfo.title}</h1>
          <div className="bg-amber-50 border border-amber-300 rounded p-4 text-left text-sm text-gray-800 space-y-2">
            <p className="font-bold text-amber-900">Strict Exam Rules:</p>
            <ul className="list-disc pl-5 space-y-1">
              <li>This test runs <strong>strictly in Fullscreen Mode</strong>.</li>
              <li>Your timer (<strong>{formatTime(secondsLeft)}</strong>) will start the moment you agree and enter fullscreen mode, and continues running even if you close or minimize the window.</li>
              <li>Exiting fullscreen without submitting will lock the screen and auto-submit your test after 10 seconds.</li>
            </ul>
          </div>
          <button
            type="button"
            disabled={startingExam}
            onClick={handleLaunchFullscreen}
            className="w-full bg-green-600 hover:bg-green-700 disabled:opacity-60 text-white font-extrabold py-3.5 rounded text-base shadow-lg transition cursor-pointer"
          >
            {startingExam ? "STARTING EXAM..." : "ENTER FULLSCREEN & START EXAM"}
          </button>
        </div>
      </div>
    );
  }

  const currentQuestion = test.questions[currentIndex];
  const subjects = ["Physics", "Chemistry", "Mathematics"].filter((s) =>
    test.questions.some((q) => q.subject === s)
  );

  return (
    <div className="h-screen flex flex-col bg-white overflow-hidden select-none relative">
      {/* Blocking Lockdown Overlay when Candidate Exits Fullscreen */}
      {fullscreenViolation && (
        <div className="fixed inset-0 z-50 bg-gray-950/95 flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-white rounded-lg p-6 text-center space-y-4 shadow-2xl border-2 border-red-600">
            <div className="text-red-600 font-extrabold text-lg uppercase">
              ⚠ Fullscreen Mode Exited (Warning #{violationCount})
            </div>
            <p className="text-sm font-semibold text-gray-800">
              You cannot exit fullscreen mode without submitting the test. Your exam clock is still running.
            </p>
            <div className="bg-red-50 border border-red-300 rounded py-2.5 px-4 text-red-700 font-extrabold text-base">
              Auto-submitting test in {graceSeconds}s...
            </div>
            <div className="flex flex-col gap-2.5 pt-2">
              <button
                type="button"
                onClick={handleLaunchFullscreen}
                className="w-full bg-[#337ab7] hover:bg-[#286090] text-white font-extrabold py-3 rounded text-sm shadow cursor-pointer"
              >
                RETURN TO FULLSCREEN NOW
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => handleFinalSubmit(true)}
                className="w-full bg-red-600 hover:bg-red-700 text-white font-bold py-2.5 rounded text-xs cursor-pointer"
              >
                {submitting ? "SUBMITTING..." : "SUBMIT TEST & EXIT"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Top Candidate & Timer Header */}
      <div className="bg-[#2c3e50] text-white px-4 py-2 flex justify-between items-center border-b border-gray-400">
        <div className="flex items-center gap-4">
          <div className="w-10 h-10 bg-gray-300 text-gray-800 font-bold rounded flex items-center justify-center text-sm">
            {user.name.slice(0, 2).toUpperCase()}
          </div>
          <div className="text-xs leading-tight">
            <div>
              Candidate Name: <span className="font-bold text-amber-300">{user.name}</span>
            </div>
            <div>
              Exam Name: <span className="font-bold">{test.title}</span>
            </div>
            <div>
              Subject: <span className="font-bold text-amber-300">{currentQuestion.subject}</span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-4">
          <div className="text-right">
            <div className="text-[11px] text-gray-300">Remaining Time</div>
            <div
              className={`px-3 py-1 rounded font-mono font-bold text-base ${
                secondsLeft <= 300 ? "bg-red-600 animate-pulse" : "bg-[#337ab7]"
              }`}
            >
              {formatTime(secondsLeft)}
            </div>
          </div>
        </div>
      </div>

      {/* Subject Switcher Bar */}
      <div className="bg-gray-200 px-3 py-1.5 flex items-center justify-between border-b border-gray-400">
        <div className="flex gap-1.5">
          {subjects.map((subj) => {
            const active = currentQuestion.subject === subj;
            return (
              <button
                key={subj}
                type="button"
                onClick={() => handleSubjectTabClick(subj)}
                className={`px-4 py-1.5 text-xs font-bold rounded-t border ${
                  active
                    ? "bg-[#337ab7] text-white border-[#2e6da4]"
                    : "bg-white text-[#337ab7] border-gray-300 hover:bg-blue-50"
                }`}
              >
                {subj}
              </button>
            );
          })}
        </div>
        <div className="text-xs font-bold text-gray-800">
          Section {currentQuestion.section} ({currentQuestion.type}) | Marks: +{currentQuestion.marksPositive}, {currentQuestion.marksNegative}
        </div>
      </div>

      {/* Main Split Body */}
      <div className="flex-1 flex overflow-hidden">
        {/* Left: Question Panel + Bottom Action Bar */}
        <div className="flex-1 flex flex-col overflow-hidden">
          <div className="bg-gray-100 px-5 py-2 border-b border-gray-300 font-extrabold text-base text-gray-900">
            Question No. {currentQuestion.questionNumber}
          </div>

          {/* Scrollable Question & Options Area */}
          <div className="flex-1 overflow-y-auto p-6 space-y-6 text-lg text-gray-950">
            <div className="font-semibold leading-relaxed tracking-normal">
              <LatexRenderer text={currentQuestion.questionText} />
            </div>

            {currentQuestion.imageUrl && (
              <div className="my-4 w-full">
                <img
                  src={currentQuestion.imageUrl}
                  alt={`Diagram for Question ${currentQuestion.questionNumber}`}
                  className="w-full max-w-3xl max-h-72 object-contain border border-gray-300 rounded bg-white p-2"
                />
              </div>
            )}

            {currentQuestion.type === "MCQ" ? (
              <div className="space-y-3.5 pt-2">
                {currentQuestion.options.map((opt, idx) => {
                  const optImg = currentQuestion.optionImages?.[idx];
                  return (
                    <label
                      key={idx}
                      className={`flex items-start gap-3.5 p-3.5 border-2 rounded cursor-pointer transition ${
                        String(draftAnswer) === String(idx)
                          ? "bg-blue-50 border-blue-600"
                          : "bg-white border-gray-300 hover:bg-gray-50"
                      }`}
                    >
                      <input
                        type="radio"
                        name="cbt-option"
                        checked={String(draftAnswer) === String(idx)}
                        onChange={() => setDraftAnswer(String(idx))}
                        className="mt-1.5 w-4 h-4 accent-blue-600"
                      />
                      <span className="font-bold text-base text-gray-700">({idx + 1})</span>
                      <div className="flex flex-col gap-2 text-base font-semibold text-gray-900">
                        {opt && <LatexRenderer text={opt} />}
                        {optImg && (
                          <img
                            src={optImg}
                            alt={`Option (${idx + 1}) structure`}
                            className="max-h-32 w-auto object-contain border border-gray-200 rounded bg-white p-1.5"
                          />
                        )}
                      </div>
                    </label>
                  );
                })}
              </div>
            ) : (
              <div>
                <div className="text-sm font-bold text-gray-700 mb-1">
                  Enter Numerical Value using the on-screen virtual keypad:
                </div>
                <VirtualNumpad value={draftAnswer} onChange={setDraftAnswer} />
              </div>
            )}
          </div>

          {/* NTA Bottom Action Controls */}
          <div className="bg-gray-100 border-t border-gray-400 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={handleSaveAndNext}
                className="bg-green-600 hover:bg-green-700 text-white font-bold text-xs px-4 py-2 rounded shadow-sm"
              >
                SAVE &amp; NEXT
              </button>
              <button
                type="button"
                onClick={handleClearResponse}
                className="bg-white hover:bg-gray-200 text-gray-800 border border-gray-400 font-bold text-xs px-4 py-2 rounded"
              >
                CLEAR RESPONSE
              </button>
              <button
                type="button"
                onClick={handleSaveAndMarkForReview}
                className="bg-amber-500 hover:bg-amber-600 text-white font-bold text-xs px-4 py-2 rounded shadow-sm"
              >
                SAVE &amp; MARK FOR REVIEW
              </button>
              <button
                type="button"
                onClick={handleMarkForReviewAndNext}
                className="bg-[#337ab7] hover:bg-[#286090] text-white font-bold text-xs px-4 py-2 rounded shadow-sm"
              >
                MARK FOR REVIEW &amp; NEXT
              </button>
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                disabled={currentIndex === 0}
                onClick={() => goToQuestion(currentIndex - 1)}
                className="bg-white border border-gray-400 px-3 py-2 text-xs font-bold rounded disabled:opacity-40"
              >
                &lt;&lt; BACK
              </button>
              <button
                type="button"
                disabled={currentIndex === test.questions.length - 1}
                onClick={() => goToQuestion(currentIndex + 1)}
                className="bg-white border border-gray-400 px-3 py-2 text-xs font-bold rounded disabled:opacity-40"
              >
                NEXT &gt;&gt;
              </button>
            </div>
          </div>
        </div>

        {/* Right Sidebar: Palette + Submit */}
        <div className="w-80 flex flex-col">
          <div className="flex-1 overflow-hidden">
            <QuestionPalette
              questions={test.questions}
              responsesMap={responsesMap}
              currentIndex={currentIndex}
              onSelectQuestion={(idx) => goToQuestion(idx)}
            />
          </div>
          <div className="p-3 bg-[#e5f2fa] border-t border-l border-gray-400">
            <button
              type="button"
              disabled={submitting}
              onClick={() => handleFinalSubmit(false)}
              className="w-full bg-green-600 hover:bg-green-700 text-white font-bold py-2.5 rounded text-sm shadow"
            >
              {submitting ? "SUBMITTING..." : "SUBMIT TEST"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
