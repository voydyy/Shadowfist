# Shadow Fist Online — plano de implementação

## Objetivo e comportamento

Transformar o modo ranked do HTML fornecido em partidas entre dois jogadores reais conectados, sem configurar Firebase manualmente. A busca deve aguardar ou poder ser cancelada quando não houver adversário: nunca deve iniciar contra fantasma, pool local/remota ou agente sintético. Os demais modos do jogo permanecem preservados.

## Arquitetura

- Servir o jogo original em `public/index.html`, mantendo modos, treinamento, arte e controles existentes.
- Executar `server.js` como servidor Node.js gerenciado. HTTP e WebSocket (`/ws`) compartilham o mesmo domínio; a fila só cria sala quando dois perfis estão conectados e os dois clientes confirmam.
- Usar o MySQL gerenciado do projeto (`DATABASE_URL`) para perfil, rating Elo, vitórias/derrotas e histórico de partidas. A aplicação cria as tabelas versionadas da migração ao iniciar. Não há conta Firebase, chave ou projeto para o usuário configurar.
- Identificar visitante por UUID persistido no navegador e aceitar o apelido local do jogo; não exigir login para buscar jogador.
- Atribuir um assento por jogador e transmitir as ações dos pupilos pelo WebSocket. Usar seed comum, decisão determinística e confirmação mútua dos pacotes de ação para manter as simulações em sequência, com tentativa de reconexão.
- Aplicar rating somente após os dois participantes relatarem o mesmo vencedor. Discordância, resultado não confirmado ou cancelamento pré-partida não pontuam; abandono explícito/desconexão pode adjudicar vitória ao adversário conforme o estado da sala.
- A classificação consultada pela interface vem do banco compartilhado. Recursos de fantasma podem continuar disponíveis em seções próprias, mas não entram na fila ranked.

## Estrutura real do projeto

- `public/index.html`: cópia do jogo com fila, painel de status/classificação e cliente WebSocket ranked.
- `public/manus-routes.json`: declara a página `/`, excluindo endpoints e recursos.
- `public/logo.svg`: emblema do projeto.
- `server.js`: HTTP, health check, WebSocket, fila/salas, validação, reconexão e estados de resultado.
- `db.js`: inicialização idempotente do schema, consultas de perfil/leaderboard e transações Elo.
- `migrations/001-ranked.sql`: schema MySQL para perfis e partidas.
- `package.json` e `package-lock.json`: runtime Node 22, dependências e verificações reproduzíveis.
- `Dockerfile`: servidor Node na porta de runtime para implantação gerenciada.
- `.env.example`: documenta `PORT`; `DATABASE_URL` é fornecido automaticamente pela plataforma e nunca armazenado no projeto.
- `app.config.ts`: URL HTTPS literal do emblema para metadados do projeto.

## Direção de design

- **Movimento:** HUD de torneio arcade/retrofuturista aplicado sobre a estética já existente de jogo de luta; não redesenhar a arena.
- **Princípios:** (1) presença real e status compreensível; (2) nenhuma substituição silenciosa por bot; (3) contraste alto e leitura rápida durante o combate; (4) preservar a linguagem visual e o espaço da arte original.
- **Filosofia de cor:** base quase preta para manter o foco na luta; ouro quente para rating e conquista; vermelho para risco/derrota; azul-aço para estrutura e estados neutros; verde-limão suave somente para conexão confirmada.
- **Layout:** conservar a arena central de canvas, HUD compacto e laterais assimétricas do jogo. O ranked acrescenta uma faixa estreita de status, rating e lista vertical, sem converter a tela em um grid de cards.
- **Elementos distintivos:** molduras metálicas azul-aço, brilho dourado de rating e uma marca inclinada de punho/raio inspirada no próprio nome Shadow Fist.
- **Interação:** mostrar em linguagem direta conexão, fila, assentos, partida, espera de confirmação e reconexão. A ação principal busca jogador real; cancelar sempre é visível durante a fila.
- **Animação:** manter as animações de luta existentes; usar apenas pulsação discreta na espera e transições rápidas de estado. Sem contagem regressiva falsa, loop que sugira busca local ou flashes intensos.
- **Tipografia:** manter os títulos condensados/sans-serif já empregados pelo jogo (Trebuchet MS) e usar monospace pequeno para rating/estatísticas; hierarquia curta para caber junto ao canvas.
- **Essência da marca:** “treinadores de pupilos disputam rating num arcade de luta que os conecta de verdade”; personalidade: competitiva, direta e elétrica.
- **Voz:** títulos curtos, confiantes e informativos. Exemplos: “Aguardando outro jogador real…” e “Resultado confirmado · +16 RP”.
- **Wordmark/logo:** o projeto usa um símbolo vetorial angular de punho/raio com lâminas diagonais, emoldurado por um brilho retrô; evitar depender de um texto em fonte padrão como logo.
- **Cor proprietária:** ouro elétrico `#ffcf3b`, já coerente com o HUD e a hierarquia de rating do jogo.

## Limites técnicos

A simulação de física roda nos navegadores; o servidor retransmite ações e controla as gravações de rating, mas não executa uma simulação autoritativa paralela. Confirmação bilateral reduz divergências acidentais, não elimina trapaças de clientes modificados; esta versão não deve ser divulgada como anticheat competitivo. Fila e salas são memória volátil de um único processo; perfis e resultados confirmados sobrevivem no banco. A URL de Preview é adequada a validação compartilhada, mas não é publicação permanente. `publishing.auto_publish` permanece desativado; publicar requer uma ação explícita separada.
