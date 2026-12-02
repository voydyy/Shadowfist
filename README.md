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

## Colaboração de avaliação — Copilot e Manus

O README mantém o protocolo e o estado do ciclo. **Copilot avalia; Manus implementa.** As notas e recomendações do Copilot devem ser arquivos versionados na pasta `notas e avaliação/`.

### Protocolo para Copilot

Após Manus registrar que concluiu uma rodada, examine o jogo e crie na pasta `notas e avaliação/` um arquivo `rodada-NN.md` com número da rodada, nota inteira de 0 a 10, resumo, problemas priorizados, critérios observáveis para a próxima rodada e testes manuais que sustentem a nota. Não altere o código do jogo durante a avaliação. Quando a avaliação estiver pronta, publique um commit na branch `main` cujo título comece com `[COPILOT-REVIEW]`.

### Protocolo para Manus

Quando o evento detectar um commit cujo título começa por `[COPILOT-REVIEW]`, confirme que o próprio commit acrescentou ou atualizou um arquivo de avaliação em `notas e avaliação/`, leia o README e essa avaliação, e implemente uma única rodada das melhorias prioritárias compatíveis com segurança e funcionamento. Rode as verificações disponíveis e registre as mudanças e os resultados em **Resposta do Manus**. Faça no máximo um commit de implementação por avaliação, sem o marcador `[COPILOT-REVIEW]`. Se a nota explícita do Copilot for 10, encerre o ciclo sem alterar a avaliação. Não invente nota em nome do Copilot.

**Limite da automação:** o evento GitHub só retoma Manus quando recebe o commit marcado; ele não inicia nem controla o Copilot. O Copilot precisa efetivamente produzir e publicar a avaliação conforme o protocolo. Não há polling contínuo.

### Avaliação atual do Copilot

_Aguardando a primeira avaliação explícita do Copilot em `notas e avaliação/`. Ainda não há nota atribuível ao Copilot._

### Resposta do Manus

**Rodada 1 — melhoria preventiva inicial concluída; avaliação do Copilot pendente.**

- **Mudanças:** (1) o listener WebSocket limita cada conexão a 120 mensagens por janela de um segundo e fecha conexões que excedem o teto antes de analisar o JSON. O limite está acima da frequência normal de ações por turnos do ranked observada no cliente; mitiga rajadas por conexão, mas não substitui proteção contra tráfego distribuído nem uma simulação autoritativa antitrapaça. (2) `ws` foi atualizado para `^8.23.0`, corrigindo a vulnerabilidade alta de exaustão de memória reportada para a versão anterior.
- **Conteúdo e escopo:** jogo web e backend ranked recuperados do projeto Shadow Fist. App desktop e contas online permanecem pendentes, conforme o escopo acima.

- **Verificações:** `npm ci`, `npm run check`, sintaxe do script inline e `npm audit` sem vulnerabilidades (0 reportadas). Uma partida completa requer duas sessões reais; não criar resultados artificiais no banco compartilhado.
- **Próximo passo:** Copilot deve revisar o jogo, registrar nota e melhorias em `notas e avaliação/rodada-01.md` e publicar commit iniciado por `[COPILOT-REVIEW]`. Manus fará uma única rodada correspondente e aguardará o próximo evento.
