import "dotenv/config";
import dns from "node:dns";
dns.setServers(["8.8.8.8", "8.8.4.4"]);

import express from "express";
import mongoose from "mongoose";
import cors from "cors";
import fs from "fs";

import authRoutes from "./routes/auth.js";
import adminRoutes from "./routes/admin.js";
import examRoutes from "./routes/exam.js";

if (!fs.existsSync("uploads")) {
  fs.mkdirSync("uploads",{ recursive: true });
}

const app = express();
app.use(cors({ origin: process.env.CLIENT_URL || "*" }))
app.use(express.json({ limit: "20mb" }));

app.use("/api/auth", authRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/exam", examRoutes);

const PORT = process.env.PORT || 5000;

mongoose
  .connect(process.env.MONGO_URI)
  .then(() => {
    console.log("MongoDB connected");
    app.listen(PORT, () => console.log(`NTA JEE CBT Server running on http://localhost:${PORT}`));
  })
  .catch((err) => console.error("MongoDB connection error:", err));