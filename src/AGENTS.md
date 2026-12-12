# Interface

- `main.tsx` carrega o espaço de trabalho salvo no Tauri e inicializa `App.tsx`. `App.tsx` coordena o banco selecionado, as abas e a execução de consultas.
- `SqlEditor.tsx` integra o CodeMirror. As sugestões ficam em `sqlCompletion.ts`, os tipos de metadados em `catalog.ts` e a navegação do catálogo em `CatalogExplorer.tsx`.
- `QueryResults.tsx`, `ResultGrid.tsx` e `PlanViewer.tsx` cuidam das saídas. Preserve o banco de origem dos resultados e dos planos ao trocar a conexão selecionada.
- A seleção da conexão pertence à aba. Preserve o SQL e a última saída de cada aba, além da associação entre aba, conexão e sessão nas chamadas ao backend.
- Ao alterar `SavedWorkspace` em `workspaceStorage.ts`, revise `../src-tauri/src/workspace.rs` e a restauração em `main.tsx` e `App.tsx`. Mantenha a leitura de arquivos existentes, incluindo os que omitem campos opcionais.
- Em fluxos que também abrem no navegador, preserve a proteção com `isTauri()` das chamadas a APIs nativas.
- Escreva rótulos, mensagens e nomes acessíveis em português do Brasil. Reuse os componentes e as classes de `styles.css`. Preserve a navegação por teclado, o foco visível e os nomes acessíveis de botões com ícone.
