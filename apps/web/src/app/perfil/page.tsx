"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { ErrorText, PageTitle } from "@/components/ui";
import { api } from "@/lib/api";
import { useAuth, useCurrency, useToast } from "@/lib/providers";

const PLATFORM_LABEL = { steam: "Steam", epic: "Epic Games", psn: "PlayStation", xbox: "Xbox" };

export default function ProfilePage() {
  const { user, loading, refresh } = useAuth();
  const { currencies } = useCurrency();
  const toast = useToast();
  const router = useRouter();
  const [nickname, setNickname] = useState("");
  const [platform, setPlatform] = useState<"steam" | "epic" | "psn" | "xbox">("steam");
  const [pixKey, setPixKey] = useState("");
  const [payoutEmail, setPayoutEmail] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!loading && !user) router.push("/entrar?next=/perfil");
    if (user) {
      setNickname(user.nickname);
      setPlatform(user.platform);
      setPixKey(user.pixKey ?? "");
      setPayoutEmail(user.payoutEmail ?? "");
      setCurrency(user.preferredCurrency);
    }
  }, [user, loading, router]);

  async function verify() {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ mock?: boolean }>("/users/me/verify-nickname", { body: { nickname, platform } });
      toast({ title: "Nickname verificado!", body: r.mock ? "Ambiente de testes: verificação simulada." : "Conta PUBG vinculada com sucesso.", tone: "ok" });
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api("/users/me", {
        method: "PATCH",
        body: { pixKey: pixKey || undefined, payoutEmail: payoutEmail || undefined, preferredCurrency: currency },
      });
      toast({ title: "Perfil salvo", tone: "ok" });
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!user) return null;

  return (
    <div className="mx-auto max-w-3xl">
      <PageTitle title="Perfil" subtitle={user.email} />
      <ErrorText error={error} />
      <div className="mt-4 space-y-6">
        <div className="card p-6">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-xl font-bold">Conta PUBG</h2>
            {user.isVerified ? (
              <span className="badge bg-ok/15 text-green-300">Verificada</span>
            ) : (
              <span className="badge bg-warn/15 text-amber-300">Não verificada</span>
            )}
          </div>
          {user.isVerified ? (
            <p className="mt-3 text-sm text-muted">
              <b className="text-text">{user.nickname}</b> · {PLATFORM_LABEL[user.platform]} · ID {user.accountId}
              <br />
              O ID da conta é permanente: trocar o nickname no jogo não afeta sua conta aqui.
            </p>
          ) : (
            <>
              <p className="mt-2 text-sm text-muted">Confirmamos o seu nickname na API oficial da PUBG para liberar as salas.</p>
              <div className="mt-4 grid gap-3 sm:grid-cols-[1fr_180px_auto]">
                <input className="input" value={nickname} onChange={(e) => setNickname(e.target.value)} placeholder="Nickname (IGN)" />
                <select className="input" value={platform} onChange={(e) => setPlatform(e.target.value as typeof platform)}>
                  {Object.entries(PLATFORM_LABEL).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
                <button className="btn btn-primary" disabled={busy} onClick={verify}>
                  Verificar nick
                </button>
              </div>
            </>
          )}
        </div>

        <div className="card space-y-4 p-6">
          <h2 className="font-display text-xl font-bold">Recebimentos e preferências</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="label">Chave PIX (Brasil)</label>
              <input className="input" value={pixKey} onChange={(e) => setPixKey(e.target.value)} placeholder="CPF, e-mail, telefone ou aleatória" />
            </div>
            <div>
              <label className="label">E-mail PayPal (outros países)</label>
              <input className="input" type="email" value={payoutEmail} onChange={(e) => setPayoutEmail(e.target.value)} />
            </div>
            <div>
              <label className="label">Moeda preferida</label>
              <select className="input" value={currency} onChange={(e) => setCurrency(e.target.value)}>
                {currencies.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </div>
          </div>
          <button className="btn btn-primary" disabled={busy} onClick={save}>
            Salvar
          </button>
        </div>
      </div>
    </div>
  );
}
