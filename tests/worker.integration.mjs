import assert from "node:assert/strict";
import { test } from "node:test";

const base = "http://localhost:8787";

async function call(path, { token, data, method = "POST", status = 200 } = {}) {
  const response = await fetch(base + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  });
  const result = await response.json();
  assert.equal(response.status, status, JSON.stringify(result));
  return result;
}

test("Worker runs a persistent, permission-checked quiz with concurrent answers and a top five", { timeout: 30000 }, async () => {
  const password = process.env.QUIZ_TEST_PASSWORD;
  assert.ok(password, "Set QUIZ_TEST_PASSWORD to your local Worker's host password.");
  const index = await fetch(base);
  assert.equal(index.status, 200);
  assert.ok(index.headers.get("Content-Security-Policy")?.includes("script-src 'self'"));
  await call("/api/login", { data: { password: `${password}-wrong` }, status: 401 });
  await call("/api/rooms", { data: { quiz: {} }, status: 401 });
  const auth = await call("/api/login", { data: { password } });
  await call("/api/rooms", { token: `${auth.token}bad`, data: { quiz: {} }, status: 401 });
  await call("/api/rooms", { token: auth.token, data: { quiz: {} }, status: 400 });
  const quiz = {
    title: "Worker integration",
    questions: [
      { text: "Pick yes", options: ["Yes", "No"], correct: 0, seconds: 30 },
      { text: "Pick no", options: ["Yes", "No"], correct: 1, seconds: 5 },
    ],
  };
  const host = await call("/api/rooms", { token: auth.token, data: { quiz }, status: 201 });
  const root = `/api/rooms/${host.code}`;
  await call(`${root}/state`, { method: "GET", status: 401 });
  await call(`${root}/advance`, { token: host.token, data: { index: -1, phase: "lobby" }, status: 409 });
  const players = [];
  for (let i = 0; i < 7; i++) {
    players.push(await call(`${root}/join`, { data: { name: `Player ${i}` }, status: 201 }));
  }
  await call(`${root}/join`, { data: { name: " player 0 " }, status: 409 });
  await call(`${root}/advance`, { token: players[0].token, data: { index: -1, phase: "lobby" }, status: 403 });
  let state = await call(`${root}/advance`, { token: host.token, data: { index: -1, phase: "lobby" } });
  assert.equal(state.phase, "question");
  assert.equal(state.question.correct, undefined);
  assert.ok(!JSON.stringify(state).includes(host.token));
  assert.ok(!JSON.stringify(state).includes(players[0].token));
  assert.ok(!JSON.stringify(state).includes("Pick no"));
  await call(`${root}/advance`, { token: host.token, data: { index: -1, phase: "lobby" }, status: 409 });
  await call(`${root}/join`, { data: { name: "Late player" }, status: 409 });
  await call(`${root}/answer`, { token: host.token, data: { index: 0, choice: 0 }, status: 403 });
  await call(`${root}/answer`, { token: players[0].token, data: { index: 1, choice: 0 }, status: 409 });
  await call(`${root}/answer`, { token: players[0].token, data: { index: 0, choice: 3 }, status: 400 });
  await call(`${root}/answer`, { token: players[0].token, data: { index: 0, choice: 0 } });
  await call(`${root}/answer`, { token: players[0].token, data: { index: 0, choice: 1 }, status: 409 });
  await Promise.all(players.slice(1).map(p => call(`${root}/answer`, { token: p.token, data: { index: 0, choice: 0 } })));
  state = await call(`${root}/state`, { method: "GET", token: host.token });
  assert.equal(state.phase, "reveal");
  assert.equal(state.question.correct, 0);
  assert.deepEqual(state.leaderboard.map(p => p.score), Array(7).fill(1000));
  assert.deepEqual(state.leaderboard.map(p => p.rank), Array(7).fill(1));
  await call(`${root}/advance`, { token: host.token, data: { index: 0, phase: "reveal" } });
  await call(`${root}/answer`, { token: players[6].token, data: { index: 1, choice: 1 } });
  await new Promise(resolve => setTimeout(resolve, 5500));
  state = await call(`${root}/state`, { token: host.token, method: "GET" });
  assert.equal(state.phase, "reveal");
  assert.equal(state.question.correct, 1);
  await call(`${root}/answer`, { token: players[0].token, data: { index: 1, choice: 1 }, status: 409 });
  await call(`${root}/advance`, { token: host.token, data: { index: 1, phase: "question" }, status: 409 });
  state = await call(`${root}/advance`, { token: host.token, data: { index: 1, phase: "reveal" } });
  assert.equal(state.phase, "finished");
  assert.equal(state.topFive.length, 5);
  assert.equal(state.topFive[0].name, "Player 6");
  assert.equal(state.topFive[0].score, 2000);
  assert.deepEqual(state.topFive.map(p => p.rank), [1, 2, 2, 2, 2]);
  assert.deepEqual(state.topFive.slice(1).map(p => p.name), ["Player 0", "Player 1", "Player 2", "Player 3"]);
  const ownState = await call(`${root}/state`, { token: players[6].token, method: "GET" });
  assert.equal(ownState.me.score, 2000);
});
