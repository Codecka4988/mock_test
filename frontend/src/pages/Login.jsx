import React, { useState } from "react";
import axios from "axios";
import { API_BASE } from "../config.js";

export default function Login({ onAuthSuccess }) {
  const [isRegister, setIsRegister] = useState(false);
  const [form, setForm] = useState({ name: "", email: "", password: "", role: "candidate" });
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const endpoint = isRegister ? "/api/auth/register" : "/api/auth/login";
      const { data } = await axios.post(`${API_BASE}${endpoint}`, form);
      localStorage.setItem("nta_token", data.token);
      localStorage.setItem("nta_user", JSON.stringify(data.user));
      onAuthSuccess(data.user);
    } catch (err) {
      setError(err.response?.data?.error || "Authentication failed");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-gray-100">
      {/* NTA Header Banner */}
      <header className="bg-[#1b365d] text-white px-6 py-3 flex items-center justify-between shadow">
        <div>
          <h1 className="text-xl font-bold tracking-wide">NATIONAL TESTING AGENCY (NTA)</h1>
          <p className="text-xs text-blue-200">Joint Entrance Examination (Main) — Computer Based Test Portal</p>
        </div>
        <span className="text-xs bg-blue-900 px-3 py-1 rounded border border-blue-400">CBT Mock System</span>
      </header>

      <div className="flex-1 flex items-center justify-center p-4">
        <form onSubmit={handleSubmit} className="bg-white border border-gray-300 shadow-md rounded w-full max-w-md overflow-hidden">
          <div className="bg-[#337ab7] text-white px-5 py-3 font-semibold">
            {isRegister ? "Candidate / Admin Registration" : "System Login"}
          </div>

          <div className="p-6 space-y-4">
            {error && <div className="bg-red-50 border border-red-400 text-red-700 text-sm px-3 py-2 rounded">{error}</div>}

            {isRegister && (
              <>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Full Name</label>
                  <input
                    type="text"
                    required
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    className="w-full border border-gray-300 rounded px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Account Role</label>
                  <select
                    value={form.role}
                    onChange={(e) => setForm({ ...form, role: e.target.value })}
                    className="w-full border border-gray-300 rounded px-3 py-2 text-sm"
                  >
                    <option value="candidate">Candidate (Take Exams)</option>
                    <option value="admin">Admin (Upload PDF & Create Tests)</option>
                  </select>
                </div>
              </>
            )}

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Email / Username</label>
              <input
                type="email"
                required
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                className="w-full border border-gray-300 rounded px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Password</label>
              <input
                type="password"
                required
                value={form.password}
                onChange={(e) => setForm({ ...form, password: e.target.value })}
                className="w-full border border-gray-300 rounded px-3 py-2 text-sm"
              />
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full bg-[#337ab7] hover:bg-[#286090] text-white font-semibold py-2 rounded text-sm"
            >
              {loading ? "Please wait..." : isRegister ? "Create Account" : "Sign In"}
            </button>

            <div className="text-center text-xs text-gray-600 pt-2">
              {isRegister ? "Already have an account? " : "Need a Candidate or Admin account? "}
              <button
                type="button"
                onClick={() => setIsRegister(!isRegister)}
                className="text-blue-700 font-semibold underline"
              >
                {isRegister ? "Sign In" : "Register here"}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}