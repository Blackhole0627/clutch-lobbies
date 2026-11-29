"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useState } from "react";
import { ErrorText, Money, PageTitle } from "@/components/ui";
import { api } from "@/lib/api";
import { formatUsd, useAuth, useToast } from "@/lib/providers";

interface Tx {
  id: string;
  type: "DEPOSIT" | "ENTRY_FEE" | "PRIZE_PAYOUT" | "WITHDRAWAL" | "REFUND" | "SUBSCRIPTION";
  amountUsd: string;
  localAmount: string | null;
  localCurrency: string | null;
  status: "PENDING" | "COMPLETED" | "FAILED";
  createdAt: string;
}

interface Deposit {
  id: string;
  amountUsd: string;
  amountBrl: number;
  status: string;
  simulated: boolean;
  qrCode: string;
  qrCodeBase64: string;
  expiresAt: string | null;
}

const TYPE_LABEL: Record<Tx["type"], string> = {
  DEPOSIT: "Depósito",
  ENTRY_FEE: "Inscrição",
  PRIZE_PAYOUT: "Prêmio",
  WITHDRAWAL: "Saque",
  REFUND: "Estorno",
  SUBSCRIPTION: "Assinatura",
};

const STATUS_LABEL: Record<Tx["status"], string> = { PENDING: "Pendente", COMPLETED: "Concluído", FAILED: "Falhou" };

function WalletContent() {
  const { user, loading, refresh } = useAuth();
  const toast = useToast();
  const router = useRouter();
  const params = useSearchParams();
  const [txs, setTxs] = useState<Tx[]>([]);
  const [amount, setAmount] = useState(10);
  const [deposit, setDeposit] = useState<Deposit | null>(null);
  const [withdraw, setWithdraw] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [settings, setSettings] = useState<{ mode: string } | null>(null);

  const load = useCallback(() => {
    api<Tx[]>("/wallet/transactions").then(setTxs).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!loading && !user) router.push("/entrar?next=/carteira");
  }, [loading, user, router]);

  useEffect(() => {
    if (user && params.get("depositar")) document.getElementById("depositar")?.scrollIntoView({ behavior: "smooth" });
  }, [user, params]);

  useEffect(() => {
    if (user) load();
    api<{ mode: string }>("/payments/config").then(setSettings).catch(() => undefined);
  }, [user?.wallet?.balanceUsd, load]); // eslint-disable-line react-hooks/exhaustive-deps

  // poll the pending PIX until it is paid
  useEffect(() => {
    if (!deposit || deposit.status !== "PENDING") return;
    const t = setInterval(async () => {
      const d = await api<Deposit>(`/payments/deposits/${deposit.id}`).catch(() => null);
      if (d && d.status !== "PENDING") {
        setDeposit(d);
        refresh();
        load();
      }
    }, 5000);
    return () => clearInterval(t);
  }, [deposit, refresh, load]);

  async function createDeposit() {
    setBusy(true);
    setError(null);
    try {
      setDeposit(await api<Deposit>("/payments/deposits", { body: { amountUsd: amount } }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function simulate() {
    if (!deposit) return;
    const d = await api<Deposit>(`/payments/deposits/${deposit.id}/simulate-approve`, { method: "POST" });
    setDeposit(d);
    await refresh();
    load();
  }

  async function requestWithdraw() {
    setBusy(true);
    setError(null);
    try {
      await api("/payments/withdrawals", { body: { amountUsd: Number(withdraw) } });
      toast({ title: "Saque solicitado", body: "Você recebe assim que o pagamento for processado.", tone: "ok" });
      setWithdraw("");
      await refresh();
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function subscribe() {
    setBusy(true);
    try {
      await api("/users/me/subscribe", { method: "POST" });
      toast({ title: "Assinatura ativada!", tone: "ok" });
      await refresh();
      load();
    } catch (e) {
      toast({ title: "Não foi possível assinar", body: (e as Error).message, tone: "warn" });
    } finally {
      setBusy(false);
    }
  }

  if (!user) return null;

  return (
    <div>
      <PageTitle title="Carteira" subtitle="Seu saldo fica em dólar (USD) e é exibido na moeda que você escolher no topo." />
      <ErrorText error={error} />
      <div className="mt-4 grid gap-6 lg:grid-cols-3">
        <div className="card p-6">
          <div className="text-xs uppercase tracking-wider text-muted">Saldo disponível</div>
          <div className="font-display mt-1 text-4xl font-bold">
            <Money usd={user.wallet?.balanceUsd ?? 0} />
          </div>
          <div className="mt-1 text-sm text-muted">{formatUsd(user.wallet?.balanceUsd ?? 0)}</div>
          {Number(user.wallet?.lockedBalanceUsd ?? 0) > 0 && (
            <div className="mt-3 text-sm text-amber-300">Em saque: {formatUsd(user.wallet!.lockedBalanceUsd)}</div>
          )}
          <div className="mt-5 border-t border-line pt-4 text-sm">
            <div className="flex justify-between">
              <span className="text-muted">Jogos grátis</span>
              <b>{user.freeGamesLeft}</b>
            </div>
            <div className="mt-2 flex items-center justify-between">
              <span className="text-muted">Assinatura</span>
              <b>{user.subscriptionStatus === "ACTIVE" ? `até ${new Date(user.subscriptionUntil!).toLocaleDateString("pt-BR")}` : "inativa"}</b>
            </div>
            <button className="btn btn-ghost mt-3 w-full" disabled={busy} onClick={subscribe}>
              {user.subscriptionStatus === "ACTIVE" ? "Renovar assinatura mensal" : "Assinar plano mensal"}
            </button>
          </div>
        </div>

        <div className="card p-6" id="depositar">
          <h2 className="font-display text-xl font-bold">Depositar via PIX</h2>
          {!deposit || deposit.status !== "PENDING" ? (
            <>
              {deposit?.status === "COMPLETED" && (
                <p className="mt-2 rounded-lg bg-ok/10 px-3 py-2 text-sm text-green-300">Depósito confirmado! Saldo atualizado.</p>
              )}
              <div className="mt-4 grid grid-cols-3 gap-2">
                {[10, 20, 50].map((v) => (
                  <button key={v} className={`btn ${amount === v ? "btn-primary" : "btn-ghost"}`} onClick={() => setAmount(v)}>
                    US$ {v}
                  </button>
                ))}
              </div>
              <label className="label mt-4">Outro valor (USD, mínimo 10)</label>
              <input className="input" type="number" min={10} step="1" value={amount} onChange={(e) => setAmount(Number(e.target.value))} />
              <p className="mt-3 text-sm text-muted">
                Você paga <b className="text-text">
                  <Money usd={amount} />
                </b>{" "}
                e recebe exatamente {formatUsd(amount)} na carteira.
              </p>
              <button className="btn btn-primary mt-4 w-full" disabled={busy || amount < 10} onClick={createDeposit}>
                Gerar PIX
              </button>
            </>
          ) : (
            <div className="mt-4 text-center">
              <p className="text-sm text-muted">
                Pague <b className="text-text">R$ {deposit.amountBrl.toLocaleString("pt-BR", { minimumFractionDigits: 2 })}</b> com o QR code:
              </p>
              {deposit.qrCodeBase64 && !deposit.simulated && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={`data:image/png;base64,${deposit.qrCodeBase64}`} alt="QR code PIX" className="mx-auto mt-3 h-52 w-52 rounded-lg bg-white p-2" />
              )}
              <button className="btn btn-ghost mt-3 w-full text-xs" onClick={() => navigator.clipboard?.writeText(deposit.qrCode)}>
                Copiar código PIX copia e cola
              </button>
              <p className="mt-3 text-xs text-muted">Aguardando pagamento... a confirmação é automática.</p>
              {deposit.simulated && (
                <button className="btn btn-ghost mt-3 w-full border-dashed" onClick={simulate}>
                  Simular pagamento (ambiente de testes)
                </button>
              )}
            </div>
          )}
          {settings?.mode === "simulated" && <p className="mt-3 text-xs text-muted">Modo de testes: nenhum pagamento real é feito.</p>}
        </div>

        <div className="card p-6">
          <h2 className="font-display text-xl font-bold">Sacar</h2>
          <p className="mt-1 text-sm text-muted">
            {user.countryCode === "BR" ? `Chave PIX: ${user.pixKey ?? "não cadastrada"}` : `PayPal: ${user.payoutEmail ?? "não cadastrado"}`}
          </p>
          <label className="label mt-4">Valor (USD)</label>
          <input className="input" type="number" min={10} step="0.01" value={withdraw} onChange={(e) => setWithdraw(e.target.value)} placeholder="10.00" />
          <button className="btn btn-primary mt-4 w-full" disabled={busy || !withdraw} onClick={requestWithdraw}>
            Solicitar saque
          </button>
          <p className="mt-3 text-xs text-muted">Cadastre ou altere sua chave PIX / e-mail PayPal no perfil.</p>
        </div>
      </div>

      <div className="card mt-6 overflow-x-auto p-2">
        <table className="table">
          <thead>
            <tr>
              <th>Data</th>
              <th>Tipo</th>
              <th>Valor</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {txs.map((t) => (
              <tr key={t.id}>
                <td className="text-muted">{new Date(t.createdAt).toLocaleString("pt-BR")}</td>
                <td>{TYPE_LABEL[t.type]}</td>
                <td className={Number(t.amountUsd) >= 0 ? "text-green-300" : ""}>
                  {Number(t.amountUsd) >= 0 ? "+" : ""}
                  {formatUsd(t.amountUsd)}
                  {t.localAmount && t.localCurrency && <span className="ml-2 text-xs text-muted">({t.localCurrency} {Number(t.localAmount).toLocaleString("pt-BR", { minimumFractionDigits: 2 })})</span>}
                </td>
                <td className={t.status === "FAILED" ? "text-red-300" : t.status === "PENDING" ? "text-amber-300" : "text-muted"}>{STATUS_LABEL[t.status]}</td>
              </tr>
            ))}
            {txs.length === 0 && (
              <tr>
                <td colSpan={4} className="py-6 text-center text-muted">
                  Nenhuma movimentação ainda.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default function WalletPage() {
  return (
    <Suspense>
      <WalletContent />
    </Suspense>
  );
}
