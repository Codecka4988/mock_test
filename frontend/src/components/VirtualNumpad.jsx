import React from "react";

export default function VirtualNumpad({ value, onChange }) {
  const handleKey = (key) => {
    const current = String(value || "");
    if (key === "Clear All") {
      onChange("");
    } else if (key === "Backspace") {
      onChange(current.slice(0, -1));
    } else if (key === "-") {
      if (current === "") onChange("-");
    } else if (key === ".") {
      if (!current.includes(".")) onChange(current === "" || current === "-" ? `${current}0.` : `${current}.`);
    } else {
      if (current.length < 12) onChange(current + key);
    }
  };

  const keys = [
    ["Backspace"],
    ["7", "8", "9"],
    ["4", "5", "6"],
    ["1", "2", "3"],
    ["0", ".", "-"],
    ["Clear All"]
  ];

  return (
    <div className="mt-4 inline-block border border-gray-400 bg-gray-200 p-3 rounded shadow-inner">
      <div className="mb-2">
        <input
          type="text"
          readOnly
          value={value || ""}
          placeholder="Use virtual keypad"
          onKeyDown={(e) => e.preventDefault()}
          className="w-48 bg-white border border-gray-500 px-2 py-1.5 text-right font-mono text-lg font-semibold text-black focus:outline-none"
        />
      </div>
      <div className="flex flex-col gap-1.5 w-48">
        {keys.map((row, rIdx) => (
          <div key={rIdx} className="flex gap-1.5">
            {row.map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => handleKey(k)}
                className="flex-1 bg-white hover:bg-blue-50 active:bg-blue-100 border border-gray-400 rounded py-1.5 text-sm font-semibold text-gray-800 shadow-sm"
              >
                {k}
              </button>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}