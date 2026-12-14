import { describe, expect, it } from "vitest";
import { advance, answer, expireQuestion, join, snapshot, standings, validateQuiz, type Room } from "./game";

function room(): Room {
  return {
    code: "123456", hostToken: "host-secret", phase: "lobby", index: -1,
    deadline: null, expiresAt: 1000000, players: [],
    quiz: { title: "Trivia", questions: [
      { text: "Capital of France?", options: ["Paris", "Rome"], correct: 0, seconds: 30 },
      { text: "2 + 2?", options: ["3", "4"], correct: 1, seconds: 10 },
    ] },
  };
}

describe("live quiz", () => {
  it("validates quiz content and rejects invalid options and timer limits", () => {
    const quiz = room().quiz;
    expect(validateQuiz(quiz)).toEqual(quiz);
    expect(() => validateQuiz({ ...quiz, questions: [] })).toThrow();
    expect(() => validateQuiz({ ...quiz, questions: [{ ...quiz.questions[0], correct: 2 }] })).toThrow();
    expect(() => validateQuiz({ ...quiz, questions: [{ ...quiz.questions[0], seconds: 4 }] })).toThrow();
    expect(() => validateQuiz({ ...quiz, questions: [{ ...quiz.questions[0], options: ["Paris", " paris "] }] })).toThrow("distinct");
  });

  it("only allows joining in the lobby with unique nicknames", () => {
    const r = room();
    const p = join(r, " Alice ", 0);
    expect(p.name).toBe("Alice");
    expect(() => join(r, "alice", 1)).toThrow("taken");
    expect(() => join(r, " ", 1)).toThrow("nickname");
    advance(r, 0);
    expect(() => join(r, "Bob", 1)).toThrow("already started");
  });

  it("keeps correct answers, tokens, and future questions private until reveal", () => {
    const r = room();
    const p = join(r, "Alice", 0);
    expect(snapshot(r, p, 0).question).toBeNull();
    advance(r, 0);
    const state = snapshot(r, p, 1);
    expect(state.question).not.toHaveProperty("correct");
    const serialized = JSON.stringify(state);
    expect(serialized).not.toContain("host-secret");
    expect(serialized).not.toContain(p.token);
    expect(serialized).not.toContain("2 + 2");
    advance(r, 2);
    expect(snapshot(r, p, 2).question?.correct).toBe(0);
  });

  it("locks one answer per question and rejects stale and late submissions", () => {
    const r = room();
    const a = join(r, "Alice", 0);
    join(r, "Bob", 1);
    advance(r, 100);
    expect(() => answer(r, a, 1, 0, 101)).toThrow("changed");
    expect(() => answer(r, a, 0, 2, 101)).toThrow("valid");
    answer(r, a, 0, 0, 101);
    expect(() => answer(r, a, 0, 1, 102)).toThrow("already locked");
    expect(() => answer(r, r.players[1]!, 0, 0, 30100)).toThrow("closed");
    expect(expireQuestion(r, 30100)).toBe(true);
    expect(a.score).toBe(1000);
    expect(expireQuestion(r, 30101)).toBe(false);
    expect(a.score).toBe(1000);
  });

  it("awards equal points regardless of speed and completes a full game", () => {
    const r = room();
    const a = join(r, "Alice", 0);
    const b = join(r, "Bob", 1);
    advance(r, 100);
    answer(r, a, 0, 0, 101);
    expect(a.score).toBe(0);
    answer(r, b, 0, 0, 20000);
    expect(r.phase).toBe("reveal");
    expect([a.score, b.score]).toEqual([1000, 1000]);
    advance(r, 20001);
    answer(r, a, 1, 0, 20002);
    answer(r, b, 1, 1, 20003);
    expect([a.score, b.score]).toEqual([1000, 2000]);
    advance(r, 20004);
    expect(r.phase).toBe("finished");
    expect(standings(r)[0]?.name).toBe("Bob");
    expect(() => advance(r, 20005)).toThrow("finished");
  });

  it("reveals early on host command and scores unanswered players zero", () => {
    const r = room();
    const a = join(r, "Alice", 0);
    const b = join(r, "Bob", 1);
    advance(r, 10);
    answer(r, a, 0, 0, 11);
    advance(r, 12);
    expect(r.phase).toBe("reveal");
    expect([a.score, b.score]).toEqual([1000, 0]);
    expect(() => answer(r, b, 0, 0, 13)).toThrow("closed");
  });

  it("returns exactly five leaders when more players tie, sharing their rank", () => {
    const r = room();
    for (let i = 0; i < 7; i++) join(r, `Player ${i}`, i);
    r.players[6]!.score = 2000;
    r.players[5]!.score = 1000;
    const state = snapshot(r, null, 10);
    expect(state.topFive).toHaveLength(5);
    expect(state.topFive.map(p => p.name)).toEqual(["Player 6", "Player 5", "Player 0", "Player 1", "Player 2"]);
    expect(state.topFive.map(p => p.rank)).toEqual([1, 2, 3, 3, 3]);
  });

  it("does not start an empty lobby and caps the room at 200 players", () => {
    const r = room();
    expect(() => advance(r, 0)).toThrow("at least one");
    for (let i = 0; i < 200; i++) join(r, `Player ${i}`, i);
    expect(() => join(r, "Extra", 201)).toThrow("full");
  });
});
