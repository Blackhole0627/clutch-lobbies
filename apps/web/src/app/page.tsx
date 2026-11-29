"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { MODE_LABEL, Money, ProgressBar, StatusBadge } from "@/components/ui";
import { api, Queue } from "@/lib/api";
import { subscribeLobby } from "@/lib/socket";
import { useAuth, useToast } from "@/lib/providers";

interface Mine {
  tournamentId: string;
  title: string;
  roomStatus: string;
  status: string;
  finalRank: number | null;
  prizeWonUsd: string;
}

export default function Dashboard() {
  const { user, refresh } = useAuth();
  const toast = useToast();
  const router = useRouter();
  const [queues, setQueues] = useState<Queue[]>([]);
  const [mine, setMine] = useState<Mine[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(() => {
    api<Queue[]>("/queues").then(setQueues).catch(() => undefined);
    if (user) api<Mine[]>("/tournaments/mine").then(setMine).catch(() => undefined);
  }, [user]);

  const queuesRef = useRef<Queue[]>([]);
  const mineRef = useRef<Mine[]>([]);
  queuesRef.current = queues;
  mineRef.current = mine;

  useEffect(() => {
    load();
    return subscribeLobby((rooms) => {
      let reload = false;
      setQueues(
        queuesRef.current.map((q) => {
          const current = q.openRoom ? rooms.find((r) => r.id === q.openRoom!.id) : undefined;
          if (current && current.status !== "OPEN") reload = true;
          const open = rooms.find((r) => r.templateId === q.id && r.status === "OPEN");
          return open ? { ...q, openRoom: { ...q.openRoom, ...open } } : current ? { ...q, openRoom: { ...q.openRoom!, ...current } } : q;
        }),
      );
      if (rooms.some((r) => mineRef.current.some((m) => m.tournamentId === r.id && m.roomStatus !== r.status))) reload = true;
      return reload;
    }, load);
  }, [load]);

  async function join(q: Queue) {
    if (!user) return router.push("/entrar?next=/");
    if (!user.isVerified) return router.push("/perfil?verificar=1");
    setBusy(q.id);
    try {
      const r = await api<{ tournamentId: string; entryType: string }>(`/queues/${q.id}/join`, { method: "POST" });
      toast({
        title: "Você entrou na fila!",
        body: r.entryType === "FREE" ? "Usando um dos seus jogos grátis." : r.entryType === "SUBSCRIPTION" ? "Entrada coberta pela assinatura." : "Inscrição debitada da carteira.",
        tone: "ok",
      });
      await refresh();
      router.push(`/salas/${r.tournamentId}`);
    } catch (e) {
      const msg = (e as Error).message;
      toast({ title: "Não foi possível entrar", body: msg, tone: "warn", href: msg.includes("Saldo") ? "/carteira?depositar=1" : undefined });
    } finally {
      setBusy(null);
    }
  }

  const active = mine.filter((m) => ["OPEN", "CHECKIN", "READY", "LIVE", "DISPUTE_WINDOW"].includes(m.roomStatus) && ["QUEUED", "CHECKED_IN", "WAITLIST", "PLAYED"].includes(m.status));

  return (
    <div className="space-y-10">
      <section className="card relative overflow-hidden p-6 md:p-10">
        <div className="absolute -right-24 -top-24 h-72 w-72 rounded-full bg-accent/10 blur-3xl" />
        <p className="text-sm font-semibold uppercase tracking-widest text-accent">PUBG: Battlegrounds</p>
        <h1 className="font-display mt-2 max-w-2xl text-4xl font-bold leading-tight md:text-5xl">
          Entre na fila, confirme a vaga e jogue pelo prêmio.
        </h1>
        <p className="mt-3 max-w-xl text-muted">
          Salas de até 100 jogadores montadas automaticamente. Ranking oficial pela API da PUBG e prêmios creditados direto na sua carteira.
        </p>
        <div className="mt-6 flex flex-wrap gap-3">
          {!user && (
            <Link href="/cadastro" className="btn btn-primary">
              Criar conta e ganhar 3 jogos grátis
            </Link>
          )}
          <Link href="/salas" className="btn btn-ghost">
            Ver salas
          </Link>
        </div>
        {user && (
          <div className="mt-6 grid gap-3 sm:grid-cols-3">
            <Stat label="Saldo" value={<Money usd={user.wallet?.balanceUsd ?? 0} />} />
            <Stat label="Jogos grátis" value={String(user.freeGamesLeft)} />
            <Stat
              label="Assinatura"
              value={user.subscriptionStatus === "ACTIVE" ? `Ativa até ${new Date(user.subscriptionUntil!).toLocaleDateString("pt-BR")}` : "Sem assinatura"}
            />
          </div>
        )}
        {user && !user.isVerified && (
          <div className="mt-4 rounded-lg border border-warn/40 bg-warn/10 px-4 py-3 text-sm">
            Verifique seu nickname da PUBG para entrar nas salas.{" "}
            <Link href="/perfil?verificar=1" className="font-semibold text-accent">
              Verificar agora →
            </Link>
          </div>
        )}
      </section>

      {active.length > 0 && (
        <section>
          <h2 className="font-display mb-3 text-2xl font-bold">Minhas salas</h2>
          <div className="grid gap-3 md:grid-cols-2">
            {active.map((m) => (
              <Link key={m.tournamentId} href={`/salas/${m.tournamentId}`} className="card flex items-center justify-between p-4 hover:border-accent/50">
                <span className="font-semibold">{m.title}</span>
                <StatusBadge status={m.roomStatus as never} />
              </Link>
            ))}
          </div>
        </section>
      )}

      <section>
        <h2 className="font-display mb-3 text-2xl font-bold">Filas abertas</h2>
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {queues.map((q) => (
            <div key={q.id} className="card flex flex-col gap-4 p-5">
              <div>
                <div className="font-display text-xl font-bold">{q.title}</div>
                <div className="text-xs text-muted">
                  {MODE_LABEL[q.mode]} · {q.perspective} · {q.mapName} · até {q.maxPlayers} jogadores
                </div>
              </div>
              <div>
                <div className="mb-1 flex justify-between text-xs text-muted">
                  <span>
                    {q.openRoom?.players ?? 0}/{q.maxPlayers} na sala atual
                  </span>
                  <span>início com {q.minPlayers}+</span>
                </div>
                <ProgressBar value={q.openRoom?.players ?? 0} max={q.maxPlayers} min={q.minPlayers} />
              </div>
              <div className="flex items-center justify-between text-sm">
                <span className="text-muted">
                  Inscrição{" "}
                  <b className="text-text">
                    <Money usd={q.entryFeeUsd} />
                  </b>
                </span>
                <span className="text-muted">
                  1º lugar <b className="text-accent">{q.prizeTable[0]?.percent ?? 0}%</b>
                </span>
              </div>
              <button className="btn btn-primary" disabled={busy === q.id} onClick={() => join(q)}>
                {busy === q.id ? "Entrando..." : "Entrar na fila"}
              </button>
            </div>
          ))}
          {queues.length === 0 && <p className="text-muted">Nenhuma fila aberta no momento.</p>}
        </div>
      </section>

      <section className="grid gap-4 md:grid-cols-4">
        {[
          ["1. Cadastre-se", "Verifique seu nickname na API oficial da PUBG."],
          ["2. Entre na fila", "Use um jogo grátis, a assinatura ou o saldo da carteira."],
          ["3. Confirme o check-in", "Quando a sala lota, você tem 5 minutos para confirmar."],
          ["4. Jogue e receba", "Nome e senha da sala chegam na hora. Prêmios vão para a carteira."],
        ].map(([t, d]) => (
          <div key={t} className="card p-4">
            <div className="font-display text-lg font-bold text-accent">{t}</div>
            <p className="mt-1 text-sm text-muted">{d}</p>
          </div>
        ))}
      </section>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-line bg-panel-2 p-4">
      <div className="text-xs uppercase tracking-wider text-muted">{label}</div>
      <div className="font-display mt-1 text-xl font-bold">{value}</div>
    </div>
  );
}
