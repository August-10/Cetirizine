export interface Question {
  text: string;
  options: string[];
  correct: number;
  seconds: number;
}

export interface Quiz {
  title: string;
  questions: Question[];
}

export interface Player {
  id: string;
  token: string;
  name: string;
  joinedAt: number;
  score: number;
  answers: Record<string, number>;
}

export interface Room {
  code: string;
  hostToken: string;
  quiz: Quiz;
  phase: "lobby" | "question" | "reveal" | "finished";
  index: number;
  deadline: number | null;
  expiresAt: number;
  players: Player[];
}

export interface Standing {
  id: string;
  name: string;
  score: number;
  rank: number;
}

export interface Snapshot {
  code: string;
  title: string;
  phase: Room["phase"];
  questionNumber: number;
  totalQuestions: number;
  deadline: number | null;
  serverTime: number;
  playerCount: number;
  answeredCount: number;
  players: { id: string; name: string }[];
  question: Omit<Question, "correct"> & { correct?: number } | null;
  leaderboard: Standing[];
  topFive: Standing[];
  me: { id: string; name: string; score: number; answer: number | null } | null;
}

export class GameError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function validateQuiz(value: unknown): Quiz {
  if (!object(value) || typeof value.title !== "string" ||
      !value.title.trim() || value.title.trim().length > 100 ||
      !Array.isArray(value.questions) || value.questions.length < 1 || value.questions.length > 50) {
    throw new GameError("Provide a title (1-100 characters) and 1-50 questions.");
  }
  const questions = value.questions.map((q: unknown) => {
    if (!object(q) || typeof q.text !== "string" || !q.text.trim() || q.text.length > 500 ||
        !Array.isArray(q.options) || q.options.length < 2 || q.options.length > 4 ||
        !q.options.every((o: unknown) => typeof o === "string" && o.trim().length > 0 && o.length <= 200) ||
        typeof q.correct !== "number" || !Number.isInteger(q.correct) || q.correct < 0 || q.correct >= q.options.length ||
        typeof q.seconds !== "number" || !Number.isInteger(q.seconds) || q.seconds < 5 || q.seconds > 120) {
      throw new GameError("Each question needs text, 2-4 options, a correct answer, and a 5-120 second timer.");
    }
    const options = q.options.map((o: string) => o.trim());
    if (new Set(options.map(o => o.toLowerCase())).size !== options.length) {
      throw new GameError("Answer options must be distinct.");
    }
    return { text: q.text.trim(), options, correct: q.correct, seconds: q.seconds };
  });
  return { title: value.title.trim(), questions };
}

export function join(room: Room, name: unknown, now: number): Player {
  if (room.phase !== "lobby") throw new GameError("This quiz has already started.", 409);
  if (typeof name !== "string" || !name.trim() || name.trim().length > 30) {
    throw new GameError("Enter a nickname of 1-30 characters.");
  }
  if (room.players.length >= 200) throw new GameError("This room is full (200 players).", 409);
  if (room.players.some(p => p.name.toLowerCase() === name.trim().toLowerCase())) {
    throw new GameError("That nickname is taken. Choose another.", 409);
  }
  const player: Player = {
    id: crypto.randomUUID(), token: crypto.randomUUID(), name: name.trim(),
    joinedAt: now, score: 0, answers: {},
  };
  room.players.push(player);
  return player;
}

export function reveal(room: Room): void {
  if (room.phase !== "question") return;
  const question = room.quiz.questions[room.index]!;
  for (const player of room.players) {
    if (player.answers[String(room.index)] === question.correct) player.score += 1000;
  }
  room.phase = "reveal";
  room.deadline = null;
}

export function expireQuestion(room: Room, now: number): boolean {
  if (room.phase === "question" && room.deadline !== null && now >= room.deadline) {
    reveal(room);
    return true;
  }
  return false;
}

export function advance(room: Room, now: number): void {
  if (room.phase === "finished") throw new GameError("This quiz is finished.", 409);
  if (room.phase === "question") {
    reveal(room);
    return;
  }
  if (room.phase === "lobby" && room.players.length === 0) {
    throw new GameError("Wait for at least one player to join.", 409);
  }
  if (room.index + 1 >= room.quiz.questions.length) {
    room.phase = "finished";
    room.deadline = null;
    return;
  }
  room.index++;
  room.phase = "question";
  room.deadline = now + room.quiz.questions[room.index]!.seconds * 1000;
}

export function answer(room: Room, player: Player, index: unknown, choice: unknown, now: number): void {
  if (room.phase !== "question" || room.deadline === null || now >= room.deadline) {
    throw new GameError("Answers are closed for this question.", 409);
  }
  if (index !== room.index) throw new GameError("The question has changed. Refresh and try again.", 409);
  const question = room.quiz.questions[room.index]!;
  if (typeof choice !== "number" || !Number.isInteger(choice) || choice < 0 || choice >= question.options.length) {
    throw new GameError("Choose a valid answer.");
  }
  if (player.answers[String(room.index)] !== undefined) {
    throw new GameError("Your answer is already locked in.", 409);
  }
  player.answers[String(room.index)] = choice;
  if (room.players.every(p => p.answers[String(room.index)] !== undefined)) reveal(room);
}

export function standings(room: Room): Standing[] {
  const sorted = [...room.players].sort((a, b) =>
    b.score - a.score || a.joinedAt - b.joinedAt || a.id.localeCompare(b.id));
  return sorted.map((p, i) => ({
    id: p.id, name: p.name, score: p.score,
    rank: sorted.findIndex(other => other.score === p.score) + 1,
  }));
}

export function snapshot(room: Room, player: Player | null, now: number): Snapshot {
  const q = room.index >= 0 ? room.quiz.questions[room.index]! : null;
  const showCorrect = room.phase === "reveal" || room.phase === "finished";
  const leaderboard = standings(room);
  return {
    code: room.code, title: room.quiz.title, phase: room.phase,
    questionNumber: room.index + 1, totalQuestions: room.quiz.questions.length,
    deadline: room.deadline, serverTime: now,
    playerCount: room.players.length,
    answeredCount: room.players.filter(p => p.answers[String(room.index)] !== undefined).length,
    players: room.players.map(p => ({ id: p.id, name: p.name })),
    question: q ? { text: q.text, options: q.options, seconds: q.seconds, ...(showCorrect ? { correct: q.correct } : {}) } : null,
    leaderboard, topFive: leaderboard.slice(0, 5),
    me: player ? {
      id: player.id, name: player.name, score: player.score,
      answer: player.answers[String(room.index)] ?? null,
    } : null,
  };
}
