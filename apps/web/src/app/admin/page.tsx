"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { ErrorText, MODE_LABEL, PageTitle, StatusBadge } from "@/components/ui";
import { api, PrizeRow, Room } from "@/lib/api";
import { getSocket } from "@/lib/socket";
import { formatUsd, useAuth, useToast } from "@/lib/providers";

type Tab = "overview" | "rooms" | "queues" | "withdrawals" | "users" | "transactions" | "settings";

const TABS: [Tab, string][] = [
  ["overview", "Visão geral"],
  ["rooms", "Salas"],
  ["queues", "Filas"],
  ["withdrawals", "Saques"],
  ["users", "Usuários"],
  ["transactions", "Transações"],
  ["settings", "Configurações"],
];

export default function AdminPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [tab, setTab] = useState<Tab>("rooms");

  useEffect(() => {
    if (!loading && user?.role !== "ADMIN") router.push("/");
  }, [loading, user, router]);

  if (user?.role !== "ADMIN") return null;

  return (
    <div>
      <PageTitle title="Painel do administrador" />
      <div className="mb-6 flex gap-1 overflow-x-auto">
        {TABS.map(([k, label]) => (
          <button key={k} className={`btn ${tab === k ? "btn-primary" : "btn-ghost"} whitespace-nowrap`} onClick={() => setTab(k)}>
            {label}
          </button>
        ))}
      </div>
      {tab === "overview" && <Overview />}
      {tab === "rooms" && <Rooms />}
      {tab === "queues" && <Queues />}
      {tab === "withdrawals" && <Withdrawals />}
      {tab === "users" && <Users />}
      {tab === "transactions" && <Transactions />}
      {tab === "settings" && <Settings />}
    </div>
  );
}

function useAction() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      toast({ title: ok, tone: "ok" });
      return true;
    } catch (e) {
      toast({ title: "Erro", body: (e as Error).message, tone: "warn" });
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, run };
}

// ------------------------------------------------------------------ overview

function Overview() {
  const [d, setD] = useState<any>(null);
  useEffect(() => {
    api("/admin/overview").then(setD).catch(() => undefined);
  }, []);
  if (!d) return <p className="text-muted">Carregando...</p>;
  const cards: [string, string][] = [
    ["Usuários", `${d.users} (${d.verified} verificados)`],
    ["Depósitos", formatUsd(d.depositsUsd)],
    ["Prêmios pagos", formatUsd(d.prizesUsd)],
    ["Saques pagos", formatUsd(Math.abs(Number(d.withdrawalsUsd)))],
    ["Receita (rake)", formatUsd(d.rakeUsd)],
    ["Saques pendentes", String(d.pendingWithdrawals)],
    ["Salas enchendo / check-in", `${d.rooms.filling} / ${d.rooms.checkin}`],
    ["Prontas / ao vivo", `${d.rooms.ready} / ${d.rooms.live} de ${d.rooms.maxLive}`],
  ];
  return (
    <div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {cards.map(([l, v]) => (
          <div key={l} className="card p-4">
            <div className="text-xs uppercase tracking-wider text-muted">{l}</div>
            <div className="font-display mt-1 text-2xl font-bold">{v}</div>
          </div>
        ))}
      </div>
      <p className="mt-4 text-sm text-muted">
        Criação de salas: <b className="text-text">{d.roomMode === "api" ? "automática (Tournament API Krafton)" : "manual (você informa nome e senha)"}</b>
      </p>
    </div>
  );
}

// ------------------------------------------------------------------ rooms

interface AdminRoom extends Room {
  roomName: string | null;
  roomPassword: string | null;
  matchId: string | null;
  suggested: { roomName: string; password: string };
}

function Rooms() {
  const [rooms, setRooms] = useState<AdminRoom[]>([]);
  const load = useCallback(() => {
    api<AdminRoom[]>("/admin/tournaments").then(setRooms).catch(() => undefined);
  }, []);
  useEffect(() => {
    load();
    const s = getSocket();
    let t: ReturnType<typeof setTimeout> | null = null;
    const onUpdate = () => {
      if (!t) t = setTimeout(() => ((t = null), load()), 1500);
    };
    s.on("lobby:update", onUpdate);
    return () => {
      s.off("lobby:update", onUpdate);
      if (t) clearTimeout(t);
    };
  }, [load]);

  const order = ["READY", "CHECKIN", "LIVE", "DISPUTE_WINDOW", "OPEN"];
  const sorted = [...rooms].sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status));

  return (
    <div className="space-y-4">
      {sorted.map((r) => (
        <AdminRoomCard key={r.id} room={r} onChange={load} />
      ))}
      {rooms.length === 0 && <p className="text-muted">Nenhuma sala ativa.</p>}
    </div>
  );
}

function AdminRoomCard({ room, onChange }: { room: AdminRoom; onChange: () => void }) {
  const { busy, run } = useAction();
  const [roomName, setRoomName] = useState(room.suggested.roomName);
  const [password, setPassword] = useState(room.suggested.password);
  const [stream, setStream] = useState(room.streamUrl ?? "");
  const [matchId, setMatchId] = useState("");

  const post = (path: string, body?: unknown) => api(`/admin/tournaments/${room.id}/${path}`, { method: "POST", body });

  return (
    <div className={`card p-5 ${room.status === "READY" ? "border-violet-500/60" : ""}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="font-display text-xl font-bold">{room.title}</div>
          <div className="text-xs text-muted">
            {MODE_LABEL[room.mode]} · {room.perspective} · {room.mapName} · {room.players}/{room.maxPlayers} jogadores · {room.checkedIn} confirmados · prêmio{" "}
            {formatUsd(room.prizePoolUsd)}
          </div>
        </div>
        <StatusBadge status={room.status} />
      </div>

      {room.status === "READY" && (
        <div className="mt-4 rounded-xl border border-line bg-panel-2 p-4">
          <p className="text-sm">
            Crie a partida personalizada no PUBG ({MODE_LABEL[room.mode]} {room.perspective}, {room.mapName}) com o nome e a senha abaixo e libere para os jogadores confirmados.
          </p>
          <div className="mt-3 grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
            <input className="input" value={roomName} onChange={(e) => setRoomName(e.target.value)} placeholder="Nome da sala" />
            <input className="input" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Senha" />
            <button
              className="btn btn-primary"
              disabled={busy}
              onClick={async () => (await run(() => post("credentials", { roomName, password }), "Sala liberada para os jogadores")) && onChange()}
            >
              Liberar sala
            </button>
          </div>
        </div>
      )}

      {(room.status === "LIVE" || room.status === "DISPUTE_WINDOW") && room.roomName && (
        <p className="mt-3 text-sm text-muted">
          Sala: <b className="text-text">{room.roomName}</b> · Senha: <b className="text-text">{room.roomPassword}</b>
          {room.matchId && <> · Partida: {room.matchId}</>}
        </p>
      )}

      <div className="mt-4 flex flex-wrap gap-2">
        {room.status === "CHECKIN" && (
          <button className="btn btn-ghost" disabled={busy} onClick={async () => (await run(() => post("close-checkin"), "Check-in encerrado")) && onChange()}>
            Encerrar check-in agora
          </button>
        )}
        {(room.status === "LIVE" || room.status === "READY") && (
          <div className="flex flex-1 flex-wrap gap-2">
            <input className="input min-w-[220px] flex-1" value={stream} onChange={(e) => setStream(e.target.value)} placeholder="Link da transmissão (YouTube ou Twitch)" />
            <button className="btn btn-ghost" disabled={busy} onClick={async () => (await run(() => post("stream", { url: stream }), "Transmissão atualizada")) && onChange()}>
              Salvar transmissão
            </button>
          </div>
        )}
        {room.status === "LIVE" && (
          <div className="flex w-full flex-wrap gap-2">
            <input className="input min-w-[220px] flex-1" value={matchId} onChange={(e) => setMatchId(e.target.value)} placeholder="ID da partida PUBG (se a detecção automática não encontrar)" />
            <button className="btn btn-ghost" disabled={busy || !matchId} onClick={async () => (await run(() => post("match", { matchId }), "Resultado aplicado")) && onChange()}>
              Aplicar resultado
            </button>
            <button className="btn btn-ghost border-dashed" disabled={busy} onClick={async () => (await run(() => post("simulate-results"), "Resultado simulado")) && onChange()}>
              Simular resultado (testes)
            </button>
          </div>
        )}
        {room.status === "DISPUTE_WINDOW" && (
          <button className="btn btn-primary" disabled={busy} onClick={async () => (await run(() => post("release-prizes"), "Prêmios pagos")) && onChange()}>
            Pagar prêmios agora
          </button>
        )}
        {room.status !== "OPEN" && (
          <button
            className="btn btn-danger ml-auto"
            disabled={busy}
            onClick={async () => {
              const reason = prompt("Motivo do cancelamento (todos recebem a inscrição de volta):");
              if (reason !== null && (await run(() => post("cancel", { reason }), "Sala cancelada e inscrições devolvidas"))) onChange();
            }}
          >
            Cancelar e estornar
          </button>
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ queues

interface Template {
  id?: string;
  title: string;
  mode: "SOLO" | "DUO" | "SQUAD";
  perspective: "FPP" | "TPP";
  mapName: string;
  entryFeeUsd: number;
  rakePercentage: number;
  maxPlayers: number;
  minPlayers: number;
  startEveryMin: number;
  isActive: boolean;
  prizeTable: PrizeRow[];
}

const EMPTY: Template = {
  title: "",
  mode: "SOLO",
  perspective: "FPP",
  mapName: "Erangel",
  entryFeeUsd: 2,
  rakePercentage: 15,
  maxPlayers: 100,
  minPlayers: 60,
  startEveryMin: 0,
  isActive: true,
  prizeTable: [
    { from: 1, to: 1, percent: 25 },
    { from: 2, to: 2, percent: 15 },
    { from: 3, to: 3, percent: 10 },
    { from: 4, to: 5, percent: 6 },
    { from: 6, to: 10, percent: 3.6 },
    { from: 11, to: 20, percent: 2 },
  ],
};

function Queues() {
  const [list, setList] = useState<Template[]>([]);
  const [edit, setEdit] = useState<Template | null>(null);
  const load = useCallback(() => {
    api<any[]>("/admin/queues")
      .then((rows) => setList(rows.map((r) => ({ ...r, entryFeeUsd: Number(r.entryFeeUsd), rakePercentage: Number(r.rakePercentage) }))))
      .catch(() => undefined);
  }, []);
  useEffect(load, [load]);

  return (
    <div className="space-y-4">
      <button className="btn btn-primary" onClick={() => setEdit({ ...EMPTY })}>
        Nova fila
      </button>
      {edit && <TemplateForm value={edit} onClose={() => setEdit(null)} onSaved={() => (setEdit(null), load())} />}
      <div className="card overflow-x-auto p-2">
        <table className="table">
          <thead>
            <tr>
              <th>Fila</th>
              <th>Inscrição</th>
              <th>Rake</th>
              <th>Jogadores</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.map((t) => (
              <tr key={t.id}>
                <td>
                  <b>{t.title}</b>
                  <div className="text-xs text-muted">
                    {MODE_LABEL[t.mode]} · {t.perspective} · {t.mapName}
                  </div>
                </td>
                <td>{formatUsd(t.entryFeeUsd)}</td>
                <td>{t.rakePercentage}%</td>
                <td>
                  {t.minPlayers} a {t.maxPlayers}
                </td>
                <td>{t.isActive ? "Ativa" : "Pausada"}</td>
                <td>
                  <button className="btn btn-ghost py-1" onClick={() => setEdit(t)}>
                    Editar
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function TemplateForm({ value, onClose, onSaved }: { value: Template; onClose: () => void; onSaved: () => void }) {
  const [t, setT] = useState<Template>(value);
  const [error, setError] = useState<string | null>(null);
  const { busy, run } = useAction();
  const set = <K extends keyof Template>(k: K, v: Template[K]) => setT((x) => ({ ...x, [k]: v }));
  const total = t.prizeTable.reduce((s, r) => s + r.percent * (r.to - r.from + 1), 0);

  async function save() {
    setError(null);
    const body = {
      title: t.title,
      mode: t.mode,
      perspective: t.perspective,
      mapName: t.mapName,
      entryFeeUsd: Number(t.entryFeeUsd),
      rakePercentage: Number(t.rakePercentage),
      maxPlayers: Number(t.maxPlayers),
      minPlayers: Number(t.minPlayers),
      startEveryMin: Number(t.startEveryMin),
      isActive: t.isActive,
      prizeTable: t.prizeTable.map((r) => ({ from: Number(r.from), to: Number(r.to), percent: Number(r.percent) })),
    };
    const ok = await run(() => (t.id ? api(`/admin/queues/${t.id}`, { method: "PATCH", body }) : api("/admin/queues", { body })), "Fila salva");
    if (ok) onSaved();
  }

  return (
    <div className="card space-y-4 p-5">
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="sm:col-span-3">
          <label className="label">Nome da fila</label>
          <input className="input" value={t.title} onChange={(e) => set("title", e.target.value)} placeholder="Solo FPP · Erangel" />
        </div>
        <div>
          <label className="label">Modo</label>
          <select className="input" value={t.mode} onChange={(e) => set("mode", e.target.value as Template["mode"])}>
            <option value="SOLO">Solo</option>
            <option value="DUO">Duo</option>
            <option value="SQUAD">Squad</option>
          </select>
        </div>
        <div>
          <label className="label">Perspectiva</label>
          <select className="input" value={t.perspective} onChange={(e) => set("perspective", e.target.value as Template["perspective"])}>
            <option>FPP</option>
            <option>TPP</option>
          </select>
        </div>
        <div>
          <label className="label">Mapa</label>
          <input className="input" value={t.mapName} onChange={(e) => set("mapName", e.target.value)} />
        </div>
        <div>
          <label className="label">Inscrição (USD)</label>
          <input className="input" type="number" step="0.01" value={t.entryFeeUsd} onChange={(e) => set("entryFeeUsd", Number(e.target.value))} />
        </div>
        <div>
          <label className="label">Rake da plataforma (%)</label>
          <input className="input" type="number" step="0.5" value={t.rakePercentage} onChange={(e) => set("rakePercentage", Number(e.target.value))} />
        </div>
        <div>
          <label className="label">Início programado a cada (min, 0 = só quando lotar)</label>
          <input className="input" type="number" value={t.startEveryMin} onChange={(e) => set("startEveryMin", Number(e.target.value))} />
        </div>
        <div>
          <label className="label">Máximo de jogadores</label>
          <input className="input" type="number" value={t.maxPlayers} onChange={(e) => set("maxPlayers", Number(e.target.value))} />
        </div>
        <div>
          <label className="label">Mínimo para começar</label>
          <input className="input" type="number" value={t.minPlayers} onChange={(e) => set("minPlayers", Number(e.target.value))} />
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={t.isActive} onChange={(e) => set("isActive", e.target.checked)} /> Fila ativa
        </label>
      </div>

      <div>
        <div className="mb-2 flex items-center justify-between">
          <span className="label mb-0">Tabela de prêmios (% do prêmio para CADA colocação da faixa)</span>
          <span className={`text-sm ${total > 100 ? "text-red-300" : "text-muted"}`}>Total: {total.toFixed(1)}%</span>
        </div>
        {t.prizeTable.map((r, i) => (
          <div key={i} className="mb-2 grid grid-cols-[1fr_1fr_1fr_auto] gap-2">
            <input className="input" type="number" value={r.from} onChange={(e) => set("prizeTable", t.prizeTable.map((x, j) => (j === i ? { ...x, from: Number(e.target.value) } : x)))} />
            <input className="input" type="number" value={r.to} onChange={(e) => set("prizeTable", t.prizeTable.map((x, j) => (j === i ? { ...x, to: Number(e.target.value) } : x)))} />
            <input className="input" type="number" step="0.1" value={r.percent} onChange={(e) => set("prizeTable", t.prizeTable.map((x, j) => (j === i ? { ...x, percent: Number(e.target.value) } : x)))} />
            <button className="btn btn-ghost" onClick={() => set("prizeTable", t.prizeTable.filter((_, j) => j !== i))}>
              ✕
            </button>
          </div>
        ))}
        <button
          className="btn btn-ghost"
          onClick={() => {
            const last = t.prizeTable[t.prizeTable.length - 1];
            const from = last ? last.to + 1 : 1;
            set("prizeTable", [...t.prizeTable, { from, to: from, percent: 1 }]);
          }}
        >
          + Faixa
        </button>
      </div>
      <ErrorText error={error} />
      <div className="flex gap-2">
        <button className="btn btn-primary" disabled={busy} onClick={save}>
          Salvar fila
        </button>
        <button className="btn btn-ghost" onClick={onClose}>
          Cancelar
        </button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ withdrawals

const STAGE_LABEL: Record<string, string> = {
  REVIEW: "Aguardando aprovação",
  QUEUED: "Na fila de pagamento",
  SENDING: "Enviando",
  SENT: "Enviado, aguardando confirmação",
  ERROR: "Erro no pagamento automático",
};

function Withdrawals() {
  const [list, setList] = useState<any[]>([]);
  const [status, setStatus] = useState("PENDING");
  const { busy, run } = useAction();
  const load = useCallback(() => {
    api<any[]>(`/admin/withdrawals?status=${status}`).then(setList).catch(() => undefined);
  }, [status]);
  useEffect(load, [load]);

  return (
    <div>
      <select className="input mb-4 w-auto" value={status} onChange={(e) => setStatus(e.target.value)}>
        <option value="PENDING">Pendentes</option>
        <option value="COMPLETED">Pagos</option>
        <option value="FAILED">Recusados</option>
      </select>
      <div className="card overflow-x-auto p-2">
        <table className="table">
          <thead>
            <tr>
              <th>Data</th>
              <th>Jogador</th>
              <th>Valor</th>
              <th>Destino</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.map((w) => (
              <tr key={w.id}>
                <td className="text-muted">{new Date(w.createdAt).toLocaleString("pt-BR")}</td>
                <td>
                  {w.wallet.user.nickname}
                  <div className="text-xs text-muted">{w.wallet.user.email}</div>
                </td>
                <td className="font-semibold">{formatUsd(Math.abs(Number(w.amountUsd)))}</td>
                <td>
                  <span className="text-xs text-muted">{w.meta?.method}</span> {w.meta?.destination}
                  {w.status === "PENDING" && (
                    <div className="mt-1 text-xs">
                      <span className={w.meta?.stage === "ERROR" ? "text-red-300" : "text-amber-300"}>{STAGE_LABEL[w.meta?.stage ?? "REVIEW"] ?? w.meta?.stage}</span>
                      {w.meta?.stage === "ERROR" && w.meta?.error && <div className="max-w-xs text-red-300/80">{w.meta.error}</div>}
                    </div>
                  )}
                </td>
                <td className="whitespace-nowrap">
                  {w.status === "PENDING" && ["QUEUED", "SENDING", "SENT"].includes(w.meta?.stage) && <span className="text-xs text-muted">Processando no provedor...</span>}
                  {w.status === "PENDING" && !["QUEUED", "SENDING", "SENT"].includes(w.meta?.stage) && (
                    <>
                      <button
                        className="btn btn-primary mr-2 py-1"
                        disabled={busy}
                        onClick={async () => {
                          if (confirm("Enviar o pagamento automaticamente pelo provedor (PIX / PayPal / Stripe)?") && (await run(() => api(`/admin/withdrawals/${w.id}/pay`, { method: "POST" }), "Pagamento enviado ao provedor"))) load();
                        }}
                      >
                        Pagar automático
                      </button>
                      <button
                        className="btn btn-ghost mr-2 py-1"
                        disabled={busy}
                        onClick={async () => {
                          const reference = prompt("Pague o jogador e informe o ID/comprovante do pagamento:");
                          if (reference !== null && (await run(() => api(`/admin/withdrawals/${w.id}/approve`, { body: { reference } }), "Saque marcado como pago"))) load();
                        }}
                      >
                        Marcar pago
                      </button>
                      <button
                        className="btn btn-danger py-1"
                        disabled={busy}
                        onClick={async () => {
                          const reason = prompt("Motivo da recusa (o valor volta para a carteira):");
                          if (reason !== null && (await run(() => api(`/admin/withdrawals/${w.id}/reject`, { body: { reason } }), "Saque recusado"))) load();
                        }}
                      >
                        Recusar
                      </button>
                    </>
                  )}
                  {w.status === "COMPLETED" && <span className="text-xs text-muted">Ref: {w.gatewayTxId || "-"}</span>}
                  {w.status === "FAILED" && <span className="text-xs text-muted">{w.meta?.rejectReason}</span>}
                </td>
              </tr>
            ))}
            {list.length === 0 && (
              <tr>
                <td colSpan={5} className="py-6 text-center text-muted">
                  Nenhum saque.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ users

function Users() {
  const [list, setList] = useState<any[]>([]);
  const [search, setSearch] = useState("");
  const { busy, run } = useAction();
  const load = useCallback(() => {
    api<any[]>(`/admin/users?search=${encodeURIComponent(search)}`).then(setList).catch(() => undefined);
  }, [search]);
  useEffect(() => {
    const t = setTimeout(load, 300);
    return () => clearTimeout(t);
  }, [load]);

  return (
    <div>
      <input className="input mb-4 max-w-sm" placeholder="Buscar por nome, e-mail ou nickname" value={search} onChange={(e) => setSearch(e.target.value)} />
      <div className="card overflow-x-auto p-2">
        <table className="table">
          <thead>
            <tr>
              <th>Jogador</th>
              <th>País</th>
              <th>Saldo</th>
              <th>Grátis</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.map((u) => (
              <tr key={u.id}>
                <td>
                  <b>{u.nickname}</b> {u.role === "ADMIN" && <span className="badge bg-accent/15 text-accent">admin</span>}
                  <div className="text-xs text-muted">
                    {u.fullName} · {u.email}
                  </div>
                </td>
                <td>{u.countryCode}</td>
                <td>{formatUsd(u.wallet?.balanceUsd ?? 0)}</td>
                <td>{u.freeGamesLeft}</td>
                <td>{u.isBlocked ? <span className="text-red-300">Bloqueado</span> : u.isVerified ? "Verificado" : <span className="text-muted">Não verificado</span>}</td>
                <td>
                  <button
                    className={`btn py-1 ${u.isBlocked ? "btn-ghost" : "btn-danger"}`}
                    disabled={busy}
                    onClick={async () => (await run(() => api(`/admin/users/${u.id}`, { method: "PATCH", body: { isBlocked: !u.isBlocked } }), u.isBlocked ? "Usuário desbloqueado" : "Usuário bloqueado")) && load()}
                  >
                    {u.isBlocked ? "Desbloquear" : "Bloquear"}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ transactions

function Transactions() {
  const [list, setList] = useState<any[]>([]);
  const [type, setType] = useState("");
  useEffect(() => {
    api<any[]>(`/admin/transactions${type ? `?type=${type}` : ""}`).then(setList).catch(() => undefined);
  }, [type]);
  return (
    <div>
      <select className="input mb-4 w-auto" value={type} onChange={(e) => setType(e.target.value)}>
        <option value="">Todos os tipos</option>
        {["DEPOSIT", "ENTRY_FEE", "PRIZE_PAYOUT", "WITHDRAWAL", "REFUND", "SUBSCRIPTION"].map((t) => (
          <option key={t}>{t}</option>
        ))}
      </select>
      <div className="card overflow-x-auto p-2">
        <table className="table">
          <thead>
            <tr>
              <th>Data</th>
              <th>Jogador</th>
              <th>Tipo</th>
              <th>Valor</th>
              <th>Gateway</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {list.map((t) => (
              <tr key={t.id}>
                <td className="text-muted">{new Date(t.createdAt).toLocaleString("pt-BR")}</td>
                <td>{t.wallet.user.nickname}</td>
                <td>{t.type}</td>
                <td>{formatUsd(t.amountUsd)}</td>
                <td className="text-muted">{t.gateway}</td>
                <td>{t.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ settings

const SETTING_LABELS: Record<string, string> = {
  entryFeeDefaultUsd: "Inscrição padrão (USD)",
  rakeDefaultPct: "Rake padrão (%)",
  minDepositUsd: "Depósito mínimo (USD)",
  minWithdrawalUsd: "Saque mínimo (USD)",
  autoWithdrawals: "Saque automático ligado",
  autoWithdrawalMaxUsd: "Saque automático até (USD), acima disso o admin aprova",
  subscriptionPriceUsd: "Preço da assinatura mensal (USD)",
  subscriptionDays: "Dias da assinatura",
  subscriptionCoversEntry: "Assinatura cobre a inscrição",
  fxSpreadPct: "Spread cambial (%)",
  maxLiveRooms: "Máximo de salas ao vivo",
  checkinMinutes: "Duração do check-in (min)",
  lobbyMinutes: "Tempo para entrar no lobby (min)",
  disputeMinutes: "Janela de conferência (min)",
  ghostThresholdPct: "Cancelar sala se menos de (%) entrarem",
  resultsDelayMin: "Buscar resultado após (min ao vivo)",
  seasonStart: "Início da temporada (AAAA-MM-DD)",
  supportEmail: "E-mail de suporte",
};

function Settings() {
  const [s, setS] = useState<Record<string, any> | null>(null);
  const { busy, run } = useAction();
  useEffect(() => {
    api("/admin/settings").then(setS).catch(() => undefined);
  }, []);
  if (!s) return <p className="text-muted">Carregando...</p>;
  return (
    <div className="card max-w-3xl space-y-3 p-5">
      <div className="grid gap-3 sm:grid-cols-2">
        {Object.keys(SETTING_LABELS).map((k) => (
          <div key={k}>
            <label className="label">{SETTING_LABELS[k]}</label>
            {typeof s[k] === "boolean" ? (
              <select className="input" value={String(s[k])} onChange={(e) => setS({ ...s, [k]: e.target.value === "true" })}>
                <option value="true">Sim</option>
                <option value="false">Não</option>
              </select>
            ) : (
              <input className="input" value={s[k] ?? ""} onChange={(e) => setS({ ...s, [k]: e.target.value })} />
            )}
          </div>
        ))}
      </div>
      <button className="btn btn-primary" disabled={busy} onClick={() => run(async () => setS(await api("/admin/settings", { method: "PUT", body: s })), "Configurações salvas")}>
        Salvar configurações
      </button>
    </div>
  );
}
