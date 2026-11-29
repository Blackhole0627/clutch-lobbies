"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import { formatUsd, useAuth, useCurrency } from "@/lib/providers";

const NAV = [
  { href: "/", label: "Dashboard" },
  { href: "/salas", label: "Salas" },
  { href: "/ranking", label: "Ranking" },
  { href: "/suporte", label: "Suporte" },
];

export function Header() {
  const { user, logout } = useAuth();
  const { currency, currencies, setCurrency, format } = useCurrency();
  const pathname = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);

  const links = [...NAV, ...(user?.role === "ADMIN" ? [{ href: "/admin", label: "Admin" }] : [])];

  return (
    <header className="sticky top-0 z-40 border-b border-line bg-bg/90 backdrop-blur">
      <div className="mx-auto flex h-16 max-w-7xl items-center gap-2 px-4 sm:gap-4">
        <Link href="/" className="font-display shrink-0 whitespace-nowrap text-lg font-bold tracking-wider sm:text-xl">
          <span className="text-accent">CLUTCH</span> LOBBIES
        </Link>
        <nav className="ml-4 hidden items-center gap-1 md:flex">
          {links.map((l) => (
            <Link
              key={l.href}
              href={l.href}
              className={`rounded-lg px-3 py-2 text-sm font-medium ${
                (l.href === "/" ? pathname === "/" : pathname.startsWith(l.href)) ? "bg-panel-2 text-text" : "text-muted hover:text-text"
              }`}
            >
              {l.label}
            </Link>
          ))}
        </nav>
        <div className="ml-auto flex min-w-0 items-center gap-1.5 sm:gap-2">
          <select
            aria-label="Moeda"
            value={currency}
            onChange={(e) => setCurrency(e.target.value)}
            className="input w-auto px-2 py-1.5 text-sm"
          >
            {currencies.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          {user ? (
            <>
              <Link href="/carteira" className="btn btn-ghost hidden whitespace-nowrap py-1.5 sm:inline-flex" title={formatUsd(user.wallet?.balanceUsd ?? 0)}>
                {format(user.wallet?.balanceUsd ?? 0)}
              </Link>
              <Link href="/carteira?depositar=1" className="btn btn-primary px-3 py-1.5">
                Depositar
              </Link>
              <div className="relative">
                <button className="btn btn-ghost max-w-[44px] px-3 py-1.5 sm:max-w-[160px]" onClick={() => setOpen((o) => !o)} aria-label="Menu da conta">
                  <span className="sm:hidden">☰</span>
                  <span className="hidden truncate sm:inline">{user.nickname}</span>
                </button>
                {open && (
                  <div className="card absolute right-0 mt-2 w-48 p-1" onMouseLeave={() => setOpen(false)}>
                    <Link href="/perfil" className="block rounded-lg px-3 py-2 text-sm hover:bg-panel-2" onClick={() => setOpen(false)}>
                      Perfil
                    </Link>
                    <Link href="/carteira" className="block rounded-lg px-3 py-2 text-sm hover:bg-panel-2" onClick={() => setOpen(false)}>
                      Carteira
                    </Link>
                    <button
                      className="block w-full rounded-lg px-3 py-2 text-left text-sm text-red-300 hover:bg-panel-2"
                      onClick={() => {
                        logout();
                        setOpen(false);
                        router.push("/");
                      }}
                    >
                      Sair
                    </button>
                  </div>
                )}
              </div>
            </>
          ) : (
            <>
              <Link href={`/entrar?next=${encodeURIComponent(pathname)}`} className="btn btn-ghost px-3 py-1.5">
                Entrar
              </Link>
              <Link href="/cadastro" className="btn btn-primary hidden px-3 py-1.5 sm:inline-flex">
                Criar conta
              </Link>
            </>
          )}
        </div>
      </div>
      <nav className="flex gap-1 overflow-x-auto border-t border-line px-2 py-1 md:hidden">
        {links.map((l) => (
          <Link key={l.href} href={l.href} className="whitespace-nowrap rounded-lg px-3 py-1.5 text-sm text-muted">
            {l.label}
          </Link>
        ))}
      </nav>
    </header>
  );
}

export function Footer() {
  return (
    <footer className="mt-16 border-t border-line">
      <div className="mx-auto max-w-7xl px-4 py-8 text-xs leading-relaxed text-muted">
        <p className="font-display text-sm font-bold text-text">
          <span className="text-accent">CLUTCH</span> LOBBIES
        </p>
        <p className="mt-2">
          Competições baseadas exclusivamente em habilidade. Não oferecemos nem permitimos apostas. Proibido para menores de 18 anos.
        </p>
        <p className="mt-1">Not affiliated with or endorsed by PUBG / KRAFTON, Inc. PUBG é uma marca registrada da KRAFTON, Inc.</p>
        <p className="mt-3">© {new Date().getFullYear()} Clutch Lobbies</p>
      </div>
    </footer>
  );
}
