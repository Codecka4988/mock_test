import mongoose from "mongoose";

const UserSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true },
    role: { type: String, enum: ["admin", "candidate"], default: "candidate" },
    rollNumber: { type: String, default: () => `JEE${Math.floor(10000000 + Math.random() * 90000000)}` }
  },
  { timestamps: true }
);

export default mongoose.model("User", UserSchema);