"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { PageTitle, RoomCard } from "@/components/ui";
import { api, Room } from "@/lib/api";
import { subscribeLobby } from "@/lib/socket";

interface Counters {
  filling: number;
  checkin: number;
  ready: number;
  live: number;
  maxLive: number;
}

export default function RoomsPage() {
  const [rooms, setRooms] = useState<Room[]>([]);
  const [recent, setRecent] = useState<Room[]>([]);
  const [counters, setCounters] = useState<Counters | null>(null);

  const load = useCallback(() => {
    api<Room[]>("/tournaments").then(setRooms).catch(() => undefined);
    api<Counters>("/tournaments/counters").then(setCounters).catch(() => undefined);
    api<Room[]>("/tournaments/recent").then(setRecent).catch(() => undefined);
  }, []);

  const roomsRef = useRef<Room[]>([]);
  roomsRef.current = rooms;

  useEffect(() => {
    load();
    return subscribeLobby((changed) => {
      let reload = false;
      setRooms(
        roomsRef.current.map((r) => {
          const c = changed.find((x) => x.id === r.id);
          if (c && c.status !== r.status) reload = true;
          return c ? { ...r, ...c } : r;
        }),
      );
      if (changed.some((c) => !roomsRef.current.some((r) => r.id === c.id))) reload = true;
      return reload;
    }, load);
  }, [load]);

  const live = rooms.filter((r) => r.status === "LIVE");
  const others = rooms.filter((r) => r.status !== "LIVE");

  return (
    <div>
      <PageTitle
        title="Montagem das salas"
        subtitle="100 jogadores por sala. Quando lota, o check-in abre e a próxima sala já abre sozinha. Quem não confirma recebe o dinheiro de volta e a vaga vai para a lista de espera. Se não lotar até a hora marcada, começa com quem está (mínimo 60)."
      />
      {counters && (
        <div className="mb-8 grid grid-cols-2 gap-3 md:grid-cols-4">
          <Counter label="Enchendo" value={counters.filling} />
          <Counter label="Em check-in" value={counters.checkin} />
          <Counter label="Prontas" value={counters.ready} />
          <Counter label="Ao vivo" value={`${counters.live}/${counters.maxLive}`} live />
        </div>
      )}

      {live.length > 0 && (
        <section className="mb-8">
          <h2 className="font-display mb-3 text-2xl font-bold">Ao vivo agora</h2>
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {live.map((r) => (
              <RoomCard key={r.id} room={r} />
            ))}
          </div>
        </section>
      )}

      <section className="mb-8">
        <h2 className="font-display mb-3 text-2xl font-bold">Salas ativas</h2>
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {others.map((r) => (
            <RoomCard key={r.id} room={r} />
          ))}
          {others.length === 0 && <p className="text-muted">Nenhuma sala ativa. Entre em uma fila pelo dashboard.</p>}
        </div>
      </section>

      {recent.length > 0 && (
        <section>
          <h2 className="font-display mb-3 text-2xl font-bold">Últimos resultados</h2>
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {recent.map((r) => (
              <RoomCard key={r.id} room={r} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function Counter({ label, value, live }: { label: string; value: number | string; live?: boolean }) {
  return (
    <div className="card p-4">
      <div className="flex items-center gap-2 text-xs uppercase tracking-wider text-muted">
        {live && <span className="live-dot" />}
        {label}
      </div>
      <div className="font-display mt-1 text-3xl font-bold">{value}</div>
    </div>
  );
}
