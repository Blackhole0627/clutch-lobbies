"use client";

import { useEffect, useState } from "react";
import { Money, PageTitle } from "@/components/ui";
import { api } from "@/lib/api";

interface Row {
  position: number;
  nickname: string;
  kills: number;
  wins: number;
  matches: number;
  prizesUsd: string;
}

export default function RankingPage() {
  const [data, setData] = useState<{ seasonStart: string; rows: Row[] } | null>(null);

  useEffect(() => {
    api<{ seasonStart: string; rows: Row[] }>("/ranking").then(setData).catch(() => undefined);
  }, []);

  return (
    <div>
      <PageTitle
        title="Ranking da temporada"
        subtitle={`Os jogadores que mais se destacam nas salas. Atualiza ao fim de cada partida.${
          data ? ` Temporada desde ${new Date(data.seasonStart).toLocaleDateString("pt-BR", { timeZone: "UTC" })}.` : ""
        }`}
      />
      <div className="card overflow-x-auto p-2">
        <table className="table">
          <thead>
            <tr>
              <th>#</th>
              <th>Jogador</th>
              <th>Abates</th>
              <th>Vitórias</th>
              <th>Partidas</th>
              <th>Prêmios</th>
            </tr>
          </thead>
          <tbody>
            {data?.rows.map((r) => (
              <tr key={r.position}>
                <td className={`font-display font-bold ${r.position <= 3 ? "text-accent" : ""}`}>{r.position}</td>
                <td className="font-semibold">{r.nickname}</td>
                <td>{r.kills}</td>
                <td>{r.wins}</td>
                <td>{r.matches}</td>
                <td className="text-accent">
                  <Money usd={r.prizesUsd} />
                </td>
              </tr>
            ))}
            {data && data.rows.length === 0 && (
              <tr>
                <td colSpan={6} className="py-8 text-center text-muted">
                  A temporada ainda não tem partidas finalizadas.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
