import { test } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { confirmTelegramLogin } from "./telegram-app-login.js";
import { createApp } from "./app.js";
import { Store } from "./db.js";

function fixture(requireCharter = false, social = false) {
  const dir = mkdtempSync(join(tmpdir(), "blizu-native-auth-"));
  const store = new Store(":memory:");
  const result = createApp({
    store, demo: true, requireCharter, dataDir: dir, origin: "https://blizu.test",
    telegramBotToken: social ? "123456:test-token" : undefined,
    telegramBotUsername: social ? "blizu_test_bot" : undefined,
    telegramWebhookSecret: social ? "test-webhook-secret" : undefined,
    googleClientId: social ? "test-google-client.apps.googleusercontent.com" : undefined,
    googleClientSecret: social ? "test-google-secret" : undefined,
    googleNativeRedirectUri: "https://blizu.test/api/auth/native/google/callback",
  });
  return {
    ...result,
    cleanup: async () => { await new Promise((resolve) => setImmediate(resolve)); store.close(); rmSync(dir, { recursive: true, force: true }); },
  };
}

test("native provider capabilities do not advertise unfinished social login", async () => {
  const f = fixture();
  try {
    const providers = await request(f.app).get("/api/auth/native/providers").expect(200);
    assert.deepEqual(providers.body, { emailPassword: true, google: false, telegram: false });
  } finally {
    await f.cleanup();
  }
});

test("native email login issues bearer tokens, refresh rotates once, and replay revokes the family", async () => {
  const f = fixture();
  try {
    const login = await request(f.app).post("/api/auth/native/login").send({
      email: "provider@demo.blizu.local",
      password: "demo-blizu-2026",
    }).expect(200);
    const { accessToken, refreshToken, user } = login.body;
    assert.equal(typeof accessToken, "string");
    assert.equal(typeof refreshToken, "string");
    assert.equal(login.body.tokenType, "Bearer");
    assert.equal(user.email, "provider@demo.blizu.local");

    const me = await request(f.app).get("/api/auth/native/me")
      .set("Authorization", `Bearer ${accessToken}`).expect(200);
    assert.equal(me.body.user.id, user.id);

    const rotated = await request(f.app).post("/api/auth/native/refresh")
      .send({ refreshToken }).expect(200);
    assert.notEqual(rotated.body.refreshToken, refreshToken);
    assert.notEqual(rotated.body.accessToken, accessToken);

    await request(f.app).post("/api/auth/native/refresh")
      .send({ refreshToken }).expect(401);
    await request(f.app).get("/api/auth/native/me")
      .set("Authorization", `Bearer ${rotated.body.accessToken}`).expect(401);
  } finally {
    await f.cleanup();
  }
});

test("native registration creates a user and logout revokes its token family", async () => {
  const f = fixture();
  try {
    const registered = await request(f.app).post("/api/auth/native/register").send({
      name: "Native Test",
      email: "native@example.test",
      password: "a-strong-password",
      city: "Будва",
      role: "customer",
      contact: "Telegram @native_test",
    }).expect(201);
    const { accessToken, refreshToken, user } = registered.body;
    assert.equal(user.email, "native@example.test");
    await request(f.app).post("/api/auth/native/logout")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ refreshToken }).expect(200);
    await request(f.app).get("/api/auth/native/me")
      .set("Authorization", `Bearer ${accessToken}`).expect(401);
    await request(f.app).post("/api/auth/native/refresh")
      .send({ refreshToken }).expect(401);
  } finally {
    await f.cleanup();
  }
});

test("native authentication keeps blocked accounts blocked", async () => {
  const f = fixture();
  try {
    f.store.run(
      "INSERT INTO account_restrictions (userId,operatorId,reason,createdAt) VALUES (?,?,?,?)",
      "demo-provider", "demo-arbiter", "test restriction", new Date().toISOString(),
    );
    await request(f.app).post("/api/auth/native/login").send({
      email: "provider@demo.blizu.local",
      password: "demo-blizu-2026",
    }).expect(403);
  } finally {
    await f.cleanup();
  }
});

test("native session can be restored before charter acceptance while protected actions remain gated", async () => {
  const f = fixture(true);
  try {
    const login = await request(f.app).post("/api/auth/native/login").send({
      email: "customer@demo.blizu.local",
      password: "demo-blizu-2026",
    }).expect(200);
    const auth = { Authorization: `Bearer ${login.body.accessToken}` };
    const restored = await request(f.app).get("/api/auth/native/me").set(auth).expect(200);
    assert.equal(restored.body.user.charterAccepted, false);
    await request(f.app).get("/api/profile").set(auth).expect(428);
    const charter = await request(f.app).get("/api/auth/charter").expect(200);
    await request(f.app).post("/api/auth/charter/accept").set(auth)
      .send({ version: charter.body.version }).expect(200);
    await request(f.app).get("/api/profile").set(auth).expect(200);
  } finally {
    await f.cleanup();
  }
});

test("native Google start binds server OAuth state and app PKCE challenge", async () => {
  const f = fixture(false, true);
  try {
    const verifier = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~";
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const started = await request(f.app).post("/api/auth/native/google/start")
      .send({ codeChallenge: challenge }).expect(200);
    assert.equal(started.body.expiresInSeconds, 600);
    const auth = new URL(started.body.authorizationUrl);
    assert.equal(auth.origin, "https://accounts.google.com");
    assert.equal(auth.searchParams.get("state"), started.body.state);
    assert.equal(auth.searchParams.get("redirect_uri"), "https://blizu.test/api/auth/native/google/callback");
    assert.equal(auth.searchParams.get("code_challenge_method"), "S256");
    const badVerifier = await request(f.app).post("/api/auth/native/google/exchange")
      .send({ state: started.body.state, code: "A".repeat(43), codeVerifier: "x".repeat(43) })
      .expect(401);
    assert.equal(typeof badVerifier.body.error, "string");
  } finally {
    await f.cleanup();
  }
});

test("native Telegram handoff consumes the bot confirmation code and returns native tokens", async () => {
  const f = fixture(false, true);
  try {
    const prepared = await request(f.app).post("/api/auth/native/telegram/prepare").send({}).expect(200);
    const botUrl = new URL(prepared.body.botUrl);
    assert.equal(botUrl.hostname, "t.me");
    const startToken = botUrl.searchParams.get("start");
    assert.equal(typeof startToken, "string");
    const confirmation = confirmTelegramLogin(f.store, startToken!, {
      id: "9988776655", name: "Native Telegram", username: "native_test",
    });
    assert.ok(confirmation);
    const finished = await request(f.app).post("/api/auth/native/telegram/finish")
      .send({ state: prepared.body.state, code: confirmation!.code }).expect(200);
    assert.equal(finished.body.user.name, "Native Telegram");
    assert.equal(finished.body.tokenType, "Bearer");
    await request(f.app).post("/api/auth/native/telegram/finish")
      .send({ state: prepared.body.state, code: confirmation!.code }).expect(401);
  } finally {
    await f.cleanup();
  }
});
