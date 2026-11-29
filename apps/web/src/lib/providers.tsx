"use client";

import Link from "next/link";
import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { api, setToken, getToken, User } from "./api";
import { getSocket } from "./socket";

// ------------------------------------------------------------------ auth

interface AuthState {
  user: User | null;
  loading: boolean;
  login: (token: string, user: User) => void;
  logout: () => void;
  refresh: () => Promise<void>;
}

const AuthContext = createContext<AuthState>({
  user: null,
  loading: true,
  login: () => undefined,
  logout: () => undefined,
  refresh: async () => undefined,
});

export const useAuth = () => useContext(AuthContext);

// ------------------------------------------------------------------ currency

interface FxRow {
  currency: string;
  rate: number;
  entryFeeLocal: number;
}

interface CurrencyState {
  currency: string;
  currencies: string[];
  setCurrency: (c: string) => void;
  /** Formats a USD amount in the selected currency (clean rounding with the spread, like the backend). */
  format: (usd: number | string) => string;
}

const STEPS: Record<string, number> = { USD: 0.01, BRL: 0.5, ARS: 50, CLP: 50, COP: 500, PEN: 0.5, MXN: 1 };
const SYMBOLS: Record<string, string> = { USD: "US$", BRL: "R$", ARS: "AR$", CLP: "CLP$", COP: "COP$", PEN: "S/", MXN: "MX$" };

const CurrencyContext = createContext<CurrencyState>({
  currency: "USD",
  currencies: ["USD"],
  setCurrency: () => undefined,
  format: (usd) => `US$ ${Number(usd).toFixed(2)}`,
});

export const useCurrency = () => useContext(CurrencyContext);

export function formatUsd(usd: number | string) {
  return `US$ ${Number(usd).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

// ------------------------------------------------------------------ toasts

interface Toast {
  id: number;
  title: string;
  body?: string;
  href?: string;
  tone?: "info" | "ok" | "warn";
}

const ToastContext = createContext<(t: Omit<Toast, "id">) => void>(() => undefined);
export const useToast = () => useContext(ToastContext);

function beep() {
  try {
    const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = "triangle";
    o.frequency.value = 880;
    g.gain.setValueAtTime(0.15, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.6);
    o.connect(g).connect(ctx.destination);
    o.start();
    o.stop(ctx.currentTime + 0.6);
  } catch {
    // audio blocked by the browser
  }
}

// ------------------------------------------------------------------ provider

export function Providers({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [fx, setFx] = useState<FxRow[]>([]);
  const [spread, setSpread] = useState(4);
  const [currency, setCurrencyState] = useState("USD");
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastId = useRef(1);

  const toast = useCallback((t: Omit<Toast, "id">) => {
    const id = toastId.current++;
    setToasts((list) => [...list, { ...t, id }]);
    setTimeout(() => setToasts((list) => list.filter((x) => x.id !== id)), 12000);
  }, []);

  const refresh = useCallback(async () => {
    if (!getToken()) {
      setUser(null);
      return;
    }
    try {
      setUser(await api<User>("/users/me"));
    } catch {
      setUser(null);
    }
  }, []);

  useEffect(() => {
    refresh().finally(() => setLoading(false));
    api<{ spreadPct: number; currencies: FxRow[] }>("/fx")
      .then((d) => {
        setFx(d.currencies);
        setSpread(d.spreadPct);
      })
      .catch(() => undefined);
    try {
      const saved = localStorage.getItem("clutch.currency");
      if (saved) setCurrencyState(saved);
    } catch {
      // ignore
    }
  }, [refresh]);

  useEffect(() => {
    if (user && !localStorageHas("clutch.currency")) setCurrencyState(user.preferredCurrency);
  }, [user]);

  // private real-time events
  useEffect(() => {
    if (!user) return;
    const s = getSocket();
    const onWallet = (w: { balanceUsd: string; lockedBalanceUsd: string }) => setUser((u) => (u ? { ...u, wallet: w } : u));
    const onCheckin = (d: { tournamentId: string; title: string }) => {
      beep();
      toast({ title: "Check-in aberto!", body: `${d.title}: confirme sua vaga em até 5 minutos.`, href: `/salas/${d.tournamentId}`, tone: "warn" });
    };
    const onWaitlist = (d: { tournamentId: string; title: string }) =>
      toast({ title: "Lista de espera disponível", body: `${d.title}: confirme para pegar uma vaga liberada.`, href: `/salas/${d.tournamentId}` });
    const onCreds = (d: { tournamentId: string; title: string }) => {
      beep();
      setTimeout(beep, 700);
      toast({ title: "Sala liberada!", body: `${d.title}: veja o nome e a senha e entre no lobby.`, href: `/salas/${d.tournamentId}`, tone: "ok" });
    };
    const onPrize = (d: { prizeUsd: string; rank: number }) =>
      toast({ title: "Prêmio creditado!", body: `${d.rank}º lugar: ${formatUsd(d.prizeUsd)} na sua carteira.`, href: "/carteira", tone: "ok" });
    const onDeposit = () => toast({ title: "Depósito confirmado", body: "O saldo já está na sua carteira.", href: "/carteira", tone: "ok" });
    const onWithdrawalPaid = () => toast({ title: "Saque pago!", body: "O dinheiro foi enviado para a sua conta.", href: "/carteira", tone: "ok" });
    const onWithdrawalFailed = (d: { reason?: string }) =>
      toast({ title: "Saque não concluído", body: `${d.reason ?? "O pagamento falhou"}. O valor voltou para a sua carteira.`, href: "/carteira", tone: "warn" });
    s.on("wallet:update", onWallet);
    s.on("checkin:start", onCheckin);
    s.on("waitlist:available", onWaitlist);
    s.on("room:credentials", onCreds);
    s.on("prize:paid", onPrize);
    s.on("deposit:approved", onDeposit);
    s.on("withdrawal:paid", onWithdrawalPaid);
    s.on("withdrawal:failed", onWithdrawalFailed);
    return () => {
      s.off("wallet:update", onWallet);
      s.off("checkin:start", onCheckin);
      s.off("waitlist:available", onWaitlist);
      s.off("room:credentials", onCreds);
      s.off("prize:paid", onPrize);
      s.off("deposit:approved", onDeposit);
      s.off("withdrawal:paid", onWithdrawalPaid);
      s.off("withdrawal:failed", onWithdrawalFailed);
    };
  }, [user?.id, toast]); // eslint-disable-line react-hooks/exhaustive-deps

  const auth = useMemo<AuthState>(
    () => ({
      user,
      loading,
      login: (token, u) => {
        setToken(token);
        getSocket();
        setUser(u);
        refresh();
      },
      logout: () => {
        setToken(null);
        getSocket();
        setUser(null);
      },
      refresh,
    }),
    [user, loading, refresh],
  );

  const currencyState = useMemo<CurrencyState>(() => {
    const row = fx.find((f) => f.currency === currency);
    return {
      currency: row ? currency : "USD",
      currencies: fx.length ? fx.map((f) => f.currency) : ["USD"],
      setCurrency: (c) => {
        setCurrencyState(c);
        try {
          localStorage.setItem("clutch.currency", c);
        } catch {
          // ignore
        }
      },
      format: (usd) => {
        const value = Number(usd);
        if (!row || row.currency === "USD") return formatUsd(value);
        const step = STEPS[row.currency] ?? 0.5;
        const local = value > 0 ? Math.max(0, Math.ceil((value * row.rate * (1 + spread / 100)) / step - 1e-9) * step) : 0;
        const digits = step < 1 ? 2 : 0;
        return `${SYMBOLS[row.currency] ?? row.currency} ${local.toLocaleString("pt-BR", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
      },
    };
  }, [fx, currency, spread]);

  return (
    <AuthContext.Provider value={auth}>
      <CurrencyContext.Provider value={currencyState}>
        <ToastContext.Provider value={toast}>
          {children}
          <div className="fixed bottom-4 right-4 z-50 flex w-[min(92vw,360px)] flex-col gap-2">
            {toasts.map((t) => (
              <div
                key={t.id}
                className={`card p-4 shadow-2xl ${t.tone === "ok" ? "border-ok/60" : t.tone === "warn" ? "border-warn/70" : ""}`}
              >
                <div className="font-semibold">{t.title}</div>
                {t.body && <div className="mt-1 text-sm text-muted">{t.body}</div>}
                {t.href && (
                  <Link href={t.href} className="mt-2 inline-block text-sm font-semibold text-accent">
                    Abrir →
                  </Link>
                )}
              </div>
            ))}
          </div>
        </ToastContext.Provider>
      </CurrencyContext.Provider>
    </AuthContext.Provider>
  );
}

function localStorageHas(key: string) {
  try {
    return localStorage.getItem(key) !== null;
  } catch {
    return false;
  }
}
