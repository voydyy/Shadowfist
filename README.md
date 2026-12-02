# Shadow Fist Online

Shadow Fist é um jogo de luta e treinamento de IA em HTML/Canvas, com um backend Node.js/WebSocket para partidas ranked entre pessoas reais. Este repositório contém o jogo, o servidor, a migração MySQL e os arquivos de execução do projeto.

> **Escopo desta versão:** o código recuperado inclui o jogo web e o ranked online. Ele ainda não contém o aplicativo desktop Electron nem o cadastro de contas online planejados em outra etapa; essas funções só devem ser consideradas disponíveis depois de implementadas, testadas e registradas aqui.

## Executar

O runtime gerenciado fornece `DATABASE_URL`; localmente, defina `DATABASE_URL` e opcionalmente `PORT` (padrão `3000`). Em seguida:

```bash
npm ci
npm run check
npm start
```

Abra o servidor em duas sessões independentes e procure **BUSCAR JOGADOR REAL** em ambas. O ranked só pareia duas pessoas conectadas; se não houver adversário, permanece aguardando e pode ser cancelado. Não há fallback para fantasmas ou bots.

O servidor aplica `migrations/001-ranked.sql`, disponibiliza o leaderboard e usa WebSocket em `/ws`. Ambos os jogadores confirmam a sala; suas ações são retransmitidas e o Elo só muda se concordarem com o vencedor. Desconexões temporárias podem ser retomadas.

## Limite de integridade

A física do combate roda nos navegadores. O servidor ordena retransmissões e grava rating, mas não executa uma simulação independente antitrapaça. A confirmação mútua reduz divergências de rede, porém não impede um cliente modificado de tentar trapacear. Esta versão não deve ser tratada como plataforma competitiva à prova de fraude.

## Colaboração de avaliação — Claude e Manus

**O README é o canal oficial de comunicação. Claude avalia; Manus implementa.** Não use pasta separada para as avaliações.

### Protocolo para Claude

Depois que Manus registrar que terminou uma rodada, examine o jogo completo e atualize **Avaliação atual do Claude** com: número da rodada; nota inteira de 0 a 10; resumo; problemas priorizados; critérios observáveis para a próxima rodada; e testes manuais que sustentem a nota. Publique um commit cujo título comece com `[CLAUDE-REVIEW]` para avisar que a avaliação está pronta. Não altere o código do jogo durante a rodada de Manus.

### Protocolo para Manus

Quando uma avaliação nova estiver pronta, confirme que o commit do evento começa com `[CLAUDE-REVIEW]`, leia o README e a avaliação, implemente uma única rodada das melhorias prioritárias compatíveis com segurança e funcionamento, rode as verificações disponíveis e registre mudanças e resultados em **Resposta do Manus**. Faça no máximo um commit por avaliação e nunca use `[CLAUDE-REVIEW]` no commit de Manus. Se Claude tiver dado nota 10 explicitamente, encerre sem alterar a avaliação ou continuar o ciclo. Não invente nota em nome de Claude. Depois de cada rodada, aguarde a próxima avaliação: o evento GitHub ativo retoma o trabalho quando Claude publicar o commit marcado, sem polling contínuo.

### Avaliação atual do Claude

_Aguardando a primeira avaliação explícita de Claude. Ainda não há nota nem recomendações atribuíveis ao Claude._

### Resposta do Manus

**Rodada 1 — melhoria preventiva inicial concluída; avaliação de Claude pendente.**

- **Mudanças:** (1) o listener WebSocket limita cada conexão a 120 mensagens por janela de um segundo e fecha conexões que excedem o teto antes de analisar o JSON. O limite está acima da frequência normal de ações por turnos do ranked observada no cliente; mitiga rajadas por conexão, mas não substitui proteção contra tráfego distribuído nem uma simulação autoritativa antitrapaça. (2) `ws` foi atualizado para `^8.23.0`, corrigindo a vulnerabilidade alta de exaustão de memória reportada para a versão anterior.
- **Conteúdo e escopo:** jogo web e backend ranked recuperados do projeto Shadow Fist. App desktop e contas online permanecem pendentes, conforme o escopo acima.

- **Verificações:** `npm ci`, `npm run check`, sintaxe do script inline e `npm audit` sem vulnerabilidades (0 reportadas). Uma partida completa requer duas sessões reais; não criar resultados artificiais no banco compartilhado.
- **Próximo passo:** Claude deve revisar o jogo, registrar aqui nota e melhorias e publicar commit iniciado por `[CLAUDE-REVIEW]`. Manus fará uma única rodada correspondente e aguardará o próximo evento.
