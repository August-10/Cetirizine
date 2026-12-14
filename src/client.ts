import QRCode from "qrcode";
import { validateQuiz, type Quiz, type Question, type Snapshot, type Standing } from "./game";
import { exportCsv, importFile } from "./import";

interface Session {
  code: string;
  token: string;
  role: "host" | "player";
}

const app = document.querySelector<HTMLElement>("#app")!;
const notice = document.querySelector<HTMLElement>("#notice")!;
let session: Session | null = null;
let hostLogin = sessionStorage.getItem("quizbeam-login") ?? "";
let draft: Quiz = { title: "", questions: [blankQuestion()] };
let current: Snapshot | null = null;
let view = 0;
let pollTimer: ReturnType<typeof setTimeout> | undefined;
let lastState = "";
let clockOffset = 0;
let inFlight = false;
let connectionFailed = false;

function blankQuestion(): Question {
  return { text: "", options: ["", "", "", ""], correct: 0, seconds: 30 };
}

function escape(value: string | number): string {
  return String(value).replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[c]!);
}

function message(error: unknown): void {
  notice.textContent = error instanceof Error ? error.message : String(error);
  notice.hidden = false;
}

function clearMessage(): void {
  notice.hidden = true;
}

async function api<T>(path: string, method = "GET", data?: unknown, token?: string): Promise<T> {
  const response = await fetch(path, {
    method,
    headers: { ...(data === undefined ? {} : { "Content-Type": "application/json" }), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  });
  const result: unknown = await response.json();
  if (!response.ok) {
    const detail = typeof result === "object" && result !== null && "error" in result ? String(result.error) : `Request failed (${response.status}).`;
    throw new Error(detail);
  }
  return result as T;
}

function startView(): number {
  view++;
  clearTimeout(pollTimer);
  lastState = "";
  current = null;
  connectionFailed = false;
  clearMessage();
  return view;
}

function listen(selector: string, callback: (event: Event) => void | Promise<void>, event = "click"): void {
  app.querySelector(selector)?.addEventListener(event, e => {
    void Promise.resolve(callback(e)).catch(message);
  });
}

async function busy(button: HTMLButtonElement, action: () => Promise<void>): Promise<void> {
  if (inFlight) return;
  inFlight = true;
  button.disabled = true;
  clearMessage();
  try {
    await action();
  } finally {
    inFlight = false;
    if (button.isConnected) button.disabled = false;
  }
}

function home(): void {
  startView();
  const code = new URL(location.href).searchParams.get("room") ?? "";
  app.innerHTML = `
    <section class="hero">
      <div>
        <div class="eyebrow">A little competition. A lot of fun.</div>
        <h1>Great minds.<br>One room.<br><em>Game on.</em></h1>
        <p>Turn your questions into a live quiz. Bring your people together, play along, and see who takes the top spot.</p>
        <div class="chips"><span class="chip">Live multiplayer</span><span class="chip">Join with a QR code</span><span class="chip">Top 5 leaderboard</span></div>
      </div>
      <section class="card join-card">
        <h2>You're invited.</h2>
        <p class="small">Got a game code? Your next challenge starts here.</p>
        <form id="join-form">
          <label for="code">GAME CODE</label>
          <input id="code" class="code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" placeholder="000000" value="${escape(code)}" required autocomplete="off">
          <label for="nickname">YOUR NICKNAME</label>
          <input id="nickname" placeholder="What should we call you?" maxlength="30" required autocomplete="nickname">
          <button class="full" type="submit">Join the game &rarr;</button>
        </form>
        <div class="divider"></div>
        <div class="actions"><span class="small muted">Running the show?</span><button id="host-button" class="link-button">Host a quiz &rarr;</button></div>
      </section>
    </section>
    <section class="steps">
      <div class="step"><b>01</b><div><h3>Make it yours</h3><p>Add your questions and choose the right answers.</p></div></div>
      <div class="step"><b>02</b><div><h3>Gather your crew</h3><p>Share a code or scan the QR. No account needed.</p></div></div>
      <div class="step"><b>03</b><div><h3>Crown the champions</h3><p>Every correct answer counts. Meet your top five.</p></div></div>
    </section>`;
  listen("#host-button", () => hostLogin ? editor() : login());
  listen("#join-form", async e => {
    e.preventDefault();
    const button = app.querySelector<HTMLButtonElement>("#join-form button")!;
    const room = app.querySelector<HTMLInputElement>("#code")!.value.trim();
    const name = app.querySelector<HTMLInputElement>("#nickname")!.value.trim();
    const generation = view;
    await busy(button, async () => {
      const result = await api<{ token: string; state: Snapshot }>(`/api/rooms/${room}/join`, "POST", { name });
      if (view !== generation) return;
      saveSession({ code: room, token: result.token, role: "player" });
      enterRoom(result.state);
    });
  }, "submit");
}

function login(): void {
  startView();
  app.innerHTML = `
    <section class="card narrow"><div class="eyebrow">For the quizmaster</div><h2>Take the stage.</h2>
      <p class="small">Sign in with your host password to create a quiz.</p>
      <form id="login-form"><label for="password">HOST PASSWORD</label>
        <input id="password" type="password" required autocomplete="current-password">
        <button type="submit" class="full">Unlock the host studio &rarr;</button>
      </form>
    </section>`;
  listen("#login-form", async e => {
    e.preventDefault();
    const password = app.querySelector<HTMLInputElement>("#password")!.value;
    const generation = view;
    await busy(app.querySelector<HTMLButtonElement>("button")!, async () => {
      const result = await api<{ token: string }>("/api/login", "POST", { password });
      if (view !== generation) return;
      hostLogin = result.token;
      sessionStorage.setItem("quizbeam-login", hostLogin);
      editor();
    });
  }, "submit");
}

function readDraft(): void {
  const saved = localStorage.getItem("quizbeam-draft");
  if (!saved) return;
  try {
    const value: unknown = JSON.parse(saved);
    draft = validateQuiz(value);
  } catch {
    message(new Error("Your saved draft could not be loaded. You can create a new quiz."));
  }
}

function captureDraft(): void {
  draft.title = app.querySelector<HTMLInputElement>("#quiz-title")!.value;
  draft.questions = [...app.querySelectorAll<HTMLElement>(".editor-question")].map(card => ({
    text: card.querySelector<HTMLTextAreaElement>("textarea")!.value,
    options: [...card.querySelectorAll<HTMLInputElement>(".option-input")].map(input => input.value),
    correct: Number(card.querySelector<HTMLSelectElement>(".correct-select")!.value),
    seconds: Number(card.querySelector<HTMLInputElement>(".seconds-input")!.value),
  }));
}

function editor(load = true): void {
  startView();
  if (load) readDraft();
  app.innerHTML = `
    <div class="page-heading"><div><div class="eyebrow">Host studio</div><h1>Your quiz. Your rules.</h1><p class="small">1,000 points per correct answer. No speed bonus.</p></div>
      <div class="actions"><button id="export-questions" class="ghost">Export CSV</button><button id="save-draft" class="ghost">Save draft</button><button id="launch">Open the lobby &rarr;</button></div>
    </div>
    <section class="card"><label for="quiz-title">QUIZ TITLE</label><input id="quiz-title" maxlength="100" placeholder="e.g. Friday team trivia" value="${escape(draft.title)}">
      <p class="help">Build 1-50 multiple-choice questions. Your saved draft stays in this browser, not in a shared quiz library.</p>
      <p class="help">Export CSV to keep an editable backup you can import later. Exports include correct answers; keep them for the host.</p>
      <div class="divider"></div>
      <h3>Import your questions</h3>
      <p class="help">Use a CSV or Excel .xlsx file (up to 2 MB). Excel imports the first worksheet. Files are read locally in your browser.</p>
      <p class="help"><a href="/quiz-import-template.csv" download>Download a template with five test questions</a>. Set correct_answer to A-D or the exact answer text. Blank seconds uses 30.</p>
      <label for="import-file">QUESTION FILE</label><input id="import-file" type="file" accept=".csv,.xlsx">
      <label for="import-mode">IMPORT MODE</label><select id="import-mode"><option value="append">Add to existing questions</option><option value="replace">Replace existing questions</option></select>
      <button id="import-questions" class="ghost full">Import questions</button>
    </section>
    <div id="question-list">${draft.questions.map((q, i) => `
      <section class="card editor-question">
        <div class="question-head"><h3>Question ${i + 1}</h3><button class="ghost danger remove-question" data-index="${i}" ${draft.questions.length === 1 ? "disabled" : ""}>Remove</button></div>
        <label for="q-${i}">QUESTION</label><textarea id="q-${i}" maxlength="500" placeholder="What would you like to ask?">${escape(q.text)}</textarea>
        <div class="options-editor">${q.options.map((option, j) => `
          <div class="option-edit"><label for="q-${i}-o-${j}">OPTION ${String.fromCharCode(65 + j)}</label><input class="option-input" id="q-${i}-o-${j}" maxlength="200" value="${escape(option)}" placeholder="Answer option"></div>`).join("")}
        </div>
        <div class="settings"><div><label for="correct-${i}">CORRECT ANSWER</label><select id="correct-${i}" class="correct-select">${q.options.map((_, j) => `<option value="${j}" ${q.correct === j ? "selected" : ""}>Option ${String.fromCharCode(65 + j)}</option>`).join("")}</select></div>
          <div><label for="seconds-${i}">TIME LIMIT (SECONDS)</label><input id="seconds-${i}" class="seconds-input" type="number" min="5" max="120" step="1" value="${q.seconds}"></div>
        </div>
      </section>`).join("")}</div>
    <button id="add-question" class="ghost full" ${draft.questions.length >= 50 ? "disabled" : ""}>+ Add a question</button>`;
  listen("#add-question", () => { captureDraft(); draft.questions.push(blankQuestion()); editor(false); });
  listen("#import-questions", async () => {
    const file = app.querySelector<HTMLInputElement>("#import-file")!.files?.[0];
    if (!file) throw new Error("Choose a question file to import.");
    const mode = app.querySelector<HTMLSelectElement>("#import-mode")!.value;
    const generation = view;
    await busy(app.querySelector<HTMLButtonElement>("#import-questions")!, async () => {
      const imported = await importFile(file);
      if (view !== generation) return;
      captureDraft();
      const existing = draft.questions.length === 1 && !draft.questions[0]!.text.trim() &&
        draft.questions[0]!.options.every(option => !option.trim()) ? [] : draft.questions;
      if (mode === "replace" && existing.length && !confirm(`Replace all ${existing.length} existing questions with ${imported.length} imported questions?`)) return;
      const questions = mode === "replace" ? imported : [...existing, ...imported];
      if (questions.length > 50) throw new Error("A quiz can have at most 50 questions. Choose replace mode or import fewer questions.");
      draft = { title: draft.title.trim() ? draft.title : file.name.replace(/\.(csv|xlsx)$/i, "").slice(0, 100), questions };
      editor(false);
      message(`Imported ${imported.length} questions. Review them, then save your draft or open the lobby.`);
    });
  });
  app.querySelectorAll<HTMLButtonElement>(".remove-question").forEach(button => button.addEventListener("click", () => {
    captureDraft();
    draft.questions.splice(Number(button.dataset.index), 1);
    editor(false);
  }));
  listen("#save-draft", () => {
    captureDraft();
    const validated = validateQuiz(draft);
    localStorage.setItem("quizbeam-draft", JSON.stringify(validated));
    message("Draft saved in this browser.");
  });
  listen("#export-questions", () => {
    captureDraft();
    const csv = exportCsv(draft);
    const filename = `${draft.title.trim().replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")}.csv`;
    downloadCsv(`\uFEFF${csv}`, filename);
    message("CSV download started. You can import this file again in the host studio.");
  });
  listen("#launch", async () => {
    captureDraft();
    const quiz = validateQuiz(draft);
    localStorage.setItem("quizbeam-draft", JSON.stringify(quiz));
    const generation = view;
    await busy(app.querySelector<HTMLButtonElement>("#launch")!, async () => {
      try {
        const result = await api<{ code: string; token: string }>("/api/rooms", "POST", { quiz }, hostLogin);
        if (view !== generation) return;
        saveSession({ ...result, role: "host" });
        enterRoom();
      } catch (error) {
        if (error instanceof Error && error.message.includes("sign in")) {
          hostLogin = "";
          sessionStorage.removeItem("quizbeam-login");
          login();
        }
        throw error;
      }
    });
  });
}

function saveSession(value: Session): void {
  session = value;
  sessionStorage.setItem("quizbeam-session", JSON.stringify(value));
}

function leaderboard(entries: Standing[], mine?: string): string {
  return `<ol class="leaderboard">${entries.map(p => `
    <li><span class="rank">${p.rank}</span><span class="player-name">${escape(p.name)}${p.id === mine ? ' <span class="small muted">(you)</span>' : ""}</span><span class="score">${p.score.toLocaleString()}</span></li>
  `).join("")}</ol>`;
}

function enterRoom(initial?: Snapshot): void {
  const generation = startView();
  app.innerHTML = `<section class="card center"><h2>Connecting to your game...</h2></section>`;
  if (initial) update(initial);
  void poll(generation);
}

async function poll(generation: number): Promise<void> {
  if (!session || view !== generation) return;
  const active = session;
  try {
    const state = await api<Snapshot>(`/api/rooms/${active.code}/state`, "GET", undefined, active.token);
    if (view !== generation) return;
    if (connectionFailed) clearMessage();
    connectionFailed = false;
    update(state);
  } catch (error) {
    if (view !== generation) return;
    connectionFailed = true;
    message(error);
  }
  if (view === generation) pollTimer = setTimeout(() => { void poll(generation); }, 1000);
}

function update(state: Snapshot): void {
  current = state;
  clockOffset = state.serverTime - Date.now();
  const fingerprint = JSON.stringify({ ...state, serverTime: 0 });
  if (fingerprint === lastState) return;
  lastState = fingerprint;
  renderRoom(state);
}

function joinUrl(code: string): string {
  const url = new URL(location.origin);
  url.searchParams.set("room", code);
  return url.toString();
}

function renderRoom(state: Snapshot): void {
  const isHost = session?.role === "host";
  if (state.phase === "finished") {
    app.innerHTML = `<section class="results">
      <div class="center"><div class="eyebrow">That's a wrap</div><h1 class="podium-title">Meet your <em>top five.</em></h1><p>${escape(state.title)} &middot; ${state.playerCount} players</p></div>
      <section class="card">${leaderboard(state.topFive, state.me?.id)}
        <p class="help">Tied scores share a rank. Join order keeps the display stable; the top five displays at most five players.</p>
        ${state.me ? `<div class="feedback">You scored ${state.me.score.toLocaleString()} points &middot; Rank ${state.leaderboard.find(p => p.id === state.me!.id)?.rank ?? "-"}</div>` : ""}
        <div class="actions"><button id="download-results" class="ghost">Download all results</button><button id="play-again">${isHost ? "Create another game" : "Back to home"} &rarr;</button></div>
      </section></section>`;
    listen("#download-results", () => downloadResults(state));
    listen("#play-again", () => { leaveRoom(); if (isHost) editor(); else home(); });
    return;
  }
  if (state.phase === "lobby") {
    app.innerHTML = `
      <div class="page-heading"><div><div class="eyebrow">The room is open</div><h1>${escape(state.title)}</h1><p class="small">${isHost ? "Put this screen up. Let your players find their way in." : `You're in, ${escape(state.me?.name ?? "")}! The host will start shortly.`}</p></div><span class="pill"><span class="status-dot"></span>LIVE LOBBY</span></div>
      <div class="room-layout"><section class="card"><div class="live-head"><h3>Your crew</h3><span class="pill">${state.playerCount} / 200 players</span></div>
        ${state.playerCount ? `<div class="players">${state.players.map(p => `<span class="player-chip">${escape(p.name)}</span>`).join("")}</div>` : `<div class="empty">Waiting for the first brave mind to join...</div>`}
        <div class="divider"></div><p class="small">${state.totalQuestions} questions &middot; 1,000 points per correct answer</p>
        ${isHost ? `<button id="advance" class="full" ${state.playerCount === 0 ? "disabled" : ""}>Everybody ready? Start quiz &rarr;</button>` : `<div class="feedback">Stay on this page. Your answers will appear here.</div>`}
      </section><section class="card center"><span class="small muted">JOIN AT ${escape(location.host)}</span><div class="room-code">${state.code}</div>
        <canvas id="qr" class="qr" aria-label="Scan to join this game"></canvas>
        <p class="small">Scan to join. No downloads needed.</p><p class="join-url">${escape(joinUrl(state.code))}</p><button id="copy-link" class="ghost full">Copy invite link</button>
      </section></div>`;
    const canvas = app.querySelector<HTMLCanvasElement>("#qr")!;
    void QRCode.toCanvas(canvas, joinUrl(state.code), { width: 240, margin: 2, errorCorrectionLevel: "M" }).catch(message);
    listen("#copy-link", async () => { await navigator.clipboard.writeText(joinUrl(state.code)); message("Invite link copied."); });
    bindAdvance();
    return;
  }
  const q = state.question!;
  const revealed = state.phase === "reveal";
  const submitted = state.me?.answer !== null;
  app.innerHTML = `
    <div class="live-head"><span class="eyebrow">${escape(state.title)}</span><span class="pill">QUESTION ${state.questionNumber} / ${state.totalQuestions}</span><span id="timer" class="timer">${revealed ? "Round over" : ""}</span></div>
    <div class="room-layout"><section class="card">
      <h2 class="question-text">${escape(q.text)}</h2>
      <div class="answers">${q.options.map((option, i) => `
        <button class="answer ${state.me?.answer === i ? "selected" : ""} ${revealed && q.correct === i ? "correct" : ""}" data-choice="${i}"
          ${isHost || revealed || submitted ? "disabled" : ""}><span class="answer-letter">${String.fromCharCode(65 + i)}</span><span>${escape(option)}${revealed && q.correct === i ? " (correct)" : ""}</span></button>`).join("")}</div>
      ${revealed && state.me ? `<div class="feedback ${state.me.answer !== q.correct ? "wrong" : ""}">${state.me.answer === q.correct ? "That's right! +1,000 points." : state.me.answer === null ? "No answer this round. Try the next one!" : "Not this time. The correct answer is highlighted."}</div>` : !isHost && submitted ? `<div class="feedback">Answer locked in. Waiting for the reveal...</div>` : ""}
      <div class="divider"></div><div class="actions"><span class="small muted">${state.answeredCount} / ${state.playerCount} answers locked in</span>
        ${isHost ? `<button id="advance">${revealed ? state.questionNumber === state.totalQuestions ? "Show the top five &rarr;" : "Next question &rarr;" : "Close answers & reveal"}</button>` : ""}</div>
      <p class="help">${revealed ? "The host controls when the next round begins." : "Answers reveal when everyone answers, the timer ends, or the host closes the round."}</p>
    </section><aside class="card"><h3>Leaderboard</h3>${leaderboard(state.leaderboard.slice(0, 5), state.me?.id)}<p class="help">Correct answers only. No speed bonus.</p>${state.me ? `<div class="divider"></div><span class="small muted">YOUR SCORE</span><div class="count">${state.me.score.toLocaleString()}</div>` : ""}</aside></div>`;
  tick();
  bindAdvance();
  app.querySelectorAll<HTMLButtonElement>(".answer").forEach(button => button.addEventListener("click", () => {
    void busy(button, async () => {
      if (!session) return;
      const active = session;
      const generation = view;
      const result = await api<Snapshot>(`/api/rooms/${active.code}/answer`, "POST", { index: state.questionNumber - 1, choice: Number(button.dataset.choice) }, active.token);
      if (generation === view) update(result);
    }).catch(message);
  }));
}

function bindAdvance(): void {
  listen("#advance", async () => {
    await busy(app.querySelector<HTMLButtonElement>("#advance")!, async () => {
      if (!session) return;
      const active = session;
      const generation = view;
      if (!current) throw new Error("Wait for the game to connect before advancing.");
      const result = await api<Snapshot>(`/api/rooms/${active.code}/advance`, "POST", {
        index: current.questionNumber - 1, phase: current.phase,
      }, active.token);
      if (generation === view) update(result);
    });
  });
}

function tick(): void {
  const timer = app.querySelector<HTMLElement>("#timer");
  if (!timer || current?.phase !== "question" || current.deadline === null) return;
  const seconds = Math.max(0, Math.ceil((current.deadline - Date.now() - clockOffset) / 1000));
  timer.textContent = `${seconds}s`;
  if (seconds === 0) {
    app.querySelectorAll<HTMLButtonElement>(".answer").forEach(button => { button.disabled = true; });
  }
}

function downloadResults(state: Snapshot): void {
  const csvCell = (value: string | number) => {
    const text = String(value);
    const safe = /^[=+\-@\t\r\n]/.test(text) ? `'${text}` : text;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  const rows = [["Rank", "Nickname", "Points"], ...state.leaderboard.map(p => [p.rank, p.name, p.score])];
  downloadCsv(rows.map(row => row.map(csvCell).join(",")).join("\r\n"), `quizbeam-${state.code}-results.csv`);
}

function downloadCsv(csv: string, filename: string): void {
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function leaveRoom(): void {
  session = null;
  sessionStorage.removeItem("quizbeam-session");
  history.replaceState(null, "", location.pathname);
}

document.querySelector("#home-button")!.addEventListener("click", () => {
  if (session && !confirm("Leave this screen? You can return to your game by reloading this tab.")) return;
  home();
});

setInterval(tick, 250);
const saved = sessionStorage.getItem("quizbeam-session");
if (saved) {
  try {
    const value: unknown = JSON.parse(saved);
    if (typeof value !== "object" || value === null || !("code" in value) || !("token" in value) || !("role" in value) ||
        typeof value.code !== "string" || !/^\d{6}$/.test(value.code) || typeof value.token !== "string" ||
        (value.role !== "host" && value.role !== "player")) throw new Error("Invalid stored game session.");
    session = { code: value.code, token: value.token, role: value.role };
    enterRoom();
  } catch (error) {
    sessionStorage.removeItem("quizbeam-session");
    home();
    message(error);
  }
} else {
  home();
}
