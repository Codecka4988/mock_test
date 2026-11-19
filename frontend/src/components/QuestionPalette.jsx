import React from "react";

export default function QuestionPalette({ questions, responsesMap, currentIndex, onSelectQuestion }) {
  const counts = {
    NOT_VISITED: 0,
    NOT_ANSWERED: 0,
    ANSWERED: 0,
    MARKED_REVIEW: 0,
    ANSWERED_MARKED_REVIEW: 0
  };

  questions.forEach((q) => {
    const st = responsesMap[q._id]?.status || "NOT_VISITED";
    counts[st] = (counts[st] || 0) + 1;
  });

  const getBadgeStyle = (status, isActive) => {
    const ring = isActive ? "ring-2 ring-black ring-offset-1" : "";
    switch (status) {
      case "ANSWERED":
        return `bg-green-600 text-white rounded-t-xl ${ring}`;
      case "NOT_ANSWERED":
        return `bg-red-600 text-white rounded-b-xl ${ring}`;
      case "MARKED_REVIEW":
        return `bg-purple-700 text-white rounded-full ${ring}`;
      case "ANSWERED_MARKED_REVIEW":
        return `bg-purple-700 text-white rounded-full relative ${ring}`;
      default:
        return `bg-gray-200 text-gray-800 border border-gray-400 rounded ${ring}`;
    }
  };

  return (
    <div className="flex flex-col h-full bg-[#e5f2fa] border-l border-gray-400">
      {/* NTA 5-State Legend */}
      <div className="p-3 bg-white border-b border-gray-300 grid grid-cols-2 gap-2 text-xs">
        <div className="flex items-center gap-2">
          <span className="w-6 h-6 flex items-center justify-center bg-gray-200 border border-gray-400 rounded font-bold">
            {counts.NOT_VISITED}
          </span>
          <span>Not Visited</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="w-6 h-6 flex items-center justify-center bg-red-600 text-white rounded-b-xl font-bold">
            {counts.NOT_ANSWERED}
          </span>
          <span>Not Answered</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="w-6 h-6 flex items-center justify-center bg-green-600 text-white rounded-t-xl font-bold">
            {counts.ANSWERED}
          </span>
          <span>Answered</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="w-6 h-6 flex items-center justify-center bg-purple-700 text-white rounded-full font-bold">
            {counts.MARKED_REVIEW}
          </span>
          <span>Marked for Review</span>
        </div>
        <div className="col-span-2 flex items-center gap-2">
          <span className="w-6 h-6 flex items-center justify-center bg-purple-700 text-white rounded-full font-bold relative">
            {counts.ANSWERED_MARKED_REVIEW}
            <span className="w-2.5 h-2.5 bg-green-400 rounded-full border border-white absolute -bottom-0.5 -right-0.5" />
          </span>
          <span>Answered & Marked for Review (will be considered for evaluation)</span>
        </div>
      </div>

      {/* Header */}
      <div className="bg-[#337ab7] text-white px-3 py-1.5 text-sm font-semibold">
        Choose a Question
      </div>

      {/* Question Number Grid */}
      <div className="p-3 overflow-y-auto flex-1 grid grid-cols-4 gap-2.5 content-start">
        {questions.map((q, idx) => {
          const status = responsesMap[q._id]?.status || "NOT_VISITED";
          return (
            <button
              key={q._id}
              type="button"
              onClick={() => onSelectQuestion(idx)}
              className={`h-9 w-11 flex items-center justify-center text-sm font-bold cursor-pointer transition ${getBadgeStyle(
                status,
                idx === currentIndex
              )}`}
            >
              {q.questionNumber}
              {status === "ANSWERED_MARKED_REVIEW" && (
                <span className="w-2.5 h-2.5 bg-green-400 rounded-full border border-white absolute -bottom-0.5 -right-0.5" />
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}