import { PageTitle } from "@/components/ui";

const FAQ: [string, string][] = [
  ["Como funcionam as salas?", "Cada sala tem até 100 jogadores. Quando lota, abre um check-in de 5 minutos. Quem confirma recebe o nome e a senha da sala na hora, com aviso sonoro."],
  ["E se eu não confirmar o check-in?", "Você recebe a inscrição de volta (ou o jogo grátis) e a vaga vai para a lista de espera."],
  ["E se a sala não lotar?", "Se houver horário marcado, a partida começa com quem estiver na sala, desde que tenha o mínimo de jogadores (60)."],
  ["Como o resultado é calculado?", "Lemos o resultado oficial da partida na API da PUBG: colocação e abates de cada jogador. O ranking é publicado no site."],
  ["Quando recebo o prêmio?", "Depois de uma janela de conferência de 30 minutos, o prêmio é creditado automaticamente na sua carteira."],
  ["E se eu não entrar na partida?", "Se você confirmou mas não aparece no resultado oficial, a inscrição é devolvida. Se menos de 30% dos jogadores entrarem, a sala é cancelada e todos recebem de volta."],
  ["Como deposito e saco?", "Depósitos via PIX caem na hora. Saques vão para a sua chave PIX (Brasil) ou PayPal (outros países)."],
  ["Jogos grátis e assinatura", "Todo jogador verificado ganha 3 partidas grátis. Depois, entre com saldo na carteira ou com a assinatura mensal."],
];

export default function SupportPage() {
  return (
    <div className="mx-auto max-w-3xl">
      <PageTitle title="Suporte" subtitle="Dúvidas frequentes sobre salas, pagamentos e prêmios." />
      <div className="space-y-3">
        {FAQ.map(([q, a]) => (
          <details key={q} className="card group p-4">
            <summary className="cursor-pointer list-none font-semibold">{q}</summary>
            <p className="mt-2 text-sm text-muted">{a}</p>
          </details>
        ))}
      </div>
      <p className="mt-6 text-sm text-muted">Não encontrou o que precisava? Fale com a equipe pelo e-mail de suporte informado no painel.</p>
    </div>
  );
}
