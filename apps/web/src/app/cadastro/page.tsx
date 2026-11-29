"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { FormEvent, useState } from "react";
import { ErrorText } from "@/components/ui";
import { api, User } from "@/lib/api";
import { useAuth } from "@/lib/providers";

const COUNTRIES: [string, string][] = [
  ["BR", "Brasil"],
  ["AR", "Argentina"],
  ["CL", "Chile"],
  ["CO", "Colômbia"],
  ["PE", "Peru"],
  ["MX", "México"],
  ["UY", "Uruguai"],
  ["PY", "Paraguai"],
  ["BO", "Bolívia"],
  ["US", "Estados Unidos"],
  ["PT", "Portugal"],
];

const PLATFORMS: [string, string][] = [
  ["steam", "Steam"],
  ["epic", "Epic Games"],
  ["psn", "PlayStation"],
  ["xbox", "Xbox"],
];

function isAdult(dob: string) {
  if (!dob) return false;
  const d = new Date(dob + "T00:00:00");
  const now = new Date();
  let age = now.getFullYear() - d.getFullYear();
  const m = now.getMonth() - d.getMonth();
  if (m < 0 || (m === 0 && now.getDate() < d.getDate())) age--;
  return age >= 18;
}

export default function RegisterPage() {
  const { login } = useAuth();
  const router = useRouter();
  const [form, setForm] = useState({ fullName: "", email: "", password: "", dob: "", countryCode: "BR", platform: "steam", nickname: "" });
  const [accept, setAccept] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!isAdult(form.dob)) return setError("A plataforma é exclusiva para maiores de 18 anos.");
    if (!accept) return setError("Aceite os termos para continuar.");
    setBusy(true);
    try {
      const r = await api<{ token: string; user: User }>("/auth/register", { body: form });
      login(r.token, r.user);
      router.push("/perfil?verificar=1");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="card mx-auto mt-6 max-w-xl space-y-4 p-6">
      <div>
        <h1 className="font-display text-3xl font-bold">Criar conta</h1>
        <p className="mt-1 text-sm text-muted">Novos jogadores verificados ganham 3 partidas grátis.</p>
      </div>
      <div>
        <label className="label">Nome completo</label>
        <input className="input" required value={form.fullName} onChange={set("fullName")} autoComplete="name" />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="label">E-mail</label>
          <input className="input" type="email" required value={form.email} onChange={set("email")} autoComplete="email" />
        </div>
        <div>
          <label className="label">Senha (mín. 8 caracteres)</label>
          <input className="input" type="password" required minLength={8} value={form.password} onChange={set("password")} autoComplete="new-password" />
        </div>
        <div>
          <label className="label">Data de nascimento</label>
          <input className="input" type="date" required value={form.dob} onChange={set("dob")} />
        </div>
        <div>
          <label className="label">País de residência</label>
          <select className="input" value={form.countryCode} onChange={set("countryCode")}>
            {COUNTRIES.map(([c, n]) => (
              <option key={c} value={c}>
                {n}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="label">Plataforma</label>
          <select className="input" value={form.platform} onChange={set("platform")}>
            {PLATFORMS.map(([c, n]) => (
              <option key={c} value={c}>
                {n}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="label">Nickname na PUBG (IGN)</label>
          <input className="input" required pattern="[A-Za-z0-9_\-]{2,30}" value={form.nickname} onChange={set("nickname")} />
        </div>
      </div>
      <label className="flex items-start gap-2 text-sm text-muted">
        <input type="checkbox" className="mt-1" checked={accept} onChange={(e) => setAccept(e.target.checked)} />
        Tenho 18 anos ou mais e aceito os termos de uso. As competições são baseadas em habilidade, sem apostas.
      </label>
      <ErrorText error={error} />
      <button className="btn btn-primary w-full" disabled={busy}>
        {busy ? "Criando conta..." : "Criar conta"}
      </button>
      <p className="text-center text-sm text-muted">
        Já tem conta?{" "}
        <Link href="/entrar" className="font-semibold text-accent">
          Entrar
        </Link>
      </p>
    </form>
  );
}
