import type { Listing, User } from "./types.js";

export const REPORT_CATEGORIES = {
  spam: "Спам или реклама",
  fraud: "Подозрение на обман",
  inappropriate: "Неподходящий контент",
  other: "Другая причина",
} as const;
export type ReportCategory = keyof typeof REPORT_CATEGORIES;
export type OperatorUser = User & {
  createdAt: string;
  blocked: boolean;
  blockReason: string;
  listingCount: number;
  orderCount: number;
};
export type OperatorListing = Listing & {
  hidden: boolean;
  moderationReason: string;
  ownerBlocked: boolean;
};
export type ReportStatus = "open" | "resolved" | "dismissed";
export type OperatorReport = {
  id: string;
  targetType: "listing" | "user";
  targetId: string;
  targetLabel: string;
  reporterId: string;
  reporterName: string;
  category: ReportCategory | "appeal";
  description: string;
  status: ReportStatus;
  resolution: string;
  createdAt: string;
  updatedAt: string;
  resolvedByName: string | null;
};
export type OperatorAudit = {
  id: string;
  actorName: string;
  action: string;
  targetType: string;
  targetId: string;
  targetLabel: string;
  reason: string;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  createdAt: string;
};
/** Профиль, который оператор создал за человека (PM-105). */
export type Placement = {
  id: string;
  name: string;
  username: string;
  city: string;
  createdAt: string;
  linkExpiresAt: string | null;
  /** Когда человек вошёл сам. До этого профилем управляет оператор. */
  claimedAt: string | null;
  /** Почему последняя попытка открыть ссылку не удалась. */
  problem: "other_name" | "has_account" | null;
  problemUsername: string;
  replies: number;
  listings: { id: string; title: string; withdrawn: boolean; visible: boolean }[];
};
export type PlacementConversation = {
  id: string;
  customerName: string;
  listingTitle: string;
  messages: { id: string; text: string; createdAt: string }[];
};
export type OperatorSummary = {
  users: number;
  blockedUsers: number;
  publishedListings: number;
  hiddenListings: number;
  openReports: number;
  totalReports: number;
};
export type OperatorPageResult<T> = {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
};
export const AUDIT_ACTIONS: Record<string, string> = {
  "user.block": "Аккаунт заблокирован",
  "user.unblock": "Аккаунт разблокирован",
  "user.verify": "Отметка профиля добавлена",
  "user.unverify": "Отметка профиля снята",
  "listing.hide": "Предложение скрыто",
  "listing.restore": "Скрытие предложения снято",
  "listing.edit": "Редактирование объявления",
  "report.resolved": "Жалоба рассмотрена",
  "report.dismissed": "Жалоба отклонена",
  "appeal.resolved": "Апелляция рассмотрена",
  "appeal.dismissed": "Апелляция отклонена",
  "placement.create": "Создан профиль за человека",
  "placement.publish": "Опубликовано объявление за человека",
  "placement.link": "Создана личная ссылка для входа",
  "placement.withdraw": "Объявление снято по просьбе человека",
  "placement.return": "Объявление возвращено на витрину",
  "placement.delete": "Профиль удалён по просьбе человека",
  "operator.provision": "Создан доступ оператора",
  "operator.grant": "Выдан доступ оператора",
  "operator.revoke": "Отозван доступ оператора",
};
