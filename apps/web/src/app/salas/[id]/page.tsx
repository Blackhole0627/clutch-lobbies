"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { Countdown, ErrorText, MODE_LABEL, Money, PrizeTableView, ProgressBar, StatusBadge, StreamEmbed } from "@/components/ui";
import { api, Room } from "@/lib/api";
import { getSocket } from "@/lib/socket";
import { useAuth, useToast } from "@/lib/providers";

interface Detail extends Room {
  me: { status: string; entryType: string; checkedIn: boolean; finalRank: number | null; kills: number | null; prizeWonUsd: string } | null;
  participants: { nickname: string; checkedIn: boolean; finalRank: number | null; kills: number | null; prizeWonUsd: string }[];
}

interface Credentials {
  roomName: string;
  password: string;
  lobbyEndsAt: string;
}

export default function RoomPage() {
  const { id } = useParams<{ id: string }>();
  const { user, refresh } = useAuth();
  const toast = useToast();
  const [room, setRoom] = useState<Detail | null>(null);
  const [creds, setCreds] = useState<Credentials | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [inNextRoom, setInNextRoom] = useState(false);

  const load = useCallback(async () => {
    try {
      const d = await api<Detail>(`/tournaments/${id}`);
      setRoom(d);
      if (d.status === "LIVE" && d.me?.status === "CHECKED_IN") {
        setCreds(await api<Credentials>(`/tournaments/${id}/credentials`).catch(() => null));
      }
      if (d.status === "CHECKIN" && !d.me && user) {
        const mine = await api<{ roomStatus: string; status: string; tournamentId: string }[]>("/tournaments/mine").catch(() => []);
        setInNextRoom(mine.some((m) => m.roomStatus === "OPEN" && (m.status === "QUEUED" || m.status === "WAITLIST")));
      }
    } catch (e) {
      setError((e as Error).message);
    }
  }, [id, user]);

  useEffect(() => {
    load();
    const s = getSocket();
    s.emit("watch", { tournamentId: id });
    const onUpdate = (d: { id: string }) => d.id === id && load();
    const onCreds = (d: Credentials & { tournamentId: string }) => d.tournamentId === id && setCreds(d);
    s.on("tournament:update", onUpdate);
    s.on("room:credentials", onCreds);
    s.on("tournament:results", load);
    return () => {
      s.emit("unwatch", { tournamentId: id });
      s.off("tournament:update", onUpdate);
      s.off("room:credentials", onCreds);
      s.off("tournament:results", load);
    };
  }, [id, load]);

  async function act(path: string, ok: string) {
    setBusy(true);
    try {
      await api(`/tournaments/${id}/${path}`, { method: "POST" });
      toast({ title: ok, tone: "ok" });
      await Promise.all([load(), refresh()]);
    } catch (e) {
      toast({ title: "Não foi possível concluir", body: (e as Error).message, tone: "warn" });
    } finally {
      setBusy(false);
    }
  }

  if (error) return <ErrorText error={error} />;
  if (!room) return <p className="text-muted">Carregando a sala...</p>;

  const results = room.status === "DISPUTE_WINDOW" || room.status === "COMPLETED";

  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <div className="space-y-6 lg:col-span-2">
        <div className="card p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <Link href="/salas" className="text-sm text-muted hover:text-text">
                ← Salas
              </Link>
              <h1 className="font-display mt-1 text-3xl font-bold">{room.title}</h1>
              <p className="text-sm text-muted">
                {MODE_LABEL[room.mode]} · {room.perspective} · {room.mapName}
              </p>
            </div>
            <StatusBadge status={room.status} />
          </div>
          <div className="mt-5">
            <div className="mb-1 flex justify-between text-sm text-muted">
              <span>
                {room.players}/{room.maxPlayers} jogadores {room.status === "CHECKIN" && `· ${room.checkedIn} confirmados`}
              </span>
              <span>mínimo {room.minPlayers}</span>
            </div>
            <ProgressBar value={room.status === "CHECKIN" ? room.checkedIn : room.players} max={room.maxPlayers} min={room.minPlayers} />
          </div>
          {room.startsAt && room.status === "OPEN" && (
            <p className="mt-3 text-sm text-muted">
              Início programado: {new Date(room.startsAt).toLocaleString("pt-BR")} (começa com {room.minPlayers}+ jogadores)
            </p>
          )}
          {room.status === "CANCELED" && room.cancelReason && (
            <p className="mt-3 rounded-lg bg-panel-2 px-3 py-2 text-sm text-muted">{room.cancelReason}. As inscrições foram devolvidas.</p>
          )}
        </div>

        {/* player action area */}
        {room.me && room.status === "CHECKIN" && room.me.status === "QUEUED" && (
          <div className="card border-warn/60 p-6 text-center">
            <p className="text-sm uppercase tracking-wider text-amber-300">Check-in aberto</p>
            <p className="font-display mt-1 text-5xl font-bold">
              <Countdown to={room.checkinEndsAt} onEnd={load} />
            </p>
            <p className="mt-2 text-sm text-muted">Confirme agora. Quem não confirmar recebe a inscrição de volta e perde a vaga.</p>
            <button className="btn btn-primary mt-4 px-8 py-3 text-base" disabled={busy} onClick={() => act("checkin", "Vaga confirmada!")}>
              Confirmar minha vaga
            </button>
          </div>
        )}
        {room.me && room.status === "CHECKIN" && room.me.status === "CHECKED_IN" && (
          <div className="card border-ok/50 p-5 text-center">
            <p className="font-semibold text-green-300">Vaga confirmada ✓</p>
            <p className="mt-1 text-sm text-muted">
              Aguardando o fim do check-in (<Countdown to={room.checkinEndsAt} onEnd={load} />). A senha da sala chega aqui na hora.
            </p>
          </div>
        )}
        {!room.me && room.status === "CHECKIN" && inNextRoom && (
          <div className="card p-5 text-center">
            <p className="font-semibold">Lista de espera</p>
            <p className="mt-1 text-sm text-muted">Se alguém não confirmar, as vagas vão para a lista de espera por ordem de chegada.</p>
            <button className="btn btn-ghost mt-3" disabled={busy} onClick={() => act("waitlist", "Você está na lista de espera")}>
              Entrar na lista de espera
            </button>
          </div>
        )}
        {room.me && room.status === "READY" && (
          <div className="card p-5 text-center">
            <p className="font-semibold">Sala pronta</p>
            <p className="mt-1 text-sm text-muted">A sala está sendo criada. O nome e a senha aparecem aqui assim que liberados.</p>
          </div>
        )}
        {creds && room.status === "LIVE" && (
          <div className="card border-ok/60 p-6">
            <p className="text-sm uppercase tracking-wider text-green-300">Sala liberada, entre no lobby</p>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <CopyField label="Nome da sala" value={creds.roomName} />
              <CopyField label="Senha" value={creds.password} />
            </div>
            <p className="mt-3 text-sm text-muted">
              Tempo para entrar no lobby: <Countdown to={creds.lobbyEndsAt} />
            </p>
          </div>
        )}
        {room.me && room.status === "OPEN" && (room.me.status === "QUEUED" || room.me.status === "WAITLIST") && (
          <div className="card flex flex-wrap items-center justify-between gap-3 p-5">
            <p className="text-sm text-muted">
              Você está na sala. Quando lotar, o check-in abre e você recebe um aviso com som.
              {room.me.status === "WAITLIST" && " Você também está na lista de espera da sala anterior."}
            </p>
            <button className="btn btn-ghost" disabled={busy} onClick={() => act("leave", "Você saiu da sala e a inscrição foi devolvida")}>
              Sair da sala
            </button>
          </div>
        )}
        {room.me && room.me.status === "NO_SHOW" && (
          <div className="card p-5 text-sm text-muted">Você não apareceu na partida. A inscrição foi devolvida.</div>
        )}
        {room.me && room.me.status === "REMOVED" && (
          <div className="card p-5 text-sm text-muted">Você não confirmou o check-in. A inscrição foi devolvida.</div>
        )}

        {room.streamUrl && (room.status === "LIVE" || results) && (
          <div className="card p-4">
            <div className="mb-3 flex items-center gap-2 font-semibold">
              <span className="live-dot" /> Assista à partida
            </div>
            <StreamEmbed url={room.streamUrl} />
          </div>
        )}

        <div className="card p-4">
          <h2 className="font-display mb-3 text-xl font-bold">{results ? "Classificação" : "Jogadores"}</h2>
          {results && room.status === "DISPUTE_WINDOW" && (
            <p className="mb-3 text-sm text-muted">
              Resultado oficial publicado. Os prêmios são creditados em <Countdown to={room.disputeEndsAt} onEnd={load} /> (janela de conferência).
            </p>
          )}
          <div className="overflow-x-auto">
            <table className="table">
              <thead>
                <tr>
                  {results && <th>#</th>}
                  <th>Jogador</th>
                  {results ? (
                    <>
                      <th>Abates</th>
                      <th>Prêmio</th>
                    </>
                  ) : (
                    <th>Check-in</th>
                  )}
                </tr>
              </thead>
              <tbody>
                {room.participants.map((p, i) => (
                  <tr key={i} className={p.nickname === user?.nickname ? "bg-accent/5" : ""}>
                    {results && <td className="font-display font-bold">{p.finalRank}º</td>}
                    <td>{p.nickname}</td>
                    {results ? (
                      <>
                        <td>{p.kills}</td>
                        <td className={Number(p.prizeWonUsd) > 0 ? "font-semibold text-accent" : "text-muted"}>
                          {Number(p.prizeWonUsd) > 0 ? <Money usd={p.prizeWonUsd} /> : "-"}
                        </td>
                      </>
                    ) : (
                      <td>{p.checkedIn ? <span className="text-green-300">✓</span> : <span className="text-muted">-</span>}</td>
                    )}
                  </tr>
                ))}
                {room.participants.length === 0 && (
                  <tr>
                    <td colSpan={4} className="text-muted">
                      Ninguém ainda.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <aside className="space-y-6">
        <div className="card p-5">
          <div className="text-xs uppercase tracking-wider text-muted">Prêmio total {results ? "" : "(estimado)"}</div>
          <div className="font-display mt-1 text-3xl font-bold text-accent">
            <Money usd={room.prizePoolUsd} />
          </div>
          <div className="mt-2 text-sm text-muted">
            Inscrição: <Money usd={room.entryFeeUsd} />
          </div>
          {room.me && results && (
            <div className="mt-4 rounded-lg bg-panel-2 p-3 text-sm">
              Sua colocação: <b>{room.me.finalRank ?? "-"}º</b> · Abates: <b>{room.me.kills ?? 0}</b>
              <br />
              Prêmio: <b className="text-accent">{Number(room.me.prizeWonUsd) > 0 ? <Money usd={room.me.prizeWonUsd} /> : "-"}</b>
            </div>
          )}
        </div>
        <div className="card p-4">
          <h3 className="font-display mb-2 text-lg font-bold">Premiação</h3>
          <PrizeTableView table={room.prizeTable} poolUsd={room.prizePoolUsd} />
          <p className="mt-3 text-xs text-muted">
            Em duplas e squads, o prêmio da colocação é dividido entre os jogadores do time.
          </p>
        </div>
      </aside>
    </div>
  );
}

function CopyField({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      className="rounded-xl border border-line bg-panel-2 p-4 text-left hover:border-accent/60"
      onClick={() => {
        navigator.clipboard?.writeText(value).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      <div className="text-xs uppercase tracking-wider text-muted">{label}</div>
      <div className="font-display mt-1 text-2xl font-bold tracking-wider">{value}</div>
      <div className="text-xs text-accent">{copied ? "Copiado!" : "Toque para copiar"}</div>
    </button>
  );
}
