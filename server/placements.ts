import { createHash, randomBytes, randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { resolve } from "node:path";
import type { Express, NextFunction, RequestHandler, Response } from "express";
import { z } from "zod";
import type { Placement, PlacementConversation } from "../shared/operator.js";
import { CITIES } from "../shared/types.js";
import type { AuthRequest } from "./app.js";
import { now, type Store } from "./db.js";
import { HttpError } from "./errors.js";
import { setListingWithdrawn } from "./listing-withdrawal.js";
import { audit, isBlocked, operatorAccessSql, VISIBLE_LISTING_SQL, WITHDRAWN_LISTING_SQL } from "./moderation.js";
import type { TelegramIdentity } from "./social-auth.js";
import { issueTelegramLogin } from "./telegram-app-login.js";
import { telegramUsername } from "./telegram-username.js";

// Объявление за человека (PM-105).
//
// 1. Оператор создаёт профиль и публикует объявления от имени человека.
// 2. Человек получает одноразовую ссылку на бота. Бот отдаёт профиль, только если совпали
//    и ссылка, и имя в Telegram: одно имя можно сменить, одну ссылку можно переслать.
// 3. Профиль переходит человеку при первом входе. До этого уведомления получает оператор.

const LINK_PREFIX = "place-";
const LINK_DAYS = 14;

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const samePerson = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

type PlacementRow = {
  userId: string;
  name: string;
  operatorId: string;
  username: string;
  telegramUserId: string | null;
  linkExpiresAt: string | null;
  claimedAt: string | null;
};
const placementSql = `SELECT p.userId,u.name,p.operatorId,p.username,p.telegramUserId,p.linkExpiresAt,p.claimedAt
  FROM placed_profiles p JOIN users u ON u.id=p.userId`;

export function createPlacementTable(store: Store) {
  store.db.exec(`
    CREATE TABLE IF NOT EXISTS placed_profiles (
      userId TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      operatorId TEXT NOT NULL REFERENCES users(id),
      username TEXT NOT NULL,
      linkHash TEXT UNIQUE,
      linkExpiresAt TEXT,
      telegramUserId TEXT,
      problem TEXT CHECK(problem IN ('other_name','has_account')),
      problemUsername TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL,
      claimedAt TEXT
    );
    CREATE INDEX IF NOT EXISTS placed_profiles_telegram ON placed_profiles(telegramUserId);
  `);
}

export const isPlacementStart = (token: string) => token.startsWith(LINK_PREFIX);

/** Кому писать о профиле: создавшему его оператору, а если он больше не оператор — всем остальным. */
function operatorsFor(store: Store, operatorId: string) {
  const operators = store.all<{ id: string }>(`SELECT id FROM users WHERE ${operatorAccessSql("users")}`)
    .map((user) => user.id)
    .filter((id) => !isBlocked(store, id));
  return operators.includes(operatorId) ? [operatorId] : operators;
}

function notifyOperators(store: Store, placement: PlacementRow, text: string) {
  for (const id of operatorsFor(store, placement.operatorId))
    store.notify(id, text, `/operator?tab=placements&person=${placement.userId}`, "placement");
}

/** Пока человек не вошёл, его уведомления получает оператор. */
export function forwardPlacementNotifications(store: Store) {
  return store.subscribeNotifications((userId, text, _href, _id, eventType) => {
    if (eventType === "request_match") return;
    try {
      const placement = store.get<PlacementRow>(`${placementSql} WHERE p.userId=? AND p.claimedAt IS NULL`, userId);
      if (placement) notifyOperators(store, placement, `${placement.name}: ${text}`);
    } catch (error) {
      store.logError(error, { userId, details: { kind: "placement" } });
    }
  });
}

type LinkResult =
  | { status: "ready"; userId: string; linkToken: string }
  | { status: "expired" | "other_name" | "has_account" };

/** Человек открыл ссылку и нажал «Начать» в боте. */
export function openPlacementLink(store: Store, token: string, identity: TelegramIdentity): LinkResult {
  const placement = store.get<PlacementRow>(`${placementSql} WHERE p.linkHash=?`, hash(token));
  if (!placement) return { status: "expired" };
  const ready = (): LinkResult => ({
    status: "ready", userId: placement.userId, linkToken: issueTelegramLogin(store, identity),
  });
  // Ссылка уже сработала. Тому же человеку снова даём кнопку входа, остальным отказываем.
  if (placement.telegramUserId)
    return placement.telegramUserId === identity.id ? ready() : { status: "expired" };
  if ((placement.linkExpiresAt ?? "") <= now()) return { status: "expired" };

  const refuse = (problem: "other_name" | "has_account", text: string): LinkResult => {
    store.run("UPDATE placed_profiles SET problem=?,problemUsername=? WHERE userId=?", problem, identity.username, placement.userId);
    notifyOperators(store, placement, text);
    return { status: problem };
  };
  if (!samePerson(identity.username, placement.username))
    return refuse("other_name", `${placement.name}: ссылку открыли с другого имени в Telegram.`);
  if (store.get("SELECT userId FROM auth_identities WHERE provider='telegram' AND providerUserId=?", identity.id))
    return refuse("has_account", `${placement.name}: у человека уже есть свой аккаунт Blizu.`);
  store.run("UPDATE placed_profiles SET telegramUserId=?,problem=NULL,problemUsername='' WHERE userId=?", identity.id, placement.userId);
  return ready();
}

/** Первый вход: профиль, объявления и переписка переходят человеку. */
export function claimPlacement(store: Store, identity: TelegramIdentity) {
  return store.transaction(() => {
    const placement = store.get<PlacementRow>(`${placementSql} WHERE p.telegramUserId=? AND p.claimedAt IS NULL`, identity.id);
    if (!placement) return undefined;
    const at = now();
    store.run(
      "INSERT INTO auth_identities (provider,providerUserId,userId,createdAt) VALUES ('telegram',?,?,?)",
      identity.id, placement.userId, at,
    );
    store.run("UPDATE users SET verified=1 WHERE id=?", placement.userId);
    store.run("UPDATE placed_profiles SET claimedAt=? WHERE userId=?", at, placement.userId);
    notifyOperators(store, placement, `${placement.name}: первый вход выполнен, профиль передан.`);
    return { userId: placement.userId };
  });
}

export function placementMessage(appOrigin: string, chatId: string, linkToken: string) {
  return {
    chat_id: chatId,
    text:
      "Ваш профиль в Blizu готов\n\nОбъявление уже опубликовано. Нажмите «Войти в Blizu», чтобы управлять им и отвечать на отклики.\n\n" +
      "Кнопка действует 5 минут. Если не успели, откройте ссылку ещё раз. Никому не передавайте кнопку.",
    reply_markup: { inline_keyboard: [[{ text: "Войти в Blizu", url: `${appOrigin}/login/telegram#${linkToken}` }]] },
  };
}

export const placementRefusals = {
  expired: "Эта ссылка уже использована или устарела. Попросите новую у того, кто её прислал.",
  other_name: "Эта ссылка создана для другого имени в Telegram. Если вы его сменили, попросите новую ссылку у того, кто её прислал.",
  has_account: "У вас уже есть аккаунт Blizu, поэтому второй профиль не подключён. Напишите тому, кто прислал ссылку.",
};

type Options = {
  requireOperator: RequestHandler[];
  receiveListing: RequestHandler[];
  publishListing: (ownerId: string, req: AuthRequest) => Promise<string>;
  removeListingPhotos: (urls: string[]) => Promise<void>;
  uploadDir: string;
  /** Пусто, если бот не настроен и ссылку создать нельзя. */
  botUsername: string;
};

export function registerPlacementRoutes(app: Express, store: Store, options: Options) {
  const base = "/api/operator/placements";
  const guard = options.requireOperator;
  const profile = z.object({
    name: z.string().trim().min(2).max(80),
    telegram: telegramUsername.refine(Boolean, "Укажите имя пользователя Telegram, например @username."),
    city: z.enum(CITIES),
    consent: z.string().trim().min(10, "Запишите, когда и где человек согласился: не менее 10 символов.").max(500),
  }).strict();

  const find = (id: unknown) => {
    const placement = store.get<PlacementRow>(`${placementSql} WHERE p.userId=?`, String(id));
    if (!placement) throw new HttpError(404, "Профиль не найден.");
    return placement;
  };
  const findWaiting = (id: unknown) => {
    const placement = find(id);
    if (placement.claimedAt) throw new HttpError(409, "Человек уже вошёл и управляет профилем сам.");
    return placement;
  };
  const record = (req: AuthRequest, placement: { userId: string; name: string }, action: string, reason: string, after = {}) =>
    audit(store, req.user!.id, `placement.${action}`, "user", placement.userId, placement.name, reason, {}, after);
  const checkUsername = (username: string, exceptUserId = "") => {
    if (store.get("SELECT userId FROM placed_profiles WHERE username=? COLLATE NOCASE AND claimedAt IS NULL AND userId<>?", username, exceptUserId))
      throw new HttpError(409, "Профиль для этого Telegram уже есть в списке. Добавьте объявление в него.");
    if (store.get("SELECT userId FROM telegram_chat_links WHERE username=? COLLATE NOCASE AND revokedAt IS NULL", username))
      throw new HttpError(409, "У этого человека уже есть аккаунт Blizu.");
  };

  app.get(base, ...guard, (req: AuthRequest, res) => {
    const input = z.object({
      q: z.string().trim().max(200).default(""),
      state: z.enum(["waiting", "claimed", "all"]).default("waiting"),
      person: z.string().max(100).default(""),
      page: z.coerce.number().int().min(1).max(100000).default(1),
      pageSize: z.coerce.number().int().min(1).max(50).default(20),
    }).parse(req.query);
    const clauses = ["1=1"];
    const params: string[] = [];
    // Уведомление ведёт на одного человека, даже если он уже вошёл.
    if (input.person) {
      clauses.push("p.userId=?");
      params.push(input.person);
    } else if (input.state !== "all") clauses.push(`p.claimedAt IS ${input.state === "claimed" ? "NOT NULL" : "NULL"}`);
    if (input.q) {
      clauses.push("instr(casefold(u.name || ' @' || p.username),?)>0");
      params.push(input.q.toLocaleLowerCase("ru"));
    }
    const from = `FROM placed_profiles p JOIN users u ON u.id=p.userId WHERE ${clauses.join(" AND ")}`;
    const items = store.all<Omit<Placement, "listings">>(
      `SELECT p.userId id,u.name,u.city,p.username,p.createdAt,p.linkExpiresAt,p.claimedAt,p.problem,p.problemUsername,
        CASE WHEN p.claimedAt IS NULL THEN (SELECT COUNT(*) FROM conversations c WHERE c.providerId=p.userId) ELSE 0 END replies
       ${from} ORDER BY p.createdAt DESC,p.userId LIMIT ? OFFSET ?`,
      ...params, input.pageSize, (input.page - 1) * input.pageSize,
    ).map((item) => ({
      ...item,
      listings: store.all<{ id: string; title: string; withdrawn: number; visible: number }>(
        `SELECT l.id,l.title,${WITHDRAWN_LISTING_SQL} withdrawn,(${VISIBLE_LISTING_SQL}) visible
         FROM listings l JOIN users u ON u.id=l.providerId WHERE l.providerId=? ORDER BY l.createdAt DESC,l.id`,
        item.id,
      ).map((listing) => ({ ...listing, withdrawn: !!listing.withdrawn, visible: !!listing.visible })),
    }));
    const total = store.get<{ total: number }>(`SELECT COUNT(*) total ${from}`, ...params)!.total;
    res.json({ items, total, page: input.page, pageSize: input.pageSize });
  });

  app.post(base, ...guard, (req: AuthRequest, res) => {
    const input = profile.parse(req.body);
    const id = randomUUID();
    store.transaction(() => {
      checkUsername(input.telegram);
      const at = now();
      // Пароля нет: под такой хеш не подойдёт ни один, войти можно только через Telegram.
      store.run(
        "INSERT INTO users (id,name,email,password,city,role,contact,rating,verified,createdAt) VALUES (?,?,?,'',?,'customer','',0,0,?)",
        id, input.name, `placed-${id}@telegram.blizu.invalid`, input.city, at,
      );
      store.run("INSERT INTO placed_profiles (userId,operatorId,username,createdAt) VALUES (?,?,?,?)", id, req.user!.id, input.telegram, at);
      record(req, { userId: id, name: input.name }, "create", input.consent);
    });
    res.status(201).json({ id });
  });

  app.post(
    `${base}/:id/listings`,
    ...guard,
    // До приёма фотографий: чужой или уже переданный профиль отклоняем сразу.
    (req: AuthRequest, _res: Response, next: NextFunction) => {
      findWaiting(req.params.id);
      next();
    },
    ...options.receiveListing,
    async (req: AuthRequest, res) => {
      const placement = findWaiting(req.params.id);
      const id = await options.publishListing(placement.userId, req);
      const { title } = store.get<{ title: string }>("SELECT title FROM listings WHERE id=?", id)!;
      record(req, placement, "publish", title);
      res.status(201).json({ id });
    },
  );

  app.post(`${base}/:id/link`, ...guard, (req: AuthRequest, res) => {
    const input = z.object({ telegram: profile.shape.telegram }).strict().parse(req.body);
    if (!options.botUsername) throw new HttpError(409, "Бот Telegram не настроен, ссылку создать нельзя.");
    const token = LINK_PREFIX + randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + LINK_DAYS * 86_400_000).toISOString();
    store.transaction(() => {
      const placement = findWaiting(req.params.id);
      checkUsername(input.telegram, placement.userId);
      // Новая ссылка отменяет прежнюю и того, кто по ней пришёл, но ещё не вошёл.
      store.run(
        "UPDATE placed_profiles SET username=?,linkHash=?,linkExpiresAt=?,telegramUserId=NULL,problem=NULL,problemUsername='' WHERE userId=?",
        input.telegram, hash(token), expiresAt, placement.userId,
      );
      record(req, placement, "link", `Ссылка для @${input.telegram}`);
    });
    res.status(201).json({ url: `https://t.me/${options.botUsername}?start=${token}`, expiresAt });
  });

  app.get(`${base}/:id/conversations`, ...guard, (req: AuthRequest, res) => {
    const placement = findWaiting(req.params.id);
    const items = store.all<Omit<PlacementConversation, "messages">>(
      `SELECT c.id,b.name customerName,COALESCE(l.title,'Переписка') listingTitle FROM conversations c
       JOIN users b ON b.id=c.customerId LEFT JOIN listings l ON c.kind='listing' AND l.id=c.contextId
       WHERE c.providerId=? ORDER BY c.updatedAt DESC,c.id LIMIT 50`,
      placement.userId,
    ).map((conversation) => ({
      ...conversation,
      messages: store.all<PlacementConversation["messages"][number]>(
        `SELECT id,text,createdAt FROM conversation_messages WHERE conversationId=? ORDER BY createdAt,id LIMIT 150`,
        conversation.id,
      ),
    }));
    res.json({ name: placement.name, items });
  });

  app.put(`${base}/:id/listings/:listingId/withdrawn`, ...guard, (req: AuthRequest, res) => {
    const { withdrawn } = z.object({ withdrawn: z.boolean() }).strict().parse(req.body);
    res.json(store.transaction(() => {
      const placement = findWaiting(req.params.id);
      const listingId = String(req.params.listingId);
      const result = setListingWithdrawn(store, listingId, placement.userId, withdrawn);
      const { title } = store.get<{ title: string }>("SELECT title FROM listings WHERE id=?", listingId)!;
      record(req, placement, withdrawn ? "withdraw" : "return", title);
      return result;
    }));
  });

  app.delete(`${base}/:id`, ...guard, async (req: AuthRequest, res, next) => {
    try {
      const { reason } = z.object({
        reason: z.string().trim().min(10, "Опишите причину: не менее 10 символов.").max(2000),
      }).strict().parse(req.body);
      const files = store.transaction(() => {
        const placement = find(req.params.id);
        const files = deleteProfile(store, placement.userId);
        record(req, placement, "delete", reason);
        return files;
      });
      await options.removeListingPhotos(files.photos);
      await Promise.allSettled(files.attachments.map((name) => rm(resolve(options.uploadDir, "conversations", name), { force: true })));
      res.json({ ok: true });
    } catch (error) {
      // Keep the original failure visible in the CI/server logs while forwarding it
      // to the shared HTTP error handler.
      console.error("[PM-105] Profile deletion failed:", error);
      next(error);
    }
  });
}

/** Удаляет профиль со всеми объявлениями и перепиской. Возвращает файлы, которые нужно убрать с диска. */
function deleteProfile(store: Store, userId: string) {
  // В сделках есть вторая сторона, её историю стирать нельзя.
  for (const table of ["orders", "offers", "requests"]) {
    const owner = { orders: "customerId=?1 OR providerId=?1", offers: "providerId=?1", requests: "customerId=?1" }[table];
    if (store.get(`SELECT id FROM ${table} WHERE ${owner}`, userId))
      throw new HttpError(409, "У человека есть заявки, отклики или сделки, поэтому удалить профиль нельзя. Его можно заблокировать.");
  }
  if (store.get("SELECT userId FROM operator_access WHERE userId=?", userId))
    throw new HttpError(409, "Это аккаунт оператора, удалить его здесь нельзя.");
  const photos = store.all<{ photos: string }>(
    "SELECT e.photos FROM listing_edits e JOIN listings l ON l.id=e.listingId WHERE l.providerId=?", userId,
  ).flatMap((row) => JSON.parse(row.photos) as string[]);
  const attachments = store.all<{ fileName: string }>(
    `SELECT a.fileName FROM conversation_message_attachments a JOIN conversation_messages m ON m.id=a.messageId
     JOIN conversations c ON c.id=m.conversationId WHERE c.customerId=?1 OR c.providerId=?1`, userId,
  ).map((row) => row.fileName);
  store.run("DELETE FROM conversations WHERE customerId=?1 OR providerId=?1", userId);
  // The newer listing conversation tables do not cascade from listings/users.
  store.run("DELETE FROM listing_conversations WHERE customerId=?1 OR providerId=?1", userId);
  store.run("DELETE FROM listing_moderation WHERE listingId IN (SELECT id FROM listings WHERE providerId=?)", userId);
  store.run("DELETE FROM reports WHERE reporterId=?", userId);
  store.run("DELETE FROM notifications WHERE userId=?", userId);
  store.run("DELETE FROM account_restrictions WHERE userId=?", userId);
  store.run("DELETE FROM listings WHERE providerId=?", userId);
  store.run("DELETE FROM users WHERE id=?", userId);
  return { photos, attachments };
}
