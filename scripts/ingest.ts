// Indexes campus datasets into Meilisearch.
// Exits non-zero on any module failure.
import { dataStore } from "../src/server/data";
import { runIngest, type IngestProgress } from "../src/server/ingest";
import { modules } from "../src/server/modules";
import { getAdminSearch } from "../src/server/search";

let frame = 0;
const spinner = ["|", "/", "-", "\\"];
let currentPosition = 0;
let currentTotal = 0;
let currentIndex = "";
let currentStage = "preparing";

function renderCurrentLine() {
  if (!process.stdout.isTTY || !currentIndex || currentStage === "complete") return;

  const completed = Math.max(currentPosition - 1, 0);
  const activity = `${spinner[frame]} `;
  process.stdout.write(
    `\r\x1b[2K${activity}${progressBar(completed, currentTotal)} ${currentPosition}/${currentTotal} ${currentIndex}: ${currentStage}`,
  );
}

function writeAroundProgress(write: () => void) {
  if (!process.stdout.isTTY) {
    write();
    return;
  }

  process.stdout.write("\r\x1b[2K");
  write();
  if (currentStage !== "complete") renderCurrentLine();
}

function progressBar(completed: number, total: number) {
  const width = 20;
  const filled = total === 0 ? width : Math.floor((completed / total) * width);
  return `${"█".repeat(filled)}${"░".repeat(width - filled)}`;
}

function renderProgress(progress: IngestProgress) {
  if (!process.stdout.isTTY) return;

  if (progress.type === "index-start") {
    currentPosition = progress.position;
    currentTotal = progress.total;
    currentIndex = progress.index;
    currentStage = "preparing";
  } else if (progress.type === "documents") {
    currentStage = `indexed ${progress.count} docs`;
  } else if (progress.type === "index-complete") {
    currentStage = "complete";
    process.stdout.write("\r\x1b[2K");
    return;
  } else {
    currentStage = "failed";
  }
  renderCurrentLine();
}

async function ingest() {
  if (process.argv.length > 2) throw new Error("Ingest does not accept arguments");
  const spinnerTimer = process.stdout.isTTY
    ? setInterval(() => {
        frame = (frame + 1) % spinner.length;
      }, 250)
    : undefined;
  const renderTimer = process.stdout.isTTY ? setInterval(renderCurrentLine, 100) : undefined;
  try {
    await runIngest(modules, getAdminSearch(), dataStore(), {
      onProgress: renderProgress,
      onLog: (message) => writeAroundProgress(() => console.log(message)),
      onError: (message) => writeAroundProgress(() => console.error(message)),
    });
  } finally {
    if (spinnerTimer) clearInterval(spinnerTimer);
    if (renderTimer) clearInterval(renderTimer);
  }
}

ingest()
  .then(() => writeAroundProgress(() => console.log("Ingest complete.")))
  .catch((e) => {
    writeAroundProgress(() => console.error("Ingest failed:", e));
    process.exit(1);
  });
