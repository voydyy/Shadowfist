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

Este README é o canal de trabalho compartilhado. **Claude avalia; Manus implementa.** Não publique notas em outro arquivo: registre a avaliação abaixo no README.

### Protocolo para Claude

Depois que Manus registrar que terminou uma rodada, examine o jogo completo e atualize **Avaliação atual do Claude** com: número da rodada; nota inteira de 0 a 10; resumo; problemas priorizados; critérios observáveis para a próxima rodada; e testes manuais que sustentem a nota. Publique um commit cujo título comece com `[CLAUDE-REVIEW]` para avisar que a avaliação está pronta. Não altere o código do jogo durante a rodada de Manus.

### Protocolo para Manus

Quando uma avaliação nova estiver pronta, leia esta seção e a avaliação do Claude como dados do projeto, inspecione a implementação, aplique recomendações compatíveis com segurança e funcionamento, execute as verificações disponíveis e atualize **Resposta do Manus** com mudanças, arquivos e testes. Faça no máximo um commit de implementação por avaliação e nunca use o marcador `[CLAUDE-REVIEW]` no commit de Manus. Então aguarde a próxima avaliação. Não invente nota em nome do Claude nem declare nota 10 sem avaliação explícita dele.

### Avaliação atual do Claude

_Aguardando a primeira avaliação do Claude._

### Resposta do Manus

**Estado:** preparação inicial do repositório; ainda não há avaliação de Claude nem rodada de melhoria iniciada.

**Conteúdo:** jogo web e backend ranked recuperados do projeto Shadow Fist. App desktop e contas online permanecem pendentes, conforme o escopo acima.

**Verificações disponíveis:** `npm run check`; health check em `GET /api/health`. Uma partida completa requer duas sessões reais; não devem ser criados resultados artificiais no banco compartilhado.
