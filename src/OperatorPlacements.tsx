import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Link2, MessageCircle, Plus } from "lucide-react";
import type { Placement, PlacementConversation } from "../shared/operator";
import { CITIES, DEFAULT_CITY } from "../shared/types";
import { CreateModal } from "./forms";
import { api, date, json, useToast, useUiText } from "./lib";
import { ErrorState, Field, FormError, Loading, Modal } from "./components/ui";

// Объявления, которые оператор размещает за человека, и передача профиля владельцу (PM-105).

const usernamePattern = "(@|(https?://)?t\\.me/)?[A-Za-z][A-Za-z0-9_]{3,31}/?";

function useRefresh() {
  const client = useQueryClient();
  return () => client.invalidateQueries({
    predicate: ({ queryKey }) =>
      ["operator", "listings", "listing", "available-listings", "meta"].includes(String(queryKey[0])),
  });
}

/** Сначала профиль, сразу за ним форма первого объявления. */
export function NewPlacement({ onClose }: { onClose: () => void }) {
  const tr = useUiText();
  const refresh = useRefresh();
  const [created, setCreated] = useState<{ id: string; name: string; city: string } | null>(null);
  const mutation = useMutation({
    mutationFn: (values: Record<string, string>) =>
      api<{ id: string }>("/operator/placements", { method: "POST", body: json(values) }),
    onSuccess: ({ id }, { name, city }) => {
      setCreated({ id, name, city });
      void refresh();
    },
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    mutation.mutate(Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>);
  }
  if (created)
    return (
      <CreateModal
        kind="listing"
        placement={created}
        deliveryEnabled={false}
        onClose={() => { onClose(); void refresh(); }}
      />
    );
  return (
    <Modal title={tr("Разместить за человека")} onClose={() => { if (!mutation.isPending) onClose(); }}>
      <p className="modal-description">
        {tr("Объявление выйдет от имени человека. Потом вы отправите ему личную ссылку, и профиль станет его.")}
      </p>
      <form className="form-stack" onSubmit={submit}>
        <Field label={tr("Имя или название")} hint={tr("Так автор будет подписан в объявлении.")}>
          <input name="name" required minLength={2} maxLength={80} autoComplete="off" />
        </Field>
        <Field label={tr("Имя в Telegram")} hint={tr("Профиль откроется только с этого аккаунта Telegram.")}>
          <input name="telegram" required pattern={usernamePattern} placeholder="@username" autoCapitalize="none" autoComplete="off" spellCheck={false} />
        </Field>
        <Field label={tr("Город")}>
          <select name="city" defaultValue={DEFAULT_CITY}>
            {CITIES.map((city) => <option key={city} value={city}>{tr(city)}</option>)}
          </select>
        </Field>
        <Field label={tr("Согласие человека")} hint={tr("Когда и где человек согласился. Запись останется в журнале.")}>
          <textarea name="consent" required minLength={10} maxLength={500} rows={2} placeholder={tr("Например: согласие в Telegram 30 декабря")} />
        </Field>
        <FormError message={mutation.error?.message} />
        <button className="button primary full" disabled={mutation.isPending}>
          {mutation.isPending ? tr("Сохраняем…") : tr("Дальше: объявление")}
        </button>
      </form>
    </Modal>
  );
}

type Action = { kind: "listing" | "link" | "replies" | "delete"; placement: Placement };

export function PlacementsTable({ items }: { items: Placement[] }) {
  const tr = useUiText();
  const refresh = useRefresh();
  const toast = useToast();
  const [action, setAction] = useState<Action | null>(null);
  const close = () => setAction(null);
  const withdraw = useMutation({
    mutationFn: ({ placement, listing }: { placement: Placement; listing: Placement["listings"][number] }) =>
      api(`/operator/placements/${placement.id}/listings/${listing.id}/withdrawn`, {
        method: "PUT", body: json({ withdrawn: !listing.withdrawn }),
      }),
    onSuccess: (_result, { listing }) => {
      void refresh();
      toast(listing.withdrawn ? tr("Объявление снова в каталоге.") : tr("Объявление снято с витрины. Переписка сохранена."), "success");
    },
    onError: (error) => toast(tr(error.message), "error"),
  });
  return (
    <>
      <table className="operator-table placement-table" role="table">
        <caption className="visually-hidden">{tr("Профили, созданные за людей")}</caption>
        <thead>
          <tr>
            <th scope="col">{tr("Человек")}</th>
            <th scope="col">{tr("Объявления")}</th>
            <th scope="col">{tr("Состояние")}</th>
            <th scope="col">{tr("Действия")}</th>
          </tr>
        </thead>
        <tbody>
          {items.map((placement) => {
            const act = (kind: Action["kind"]) => () => setAction({ kind, placement });
            return (
              <tr key={placement.id}>
                <td className="operator-main-cell" data-label={tr("Человек")}>
                  <strong>{placement.name}</strong>
                  <span>@{placement.username}</span>
                  <small>{date(placement.createdAt, "short")}</small>
                </td>
                <td data-label={tr("Объявления")}>
                  {placement.listings.length ? (
                    <ul className="placement-listings">
                      {placement.listings.map((listing) => (
                        <li key={listing.id}>
                          <Link to={`/listings/${listing.id}`}>{listing.title}</Link>
                          {listing.withdrawn ? (
                            <small>{tr("Снято с витрины")}</small>
                          ) : !listing.visible && (
                            <small>{tr("Недоступно в каталоге")}</small>
                          )}
                          {!placement.claimedAt && (
                            <button disabled={withdraw.isPending} onClick={() => withdraw.mutate({ placement, listing })}>
                              {listing.withdrawn ? tr("Вернуть на витрину") : tr("Снять с витрины")}
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <small>{tr("Пока нет объявлений")}</small>
                  )}
                </td>
                <td data-label={tr("Состояние")}>
                  <PlacementState placement={placement} />
                </td>
                <td className="operator-actions" data-label={tr("Действия")}>
                  <div>
                    {!placement.claimedAt && (
                      <>
                        {placement.replies > 0 && (
                          <button className="button primary" onClick={act("replies")}>
                            <MessageCircle size={14} />
                            {tr("Отклики: {0}", placement.replies)}
                          </button>
                        )}
                        <button className="button secondary" onClick={act("link")}>
                          <Link2 size={14} />
                          {placement.linkExpiresAt ? tr("Новая ссылка") : tr("Ссылка для входа")}
                        </button>
                        <button className="button secondary" onClick={act("listing")}>
                          <Plus size={14} />
                          {tr("Добавить объявление")}
                        </button>
                      </>
                    )}
                    <button className="button secondary operator-danger" onClick={act("delete")}>
                      {tr("Удалить профиль")}
                    </button>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {action?.kind === "listing" && (
        <CreateModal kind="listing" placement={action.placement} deliveryEnabled={false} onClose={() => { close(); void refresh(); }} />
      )}
      {action?.kind === "link" && <LinkModal placement={action.placement} onClose={close} />}
      {action?.kind === "replies" && <RepliesModal placement={action.placement} onClose={close} />}
      {action?.kind === "delete" && <DeleteModal placement={action.placement} onClose={close} />}
    </>
  );
}

function PlacementState({ placement }: { placement: Placement }) {
  const tr = useUiText();
  if (placement.claimedAt)
    return (
      <>
        <span className="operator-badge is-good">{tr("Профиль передан")}</span>
        <small>{date(placement.claimedAt, "short")}</small>
      </>
    );
  const expired = !!placement.linkExpiresAt && new Date(placement.linkExpiresAt) <= new Date();
  return (
    <>
      <span className={`operator-badge ${expired || placement.problem ? "is-attention" : "is-neutral"}`}>
        {!placement.linkExpiresAt ? tr("Ссылка не создана") : expired ? tr("Ссылка устарела") : tr("Ждём первого входа")}
      </span>
      {placement.linkExpiresAt && !expired && (
        <small>{tr("Ссылка до {0}", date(placement.linkExpiresAt, "short"))}</small>
      )}
      {placement.problem && (
        <p className="operator-reason">
          {placement.problem === "has_account"
            ? tr("У человека уже есть свой аккаунт Blizu. Он может разместить объявление сам.")
            : placement.problemUsername
              ? tr("Ссылку открыли с @{0}. Если человек сменил имя, создайте новую ссылку.", placement.problemUsername)
              : tr("Ссылку открыли из Telegram без имени пользователя.")}
        </p>
      )}
    </>
  );
}

function LinkModal({ placement, onClose }: { placement: Placement; onClose: () => void }) {
  const tr = useUiText();
  const refresh = useRefresh();
  const [copied, setCopied] = useState(false);
  const mutation = useMutation({
    mutationFn: (telegram: string) =>
      api<{ url: string; expiresAt: string }>(`/operator/placements/${placement.id}/link`, {
        method: "POST", body: json({ telegram }),
      }),
    onSuccess: () => void refresh(),
  });
  const link = mutation.data;
  return (
    <Modal title={tr("Ссылка для входа")} onClose={() => { if (!mutation.isPending) onClose(); }}>
      <p className="operator-modal-target">{placement.name}</p>
      {link ? (
        <div className="form-stack">
          <Field
            label={tr("Отправьте эту ссылку человеку")}
            hint={tr("Действует до {0}. Скопируйте сейчас: второй раз она не показывается.", date(link.expiresAt, "short"))}
          >
            <input readOnly value={link.url} onFocus={(event) => event.target.select()} />
          </Field>
          <button
            type="button"
            className="button primary full"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(link.url); // webview-safe: on failure the link stays selectable above
                setCopied(true);
              } catch {
                setCopied(false);
              }
            }}
          >
            {copied ? <Check size={16} /> : <Copy size={16} />}
            {copied ? tr("Ссылка скопирована") : tr("Скопировать ссылку")}
          </button>
        </div>
      ) : (
        <form
          className="form-stack"
          onSubmit={(event) => {
            event.preventDefault();
            mutation.mutate(String(new FormData(event.currentTarget).get("telegram")));
          }}
        >
          <Field label={tr("Имя в Telegram")} hint={tr("Если человек сменил имя, исправьте его здесь.")}>
            <input name="telegram" required pattern={usernamePattern} defaultValue={`@${placement.username}`} autoCapitalize="none" autoComplete="off" spellCheck={false} />
          </Field>
          {placement.linkExpiresAt && <p className="form-hint">{tr("Прежняя ссылка сразу перестанет работать.")}</p>}
          <FormError message={mutation.error?.message} />
          <button className="button primary full" disabled={mutation.isPending}>
            {mutation.isPending ? tr("Подождите…") : tr("Создать ссылку")}
          </button>
        </form>
      )}
    </Modal>
  );
}

function RepliesModal({ placement, onClose }: { placement: Placement; onClose: () => void }) {
  const tr = useUiText();
  const { data, error, refetch } = useQuery({
    queryKey: ["operator", "placement-replies", placement.id],
    queryFn: () => api<{ items: PlacementConversation[] }>(`/operator/placements/${placement.id}/conversations`),
    refetchInterval: 30000,
  });
  return (
    <Modal title={tr("Отклики")} onClose={onClose}>
      <p className="operator-modal-target">{placement.name}</p>
      <p className="modal-description">
        {tr("Передайте их человеку. Ответить он сможет сам, когда войдёт по ссылке.")}
      </p>
      {error ? (
        <ErrorState error={error} retry={refetch} />
      ) : !data ? (
        <Loading />
      ) : (
        data.items.map((conversation) => (
          <section className="placement-reply" key={conversation.id}>
            <h3>{conversation.customerName}</h3>
            <small>{conversation.listingTitle}</small>
            {conversation.messages.map((message) => (
              <p key={message.id}>
                {message.text || tr("Фотография")}
                <small>{date(message.createdAt)}</small>
              </p>
            ))}
          </section>
        ))
      )}
    </Modal>
  );
}

function DeleteModal({ placement, onClose }: { placement: Placement; onClose: () => void }) {
  const tr = useUiText();
  const refresh = useRefresh();
  const toast = useToast();
  const mutation = useMutation({
    mutationFn: (reason: string) =>
      api(`/operator/placements/${placement.id}`, { method: "DELETE", body: json({ reason }) }),
    onSuccess: () => {
      void refresh();
      onClose();
      toast(tr("Профиль удалён"), "success");
    },
  });
  return (
    <Modal title={tr("Удалить профиль")} onClose={() => { if (!mutation.isPending) onClose(); }}>
      <p className="operator-modal-target">{placement.name}</p>
      <p className="modal-description">
        {tr("Профиль, его объявления и переписка удалятся навсегда. Чтобы только убрать объявление, снимите его с витрины.")}
      </p>
      <form
        className="form-stack"
        onSubmit={(event) => {
          event.preventDefault();
          mutation.mutate(String(new FormData(event.currentTarget).get("reason")));
        }}
      >
        <Field label={tr("Причина")} hint={tr("Например, когда и где человек попросил об этом.")}>
          <textarea name="reason" required minLength={10} maxLength={2000} rows={3} />
        </Field>
        <FormError message={mutation.error?.message} />
        <div className="operator-modal-actions">
          <button type="button" className="button secondary" disabled={mutation.isPending} onClick={onClose}>
            {tr("Отмена")}
          </button>
          <button className="button primary" disabled={mutation.isPending}>
            {mutation.isPending ? tr("Удаляем…") : tr("Удалить навсегда")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
