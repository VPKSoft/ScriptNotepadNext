// Runs the release build with the feasibility test a few times and prints a summary. Removed after phase 0.
// Usage: node scripts/run-feasibility.mjs [runs]

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const MAX_RUNS = 10;
const TIMEOUT_MS = 180_000;
const runs = Math.min(Math.max(Number.parseInt(process.argv[2] ?? "3", 10) || 3, 1), MAX_RUNS);

const root = path.join(import.meta.dirname, "..");
const extension = process.platform === "win32" ? ".exe" : "";
const executable = path.join(root, "target", "release", `script_notepad_next${extension}`);
const output = path.join(root, "target", "feasibility");
mkdirSync(output, { recursive: true });

const reports = [];
for (let run = 1; run <= runs; run++) {
    const report = path.join(output, `${process.platform}-${run}.json`);
    rmSync(report, { force: true });

    const child = spawn(executable, { env: { ...process.env, FEASIBILITY_REPORT: report }, stdio: "inherit" });
    let ended;
    child.on("error", error => {
        ended = error.message;
    });
    child.on("exit", (code, signal) => {
        ended ??= `exit code ${code ?? signal}`;
    });

    const deadline = Date.now() + TIMEOUT_MS;
    while (!existsSync(report) && ended === undefined && Date.now() < deadline) {
        await sleep(250);
    }
    if (ended === undefined) {
        child.kill();
    }
    if (!existsSync(report)) {
        console.error(`Run ${run} gave no report: ${ended ?? "timeout"}`);
        process.exit(1);
    }
    reports.push(JSON.parse(readFileSync(report, "utf8")));
    await sleep(1000);
}

const failures = [];
for (const name of new Set(reports.flat().map(row => row.name))) {
    const rows = reports.flatMap(report => report.filter(row => row.name === name));
    const numbers = rows.map(row => row.value).filter(value => typeof value === "number");
    numbers.sort((a, b) => a - b);
    const result =
        numbers.length > 0
            ? `${numbers[Math.floor(numbers.length / 2)]} ${rows[0].unit} (${numbers[0]} - ${numbers.at(-1)})`
            : [...new Set(rows.map(row => row.value))].join(" | ");
    console.log(`${name.padEnd(50)} ${result}`);
    if (/FAILED|DIFFERENT|blocked$|not started|no output/.test(result)) {
        failures.push(name);
    }
}
if (failures.length > 0) {
    console.error(`\nFailed: ${failures.join(", ")}`);
    process.exit(1);
}
