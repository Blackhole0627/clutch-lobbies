"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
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

type DepositMethod = "PIX" | "CARD" | "PAYPAL";
type WithdrawMethod = "PIX" | "PAYPAL" | "STRIPE";

interface Deposit {
  id: string;
  amountUsd: string;
  amountBrl: number | null;
  status: string;
  simulated: boolean;
  method?: DepositMethod;
  qrCode?: string;
  qrCodeBase64?: string;
  redirectUrl?: string;
  expiresAt?: string | null;
}

interface PaymentsConfig {
  simulation: boolean;
  deposit: { method: DepositMethod; mode: "live" | "simulated" }[];
  withdraw: { method: WithdrawMethod; mode: "live" | "simulated" | "manual" }[];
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
const DEPOSIT_LABEL: Record<DepositMethod, string> = { PIX: "PIX", CARD: "Cartão", PAYPAL: "PayPal" };
const WITHDRAW_LABEL: Record<WithdrawMethod, string> = { PIX: "PIX", PAYPAL: "PayPal", STRIPE: "Banco" };

function WalletContent() {
  const { user, loading, refresh } = useAuth();
  const toast = useToast();
  const router = useRouter();
  const params = useSearchParams();
  const [txs, setTxs] = useState<Tx[]>([]);
  const [amount, setAmount] = useState(10);
  const [method, setMethod] = useState<DepositMethod>("PIX");
  const [deposit, setDeposit] = useState<Deposit | null>(null);
  const [withdraw, setWithdraw] = useState("");
  const [withdrawMethod, setWithdrawMethod] = useState<WithdrawMethod>("PIX");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [config, setConfig] = useState<PaymentsConfig | null>(null);
  const handledReturn = useRef(false);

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
    api<PaymentsConfig>("/payments/config")
      .then((c) => {
        setConfig(c);
        if (user) {
          const brazil = user.countryCode === "BR";
          const deposits = c.deposit.map((d) => d.method);
          setMethod(brazil && deposits.includes("PIX") ? "PIX" : deposits.includes("CARD") ? "CARD" : deposits[0] ?? "PIX");
          setWithdrawMethod(brazil ? "PIX" : user.stripePayoutsReady ? "STRIPE" : "PAYPAL");
        }
      })
      .catch(() => undefined);
  }, [user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (user) load();
  }, [user?.wallet?.balanceUsd, load]); // eslint-disable-line react-hooks/exhaustive-deps

  // back from Stripe / PayPal: confirm the payment
  useEffect(() => {
    const id = params.get("deposito");
    if (!user || handledReturn.current) return;
    if (params.get("cancelado")) {
      handledReturn.current = true;
      toast({ title: "Pagamento cancelado", body: "Nenhum valor foi cobrado.", tone: "warn" });
      router.replace("/carteira");
      return;
    }
    if (!id) return;
    handledReturn.current = true;
    api<Deposit>(`/payments/deposits/${id}/confirm`, { method: "POST" })
      .then(async (d) => {
        setDeposit(d);
        if (d.status === "COMPLETED") await refresh();
        load();
      })
      .catch((e) => setError((e as Error).message))
      .finally(() => router.replace("/carteira"));
  }, [user, params, router, refresh, load, toast]);

  // poll a pending PIX (or a card payment still being confirmed)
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
      const d = await api<Deposit>("/payments/deposits", { body: { amountUsd: amount, method } });
      if (d.redirectUrl && !d.simulated) {
        window.location.href = d.redirectUrl;
        return;
      }
      setDeposit(d);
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
      const r = await api<{ automatic: boolean }>("/payments/withdrawals", { body: { amountUsd: Number(withdraw), method: withdrawMethod } });
      toast({
        title: "Saque solicitado",
        body: r.automatic ? "O pagamento é automático, você recebe em instantes." : "Seu saque passa por uma análise rápida antes do pagamento.",
        tone: "ok",
      });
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

  const depositMethods = config?.deposit ?? [];
  const withdrawMethods = config?.withdraw ?? [];
  const destination =
    withdrawMethod === "PIX"
      ? user.pixKey
      : withdrawMethod === "PAYPAL"
        ? user.payoutEmail
        : user.stripePayoutsReady
          ? "Conta bancária conectada"
          : null;
  const pendingPix = deposit && deposit.status === "PENDING" && (deposit.method ?? "PIX") === "PIX";
  const pendingSimulated = deposit && deposit.status === "PENDING" && deposit.simulated && deposit.method !== "PIX";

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
          <h2 className="font-display text-xl font-bold">Depositar</h2>
          {pendingPix ? (
            <div className="mt-4 text-center">
              <p className="text-sm text-muted">
                Pague <b className="text-text">R$ {(deposit.amountBrl ?? 0).toLocaleString("pt-BR", { minimumFractionDigits: 2 })}</b> com o QR code:
              </p>
              {deposit.qrCodeBase64 && !deposit.simulated && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={`data:image/png;base64,${deposit.qrCodeBase64}`} alt="QR code PIX" className="mx-auto mt-3 h-52 w-52 rounded-lg bg-white p-2" />
              )}
              <button className="btn btn-ghost mt-3 w-full text-xs" onClick={() => navigator.clipboard?.writeText(deposit.qrCode ?? "")}>
                Copiar código PIX copia e cola
              </button>
              <p className="mt-3 text-xs text-muted">Aguardando pagamento... a confirmação é automática.</p>
              {deposit.simulated && (
                <button className="btn btn-ghost mt-3 w-full border-dashed" onClick={simulate}>
                  Simular pagamento (ambiente de testes)
                </button>
              )}
            </div>
          ) : pendingSimulated ? (
            <div className="mt-4 text-center">
              <p className="text-sm text-muted">
                Pagamento de <b className="text-text">{formatUsd(deposit.amountUsd)}</b> por {DEPOSIT_LABEL[deposit.method ?? "CARD"]}.
              </p>
              <p className="mt-2 text-xs text-muted">No ambiente real você é levado para a página segura do {deposit.method === "PAYPAL" ? "PayPal" : "Stripe"}.</p>
              <button className="btn btn-ghost mt-3 w-full border-dashed" onClick={simulate}>
                Simular pagamento (ambiente de testes)
              </button>
            </div>
          ) : (
            <>
              {deposit?.status === "COMPLETED" && (
                <p className="mt-2 rounded-lg bg-ok/10 px-3 py-2 text-sm text-green-300">Depósito confirmado! Saldo atualizado.</p>
              )}
              {deposit?.status === "PENDING" && (
                <p className="mt-2 rounded-lg bg-warn/10 px-3 py-2 text-sm text-amber-300">Confirmando o pagamento... o saldo entra em instantes.</p>
              )}
              {depositMethods.length > 1 && (
                <div className="mt-4 flex gap-1 rounded-xl bg-panel-2 p-1">
                  {depositMethods.map((m) => (
                    <button key={m.method} className={`btn flex-1 py-1.5 ${method === m.method ? "btn-primary" : ""}`} onClick={() => setMethod(m.method)}>
                      {DEPOSIT_LABEL[m.method]}
                    </button>
                  ))}
                </div>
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
                Você paga{" "}
                <b className="text-text">{method === "PIX" ? <Money usd={amount} /> : formatUsd(amount)}</b> e recebe exatamente {formatUsd(amount)} na carteira.
              </p>
              <button className="btn btn-primary mt-4 w-full" disabled={busy || amount < 10 || depositMethods.length === 0} onClick={createDeposit}>
                {method === "PIX" ? "Gerar PIX" : method === "CARD" ? "Pagar com cartão" : "Pagar com PayPal"}
              </button>
            </>
          )}
          {config?.simulation && <p className="mt-3 text-xs text-muted">Modo de testes: nenhum pagamento real é feito.</p>}
        </div>

        <div className="card p-6">
          <h2 className="font-display text-xl font-bold">Sacar</h2>
          {withdrawMethods.length > 1 && (
            <div className="mt-4 flex gap-1 rounded-xl bg-panel-2 p-1">
              {withdrawMethods.map((m) => (
                <button key={m.method} className={`btn flex-1 px-2 py-1.5 ${withdrawMethod === m.method ? "btn-primary" : ""}`} onClick={() => setWithdrawMethod(m.method)}>
                  {WITHDRAW_LABEL[m.method]}
                </button>
              ))}
            </div>
          )}
          <p className="mt-3 text-sm text-muted">
            {WITHDRAW_LABEL[withdrawMethod]}:{" "}
            {destination ? (
              <b className="text-text">{destination}</b>
            ) : (
              <Link href="/perfil" className="font-semibold text-accent">
                {withdrawMethod === "STRIPE" ? "conectar no perfil" : "cadastrar no perfil"}
              </Link>
            )}
          </p>
          <label className="label mt-4">Valor (USD)</label>
          <input className="input" type="number" min={10} step="0.01" value={withdraw} onChange={(e) => setWithdraw(e.target.value)} placeholder="10.00" />
          <button className="btn btn-primary mt-4 w-full" disabled={busy || !withdraw || !destination} onClick={requestWithdraw}>
            Solicitar saque
          </button>
          <p className="mt-3 text-xs text-muted">
            {withdrawMethod === "PIX" ? "PIX em reais pela cotação do dia." : withdrawMethod === "PAYPAL" ? "Enviado em dólar para o seu PayPal." : "Enviado em dólar para a sua conta, o banco converte para a moeda local."}
          </p>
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
