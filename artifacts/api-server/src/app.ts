import express, { type Express } from "express";
import cors from "cors";
import router from "./routes/index.js";

const app: Express = express();

app.use(
  cors({
    origin: [
      "https://sync-proof.vercel.app",
      "https://reconciliation-olmyq.vercel.app",
      "http://localhost:5000",
    ],
    credentials: true,
  }),
);

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use("/api", router);

export default app;
