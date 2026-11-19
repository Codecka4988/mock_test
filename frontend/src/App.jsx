import React, { useState } from "react";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import Login from "./pages/Login.jsx";
import AdminDashboard from "./pages/AdminDashboard.jsx";
import CandidateDashboard from "./pages/CandidateDashboard.jsx";
import ExamInterface from "./pages/ExamInterface.jsx";
import ResultScorecard from "./pages/ResultScorecard.jsx";

export default function App() {
  const [user, setUser] = useState(() => {
    const saved = localStorage.getItem("nta_user");
    return saved ? JSON.parse(saved) : null;
  });

  const handleLogout = () => {
    localStorage.removeItem("nta_token");
    localStorage.removeItem("nta_user");
    setUser(null);
  };

  if (!user) {
    return <Login onAuthSuccess={setUser} />;
  }

  return (
    <BrowserRouter>
      <Routes>
        {user.role === "admin" ? (
          <>
            <Route path="/" element={<AdminDashboard user={user} onLogout={handleLogout} />} />
            <Route path="*" element={<Navigate to="/" />} />
          </>
        ) : (
          <>
            <Route path="/" element={<CandidateDashboard user={user} onLogout={handleLogout} />} />
            <Route path="/exam/:testId" element={<ExamInterface user={user} />} />
            <Route path="/result/:attemptId" element={<ResultScorecard user={user} />} />
            <Route path="*" element={<Navigate to="/" />} />
          </>
        )}
      </Routes>
    </BrowserRouter>
  );
}