# Roadmap do Saci PostgreSQL

Proposta de 12/12/2026 para manter o Saci leve, especializado em PostgreSQL e prático para quem trabalha com SQL todos os dias. A evolução deve preservar a interface minimalista, a navegação por teclado, os dois idiomas e o isolamento das sessões por aba e conexão.

Os ciclos indicam uma sequência sugerida, sem datas de lançamento definidas. Marque cada item com `[x]` após implementar e validar a mudança. A numeração **P01–P10** identifica as dez prioridades iniciais na ordem recomendada, independentemente do ciclo.

| Ciclo | Resultado esperado | Prioridades iniciais |
| --- | --- | --- |
| [1. Confiabilidade](#1-confiabilidade) | Evitar perda de trabalho e operações acidentais | P01–P03 |
| [2. Produtividade](#2-produtividade) | Escrever, corrigir e recuperar consultas com menos passos | P04–P08 |
| [3. Manipulação de dados](#3-manipulação-de-dados) | Inspecionar, editar e transferir dados com facilidade | P09 |
| [4. Administração](#4-administração) | Diagnosticar problemas e entender o banco | P10 |

As [melhorias técnicas](#melhorias-técnicas) acompanham os ciclos. As [ideias futuras](#ideias-futuras) ficam disponíveis para priorização posterior.

## 1. Confiabilidade

### P01 — Proteger transações e edições pendentes

- [x] Antes de fechar uma aba, desconectar um banco ou sair do aplicativo, verificar todas as sessões afetadas, inclusive as de conexões que deixaram de estar selecionadas na aba.
- [x] Identificar aba, banco e estado de cada transação. Oferecer voltar, fazer rollback ou fazer commit quando permitido. Tratar explicitamente transações abortadas e estados desconhecidos.
- [x] Avisar sobre alterações da grade ainda não aplicadas e permitir revisá-las ou descartá-las. Diferenciar rascunhos locais de transações do servidor.
- [x] Manter a aba aberta se a conclusão da transação falhar e informar o que ainda precisa de atenção.

### P02 — Proteger ambientes de produção

- [x] Identificar desenvolvimento, homologação e produção por nome e cor no perfil, na aba, junto ao botão Executar e na barra de status.
- [x] Oferecer modo somente leitura por conexão e sinalizar quando estiver ativo. Manter as permissões do PostgreSQL como controle de acesso.
- [x] Tornar configuráveis as confirmações de `DELETE` e `UPDATE` sem `WHERE`, `TRUNCATE`, `DROP TABLE`, `DROP DATABASE` e alterações estruturais em produção.
- [x] Analisar cada instrução com um parser compatível com PostgreSQL, inclusive em seleções e scripts. Mostrar o destino e permitir exigir o nome do banco em operações críticas.

### Privacidade local

- [x] Criar modo privado por aba ou conexão, cobrindo o histórico e a recuperação do espaço de trabalho.
- [x] Configurar retenção de histórico por perfil e permitir desativar a persistência de SQL de produção.
- [x] Oferecer criptografia local do espaço de trabalho e limpeza automática de dados sensíveis. Manter senhas no cofre do sistema.

### Sessões e limites

- [x] Mostrar quantidade de sessões por perfil, identificar as ociosas e oferecer limites configuráveis de conexões e tempo de execução.
- [x] Oferecer encerramento opcional por inatividade, preservando transações, tabelas temporárias e outros estados da sessão que o usuário precise manter.

### P03 — Automatizar testes dos fluxos críticos

- [x] Configurar Vitest para lógica TypeScript, React Testing Library para componentes e Playwright para os fluxos da interface.
- [x] Criar testes de integração em Rust com PostgreSQL de desenvolvimento para execução simultânea, isolamento entre abas e conexões, cancelamento e reconexão após falha de rede.
- [x] Cobrir fechamento com pendências, recuperação do espaço de trabalho e leitura de arquivos locais de versões anteriores.
- [x] Testar edições concorrentes na grade, paginação, filtros e exportações grandes, preservando a diferença entre `NULL` e texto vazio.
- [x] Testar sugestões SQL com aliases, schemas, nomes entre aspas e chaves estrangeiras compostas.

**Validação do ciclo.** Em um banco de desenvolvimento, abrir uma transação, trocar de conexão na mesma aba e tentar fechá-la. Conferir se o aviso identifica o banco original e se voltar preserva a sessão. Repetir ao desconectar e sair do aplicativo, incluindo uma grade com edições pendentes.

**Validação realizada em 12/12/2026.** Windows, Tauri e PostgreSQL 17 descartável. O teste de reconexão interrompe a sessão de teste no servidor e abre outra conexão. A liberação automática é conservadora e o limite de sessões se aplica às consultas do editor. Consulte [configuração e testes](README.pt-BR.md#proteção-e-privacidade) para reproduzir a validação.

## 2. Produtividade

### Editor SQL

- [x] **P04 — Formatar SQL** com `Shift+Alt+F`, oferecendo preferências de indentação, capitalização de palavras-chave e estilo.
- [x] **P05 — Localizar erros no editor** quando o servidor informar a posição. Destacar o trecho, mover o cursor e mostrar mensagem, SQLSTATE, detalhes e sugestão em um diagnóstico copiável.
- [x] Disponibilizar interface de busca e substituição e snippets personalizados.
- [x] Ampliar o autocomplete de funções PostgreSQL e mostrar documentação ao passar o mouse.
- [x] Permitir comparar dois scripts e oferecer validação sintática antes da execução.

### P06 — Biblioteca de consultas e arquivos

- [x] Abrir e salvar arquivos `.sql`.
- [x] Organizar consultas salvas em pastas, com favoritos, descrições, etiquetas, pesquisa e associação opcional a uma conexão.

### P07 — Histórico pesquisável

- [x] Combinar a busca no texto SQL com os filtros de conexão, período, sucesso ou erro e duração.
- [x] Ordenar por duração e agrupar consultas repetidas.
- [x] Favoritar uma consulta diretamente do histórico e recuperar consultas recentes por atalho.

### P08 — Gerenciamento de abas

- [x] Renomear com duplo clique, fixar, duplicar e reordenar abas por arraste.
- [x] Pesquisar abas abertas, fechar as demais ou as que estão à direita e reabrir a última fechada com `Ctrl+Shift+T`.
- [x] Indicar pendências nas abas e aplicar as proteções de P01 também no fechamento em lote.

### Primeiros passos e navegação

- [x] Destacar **Nova conexão** no explorador vazio e oferecer acesso a conexões recentes, perfis favoritos, gerenciamento e importação de configurações.
- [x] Exibir dicas discretas de atalhos quando o editor estiver vazio.
- [x] Criar uma barra inferior compacta com ambiente, versão do PostgreSQL, schema, codificação, linha e coluna do cursor, tempo de execução e quantidade de linhas.
- [x] Sinalizar na barra perda de conexão, transação aberta, modo somente leitura e quantidade de alterações pendentes.
- [x] Criar paleta de comandos com `Ctrl+Shift+P` para conectar, formatar, abrir histórico, procurar tabelas, exportar, alternar tema e acessar sessões.

**Validação do ciclo.** Abrir um arquivo SQL, formatar uma seleção, localizar um erro com posição conhecida dentro dela e recuperar a consulta pelo histórico. Conferir os atalhos e o foco em português e inglês.

**Validação realizada em 12/12/2026.** No Windows com PostgreSQL 17, salvei e reabri um arquivo SQL, formatei uma seleção, confirmei a posição de um erro após um emoji e recuperei a consulta pelo histórico. Também conferi a biblioteca após recarregar, a leitura de perfis sem credenciais, as sugestões de funções, a perda de conexão e o cancelamento do fechamento em lote. Os [atalhos e limites do ciclo](README.pt-BR.md#produtividade) estão documentados no README.

## 3. Manipulação de dados

### P09 — Grade e visualização de dados

- [x] Permitir seleção de múltiplas células, cópia com ou sem cabeçalhos e transferência de dados por copiar e colar com o Excel.
- [x] Copiar resultados como instruções `INSERT` ou JSON e exportar em XLSX e JSON.
- [x] Congelar, ocultar e reexibir colunas, pesquisar nos resultados e visualizar um registro na vertical.
- [x] Formatar datas, números e valores monetários e diferenciar visualmente `NULL` de texto vazio.
- [x] Destacar registros alterados e apresentar uma prévia do SQL equivalente antes de aplicar o lote.
- [x] Navegar até registros relacionados por chaves estrangeiras.
- [x] Abrir JSON e JSONB em árvore expansível ou texto formatado, com pesquisa de propriedades e cópia de caminhos e valores.
- [x] Importar CSV e planilhas do Excel com prévia e mapeamento de colunas.

### Consultas com grande volume de dados

- [x] Avaliar um modo rápido de leitura limitada para consultas compatíveis, sem alterar silenciosamente a semântica do SQL.
- [x] Preservar a execução completa e a exportação de todas as linhas, mesmo quando a grade limitar a prévia.
- [x] Tornar limites configuráveis e mostrar progresso, linhas lidas e consumo de recursos durante a leitura.
- [x] Medir tempo, tráfego, memória e uso de arquivos temporários em consultas grandes nos dois modos.

**Validação do ciclo.** Comparar a prévia com o arquivo completo em um resultado maior que os limites atuais de 500 linhas ou 4 MiB. Conferir valores nulos, texto vazio, Unicode e JSONB e testar uma edição concorrente.

**Validação realizada em 12/12/2026.** No Windows com PostgreSQL 17, o teste `complete_export_with_limited_preview` comparou a mesma consulta ordenada nos dois modos. As primeiras 500 linhas coincidiram. Os arquivos CSV, JSON e XLSX do modo completo continham as 2.000 linhas, inclusive texto Unicode, JSONB, texto vazio e nulos.

| Modo | Linhas lidas | Tempo local | Bytes DataRow | Grade estimada (bytes) | Temporário (bytes) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Completo | 2.000 | 9,87 ms | 563.786 | 146.784 | 533.803 |
| Prévia rápida | 500 | 4,19 ms | 140.284 | 146.784 | 132.801 |

Uma execução local mede a leitura e a preparação do resultado. DataRow contabiliza os campos e o enquadramento das mensagens do PostgreSQL. A grade estima o texto retido mais oito bytes por célula. O temporário corresponde ao CSV em disco. Essas medidas excluem o restante do tráfego de rede e a memória total do processo.

O teste de concorrência rejeitou a atualização de um registro já modificado. No desktop, validei seleção, JSONB, navegação por chave estrangeira, prévia limitada a três linhas, colagem de dados tabulados simulados, revisão do SQL e exportação e reimportação de XLSX pelos diálogos do Windows.

## 4. Administração

### P10 — Monitor de sessões e bloqueios

- [x] Listar usuário, aplicação, consulta, duração, estado e transações ociosas, com atualização automática configurável.
- [x] Mostrar quais sessões bloqueiam outras e permitir acompanhar a cadeia de bloqueios.
- [x] Oferecer ações administrativas conforme as permissões disponíveis, com identificação do alvo e confirmação.

### Painel de saúde do banco

- [x] Exibir conexões ativas e ociosas, limite configurado, consultas em execução, transações antigas e bloqueios.
- [x] Mostrar tamanho do banco, maiores tabelas, tamanho e utilização dos índices e taxa de acerto de cache.
- [x] Apresentar as últimas execuções de vacuum e analyze por tabela.

### Explorador e relacionamentos

- [x] Expandir a árvore com bancos, funções, procedures, sequences, tipos, domínios, extensões, usuários e papéis.
- [x] Integrar sessões, bloqueios, estatísticas e armazenamento à navegação do explorador.
- [x] Reunir no menu de contexto da tabela as ações de abrir dados e detalhes, copiar nome qualificado, gerar `SELECT`, `INSERT`, `UPDATE` e DDL, importar CSV e exportar dados.
- [x] Consultar dependências e abrir um diagrama navegável de tabelas e relacionamentos por chaves estrangeiras.

### Planos de execução

- [x] Destacar operações mais caras, diferenças entre linhas estimadas e reais, participação no tempo e leituras em disco.
- [x] Manter histórico de planos por consulta e permitir comparar duas execuções, respeitando as opções de privacidade.
- [x] Explicar operadores em português e inglês, considerando o tamanho da tabela e o contexto antes de recomendar mudanças de índice.

**Validação do ciclo.** Reproduzir um bloqueio entre duas sessões de desenvolvimento, identificar a sessão responsável e conferir o comportamento com permissões restritas. Comparar dois planos da mesma consulta.

**Validação realizada em 12/12/2026.** No Windows com PostgreSQL 17 descartável, o monitor identificou a cadeia de espera 112 → 104. Após confirmar banco e PID, o cancelamento interrompeu a consulta em espera. A outra sessão fez rollback. O teste de integração também recusou um alvo desatualizado e verificou a ocultação do SQL e das ações sob `SET LOCAL ROLE pg_read_all_data`. Conferi armazenamento, índices, manutenção, dependências, abertura da importação, navegação nos dois sentidos da chave estrangeira e exportação de 10.000 linhas. Comparei EXPLAIN com EXPLAIN ANALYZE da mesma consulta, confirmei as nove linhas estimadas e reais e a limpeza das comparações ao ativar a aba privada. Consulte os [limites do monitor e dos planos](README.pt-BR.md#administração).

## Melhorias técnicas

- [ ] Extrair gradualmente de `src/App.tsx` a gestão de conexões, execução, abas, transações e espaço de trabalho em hooks com testes.
- [ ] Agrupar componentes por funcionalidade e separar estilos compartilhados dos específicos de cada área.
- [ ] Centralizar chamadas `invoke` em uma camada tipada e verificar a compatibilidade entre argumentos, tipos TypeScript e dados serializados pelo Rust.
- [ ] Medir a inicialização no desktop e avaliar o carregamento sob demanda de funcionalidades pouco usadas. Usar o build de referência de 12/12/2026 para comparação, com 820,68 kB de JavaScript principal e 261,83 kB comprimidos.

## Ideias futuras

- [ ] Oferecer túnel SSH, certificados personalizados e configuração por URL de conexão.
- [ ] Integrar backup e restauração com `pg_dump` e `pg_restore`.
- [ ] Comparar schemas entre ambientes e gerar scripts de migração para revisão.
- [ ] Criar um editor visual de estruturas de tabelas.
- [ ] Disponibilizar atualização automática do aplicativo.
- [ ] Avaliar um assistente de IA opcional para explicar e revisar SQL, com controle explícito sobre os dados compartilhados.
