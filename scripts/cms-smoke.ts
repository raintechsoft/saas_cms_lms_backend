import "dotenv/config";
import type { Server } from "node:http";
import { app } from "../src/app.js";

type Result = { name: string; ok: boolean; detail: string };
const results: Result[] = [];

function listen(): Promise<{ server: Server; baseUrl: string }> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("no port"));
        return;
      }
      resolve({ server, baseUrl: `http://127.0.0.1:${address.port}/api/v1` });
    });
  });
}

async function main() {
  const { server, baseUrl } = await listen();
  try {
    async function login(email: string) {
      const res = await fetch(`${baseUrl}/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantSlug: "demo-school",
          email,
          password: "ChangeMe123!",
        }),
      });
      const body = (await res.json()) as {
        data?: { accessToken: string };
        error?: { message?: string };
      };
      return { status: res.status, body };
    }

    const admin = await login("admin@demo-school.local");
    results.push({
      name: "Login admin",
      ok: admin.status === 200,
      detail: `${admin.status} ${admin.body.error?.message ?? "ok"}`,
    });

    const teacher = await login("teacher@demo-school.local");
    results.push({
      name: "Login teacher",
      ok: teacher.status === 200,
      detail: `${teacher.status} ${teacher.body.error?.message ?? "ok"}`,
    });

    if (admin.status !== 200 || !admin.body.data?.accessToken) {
      printAndExit(1);
      return;
    }

    const auth = { Authorization: `Bearer ${admin.body.data.accessToken}` };
    const gets: Array<[string, string]> = [
      ["Students setup", "/students/setup"],
      ["Students list", "/students?page=1&limit=5"],
      ["Fees setup", "/fees/setup"],
      ["Academics setup", "/academics/setup"],
      ["Attendance setup", "/attendance/setup"],
      ["Attendance leaves", "/attendance/leaves"],
      ["Attendance points scores", "/attendance/points/scores"],
      ["Exams setup", "/exams/setup"],
      ["HR setup", "/hr/setup"],
      ["Documents templates", "/documents/templates"],
      ["Reports hub", "/reports"],
      ["ERP setup", "/erp/setup"],
      ["Settings", "/settings"],
      ["Users", "/users"],
      ["Notices", "/notices"],
      ["Timetable setup", "/timetable/setup"],
      ["Homework setup", "/homework/setup"],
    ];

    for (const [name, path] of gets) {
      const res = await fetch(`${baseUrl}${path}`, { headers: auth });
      let detail = String(res.status);
      try {
        const body = (await res.json()) as { error?: { message?: string } };
        if (body.error?.message) detail += ` ${body.error.message}`;
      } catch {
        /* ignore */
      }
      results.push({ name, ok: res.status === 200, detail });
    }

    printAndExit(results.some((r) => !r.ok) ? 1 : 0);
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }
}

function printAndExit(code: number) {
  console.log("\nCMS SMOKE TEST RESULTS");
  console.log("=======================");
  let pass = 0;
  let fail = 0;
  for (const r of results) {
    console.log(`${r.ok ? "PASS" : "FAIL"} | ${r.name} | ${r.detail}`);
    if (r.ok) pass += 1;
    else fail += 1;
  }
  console.log("-----------------------");
  console.log(`Passed: ${pass}  Failed: ${fail}  Total: ${results.length}`);
  process.exit(code);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
