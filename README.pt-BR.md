<p align="center">
  <img src="src-tauri/icons/icon.png" width="112" height="112" alt="">
</p>

<h1 align="center">Saci PostgreSQL</h1>

[English](README.md) · **Português (Brasil)**

Protótipo de um cliente PostgreSQL desktop com Tauri 2, React, CodeMirror e `tokio-postgres`.

O Saci abre em inglês por padrão. Em **Settings → General → Language** (Configurações → Geral → Idioma), selecione **Português** ou **English**. A mudança é imediata e o Saci salva a preferência localmente. O SQL já aberto, os dados e as mensagens enviadas pelo PostgreSQL permanecem como vieram da origem.

## Windows x64

Baixe o instalador **setup.exe** da [última versão](https://github.com/leandrolsouza/saci-postgresql/releases/latest). O Windows pode avisar que o fornecedor é desconhecido porque o instalador não possui certificado Authenticode. O Saci busca atualizações no GitHub antes de restaurar as abas. Escolha **Instalar agora** para baixar, verificar a assinatura do Tauri e fechar o Saci para a instalação ou **Mais tarde** para continuar. O aplicativo também abre sem internet.

Consulte o [guia de publicação](RELEASING.md) para versionamento e assinatura.

## Capturas de tela

**Editor SQL e resultados** · A consulta mostra os pedidos pagos e a receita por cidade em uma livraria fictícia.

![Explorador de tabelas, consulta SQL e grade de resultados no tema claro](docs/screenshots/editor-pt-BR.png)

<details>
<summary>Comparar scripts no tema escuro</summary>

O destaque mostra a inclusão de um filtro por valor mínimo e a mudança do limite de 10 para 20 pedidos.

![Duas consultas lado a lado com as linhas adicionadas e removidas em destaque](docs/screenshots/compare-pt-BR.png)

</details>

## Executar em desenvolvimento

Instale Node.js e Rust estável (1.89 ou superior para o bloqueio do arquivo de perfis). No Windows, instale também o Microsoft C++ Build Tools com a carga de trabalho de desenvolvimento para desktop com C++ e o WebView2. Em outras plataformas, consulte os [pré-requisitos do Tauri](https://v2.tauri.app/start/prerequisites/).

```powershell
npm ci
npm run tauri dev
```

1. Na barra superior, abra **Gerenciar conexões** e selecione **Nova conexão**. Informe servidor, porta, banco, usuário e senha e confirme em **Conectar**. O TLS usa o repositório de certificados confiáveis do sistema e verifica o nome do servidor. Se estiver usando uma instância local configurada sem TLS, desmarque **Exigir TLS**.
2. Edite o SQL de exemplo e clique em **Executar** ou pressione **Ctrl+Enter** (**⌘+Enter** no macOS). O Saci executa a seleção ou, com o cursor sem seleção, a instrução atual. Para executar todo o editor, abra a seta ao lado de **Executar** e escolha **Executar script**, ou pressione **Ctrl+Shift+Enter** (**⌘+Shift+Enter** no macOS).
3. Leia o resultado na grade. Quando a execução retorna várias saídas, use as abas **Resultado 1**, **Resultado 2** e seguintes no painel **Resultados**. As abas que não couberem ficam em **Mais**. Use as setas esquerda e direita com uma aba de resultado em foco para alternar entre as saídas.

Escolha o tema em **Configurações → Aparência**. O Saci restaura o último tema escolhido ao reabrir.

## Configurações

Clique na engrenagem da barra superior ou pressione **Ctrl+,** (**⌘+,** no macOS). Pesquise pelo nome da opção ou pelo atalho. O Saci salva as alterações neste dispositivo.

Use **Ctrl++** ou **Ctrl+=** para aumentar o zoom, **Ctrl+-** para diminuir e **Ctrl+0** para voltar a 100%. No macOS, use **⌘** no lugar de Ctrl. O zoom vale para toda a interface e fica salvo em **Aparência → Tamanho da interface**.

- Em **Geral**, escolha o idioma e defina se o Saci deve restaurar abas e reconectar perfis ao iniciar. Se desativar a restauração, salve seu SQL na biblioteca ou em arquivo antes de fechar.
- Em **Aparência**, escolha o tema claro, escuro ou do sistema e ajuste o tamanho da interface. **Editor SQL** controla a digitação e **Formatação SQL** define as regras aplicadas com **Shift+Alt+F**.
- **Resultados** define os limites da grade e a apresentação dos valores. Os limites definidos na aba têm prioridade. **Conexões** define os valores iniciais de novas conexões.
- Em **Privacidade**, gerencie a criptografia das abas e a retenção do histórico. Em **Atualizações**, no Windows, escolha se o Saci deve verificar ao iniciar ou consulte a versão disponível com **Verificar agora**. A instalação ocorre antes da restauração das abas.

**Restaurar padrões** pede confirmação e preserva os perfis, a criptografia, o histórico e as abas abertas.

## Saci AI

No aplicativo desktop, abra **Configurações → Saci AI**. Selecione Ollama, LM Studio, OpenAI, Gemini, Claude, Amazon Bedrock, Grok, OpenRouter ou uma API compatível com OpenAI. Use a URL base da API, informe a chave quando necessário, clique em **Testar e listar modelos**, escolha um modelo de conversa e clique em **Salvar provedor**. O primeiro cadastro ativa o painel. Chaves ficam no cofre do sistema. Provedores remotos exigem HTTPS e podem cobrar pelo uso.

**Amazon Bedrock (chave de API)** usa a [API Converse regional](https://docs.aws.amazon.com/bedrock/latest/userguide/api-keys-use.html). Informe a região AWS e uma chave de API do Bedrock. A listagem usa `bedrock:ListFoundationModels` e `bedrock:ListInferenceProfiles`. Também é possível digitar o ID de um modelo compatível ou perfil de inferência. O chat exige `bedrock:InvokeModel` e recebe a resposta completa. A listagem de um modelo não garante acesso.

1. Conecte um banco e abra **Saci AI** pelo botão de estrelas. Cada conexão começa em **Somente local**, que aceita apenas endereços de loopback. Verifique se o servidor local também faz a inferência localmente. Ao escolher um provedor externo, confirme em **Permitir nesta conexão**. A autorização vale para todos os provedores externos dessa conexão. Altere ou revogue a permissão em **Contexto e privacidade → Acesso**.
2. Clique no escudo ao lado do banco para abrir **Contexto e privacidade**. Ali, selecione os metadados que podem ser enviados e registre regras de negócio, como a definição de cliente ativo. Sem seleção manual, o painel prioriza nomes relevantes e relações por chaves estrangeiras. Use `@public.clientes` para destacar uma tabela. A seleção controla o contexto do modelo. As permissões de leitura dependem do usuário PostgreSQL.
3. Escolha o provedor e o modelo abaixo da mensagem. A estrela indica o provedor padrão. Atualize a lista após instalar um modelo. O Saci lembra a escolha por provedor e conexão. Pergunte “Quantos clientes temos?”. Revise o SQL e clique em **Executar**. Ative **Execução automática** ao lado de **Ferramentas** (o **+** dentro da caixa de mensagem) para consultar dados diretamente nessa conexão. Pedidos de código, explicações e correções ficam para revisão. Use o menu do editor ou **Ferramentas** para explicar, corrigir ou otimizar SQL e revisar sugestões de índices. Para analisar o plano, rode **EXPLAIN** na mesma aba antes de preparar a pergunta.
4. **Executar** abre o SQL em uma aba do editor e mostra o resultado na grade principal. A IA usa uma sessão separada, somente para leitura. Continue com “E por estado?” para reutilizar a aba. Se você mudar de assunto, editar o SQL ou fixar a aba, o Saci abre outra aba. O chat mostra um resumo. **Ver consulta** recupera a prévia disponível sem consultar o banco. **Executar novamente** busca dados atualizados.
5. Alterne entre a grade e o gráfico em resultados compatíveis da IA ou de consultas manuais. O gráfico mostra até 30 linhas. Exporte a prévia da IA em CSV, XLSX ou JSON sem executar o SQL de novo. Você também pode comparar duas linhas. Arraste a divisória para ajustar a largura do painel. Um clique duplo restaura a largura padrão. Use **+** no cabeçalho para iniciar uma conversa ou **Conversas recentes** para retomar uma anterior. O limite de 50 interações é compartilhado entre as conversas da sessão. Em **Mais opções**, exporte a conversa atual em Markdown ou exclua-a. As métricas usam a prévia carregada e a ordem das linhas.

**Privacidade.** O modelo recebe a pergunta, as regras locais, o contexto autorizado e até seis interações recentes do mesmo modelo e contexto. Revise SQL, erros e planos antes de enviar, pois podem conter dados sensíveis. Anexar uma grade envia até 50 linhas na próxima mensagem. O histórico criptografado opcional de um perfil guarda até 50 perguntas e respostas, sem grades nem interações com anexos. O registro de SQL no histórico comum em texto simples é opcional e independente. Abas privadas não gravam esses históricos. Regras e preferências são locais e não criptografadas. Evite incluir segredos.

**Execução.** A IA usa uma sessão isolada em transação de leitura, sem tabelas temporárias ou alterações pendentes do editor. Aceita um SELECT com funções permitidas e tabelas qualificadas por schema. O limite inicial é de 500 linhas, 4 MiB de prévia e 30 segundos. O menor tempo configurado entre a IA e o perfil prevalece. Use uma conta de leitura com privilégios mínimos e objetos confiáveis. Views, tipos e extensões do banco podem executar código. Confira a interpretação do modelo e o SQL antes de tomar decisões. Abrir no editor aplica as regras normais do editor.

## Conexões e perfis

Para reutilizar uma conexão, preencha o formulário em **Nova conexão**, clique em **Salvar como perfil** e dê um nome. Use **Testar conexão** para validar os dados atuais, inclusive durante a edição de um perfil. Depois, escolha **Salvar e conectar** para salvar o perfil e selecioná-lo no editor, ou **Salvar perfil** para apenas guardar os dados. Se o banco estiver indisponível após salvar, o perfil continua disponível para tentar conectar novamente. O topo da tela **Conexões** identifica o banco ativo, e a lista **Perfis salvos** mostra quais perfis estão conectados.

O arquivo local `connection-profiles.json` guarda os dados da conexão. O Saci guarda as senhas no Gerenciador de Credenciais do Windows, no Acesso às Chaves do macOS ou em um serviço compatível com Secret Service no Linux. No Linux, o serviço precisa estar disponível na sessão de desktop. A compilação do backend usa a biblioteca de desenvolvimento do D-Bus.

## Backup e restauração

O instalador do Windows x64 inclui `pg_dump` e `pg_restore` do PostgreSQL 19.0. Não é preciso instalar o PostgreSQL nem alterar o `PATH`. No Linux e no macOS, instale os utilitários compatíveis com o servidor e inclua a pasta deles no `PATH`. Em qualquer plataforma, para usar outra versão, defina `SACI_PG_BIN` com o caminho absoluto da pasta que contém os dois utilitários antes de abrir o Saci. Nas conexões TLS com o Amazon RDS em `rds.amazonaws.com`, o backup e a restauração usam os certificados raiz da AWS incluídos no Saci junto com os do sistema. Para outros servidores TLS, use ferramentas com suporte a `sslrootcert=system`. O Saci verifica o nome do servidor nos dois casos.

Clique com o botão direito em um banco conectado. **Backup rápido** pede o destino e cria um arquivo completo `.backup` no formato personalizado com compressão 6. Em **Backup e restauração**, escolha estrutura, dados ou ambos, filtre por schemas ou tabelas e ajuste a compressão de 0 (desativada) a 9. Os arquivos ficam sem criptografia. Acompanhe o tempo e as mensagens da ferramenta. As últimas 200 operações seguem as configurações de retenção, limpeza e privacidade do histórico SQL.

Para restaurar, abra o menu do banco de destino. Escolha um arquivo confiável, selecione todos os itens ou apenas os desejados e digite o nome do banco. Inclua as dependências necessárias, como schemas, definições das tabelas, dados, sequências e índices. Para restauração completa, use um banco vazio. O Saci executa o `pg_restore` em uma transação, sem excluir objetos nem restaurar proprietários ou permissões. Conexões somente leitura bloqueiam a restauração.

## Comparação de schemas

No aplicativo desktop, conecte os bancos e escolha **Comparar schemas** na barra superior, na paleta de comandos ou no menu de um schema no Explorador. Escolha a origem (estrutura desejada) e o destino (banco que receberá o script). É possível comparar dois schemas da mesma conexão. **Inverter lados** troca a direção e descarta o resultado anterior.

1. Use **Comparar** para ler a estrutura confirmada em cada banco. A aba mostra tabelas, colunas, chaves, constraints, índices, views e sequências. Os filtros mudam apenas o que aparece na lista. A seleção continua valendo para todos os filtros.
2. Revise o DDL lado a lado e as dependências. Remoções e conversões potencialmente destrutivas começam desmarcadas. Quando uma coluna nova tem uma única candidata à renomeação com definição equivalente, selecione a linha e confirme **Usar RENAME COLUMN** se for a mesma coluna.
3. Confira **SQL de sincronização**. Uma dependência obrigatória ausente bloqueia a geração. **Exportar SQL** salva um arquivo e **Abrir no editor SQL** cria uma aba vinculada ao destino. Nenhuma dessas ações executa a migração.
4. Para executar diretamente, clique em **Sincronizar**, confira o destino, as remoções e o SQL, digite o nome exato do banco de destino e escolha **Aplicar alterações**. O aplicativo exige essa confirmação em todos os ambientes. Conexões somente leitura permitem revisar e exportar o script.

O Saci relê os catálogos, verifica o plano e aplica as instruções selecionadas em uma transação exclusiva em outra sessão. A sincronização respeita os limites de sessões e de tempo por instrução da conexão e espera até cinco segundos por bloqueio. Se a estrutura comparada mudar antes da validação, refaça a comparação. Evite alterações estruturais concorrentes durante a execução.

O progresso conta instruções executadas. As alterações só são confirmadas no commit. Em caso de erro, o Saci tenta reverter a transação inteira. Se houver perda de conexão ou o resultado do commit for incerto, compare novamente antes de repetir. Após o commit, o Saci atualiza o Explorador e compara os schemas de novo. Diferenças desmarcadas ou que exigem revisão manual podem permanecer.

Os catálogos são lidos em transações separadas. Repita a comparação se o catálogo mudar. O recurso ignora dados, valores atuais das sequências, comentários, permissões, proprietários, tablespaces e ordem das colunas. As opções permitem ignorar nomes de índices e constraints equivalentes. Objetos complexos, como partições e tipos personalizados, podem exigir revisão manual. Funções, triggers e políticas de acesso não são sincronizadas. Revise referências externas, dependências, conversões de tipo, bloqueios e compatibilidade das views antes de executar o script inteiro em uma sessão sem transação aberta. Teste primeiro em desenvolvimento.

### Snapshots, comparações salvas e Saci AI

Em **Origem** ou **Destino**, use o disquete para salvar a estrutura atual em um arquivo `.sacischema` e a pasta para abrir um arquivo. Compare dois arquivos sem conectar um banco ou combine um arquivo com uma conexão. O formato JSON versionado (até 32 MiB) permite revisão no Git. Cada arquivo contém metadados do schema, sem linhas de tabelas ou credenciais de conexão. Revise as definições de views e valores padrão antes de compartilhar, pois podem conter informações sensíveis. Arquivos não substituem backups. Revise o SQL de arquivos antes de executá-lo. A exportação continua disponível e o editor exige destino conectado. A sincronização direta exige conexões ativas nos dois lados.

Com dois schemas conectados em modo não privado, escolha **Salvar comparação** e dê um nome. O Saci guarda localmente a direção, os nomes dos schemas, identificadores derivados das conexões e as opções. Não guarda senhas, SQL, resultados ou alterações selecionadas nessa configuração. Reconecte os bancos e escolha o nome em **Comparações salvas** para restaurar, atualizar ou excluir. Clique em **Comparar** para consultar os catálogos atuais.

Nos resultados, **Saci AI** explica diferenças, avalia riscos, sugere renomeações e propõe o preenchimento de colunas obrigatórias. Escolha o objeto em foco, as alterações selecionadas ou todas as diferenças. Inspecione **Mensagem para o provedor** antes de enviar. O recurso usa o provedor do destino, depois o da origem ou o padrão. Respeita as permissões de metadados de ambas as conexões. Arquivos exigem provedor local e o uso de nuvem exige autorização nos dois lados. A análise não executa sugestões nem altera o script.

## Explorador e editor SQL

Clique com o botão direito em uma tabela comum ou particionada e escolha **Editar estrutura**. Altere colunas, tipos, valores padrão e comentários da tabela ou das colunas. Crie ou remova chaves primárias e estrangeiras, restrições de unicidade e CHECK, índices e triggers. Para chaves compostas, marque as colunas na ordem desejada. Os novos triggers usam uma função existente e executam uma vez por linha.

Em **Revisar alterações**, confira o SQL e o banco de destino. **Voltar** preserva o rascunho. **Aplicar alterações** executa o conjunto em uma transação separada e atualiza o catálogo. A remoção de uma coluna também apaga seus dados e pode remover índices e restrições dependentes.

O **Explorador** na lateral mostra os bancos conectados e destaca o banco selecionado. Clique no nome de um banco para selecioná-lo ou use o seletor **Conexão da aba** na barra superior. Recolha ou expanda a árvore pela seta ao lado do nome. Expanda um schema para ver tabelas e views, incluindo views materializadas, e expanda um objeto para ver os nomes e tipos de suas colunas. Após criar ou alterar objetos, use **Atualizar explorador** no menu da conexão. O catálogo usa uma sessão separada e mostra objetos após o commit. Tabelas temporárias continuam disponíveis pelo editor na sessão em que foram criadas.

Dê um duplo clique em uma tabela ou view no **Explorador** para abrir seus dados em uma aba da conexão de origem. Pelo teclado, use **Enter** para abrir os dados ou **Espaço** para expandir as colunas. Use **Página anterior**, **Próxima página** e **Linhas por página** para navegar. O cabeçalho de cada coluna oferece ordenação e filtro. Para buscar pelo valor exibido, abra a célula e escolha **Filtrar por este valor**. Os filtros ativos se combinam e são aplicados no PostgreSQL antes da paginação. Clique em um filtro ativo para removê-lo. O workspace restaura a origem das abas de dados. Página, filtros e ordenação valem durante a sessão do aplicativo.

O editor sugere schemas, tabelas, views e colunas enquanto você digita. Use **Ctrl+Espaço** para abrir a lista e **Tab** ou **Enter** para inserir a opção selecionada. As sugestões incluem colunas de tabelas e views referenciadas na instrução, inclusive após um alias. O editor insere aspas quando o nome exige. **Atualizar explorador** também recarrega o autocomplete. A busca de nomes sem schema segue o `search_path` inicial da conexão.

Use o ícone **Detalhes** ao lado de uma tabela ou view no **Explorador** para consultar suas colunas, chaves, restrições, índices e DDL estrutural. A lupa **Buscar objetos** procura tabelas e views pelo nome nas conexões abertas. No editor, **Ctrl+K** (**⌘+K** no macOS) busca na conexão da aba e **Ctrl+B** (**⌘+B**) abre a definição de uma referência que o catálogo identifica sob o cursor. Ao digitar `JOIN ` ou `ON `, o autocomplete pode sugerir relacionamentos pelas chaves estrangeiras declaradas, inclusive com aliases e chaves compostas.

## Produtividade

Abra a **Paleta de comandos** pelo botão **SQL**, pelo ícone na barra superior ou com `Ctrl+Shift+P`. Pesquise um comando, navegue com as setas e pressione Enter. No macOS, use ⌘ no lugar de Ctrl.

| Atalho | Ação |
| --- | --- |
| `Shift+Alt+F` | Formatar a seleção ou todo o documento |
| `Ctrl+F` | Localizar e substituir |
| `Ctrl+O` / `Ctrl+S` | Abrir ou salvar como arquivo SQL em UTF-8 |
| `Ctrl+Shift+L` | Abrir a biblioteca de consultas |
| `Ctrl+Shift+H` | Consultar o histórico |
| `Ctrl+Shift+A` | Pesquisar abas |
| `Ctrl+Shift+T` | Reabrir uma aba fechada nesta sessão |

**Preferências de formatação** permite configurar a indentação, o estilo e as palavras-chave. **Validar SQL** analisa a seleção ou o documento localmente, sem executar. A análise local pode divergir do servidor e não verifica a existência de objetos. **Comparar scripts** aceita duas abas ou texto colado. Quando o servidor informa a posição do erro, o editor destaca o ponto no documento original. Copie a mensagem completa pelo botão ao lado do erro. Em conexões abertas, passe o mouse sobre uma função do PostgreSQL para ver assinaturas e descrições disponíveis no catálogo.

Use **Salvar consulta** para organizar SQL por pasta, descrição, etiquetas e conexão opcional. Marque **Trecho de código** para sugerir o nome no autocomplete. A biblioteca fica no espaço de trabalho e acompanha sua criptografia. Salvar explicitamente um SQL privado na biblioteca ou em arquivo cria uma cópia persistente. A prévia no navegador mantém a biblioteca apenas até recarregar.

No histórico, combine texto, conexão, período, status e duração. A opção de agrupar considera o mesmo SQL, conexão e modo, mostrando a execução mais recente ou a mais lenta conforme a ordenação. **Favorito** abre a ficha da biblioteca. A limpeza continua abrangendo toda a conexão escolhida ou todo o histórico, independentemente da busca.

Renomeie abas com duplo clique e arraste para reordenar dentro do grupo de abas fixadas ou comuns. Clique com o botão direito para acessar a paleta. O fechamento em lote preserva abas fixadas e verifica as pendências antes de fechar. A reabertura guarda até 20 abas comuns na memória, sem restaurar resultados, transações ou abas privadas.

No explorador, use a estrela para manter um perfil entre os primeiros da lista. **Conexões salvas** mostra apenas perfis desconectados, com os favoritos primeiro e os usados recentemente em seguida. **Importar perfis** abre um JSON do Saci, como `connection-profiles.json`. Escolha um perfil, revise o destino e informe a senha se necessário. O Saci ignora credenciais do arquivo e cria um perfil novo ao salvar. A barra inferior mostra versão, schema e codificação da conexão na abertura, cursor, resultado e pendências. O indicador de desconexão acompanha a sessão SQL ativa.

## Abas, sessões e transações

O seletor **Conexão da aba** altera apenas a consulta ativa. O **+** abre uma consulta com a mesma conexão da aba atual. No Explorador, use **Nova consulta** no menu de uma conexão para abrir outra aba ligada a ela. Escolha um item em **Perfis salvos** no seletor superior para conectar diretamente ou use **Nova conexão** para abrir o formulário. O botão **Executar** mostra o banco e o perfil da aba. Em **Editar perfil**, escolha uma cor opcional para identificar o ambiente na aba e junto a **Executar**. Os painéis **Resultados** e **Plano de execução** mostram o banco de origem da última execução, inclusive após trocar a conexão da aba.

Cada aba mantém seu SQL, seu último resultado e a instrução selecionada na grade. Cada combinação de aba e conexão tem sua própria sessão PostgreSQL. Ao voltar a uma conexão, a aba retoma a sessão anterior com suas tabelas temporárias e transações. O Saci avisa se identificar uma transação em aberto na conexão anterior da aba. Use **Desconectar** no menu do banco para encerrar suas sessões. As abas mantêm a conexão selecionada e podem voltar a executar ao restabelecê-la. Fechar uma aba encerra as sessões daquela aba.

A barra das abas mostra o estado da transação da consulta ativa. Use **Commit** ou **Rollback** para concluir uma transação na sessão dessa aba. Quando o PostgreSQL informa que a transação está abortada, use **Rollback** para voltar a consultar. Os controles preservam a grade e o plano já exibidos. Se o servidor impedir a leitura do estado, a barra indica que ele está indisponível.

## Histórico e organização dos painéis

O botão **Histórico de consultas**, na barra superior, mostra o SQL enviado, a conexão, o horário, a duração e o status. Escolha uma entrada e use **Abrir em nova consulta** para recuperar o texto. **Limpar histórico** vale para a conexão selecionada ou para todas, conforme o filtro. A retenção padrão é de 30 dias. Ajuste o período no painel ou use 0 para desativar e limpar o histórico. O arquivo local `query-history.json` guarda até 2.000 entradas recentes e 16 MiB de texto SQL, inclusive valores literais.

Use o botão do **Explorador** na barra superior para recolher ou abrir a lateral. Arraste a divisória vertical ou use as setas esquerda e direita com ela em foco para ajustar a largura. Dê um duplo clique na divisória ou pressione **Enter** com ela em foco para restaurar a largura padrão. O Saci restaura a largura e o último estado da lateral ao reabrir. O editor começa com 40% da altura disponível, e os resultados ficam com 60%. Arraste a divisória horizontal ou use as setas quando ela estiver em foco. Um duplo clique ou **Enter** com a divisória em foco restaura a divisão 40/60. Use **Expandir editor** ou **Expandir resultados** para ocupar toda a área da consulta. **Voltar à divisão** recupera a proporção da aba. Ao reabrir, o Saci recupera a proporção e o modo de exibição de cada aba.

## Cancelamento e planos de execução

Durante uma execução, clique em **Cancelar** na aba da consulta. O PostgreSQL interrompe a execução nessa sessão. Se a consulta terminar antes de o pedido chegar, seu resultado é exibido normalmente. Se o cancelamento deixar uma transação explícita abortada, execute `ROLLBACK` na mesma aba para continuar.

Use **EXPLAIN** para consultar o plano estimado da instrução sob o cursor ou do trecho selecionado. A saída permite navegar pela árvore de operações, inspecionar as estimativas e abrir o JSON retornado pelo banco. **EXPLAIN ANALYZE** é uma ação separada que pede confirmação antes de executar a instrução e coletar métricas reais, incluindo uso de buffers. O plano e a grade de resultados ficam disponíveis separadamente na mesma aba.

## Resultados e exportação

Na grade, arraste o nome de uma coluna no cabeçalho para movê-la. Com o nome em foco, use **Shift + ←** ou **Shift + →**. Arraste a divisória para redimensionar a coluna ou clique duas vezes para ajustar a largura ao cabeçalho e aos valores exibidos. Com a divisória em foco, pressione **Enter** para ajustar ao conteúdo. Use **Ajustar colunas** para aplicar esse ajuste a todas as colunas do resultado selecionado.

**Exportar CSV** abre a janela do sistema para escolher o nome e a pasta do arquivo. Se houver várias saídas, selecione a aba do resultado que deseja exportar. O CSV contém os nomes das colunas e todas as linhas daquele resultado, em UTF-8 com separador por vírgula. Um valor `NULL` vira um campo vazio sem aspas, e uma string vazia vira `""`. Resultados grandes usam um arquivo temporário durante a sessão.

Arraste sobre as células ou use **Shift + setas** para selecionar e **Ctrl ou ⌘ + C** para copiar no formato escolhido. A cópia usa os valores originais das colunas visíveis na ordem atual, com as edições preparadas. Quando a tabela de origem for desconhecida, substitua `target_table` no INSERT. A busca atua nas linhas carregadas. Em **Colunas**, oculte, reexiba, congele e formate valores. Clique no número da linha ou use **Alt + Enter** em uma célula para ler o registro na vertical. Clique na célula para pesquisar propriedades de JSON e copiar caminhos ou valores. Nas colunas de uma chave estrangeira, as setas abrem outra aba filtrada pelos valores salvos.

Selecione CSV, XLSX ou JSON para exportar o resultado original da consulta, inclusive linhas fora da grade. JSON contém objetos com texto ou `null`, com sufixos em nomes repetidos. XLSX grava texto, deixa células nulas em branco, representa texto vazio com `\E` e duplica a barra invertida inicial. Ao importar XLSX, o Saci interpreta essas convenções. Para planilhas com fórmulas ou datas, confira os valores na prévia.

Na aba de dados de uma tabela editável, use **Importar** para colar do Excel ou carregar CSV UTF-8 separado por vírgulas ou a primeira aba de um XLSX. O limite é de 8 MiB e 200 alterações por lote. Confira o cabeçalho, mapeie os campos e prepare as inserções. Revise o SQL antes de aplicar. O backend usa parâmetros e verifica se a linha original mudou.

### Importação massiva com COPY

Nas ações de uma tabela, escolha **Importação massiva (COPY)** e selecione um arquivo CSV, TSV ou XLSX local. Confira a prévia, ajuste o cabeçalho e associe cada campo a uma coluna ou ignore-o.

- **CSV e TSV**. Confira a detecção de UTF-8 ou Windows-1252 e do delimitador (vírgula, ponto e vírgula, tabulação ou barra vertical). Um campo vazio sem aspas representa `NULL`. Entre aspas, representa texto vazio.
- **XLSX**. O Saci lê a primeira planilha linha a linha e mantém o dicionário de textos compartilhados do arquivo em memória. Linhas em branco são ignoradas e células ausentes viram `NULL`. Fórmulas usam o resultado salvo pelo Excel. Erros em células mapeadas rejeitam a linha e aparecem no relatório com a numeração original do Excel. O progresso é estimado pelas dimensões da planilha.

O Saci envia blocos por `COPY FROM STDIN` em uma nova aba SQL, sem limite de tamanho total ou de 200 registros. Cada registro admite até 32 MiB de conteúdo antes da conversão e 16.384 campos. **Criar tabela temporária** copia os tipos das colunas mapeadas, sem restrições nem dados da origem. Consulte a tabela nessa aba antes de encerrar a sessão.

Ao concluir, o Saci confirma os registros válidos. Quantidade incorreta de campos, erros de dados e violações de restrições imediatas aparecem no relatório TSV com número do registro (incluindo o cabeçalho) e motivo. Salve o relatório antes de fechar a janela. Cancelar, encontrar um CSV malformado ou falhar na transação desfaz a carga inteira. Sequências do PostgreSQL podem avançar mesmo em tentativas revertidas.

## Administração

### Permissões

No explorador, clique com o botão direito na tabela ou pressione **Shift + F10** e escolha **Permissões**. Selecione uma role para ver a origem dos privilégios e as associações diretas. **Somente com acesso** exige `USAGE` no schema e pelo menos uma das quatro operações exibidas, inclusive em colunas específicas. A matriz considera privilégios disponíveis sem `SET ROLE`. Ela inclui roles sem login e não prevê quais linhas uma política de RLS libera.

Para alterar uma concessão, associação ou login, ou criar uma role, revise a prévia e escolha **Abrir no editor SQL**. Execute na nova aba e, se houver uma transação aberta, confirme-a antes de reabrir a matriz. As alterações em roles valem para todo o cluster.

### Saci Performance

Abra **Administração → Saci Performance** em um banco com [pg_stat_statements](https://www.postgresql.org/docs/current/pgstatstatements.html) habilitado. Clique nos cabeçalhos para ordenar por execuções, tempo médio, tempo total ou blocos compartilhados lidos. O monitor lê até 10.000 entradas por tempo acumulado, separadas por usuário, ID e nível de aninhamento. Perfis privados ocultam o SQL. Consultas com mais de 4.096 caracteres aparecem apenas como prévia.

Para comparar duas cargas, clique em **Iniciar período A**, execute a primeira carga e clique em **Atualizar**. Escolha **Iniciar período B**, execute a segunda carga e atualize de novo. A tabela mostra os valores de B e A e a variação percentual quando calculável. Use durações semelhantes para comparar totais. O monitor ignora entradas ausentes, reinicializações detectadas e consultas sem execuções nos dois períodos. **Mostrar acumulado** encerra a comparação sem apagar capturas ou zerar contadores do PostgreSQL.

O **Histórico de desempenho** salva capturas locais ao abrir o monitor, ao atualizar manualmente, ao iniciar A ou B e a cada minuto com atualização automática. A coleta para ao fechar o monitor. Depois de reabrir o Saci, reconecte-se ao mesmo banco e abra o histórico. Escolha o início e o fim de cada período e clique em **Comparar**. São necessárias pelo menos três capturas. Os períodos podem ser separados por um intervalo.

As capturas guardam identificadores e contadores. O texto SQL vem do relatório atual. Se a consulta desaparecer ou a extensão ficar indisponível, as métricas salvas continuam acessíveis. O histórico é separado por servidor, porta, banco, usuário, TLS e perfil. O limite é de 120 capturas por conexão e 256 MiB no total. Vale o menor prazo de retenção entre o histórico de consultas e o perfil. Perfis privados e retenção zero desativam a coleta. **Limpar histórico** no Saci Performance remove apenas as capturas da conexão atual.

**Abrir no editor SQL** cria uma aba na conexão de origem. Revise a consulta e substitua parâmetros como `$1` antes de escolher **Analisar → EXPLAIN**. **Analisar com Saci AI** prepara o SQL e o plano para revisão antes do envio. Edite a consulta na mesma aba e gere outro plano para **Comparar planos** entre versões na mesma sessão. A comparação requer histórico de consultas ativo e aba não privada.

### Sessões e armazenamento

No explorador, expanda **Administração** sob o banco conectado. Em **Sessões** e **Bloqueios**, acompanhe o SQL atual ou anterior, o tempo da consulta ativa ou do estado ocioso, a idade da transação e o evento de espera. A seta liga quem espera a quem bloqueia. Clique em um PID para localizar a sessão. O monitor acompanha o banco escolhido e omite a própria conexão de catálogo. A atualização começa em 5 segundos e pode ser alterada ou desligada. Cada sessão tem até 100 caminhos de 32 níveis. O PostgreSQL pode restringir a visibilidade de outras sessões.

**Cancelar consulta** interrompe a instrução ativa. **Encerrar sessão** desconecta o cliente e desfaz transações abertas. Confira servidor, usuário, consulta e horário, depois digite o nome do banco, um espaço e o PID. A atualização pausa durante a confirmação. O backend confere novamente banco, PID, início da sessão, última mudança de estado e permissões. Perfis somente leitura desabilitam ações e perfis privados ocultam o SQL do monitor.

**Saúde do banco** mostra o uso de conexões do servidor e as métricas do banco selecionado. Transações a partir de cinco minutos são consideradas antigas. A taxa de acerto usa os contadores de blocos do PostgreSQL. **Armazenamento das tabelas** inclui índices e mostra a manutenção mais recente, manual ou automática. **Uso dos índices** traz os contadores acumulados desde a reinicialização das estatísticas.

Expanda **Mais objetos** para pesquisar os demais objetos do catálogo. Clique com o botão direito no nome da tabela ou use **Shift + F10**. O menu abre dados, detalhes, dependências e o diagrama navegável. Os modelos SQL usam parâmetros e o UPDATE vem com `WHERE FALSE` para você substituir por uma condição explícita. A exportação lê a tabela inteira em uma conexão separada, em transação somente leitura. Alterações ainda sem commit no editor ficam de fora.

### Comparação de planos

Execute EXPLAIN ou EXPLAIN ANALYZE duas vezes para o mesmo texto SQL na mesma aba e conexão. Abra **Comparar planos**. A aba guarda em memória as dez últimas análises registradas no histórico, compartilhadas entre as consultas. Ativar a aba privada, limpar o histórico ou mudar a retenção descarta as comparações. Com histórico desativado, os planos novos ficam fora da comparação.

O destaque de custo inclui os filhos e começa em 50% do custo da raiz. Δ representa linhas reais menos estimadas por repetição. O tempo multiplica a média pelas repetições e divide pelo tempo da raiz. Operações paralelas podem se sobrepor. Os blocos lidos pelo PostgreSQL podem estar no cache do sistema operacional. Confira o tamanho da tabela, a seletividade e os índices existentes antes de alterar o banco.

## Restauração e limites

O Saci salva automaticamente as abas abertas, o SQL, a conexão de cada aba, os perfis conectados, as larguras e a ordem das colunas e a aba ativa no arquivo local `sql-workspace.json`, na pasta de dados do aplicativo. Ao reabrir, o Saci tenta reconectar os perfis que estavam conectados e restabelece as associações por aba. Em workspaces antigos, abas sem perfil próprio recebem a última seleção global salva. Se uma conexão falhar ao reabrir, a área de consultas mostra o erro e você pode tentar novamente pelo seletor da aba ou na tela de conexões. Para uma conexão avulsa, use **Reconectar** no seletor da aba para abrir o formulário com o destino preenchido e informar a senha. Execute o SQL restaurado para ver a grade com as larguras e a ordem salvas. Na barra de resultados, use **Restaurar larguras** para voltar às larguras padrão da aba atual. Resultados e transações ficam restritos à sessão. Por padrão, o arquivo contém o SQL das abas comuns em texto simples, inclusive valores literais.

Por padrão, a execução é completa e a grade retém até 500 linhas por instrução e cerca de 4 MiB por execução. Nas opções de execução da aba, ajuste de 1 a 5.000 linhas e de 1 a 16 MiB. **Prévia rápida** aceita um SELECT simples de uma tabela e envolve a consulta em um SELECT com LIMIT. Nesse modo a exportação também é limitada. Desative a prévia e execute novamente para obter tudo. Use ORDER BY com uma chave única para obter uma ordem estável. O rodapé estima o tráfego das mensagens DataRow, a memória da grade e o tamanho do arquivo temporário.

## Proteção e privacidade

Em **Nova conexão** ou **Editar perfil**, abra **Proteção, privacidade e limites**. Para alterar essas opções em uma conexão ativa, desconecte o perfil primeiro.

- Escolha o ambiente. A cor do ambiente tem precedência sobre a cor personalizada. **Somente leitura** restringe comandos no Saci e solicita sessões de leitura ao servidor. Use um papel com permissões adequadas no PostgreSQL.
- A confirmação de risco vem habilitada para `UPDATE` e `DELETE` sem `WHERE`, `TRUNCATE`, `DROP TABLE`, `DROP DATABASE` e SQL que o analisador não reconhece. Produção também sinaliza operações estruturais e avançadas. A análise cobre as instruções enviadas, sem prever efeitos internos de funções ou SQL dinâmico. Exigir o nome do banco mantém a confirmação ativa.
- A barra inferior permite ativar **Aba privada** antes de digitar. O Saci omite a aba na recuperação e exclui novas execuções do histórico. Entradas anteriores continuam no histórico até a limpeza ou expiração. Uma conexão privada estende essa opção às suas abas. Salvar um perfil como privado ou com zero dias de histórico remove as entradas desse perfil. A retenção por perfil respeita o limite global.
- **Criptografar abas** protege `sql-workspace.json` com AES-256-GCM e uma chave no cofre do sistema. Guarde o acesso ao cofre para restaurar o arquivo. O histórico continua separado e em texto simples. Desativar a opção volta a gravar o espaço de trabalho em texto simples.
- O limite de sessões conta abas de consulta por conexão e exclui conexões auxiliares. Passe o mouse sobre o contador para identificar as abas ociosas. O tempo limite por instrução é aplicado na abertura da sessão SQL. Zero mantém o padrão do servidor.
- A liberação por inatividade é opcional. Além das conexões auxiliares, podem ser liberadas sessões que executaram apenas leituras simples reconhecidas, como `SELECT 1` e `SHOW statement_timeout`, ou que já foram limpas com `DISCARD ALL`. A próxima execução abre outra sessão. Consultas arbitrárias podem manter estado e ficam abertas por precaução.

Antes de fechar uma aba, desconectar ou sair, revise as alterações locais da grade e as transações das sessões afetadas, mesmo se tiver trocado de conexão. Uma transação abortada admite apenas rollback. Quando o estado é desconhecido, voltar permite investigar antes de decidir pelo fechamento. Cada commit ou rollback ocorre imediatamente e continua valendo mesmo se você cancelar o fechamento de outra sessão depois.

## Testes

Execute `npm test` e `npm run test:e2e`. Instale o Chromium com `npx playwright install chromium` ou use `PLAYWRIGHT_CHANNEL=chrome` com o Chrome local. Os testes de interface que simulam IPC complementam a validação no desktop.

Use `cargo test --manifest-path src-tauri/Cargo.toml` para os testes Rust. Para incluir os testes de integração, configure `SACI_QA_PORT` e `SACI_QA_PASSWORD` para uma instância descartável em `127.0.0.1`, com banco `saci_qa` e usuário `postgres`, e execute `cargo test --manifest-path src-tauri/Cargo.toml -- --include-ignored`. Esses testes criam uma tabela com nome aleatório e encerram uma conexão criada pelo próprio teste.

