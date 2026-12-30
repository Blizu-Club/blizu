import { test } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import sharp from "sharp";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "./app.js";
import { now, Store } from "./db.js";

type Agent = ReturnType<typeof request.agent>;
type Sent = { chat_id: string; text: string; reply_markup?: { inline_keyboard: { url: string }[][] } };
const person = { name: "Анна Кофейня", telegram: "@Anna_Coffee", city: "Бар", consent: "Согласие в Telegram 30.12.2026" };
const listing = {
  title: "Кофейня у моря", description: "Кофе и выпечка каждый день. Бар, набережная, 8:00–20:00.",
  category: "food", city: "Бар", price: 3, unit: "порция",
};
const reason = "Человек попросил удалить профиль.";

async function withPlacement(run: (t: {
  app: ReturnType<typeof createApp>["app"];
  store: Store;
  dir: string;
  sent: Sent[];
  operator: Agent;
  customer: Agent;
  place: () => Promise<{ id: string; listingId: string }>;
  makeLink: (id: string, telegram?: string) => Promise<string>;
  open: (start: string, telegramId: number, username: string) => Promise<Sent | undefined>;
  signIn: (message: Sent | undefined) => Promise<Agent>;
}) => Promise<void>, extra: Partial<Parameters<typeof createApp>[0]> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "blizu-placement-"));
  const store = new Store(":memory:");
  const sent: Sent[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    sent.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ ok: true, result: { message_id: sent.length } }), { status: 200 });
  };
  const { app } = createApp({
    store, demo: true, dataDir: dir, origin: "https://blizu.test",
    telegramBotToken: "test-bot-token", telegramBotUsername: "blizu_bot", telegramWebhookSecret: "test-webhook-secret", ...extra,
  });
  const login = async (role: string) => {
    const agent = request.agent(app);
    await agent.post("/api/auth/demo").send({ role }).expect(200);
    return agent;
  };
  let updateId = 1;
  try {
    const operator = await login("operator");
    const customer = await login("customer");
    await run({
      app, store, dir, sent, operator, customer,
      place: async () => {
        const { id } = (await operator.post("/api/operator/placements").send(person).expect(201)).body;
        const published = await operator.post(`/api/operator/placements/${id}/listings`).send(listing).expect(201);
        return { id, listingId: published.body.id };
      },
      makeLink: async (id, telegram = person.telegram) => {
        const { url } = (await operator.post(`/api/operator/placements/${id}/link`).send({ telegram }).expect(201)).body;
        const start = new URL(url).searchParams.get("start")!;
        assert.match(start, /^[A-Za-z0-9_-]{1,64}$/, "Telegram принимает не больше 64 таких символов");
        return start;
      },
      open: async (start, telegramId, username) => {
        const before = sent.length;
        await request(app).post("/api/webhooks/telegram").set("x-telegram-bot-api-secret-token", "test-webhook-secret").send({
          update_id: updateId++,
          message: {
            chat: { id: telegramId, type: "private" },
            from: { id: telegramId, is_bot: false, first_name: "Анна", username },
            text: `/start ${start}`,
          },
        }).expect(200);
        return sent.slice(before).find((message) => message.chat_id === String(telegramId));
      },
      signIn: async (message) => {
        const button = message?.reply_markup?.inline_keyboard[0][0].url;
        assert.ok(button, "бот должен прислать кнопку входа");
        const browser = request.agent(app);
        await browser.post("/api/auth/telegram/app/finish").send({ token: new URL(button).hash.slice(1) }).expect(200);
        return browser;
      },
    });
  } finally {
    globalThis.fetch = originalFetch;
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const me = async (browser: Agent) => (await browser.get("/api/auth/me").expect(200)).body.user;
const row = async (operator: Agent, id: string) =>
  (await operator.get(`/api/operator/placements?person=${id}`).expect(200)).body.items[0];

test("PM-105: объявление за человека видно в каталоге, отклик видит оператор", () =>
  withPlacement(async ({ operator, customer, store, place }) => {
    const { id, listingId } = await place();
    const item = (await customer.get(`/api/listings/${listingId}`).expect(200)).body.item;
    assert.equal(item.providerName, person.name);
    await customer.post(`/api/listings/${listingId}/conversations`).send({ text: "Вы открыты в воскресенье?" }).expect(201);
    await settle();

    const notice = store.get<{ text: string; href: string }>("SELECT text,href FROM notifications WHERE userId='demo-operator' ORDER BY rowid DESC LIMIT 1")!;
    assert.match(notice.text, /^Анна Кофейня: Новое сообщение: Кофейня у моря/);
    assert.equal(notice.href, `/operator?tab=placements&person=${id}`);
    assert.equal((await row(operator, id)).replies, 1);
    const { items } = (await operator.get(`/api/operator/placements/${id}/conversations`).expect(200)).body;
    assert.equal(items[0].messages[0].text, "Вы открыты в воскресенье?");
    assert.equal(
      store.get("SELECT conversationId FROM pm104_response_timers WHERE providerId=?", id), undefined,
      "пока человек не вошёл, срок ответа не идёт и объявление не снимается",
    );
  }));

test("PM-105: по личной ссылке человек получает профиль, объявление и отклик", () =>
  withPlacement(async ({ operator, customer, store, place, makeLink, open, signIn }) => {
    const { id, listingId } = await place();
    const conversation = (await customer.post(`/api/listings/${listingId}/conversations`).send({ text: "Есть столик?" }).expect(201)).body.id;
    const start = await makeLink(id);
    const message = await open(start, 900001, "anna_coffee");
    assert.equal((await row(operator, id)).claimedAt, null, "одного нажатия «Начать» мало: профиль переходит при входе");

    const anna = await signIn(message);
    assert.equal((await me(anna)).id, id);
    assert.equal((await anna.get(`/api/conversations/${conversation}`).expect(200)).body.messages[0].text, "Есть столик?");
    await anna.post(`/api/conversations/${conversation}/messages`).send({ text: "Да, приходите." }).expect(201);
    await anna.put(`/api/listings/${listingId}/withdrawn`).send({ withdrawn: true }).expect(200);

    // Дальше человек управляет профилем сам, оператор переписку не видит.
    assert.ok((await row(operator, id)).claimedAt);
    await operator.get(`/api/operator/placements/${id}/conversations`).expect(409);
    await operator.post(`/api/operator/placements/${id}/listings`).send(listing).expect(409);
    await operator.post(`/api/operator/placements/${id}/link`).send({ telegram: person.telegram }).expect(409);
    await settle();
    const before = store.get<{ n: number }>("SELECT COUNT(*) n FROM notifications WHERE userId='demo-operator'")!.n;
    await customer.post(`/api/conversations/${conversation}/messages`).send({ text: "Спасибо!" }).expect(201);
    await settle();
    assert.equal(store.get<{ n: number }>("SELECT COUNT(*) n FROM notifications WHERE userId='demo-operator'")!.n, before);
    assert.ok(store.get("SELECT conversationId FROM pm104_response_timers WHERE providerId=?", id), "теперь срок ответа идёт как у всех");

    // Обычный вход через тот же Telegram открывает тот же профиль.
    assert.equal((await me(await signIn(await open(start, 900001, "anna_coffee")))).id, id);
  }));

test("PM-105: с другого Telegram чужой профиль не открывается", () =>
  withPlacement(async ({ operator, store, place, makeLink, open, signIn }) => {
    const { id } = await place();
    const start = await makeLink(id);
    const stranger = await open(start, 900666, "someone_else");
    assert.equal(stranger?.reply_markup, undefined);
    assert.match(stranger!.text, /для другого имени/);
    assert.doesNotMatch(stranger!.text, /anna/i, "чужому не говорим, для кого ссылка");
    assert.equal((await open(start, 900667, ""))?.reply_markup, undefined, "без имени в Telegram тоже нельзя");
    let item = await row(operator, id);
    assert.equal(item.problem, "other_name");
    assert.equal(item.claimedAt, null);

    // Неудачная попытка не портит ссылку для настоящего владельца.
    assert.equal((await me(await signIn(await open(start, 900001, "Anna_Coffee")))).id, id);
    // Даже с тем же именем, но с другим аккаунтом Telegram ссылка больше не работает.
    const late = await open(start, 900668, "anna_coffee");
    assert.equal(late?.reply_markup, undefined);
    assert.match(late!.text, /уже использована/);
    assert.equal(store.get<{ n: number }>("SELECT COUNT(*) n FROM auth_identities WHERE userId=?", id)!.n, 1);
  }));

test("PM-105: новая ссылка отменяет прежнюю, просроченная не работает", () =>
  withPlacement(async ({ operator, store, place, makeLink, open, signIn }) => {
    const { id } = await place();
    const old = await makeLink(id);
    const reserved = await open(old, 900001, "anna_coffee");
    const fresh = await makeLink(id, "anna_new");
    assert.equal((await open(old, 900001, "anna_coffee"))?.reply_markup, undefined);
    assert.notEqual((await me(await signIn(reserved))).id, id, "кнопка от отменённой ссылки профиль не открывает");

    store.run("UPDATE placed_profiles SET linkExpiresAt=? WHERE userId=?", new Date(Date.now() - 1000).toISOString(), id);
    assert.equal((await open(fresh, 900002, "anna_new"))?.reply_markup, undefined);
    assert.equal((await me(await signIn(await open(await makeLink(id, "anna_new"), 900002, "anna_new")))).id, id);
    assert.equal((await row(operator, id)).username, "anna_new");
  }));

test("PM-105: если у человека уже есть аккаунт, профиль не подключается и оператор это видит", () =>
  withPlacement(async ({ operator, store, place, makeLink, open }) => {
    store.run("INSERT INTO auth_identities (provider,providerUserId,userId,createdAt) VALUES ('telegram','900001','demo-customer',?)", now());
    const { id } = await place();
    const answer = await open(await makeLink(id), 900001, "anna_coffee");
    assert.equal(answer?.reply_markup, undefined);
    assert.match(answer!.text, /уже есть аккаунт/);
    assert.equal((await row(operator, id)).problem, "has_account");
  }));

test("PM-105: правила человек принимает сам при первом входе", () =>
  withPlacement(async ({ store, place, makeLink, open, signIn, operator, customer }) => {
    for (const agent of [operator, customer]) {
      const { version } = (await agent.get("/api/auth/charter").expect(200)).body;
      await agent.post("/api/auth/charter/accept").send({ version }).expect(200);
    }
    const { id } = await place();
    assert.equal(store.get("SELECT userId FROM charter_acceptances WHERE userId=?", id), undefined);
    const anna = await signIn(await open(await makeLink(id), 900001, "anna_coffee"));
    assert.equal((await me(anna)).charterAccepted, false);
    await anna.get("/api/dashboard").expect(428);
    const { version } = (await anna.get("/api/auth/charter").expect(200)).body;
    await anna.post("/api/auth/charter/accept").send({ version }).expect(200);
    await anna.get("/api/dashboard").expect(200);
  }, { requireCharter: true }));

test("PM-105: по просьбе человека объявление снимается, а профиль удаляется", () =>
  withPlacement(async ({ app, dir, store, operator, customer, place }) => {
    const { id, listingId } = await place();
    const photo = await sharp({ create: { width: 40, height: 40, channels: 3, background: "#884422" } }).png().toBuffer();
    await operator.post(`/api/operator/placements/${id}/listings`)
      .field("data", JSON.stringify({ ...listing, title: "Меню кофейни" })).attach("photos", photo, "menu.png").expect(201);
    assert.equal(readdirSync(join(dir, "uploads", "listings")).length, 1);
    await customer.post(`/api/listings/${listingId}/conversations`).send({ text: "Здравствуйте!" }).expect(201);

    await operator.put(`/api/operator/placements/${id}/listings/${listingId}/withdrawn`).send({ withdrawn: true }).expect(200);
    await request(app).get(`/api/listings/${listingId}`).expect(404);
    await operator.put(`/api/operator/placements/${id}/listings/l-delivery/withdrawn`).send({ withdrawn: true }).expect(403);
    await operator.put(`/api/operator/placements/${id}/listings/${listingId}/withdrawn`).send({ withdrawn: false }).expect(200);
    await request(app).get(`/api/listings/${listingId}`).expect(200);

    await operator.delete(`/api/operator/placements/${id}`).send({}).expect(400);
    await operator.delete(`/api/operator/placements/${id}`).send({ reason }).expect(200);
    await request(app).get(`/api/listings/${listingId}`).expect(404);
    assert.equal(store.get("SELECT id FROM users WHERE id=?", id), undefined);
    assert.equal(store.get("SELECT id FROM conversations WHERE providerId=?", id), undefined);
    assert.equal(readdirSync(join(dir, "uploads", "listings")).length, 0);
    assert.deepEqual(store.all("PRAGMA foreign_key_check"), []);
    const actions = (await operator.get("/api/operator/audit").expect(200)).body.items.map((item: { action: string }) => item.action);
    for (const action of ["create", "publish", "withdraw", "return", "delete"]) assert.ok(actions.includes(`placement.${action}`), action);
    await operator.delete("/api/operator/placements/demo-customer").send({ reason }).expect(404);
  }));

test("PM-105: профиль со сделкой удалить нельзя", () =>
  withPlacement(async ({ store, operator, place }) => {
    const { id } = await place();
    store.run(
      "INSERT INTO orders (id,customerId,providerId,title,kind,city,price,createdAt,updatedAt) VALUES ('o-placed','demo-customer',?,'Кофе','service','Бар',3,?,?)",
      id, now(), now(),
    );
    await operator.delete(`/api/operator/placements/${id}`).send({ reason }).expect(409);
    assert.ok(store.get("SELECT id FROM users WHERE id=?", id));
  }));

test("PM-105: размещать за человека может только оператор и только с согласием", () =>
  withPlacement(async ({ app, operator, customer, place }) => {
    const { id } = await place();
    for (const [agent, status] of [[request(app), 401], [customer, 403]] as const) {
      await agent.get("/api/operator/placements").expect(status);
      await agent.post("/api/operator/placements").send(person).expect(status);
      await agent.post(`/api/operator/placements/${id}/listings`).send(listing).expect(status);
      await agent.post(`/api/operator/placements/${id}/link`).send({ telegram: "@evil_name" }).expect(status);
      await agent.get(`/api/operator/placements/${id}/conversations`).expect(status);
      await agent.delete(`/api/operator/placements/${id}`).send({ reason }).expect(status);
    }
    await operator.post("/api/operator/placements").send({ ...person, telegram: "@other_name", consent: "" }).expect(400);
    await operator.post("/api/operator/placements").send({ ...person, telegram: "" }).expect(400);
    await operator.post("/api/operator/placements").send({ ...person, telegram: "t.me/anna_coffee" }).expect(409);
    // Второе объявление того же человека добавляется в тот же профиль.
    await operator.post(`/api/operator/placements/${id}/listings`).send({ ...listing, title: "Торты на заказ" }).expect(201);
    assert.equal((await row(operator, id)).listings.length, 2);
  }));
