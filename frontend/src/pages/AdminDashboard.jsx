import React, { useState, useEffect, useRef } from "react";
import axios from "axios";
import LatexRenderer from "../components/LatexRenderer.jsx";
import { API_BASE } from "../config.js";
import { populateDiagramsFromPdf, extractPagesTextFromPdf, renderPdfPageAsBase64 } from "../utils/pdfCropper.js";

export default function AdminDashboard({ user, onLogout }) {
  const [title, setTitle] = useState("JEE Main 2026 Mock Test - Shift 1");
  const [durationMinutes, setDurationMinutes] = useState(180);
  const [pdfFile, setPdfFile] = useState(null);
  const [questions, setQuestions] = useState([]);
  const [publishedTests, setPublishedTests] = useState([]);
  const [loading, setLoading] = useState(false);
  const [extractStatus, setExtractStatus] = useState("");
  const [publishing, setPublishing] = useState(false);
  const [deletingId, setDeletingId] = useState(null);
  const [failedPages, setFailedPages] = useState([]);
  const [retryingFailed, setRetryingFailed] = useState(false);

  const answerKeyMapRef = useRef({});

  const token = localStorage.getItem("nta_token");
  const authHeaders = { Authorization: `Bearer ${token}` };

  const fetchPublishedTests = async () => {
    try {
      const { data } = await axios.get(`${API_BASE}/api/admin/tests`, {
        headers: authHeaders
      });
      setPublishedTests(Array.isArray(data) ? data : data.tests || []);
    } catch (err) {
      console.error("Failed to fetch published tests:", err);
    }
  };

  useEffect(() => {
    fetchPublishedTests();
  }, []);

  const extractBatchWithFallback = async (batch, fallbackStartNum) => {
    const postSlice = async (pagesSlice) => {
      const formData = new FormData();
      formData.append("pages", JSON.stringify(pagesSlice));
      const { data } = await axios.post(`${API_BASE}/api/admin/extract-pdf`, formData, {
        headers: { ...authHeaders, "Content-Type": "multipart/form-data" },
        timeout: 120000
      });
      return Array.isArray(data.questions) ? data.questions : [];
    };

    const stampAnswers = (rawList, startNum) =>
      rawList.map((q, idx) => {
        const qNum =
          Number.isInteger(q.questionNumber) && q.questionNumber > 0
            ? q.questionNumber
            : startNum + idx;
        const bufferedAns =
          answerKeyMapRef.current[qNum] ?? answerKeyMapRef.current[String(qNum)];
        return {
          ...q,
          questionNumber: qNum,
          chapter: q.chapter || "General",
          topic: q.topic || "Miscellaneous",
          correctAnswer: bufferedAns !== undefined ? String(bufferedAns) : q.correctAnswer
        };
      });

    const extractSinglePageStrict = async (singlePage, startNum) => {
      const rawSingle = await postSlice([singlePage]);
      if (rawSingle.length === 0) {
        throw new Error("0 questions returned (possible RECITATION, blank page, or model cutoff)");
      }
      return stampAnswers(rawSingle, startNum);
    };

    try {
      if (batch.length === 1) {
        const stamped = await extractSinglePageStrict(batch[0], fallbackStartNum);
        return { questions: stamped, failed: [] };
      }

      const raw = await postSlice(batch);
      if (raw.length === 0) {
        throw new Error("Batch returned 0 questions");
      }
      return { questions: stampAnswers(raw, fallbackStartNum), failed: [] };
    } catch (batchErr) {
      if (batch.length > 1) {
        const recovered = [];
        const stillFailed = [];
        for (const singlePage of batch) {
          setExtractStatus(`Retrying Page ${singlePage.pageNumber} individually...`);
          try {
            const stampedSingle = await extractSinglePageStrict(
              singlePage,
              fallbackStartNum + recovered.length
            );
            recovered.push(...stampedSingle);
          } catch (singleErr) {
            const reason =
              singleErr.response?.data?.error ||
              singleErr.response?.data?.message ||
              singleErr.message;
            console.warn(`Page ${singlePage.pageNumber} failed:`, reason);
            stillFailed.push({ page: singlePage, reason });
          }
        }
        return { questions: recovered, failed: stillFailed };
      }

      const reason =
        batchErr.response?.data?.error ||
        batchErr.response?.data?.message ||
        batchErr.message;
      console.warn(`Page ${batch[0].pageNumber} failed:`, reason);
      return { questions: [], failed: [{ page: batch[0], reason }] };
    }
  };

  const handleExtractPDF = async (e) => {
    e.preventDefault();
    if (!pdfFile) return alert("Please select a JEE Main PDF file first.");
    setLoading(true);
    setFailedPages([]);
    setExtractStatus("Reading PDF pages locally...");
    try {
      const allPages = await extractPagesTextFromPdf(pdfFile);
      const hasScannedImages = allPages.some((p) => Boolean(p.imageBase64));
      const BATCH_SIZE = hasScannedImages ? 2 : 4;

      // Step 1: Pre-extract Answer Key from the last 2 pages and buffer in memory
      let answerKeyMap = {};
      if (allPages.length >= 2) {
        setExtractStatus("Reading Answer Key from final pages...");
        try {
          const tailPages = allPages.slice(-2);
          const keyForm = new FormData();
          keyForm.append("pages", JSON.stringify(tailPages));
          const { data: keyData } = await axios.post(
            `${API_BASE}/api/admin/extract-answer-key`,
            keyForm,
            {
              headers: { ...authHeaders, "Content-Type": "multipart/form-data" },
              timeout: 60000
            }
          );
          if (keyData?.answerKey && typeof keyData.answerKey === "object") {
            answerKeyMap = keyData.answerKey;
          }
        } catch (keyErr) {
          console.warn("Answer key pre-pass skipped:", keyErr.message);
        }
      }
      answerKeyMapRef.current = answerKeyMap;

      // Step 2: Extract questions 2–4 pages at a time (with 1-page fallback) and stamp buffered answers
      const collectedQuestions = [];
      const allFailed = [];

      for (let i = 0; i < allPages.length; i += BATCH_SIZE) {
        const batch = allPages.slice(i, i + BATCH_SIZE);
        const startPage = batch[0].pageNumber;
        const endPage = batch[batch.length - 1].pageNumber;
        setExtractStatus(`Extracting Pages ${startPage}–${endPage} of ${allPages.length} via Gemini...`);

        const { questions: batchQs, failed } = await extractBatchWithFallback(
          batch,
          collectedQuestions.length + 1
        );
        collectedQuestions.push(...batchQs);
        allFailed.push(...failed);
      }

      setFailedPages(allFailed);

      if (collectedQuestions.length === 0) {
        alert("No questions could be extracted from this PDF. Check that it contains readable questions.");
        return;
      }

      setExtractStatus("Cropping diagrams from PDF pages...");
      try {
        const enrichedQuestions = await populateDiagramsFromPdf(pdfFile, collectedQuestions);
        setQuestions(enrichedQuestions);
      } catch (cropErr) {
        console.error("Browser diagram crop error:", cropErr);
        alert(`Questions extracted, but diagram cropping hit an error: ${cropErr.message}`);
        setQuestions(collectedQuestions);
      }
    } catch (err) {
      alert(err.response?.data?.error || err.response?.data?.message || err.message || "PDF extraction failed");
    } finally {
      setLoading(false);
      setExtractStatus("");
    }
  };

  const findFirstMissingQuestionNumber = (list) => {
    const existing = new Set(list.map((q) => Number(q.questionNumber)));
    let candidate = 1;
    while (existing.has(candidate)) {
      candidate += 1;
    }
    return candidate;
  };

  const handleRetryFailedPages = async () => {
    if (failedPages.length === 0) return;
    setRetryingFailed(true);
    const recoveredAll = [];
    const remainingFailed = [];

    for (const item of failedPages) {
      setExtractStatus(`Retrying Page ${item.page.pageNumber} as image...`);
      let pagePayload = item.page;
      if (pdfFile && !pagePayload.imageBase64) {
        const imgB64 = await renderPdfPageAsBase64(pdfFile, item.page.pageNumber);
        if (imgB64) {
          pagePayload = { pageNumber: item.page.pageNumber, text: "", imageBase64: imgB64 };
        }
      }
      const { questions: batchQs, failed } = await extractBatchWithFallback(
        [pagePayload],
        findFirstMissingQuestionNumber([...questions, ...recoveredAll])
      );
      recoveredAll.push(...batchQs);
      remainingFailed.push(...failed);
    }

    if (recoveredAll.length > 0) {
      let enriched = recoveredAll;
      if (pdfFile) {
        try {
          enriched = await populateDiagramsFromPdf(pdfFile, recoveredAll);
        } catch {
          // Keep uncropped questions if diagram crop fails
        }
      }
      setQuestions((prev) =>
        [...prev, ...enriched].sort((a, b) => a.questionNumber - b.questionNumber)
      );
    }

    setFailedPages(remainingFailed);
    setExtractStatus("");
    setRetryingFailed(false);
  };

  const handleExtractFromScreenshot = async (file, pageNumber = 1) => {
    if (!file) return;
    setRetryingFailed(true);
    setExtractStatus(`Extracting questions from screenshot (Page ${pageNumber})...`);
    try {
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      const base64Only = String(dataUrl).replace(/^data:image\/\w+;base64,/, "");
      const { questions: extracted } = await extractBatchWithFallback(
        [{ pageNumber, text: "", imageBase64: base64Only }],
        findFirstMissingQuestionNumber(questions)
      );

      if (extracted.length > 0) {
        setQuestions((prev) =>
          [...prev, ...extracted].sort((a, b) => a.questionNumber - b.questionNumber)
        );
        setFailedPages((prev) => prev.filter((f) => f.page.pageNumber !== pageNumber));
      } else {
        alert("No questions detected in the uploaded screenshot.");
      }
    } catch (err) {
      alert(err.message || "Screenshot extraction failed");
    } finally {
      setExtractStatus("");
      setRetryingFailed(false);
    }
  };

  const handleAddManualQuestion = () => {
    const nextNum = findFirstMissingQuestionNumber(questions);
    const bufferedAns =
      answerKeyMapRef.current[nextNum] ?? answerKeyMapRef.current[String(nextNum)];

    const newQuestion = {
      questionNumber: nextNum,
      subject: "Physics",
      chapter: "General",
      topic: "Miscellaneous",
      section: "A",
      type: "MCQ",
      questionText: "",
      options: ["", "", "", ""],
      optionImages: ["", "", "", ""],
      correctAnswer: bufferedAns !== undefined ? String(bufferedAns) : "0",
      marksPositive: 4,
      marksNegative: -1,
      hasDiagram: false,
      sourcePageNumber: failedPages[0]?.page?.pageNumber || 1,
      diagramParts: [],
      hasOptionDiagrams: false,
      optionPageNumbers: [],
      optionDiagramBoxes: [],
      imageUrl: null
    };

    setQuestions((prev) =>
      [...prev, newQuestion].sort((a, b) => a.questionNumber - b.questionNumber)
    );
  };

  const handleDeleteQuestion = (index) => {
    setQuestions((prev) => prev.filter((_, i) => i !== index));
  };

  const handleQuestionNumberChange = (index, rawVal) => {
    const newNum = Math.max(1, parseInt(rawVal, 10) || 1);
    const bufferedAns =
      answerKeyMapRef.current[newNum] ?? answerKeyMapRef.current[String(newNum)];

    setQuestions((prev) =>
      prev.map((q, i) =>
        i === index
          ? {
              ...q,
              questionNumber: newNum,
              correctAnswer: bufferedAns !== undefined ? String(bufferedAns) : q.correctAnswer
            }
          : q
      )
    );
  };

  const updateQuestionField = (index, field, value) => {
    setQuestions((prev) =>
      prev.map((q, i) => (i === index ? { ...q, [field]: value } : q))
    );
  };

  const updateOptionField = (qIndex, optIndex, value) => {
    setQuestions((prev) =>
      prev.map((q, i) => {
        if (i !== qIndex) return q;
        const updatedOpts = [...(q.options || []), "", "", "", ""].slice(0, 4);
        updatedOpts[optIndex] = value;
        return { ...q, options: updatedOpts };
      })
    );
  };

  const updateOptionImage = (qIndex, optIndex, dataUrl) => {
    setQuestions((prev) =>
      prev.map((q, i) => {
        if (i !== qIndex) return q;
        const base = Array.isArray(q.optionImages)
          ? [...q.optionImages, "", "", "", ""].slice(0, 4)
          : ["", "", "", ""];
        base[optIndex] = dataUrl;
        return { ...q, optionImages: base };
      })
    );
  };

  const handleOptionImageUpload = (qIndex, optIndex, file) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => updateOptionImage(qIndex, optIndex, reader.result);
    reader.readAsDataURL(file);
  };

  const handleDiagramUpload = (qIndex, file) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => updateQuestionField(qIndex, "imageUrl", reader.result);
    reader.readAsDataURL(file);
  };

  const handlePublishTest = async () => {
    if (!title.trim() || questions.length === 0) {
      return alert("Provide a test title and extract at least one question.");
    }
    setPublishing(true);
    try {
      await axios.post(
        `${API_BASE}/api/admin/tests`,
        { title, durationMinutes: Number(durationMinutes), questions, isPublished: true },
        { headers: authHeaders }
      );
      alert("Test published successfully! Candidates can now attempt it.");
      setQuestions([]);
      setFailedPages([]);
      setPdfFile(null);
      await fetchPublishedTests();
    } catch (err) {
      alert(err.response?.data?.error || err.response?.data?.message || "Failed to publish test");
    } finally {
      setPublishing(false);
    }
  };

  const handleDeleteTest = async (testId, testTitle) => {
    const confirmed = window.confirm(
      `Permanently delete "${testTitle}"?\n\nThis will completely erase the test, all its questions/diagrams, and all candidate attempts from the database.`
    );
    if (!confirmed) return;

    setDeletingId(testId);
    try {
      await axios.delete(`${API_BASE}/api/admin/tests/${testId}`, {
        headers: authHeaders
      });
      setPublishedTests((prev) => prev.filter((t) => t._id !== testId));
    } catch (err) {
      alert(err.response?.data?.message || "Failed to delete test");
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="min-h-screen bg-gray-100">
      {/* NTA Admin Top Bar */}
      <div className="bg-[#1b365d] text-white px-6 py-3 flex justify-between items-center shadow">
        <div>
          <h1 className="font-bold text-lg">NTA JEE (Main) Admin Question Ingestion Portal</h1>
          <p className="text-xs text-blue-200">Logged in as: {user.name} ({user.email})</p>
        </div>
        <button
          onClick={onLogout}
          className="bg-red-600 hover:bg-red-700 text-xs font-bold px-4 py-2 rounded"
        >
          LOGOUT
        </button>
      </div>

      <div className="max-w-6xl mx-auto p-6 space-y-6">
        {/* Previously Published Tests Management Section */}
        <div className="bg-white rounded border border-gray-300 shadow-sm p-5">
          <div className="flex justify-between items-center mb-3">
            <h2 className="font-bold text-base text-gray-800">
              Previously Published Tests ({publishedTests.length})
            </h2>
            <button
              type="button"
              onClick={fetchPublishedTests}
              className="text-xs font-semibold text-[#337ab7] hover:underline"
            >
              Refresh List
            </button>
          </div>

          {publishedTests.length === 0 ? (
            <p className="text-sm text-gray-500">No published tests in the database yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="bg-gray-100 border-b border-gray-300 text-xs uppercase text-gray-600">
                    <th className="py-2.5 px-3">Test Title</th>
                    <th className="py-2.5 px-3">Questions</th>
                    <th className="py-2.5 px-3">Duration</th>
                    <th className="py-2.5 px-3">Published On</th>
                    <th className="py-2.5 px-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {publishedTests.map((t) => (
                    <tr key={t._id} className="border-b border-gray-200 hover:bg-gray-50">
                      <td className="py-2.5 px-3 font-semibold text-gray-800">{t.title}</td>
                      <td className="py-2.5 px-3">{t.questions?.length || 0} Qs</td>
                      <td className="py-2.5 px-3">{t.durationMinutes} mins</td>
                      <td className="py-2.5 px-3 text-gray-600">
                        {new Date(t.createdAt).toLocaleDateString("en-IN", {
                          day: "2-digit",
                          month: "short",
                          year: "numeric"
                        })}
                      </td>
                      <td className="py-2.5 px-3 text-right">
                        <button
                          type="button"
                          disabled={deletingId === t._id}
                          onClick={() => handleDeleteTest(t._id, t.title)}
                          className="bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-bold px-3 py-1.5 rounded"
                        >
                          {deletingId === t._id ? "Deleting..." : "Delete Test"}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Upload & Extraction Form */}
        <form onSubmit={handleExtractPDF} className="bg-white rounded border border-gray-300 shadow-sm p-5 space-y-4">
          <h2 className="font-bold text-base text-gray-800">Upload New Question Paper PDF</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-bold text-gray-700 mb-1">Exam / Shift Title</label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="w-full border border-gray-300 rounded px-3 py-2 text-sm"
                required
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-gray-700 mb-1">Duration (Minutes)</label>
              <input
                type="number"
                value={durationMinutes}
                onChange={(e) => setDurationMinutes(e.target.value)}
                className="w-full border border-gray-300 rounded px-3 py-2 text-sm"
                required
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-gray-700 mb-1">JEE Main Question PDF</label>
              <input
                type="file"
                accept="application/pdf"
                onChange={(e) => setPdfFile(e.target.files[0])}
                className="w-full border border-gray-300 rounded px-2 py-1.5 text-sm bg-gray-50"
                required
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="bg-[#337ab7] hover:bg-[#286090] text-white font-bold text-sm px-5 py-2.5 rounded"
          >
            {loading ? (extractStatus || "Extracting Questions & Cropping Diagrams via Gemini...") : "Extract Questions from PDF"}
          </button>
        </form>

        {/* Failed Pages Warning Banner with Retry, Screenshot & Manual Add */}
        {failedPages.length > 0 && (
          <div className="bg-amber-50 border border-amber-400 rounded p-4 flex flex-wrap items-center justify-between gap-3 text-sm">
            <div>
              <div className="font-bold text-amber-900">
                ⚠ {failedPages.length} page(s) failed Gemini extraction: Page{" "}
                {failedPages.map((f) => f.page.pageNumber).join(", ")}
              </div>
              <div className="text-xs text-amber-800 mt-0.5">
                {failedPages.map((f) => `P.${f.page.pageNumber}: ${f.reason}`).join(" | ")}
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={retryingFailed}
                onClick={handleRetryFailedPages}
                className="bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white font-bold text-xs px-4 py-2 rounded"
              >
                {retryingFailed ? (extractStatus || "Retrying Failed Pages...") : "Retry Failed Pages"}
              </button>
              <label className="cursor-pointer bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs px-3 py-2 rounded">
                Extract from Screenshot
                <input
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    const targetPage = failedPages[0]?.page?.pageNumber || 1;
                    handleExtractFromScreenshot(file, targetPage);
                    e.target.value = "";
                  }}
                />
              </label>
              <button
                type="button"
                onClick={handleAddManualQuestion}
                className="bg-white border border-amber-500 text-amber-900 font-bold text-xs px-3 py-2 rounded hover:bg-amber-100"
              >
                + Add Question Manually
              </button>
            </div>
          </div>
        )}

        {/* Extracted Questions Review & Live LaTeX Preview */}
        {questions.length > 0 && (
          <div className="space-y-4">
            <div className="flex flex-wrap justify-between items-center bg-white p-4 rounded border border-gray-300 gap-2">
              <h2 className="font-bold text-base text-gray-800">
                Extracted Questions Preview ({questions.length} Total)
              </h2>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleAddManualQuestion}
                  className="bg-white hover:bg-gray-100 text-gray-800 border border-gray-400 font-bold text-xs px-4 py-2.5 rounded"
                >
                  + Add Question
                </button>
                <button
                  type="button"
                  disabled={publishing}
                  onClick={handlePublishTest}
                  className="bg-green-600 hover:bg-green-700 text-white font-bold text-sm px-6 py-2.5 rounded shadow"
                >
                  {publishing ? "Publishing..." : "Publish Test to Candidate Portal"}
                </button>
              </div>
            </div>

            {questions.map((q, idx) => (
              <div key={idx} className="bg-white rounded border border-gray-300 p-5 space-y-4 shadow-sm">
                <div className="flex flex-wrap justify-between items-center border-b pb-2 gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex items-center bg-gray-200 px-2 py-0.5 rounded text-sm font-bold">
                      <span>Q.</span>
                      <input
                        type="number"
                        min={1}
                        value={q.questionNumber}
                        onChange={(e) => handleQuestionNumberChange(idx, e.target.value)}
                        className="w-12 bg-transparent font-bold text-sm focus:outline-none focus:bg-white rounded px-1"
                      />
                    </div>
                    <select
                      value={q.subject}
                      onChange={(e) => updateQuestionField(idx, "subject", e.target.value)}
                      className="border border-gray-300 rounded px-2 py-1 text-xs font-semibold"
                    >
                      <option value="Physics">Physics</option>
                      <option value="Chemistry">Chemistry</option>
                      <option value="Mathematics">Mathematics</option>
                    </select>
                    <input
                      type="text"
                      value={q.chapter || ""}
                      onChange={(e) => updateQuestionField(idx, "chapter", e.target.value)}
                      placeholder="Chapter"
                      className="border border-gray-300 rounded px-2 py-1 text-xs w-40"
                    />
                    <input
                      type="text"
                      value={q.topic || ""}
                      onChange={(e) => updateQuestionField(idx, "topic", e.target.value)}
                      placeholder="Topic"
                      className="border border-gray-300 rounded px-2 py-1 text-xs w-44"
                    />
                    <select
                      value={q.type}
                      onChange={(e) => {
                        const newType = e.target.value;
                        setQuestions((prev) =>
                          prev.map((item, i) => {
                            if (i !== idx) return item;
                            return {
                              ...item,
                              type: newType,
                              section: newType === "MCQ" ? "A" : "B",
                              options:
                                newType === "MCQ"
                                  ? Array.isArray(item.options) && item.options.length === 4
                                    ? item.options
                                    : [...(item.options || []), "", "", "", ""].slice(0, 4)
                                  : [],
                              optionImages:
                                newType === "MCQ"
                                  ? Array.isArray(item.optionImages) && item.optionImages.length === 4
                                    ? item.optionImages
                                    : [...(item.optionImages || []), "", "", "", ""].slice(0, 4)
                                  : []
                            };
                          })
                        );
                      }}
                      className="border border-gray-300 rounded px-2 py-1 text-xs font-semibold"
                    >
                      <option value="MCQ">Section A (MCQ)</option>
                      <option value="NUMERICAL">Section B (Numerical)</option>
                    </select>
                  </div>

                  <div className="flex items-center gap-2 text-xs">
                    <span className="font-bold text-gray-700">Correct Answer:</span>
                    {q.type === "MCQ" ? (
                      <select
                        value={q.correctAnswer}
                        onChange={(e) => updateQuestionField(idx, "correctAnswer", e.target.value)}
                        className="border border-gray-300 rounded px-2 py-1 font-bold text-green-700"
                      >
                        <option value="0">Option (1)</option>
                        <option value="1">Option (2)</option>
                        <option value="2">Option (3)</option>
                        <option value="3">Option (4)</option>
                      </select>
                    ) : (
                      <input
                        type="text"
                        value={q.correctAnswer}
                        onChange={(e) => updateQuestionField(idx, "correctAnswer", e.target.value)}
                        className="border border-gray-300 rounded px-2 py-1 w-24 font-bold text-green-700"
                      />
                    )}
                    <button
                      type="button"
                      onClick={() => handleDeleteQuestion(idx)}
                      className="bg-red-50 hover:bg-red-100 text-red-600 border border-red-300 font-bold text-xs px-2.5 py-1 rounded"
                    >
                      Delete
                    </button>
                  </div>
                </div>

                {/* Editable Raw Text vs Live Rendered Preview */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-[11px] font-bold text-gray-500 uppercase mb-1">
                      Raw Question Text (LaTeX)
                    </label>
                    <textarea
                      rows={4}
                      value={q.questionText}
                      onChange={(e) => updateQuestionField(idx, "questionText", e.target.value)}
                      className="w-full border border-gray-300 rounded p-2 text-xs font-mono"
                    />
                  </div>
                  <div className="bg-blue-50/50 border border-blue-200 rounded p-3">
                    <div className="text-[11px] font-bold text-blue-700 uppercase mb-1">
                      CBT Live Preview
                    </div>
                    <div className="text-sm text-gray-900">
                      <LatexRenderer text={q.questionText} />
                    </div>
                    {q.imageUrl && (
                      <img
                        src={q.imageUrl}
                        alt="Diagram Preview"
                        className="mt-2 w-full max-h-48 object-contain border bg-white p-1"
                      />
                    )}
                  </div>
                </div>

                {/* Optional Diagram Attach / Replace */}
                <div className="flex items-center gap-3 text-xs">
                  <span className={q.hasDiagram ? "text-amber-700 font-bold" : "text-gray-500"}>
                    {q.hasDiagram
                      ? `⚠ Diagram detected (Page ${q.sourcePageNumber})`
                      : "Optional Diagram Image:"}
                  </span>
                  <input
                    type="file"
                    accept="image/*"
                    onChange={(e) => handleDiagramUpload(idx, e.target.files[0])}
                    className="text-xs"
                  />
                  {q.imageUrl && (
                    <button
                      type="button"
                      onClick={() => updateQuestionField(idx, "imageUrl", null)}
                      className="text-red-600 font-semibold hover:underline"
                    >
                      Remove Image
                    </button>
                  )}
                </div>

                {/* MCQ Options Editor */}
                {q.type === "MCQ" && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
                    {[0, 1, 2, 3].map((oIdx) => {
                      const opt = q.options?.[oIdx] ?? "";
                      const optImg = q.optionImages?.[oIdx];
                      return (
                        <div key={oIdx} className="border border-gray-200 rounded p-2.5 bg-gray-50 space-y-2">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-bold text-gray-600">({oIdx + 1})</span>
                            <input
                              type="text"
                              value={opt}
                              onChange={(e) => updateOptionField(idx, oIdx, e.target.value)}
                              placeholder="Option text / LaTeX (optional if image)"
                              className="w-full border border-gray-300 rounded px-2 py-1 text-xs font-mono bg-white"
                            />
                            <label className="shrink-0 cursor-pointer text-[11px] font-semibold px-2 py-1 rounded border border-gray-300 bg-white hover:bg-gray-100 text-gray-700">
                              + Img
                              <input
                                type="file"
                                accept="image/*"
                                className="hidden"
                                onChange={(e) => handleOptionImageUpload(idx, oIdx, e.target.files[0])}
                              />
                            </label>
                            {optImg && (
                              <button
                                type="button"
                                onClick={() => updateOptionImage(idx, oIdx, "")}
                                className="shrink-0 text-[11px] text-red-600 font-semibold hover:underline"
                              >
                                Remove
                              </button>
                            )}
                          </div>

                          <div className="pl-6 space-y-1.5">
                            {opt && (
                              <div className="text-xs text-gray-800">
                                <LatexRenderer text={opt} />
                              </div>
                            )}
                            {optImg && (
                              <img
                                src={optImg}
                                alt={`Option (${oIdx + 1}) structure`}
                                className="max-h-24 w-auto object-contain border border-gray-300 rounded bg-white p-1"
                              />
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
