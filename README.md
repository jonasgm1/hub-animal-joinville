# Hub Animal Joinville

**https://hubanimaljoinville.pages.dev**

Diretório independente de serviços de proteção animal de Joinville, Santa Catarina. O morador encontra quem pode solicitar cada serviço, o contato do responsável, a origem e a data da conferência. A agenda reúne feiras de adoção, mutirões e campanhas.

Projeto parceiro: [Castração Gratuita Joinville](https://castracaojoinville.pages.dev/).

O site é somente leitura: sem formulários, cadastro, painel ou cookies próprios. Organizadores sugerem eventos por um Formulário Google externo (`/divulgar`); a equipe confere cada envio antes de editar `data/seed.json`.

## Como a agenda se atualiza

- **Toda semana, pela equipe**: as publicações das ONGs, protetores e redes sociais são revisadas e lançadas em [`data/seed.json`](data/seed.json). A implantação sincroniza o arquivo com o banco (insere, edita e arquiva o que foi removido). Passo a passo: [docs/atualizacao-semanal.md](docs/atualizacao-semanal.md).
- **Todos os dias às 07h e às 19h (horário de Joinville)**: o Worker `hubanimaljoinville-coleta` (Cron Trigger da Cloudflare, `0 10,22 * * *` em UTC) arquiva eventos encerrados e lê, respeitando robots.txt:
  - três buscas de notícias da Prefeitura (feiras de adoção, CBEA, castração/vacinação) e a carta de castração;
  - o calendário anual de feiras do Shopping Mueller (Patinhas Carentes e Turma do Gatil);
  - a lista de feiras de Joinville do Adotar.com.br, com fichas em microformato `h-event`.

  Quando a fonte informa dia, horário e local, o evento é publicado com o selo "Coletado automaticamente de …" e o link da publicação original. A coleta não duplica eventos já na agenda (mesmo dia, horário próximo e mesmo local ou organizador), atualiza o horário quando a fonte muda e arquiva datas retiradas do calendário. Se a fonte só informa o início, a página mostra "término não informado". Uma falha da fonte não altera o que já está publicado. Detalhes em [docs/coleta.md](docs/coleta.md).

A página `/sobre` mostra a última execução de cada fonte.

## Rodar no computador

Node 24 e npm.

```sh
npm ci
npm run dev
```

O comando compila, aplica a migration no D1 local e inicia `wrangler pages dev` na porta 8787. O catálogo é carregado na primeira consulta.

## Verificar

```sh
npm run lint
npm run typecheck
npm run build
npm test
npx playwright install --with-deps chromium
npm run e2e
node scripts/smoke-collect.mjs   # consulta as fontes reais uma vez, sem gravar
```

Com Chrome já instalado, `CHROMIUM_PATH` pode apontar para ele no lugar do `playwright install`.

## Implantar

`npm run deploy` compila, roda os testes (que validam o catálogo) e publica migrations, Pages e o Worker de coleta. Configuração, backup e rollback: [docs/operacao.md](docs/operacao.md).

## Arquitetura

Astro compila o HTML-base e a marca React; um único Worker (Pages em modo avançado, `dist/_worker.js`) responde às rotas com HTML acessível e consultas D1. Busca e filtros usam formulários GET e funcionam sem JavaScript. O mesmo bundle roda como Worker com Cron Trigger, porque o Pages não executa crons. Tudo cabe no plano gratuito da Cloudflare, sem cartão de crédito.

- [Atualização semanal](docs/atualizacao-semanal.md)
- [Fontes dos registros iniciais](docs/fontes.md)
- [Coleta automática](docs/coleta.md)
- [Evidências e limites da validação](docs/validacao.md)

Código sob a licença GPL-3.0 (ver [LICENSE](LICENSE)). Publicações referenciadas, marcas, contatos e materiais de terceiros conservam seus direitos e condições de uso.

## Interface e solicitação de castração

A página inicial reúne busca, atalhos para serviços, contatos de urgência e
agenda. A direção visual usa fotografias de referência editorial, navegação
curta e superfícies claras. As referências são
[PawPaws Animal Shelter](https://dribbble.com/shots/26299691-PawPaws-Animal-Shelter)
e [The Animal Foundation](https://dribbble.com/shots/26675715-Nonprofit-Website-Design-The-Animal-Foundation).
A fotografia ilustrativa da página inicial foi gerada para o projeto.

A ficha de castração explica como pedir atendimento pelo WhatsApp do CBEA.
Quem não tem Cadastro Único pode escolher “Não” no
[formulário parceiro](https://github.com/jonasgm1/castracao-joinville).
Os comprovantes dependem da situação descrita na
[carta de serviço municipal](https://www.joinville.sc.gov.br/servicos/requerer-castracao-de-animal-domestico/).

A direção visual da página inicial também usa como referência
[The Action Lab, de Jessie Katz](https://dribbble.com/shots/26307207-Case-Study-Non-Profit-Website-Redesign).
A ilustração original de abertura foi gerada para o Hub e representa uma cena
imaginada em Joinville. As datas em destaque vêm dos registros da agenda.
