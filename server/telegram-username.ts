import { z } from "zod";

/** Имя в Telegram: принимает @name, t.me/name или name, возвращает name. Пустая строка допустима. */
export const telegramUsername = z
  .string()
  .trim()
  .max(64)
  .regex(
    /^(?:(?:@|(?:https?:\/\/)?t\.me\/)?[a-z][a-z0-9_]{3,31}\/?)?$/i,
    "Укажите имя пользователя Telegram, например @username.",
  )
  .transform((value) =>
    value.replace(/^(?:@|(?:https?:\/\/)?t\.me\/)|\/$/gi, ""),
  );
