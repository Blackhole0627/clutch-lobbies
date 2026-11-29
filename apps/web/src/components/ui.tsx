"use client";

import Link from "next/link";
import { ReactNode, useEffect, useState } from "react";
import type { PrizeRow, Room, RoomStatus } from "@/lib/api";
import { useCurrency } from "@/lib/providers";

export const MODE_LABEL: Record<Room["mode"], string> = { SOLO: "Solo", DUO: "Duo", SQUAD: "Squad" };

const STATUS: Record<RoomStatus, { label: string; cls: string }> = {
  OPEN: { label: "Enchendo", cls: "bg-sky-500/15 text-sky-300" },
  CHECKIN: { label: "Check-in", cls: "bg-amber-500/15 text-amber-300" },
  READY: { label: "Pronta", cls: "bg-violet-500/15 text-violet-300" },
  LIVE: { label: "Ao vivo", cls: "bg-rose-500/15 text-rose-300" },
  DISPUTE_WINDOW: { label: "Conferência", cls: "bg-orange-500/15 text-orange-300" },
  COMPLETED: { label: "Finalizada", cls: "bg-emerald-500/15 text-emerald-300" },
  CANCELED: { label: "Cancelada", cls: "bg-zinc-500/15 text-zinc-400" },
};

export function StatusBadge({ status }: { status: RoomStatus }) {
  const s = STATUS[status];
  return (
    <span className={`badge ${s.cls}`}>
      {status === "LIVE" && <span className="live-dot" />}
      {s.label}
    </span>
  );
}

export function Countdown({ to, onEnd }: { to: string | null; onEnd?: () => void }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const left = to ? Math.max(0, new Date(to).getTime() - now) : 0;
  useEffect(() => {
    if (to && left === 0) onEnd?.();
  }, [left === 0]); // eslint-disable-line react-hooks/exhaustive-deps
  const m = Math.floor(left / 60000);
  const s = Math.floor((left % 60000) / 1000);
  return (
    <span className="font-display tabular-nums">
      {String(m).padStart(2, "0")}:{String(s).padStart(2, "0")}
    </span>
  );
}

export function Money({ usd }: { usd: number | string }) {
  const { format } = useCurrency();
  return <>{format(usd)}</>;
}

export function ProgressBar({ value, max, min }: { value: number; max: number; min?: number }) {
  const pct = Math.min(100, (value / Math.max(1, max)) * 100);
  return (
    <div className="relative h-2 w-full overflow-hidden rounded-full bg-panel-2">
      <div className="h-full rounded-full bg-gradient-to-r from-accent to-accent-2" style={{ width: `${pct}%` }} />
      {min ? <div className="absolute top-0 h-full w-0.5 bg-white/40" style={{ left: `${(min / max) * 100}%` }} /> : null}
    </div>
  );
}

export function RoomCard({ room, action }: { room: Room; action?: ReactNode }) {
  return (
    <div className="card flex flex-col gap-3 p-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <Link href={`/salas/${room.id}`} className="font-display text-lg font-bold hover:text-accent">
            {room.title}
          </Link>
          <div className="text-xs text-muted">
            {MODE_LABEL[room.mode]} · {room.perspective} · {room.mapName}
          </div>
        </div>
        <StatusBadge status={room.status} />
      </div>
      <div>
        <div className="mb-1 flex justify-between text-xs text-muted">
          <span>
            {room.players}/{room.maxPlayers} jogadores
          </span>
          <span>mín. {room.minPlayers}</span>
        </div>
        <ProgressBar value={room.players} max={room.maxPlayers} min={room.minPlayers} />
      </div>
      <div className="flex items-center justify-between text-sm">
        <span className="text-muted">
          Inscrição <b className="text-text">
            <Money usd={room.entryFeeUsd} />
          </b>
        </span>
        <span className="text-muted">
          Prêmios <b className="text-accent">
            <Money usd={room.prizePoolUsd} />
          </b>
        </span>
      </div>
      {room.status === "CHECKIN" && room.checkinEndsAt && (
        <div className="text-sm text-amber-300">
          Check-in termina em <Countdown to={room.checkinEndsAt} />
        </div>
      )}
      {action}
    </div>
  );
}

export function PrizeTableView({ table, poolUsd }: { table: PrizeRow[]; poolUsd?: string }) {
  const { format } = useCurrency();
  return (
    <table className="table">
      <thead>
        <tr>
          <th>Colocação</th>
          <th>% do prêmio</th>
          {poolUsd && <th>Valor</th>}
        </tr>
      </thead>
      <tbody>
        {table.map((r) => (
          <tr key={r.from}>
            <td>{r.from === r.to ? `${r.from}º` : `${r.from}º a ${r.to}º`}</td>
            <td>{r.percent}% {r.from !== r.to && <span className="text-muted">cada</span>}</td>
            {poolUsd && <td>{format((Number(poolUsd) * r.percent) / 100)}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Embeds a YouTube or Twitch live stream. */
export function StreamEmbed({ url }: { url: string }) {
  const [host, setHost] = useState("localhost");
  useEffect(() => setHost(window.location.hostname), []);
  let src: string | null = null;
  try {
    const u = new URL(url);
    if (u.hostname.includes("twitch.tv")) {
      const channel = u.pathname.split("/").filter(Boolean)[0];
      src = `https://player.twitch.tv/?channel=${channel}&parent=${host}&muted=true`;
    } else if (u.hostname.includes("youtu")) {
      const id = u.hostname === "youtu.be" ? u.pathname.slice(1) : u.searchParams.get("v") ?? u.pathname.split("/").pop();
      src = `https://www.youtube.com/embed/${id}?autoplay=1&mute=1`;
    }
  } catch {
    src = null;
  }
  if (!src) return null;
  return (
    <div className="aspect-video w-full overflow-hidden rounded-xl border border-line bg-black">
      <iframe src={src} className="h-full w-full" allowFullScreen allow="autoplay; fullscreen" />
    </div>
  );
}

export function PageTitle({ title, subtitle, right }: { title: string; subtitle?: string; right?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="font-display text-3xl font-bold">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-muted">{subtitle}</p>}
      </div>
      {right}
    </div>
  );
}

export function ErrorText({ error }: { error: string | null }) {
  if (!error) return null;
  return <div className="rounded-lg border border-bad/40 bg-bad/10 px-3 py-2 text-sm text-red-300">{error}</div>;
}
