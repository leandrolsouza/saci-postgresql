# Backend Tauri

- Registre comandos novos em `src/main.rs` por meio de `tauri::generate_handler!`. Siga os nomes existentes em `snake_case` para os comandos e em `camelCase` para os argumentos e campos do JSON usados pelo frontend. Revise `tauri.conf.json` e `capabilities/main.json` quando uma mudança exigir acesso a uma API nativa.
- `src/database.rs` gerencia conexões, execução e cancelamento. Preserve a sessão de consulta por par de aba e banco, pois transações e tabelas temporárias pertencem à sessão. Mantenha as consultas de catálogo em sua sessão separada, em `src/catalog.rs`.
- Preserve a verificação do nome do servidor e a confiança nos certificados do sistema quando TLS for exigido. Em `src/profiles.rs`, use o cofre do sistema para senhas e mantenha os metadados em `connection-profiles.json`. Evite incluir credenciais em erros, logs ou no JSON persistido.
- Reuse `src/storage.rs` para leitura e gravação atômica dos arquivos de dados. Ao alterar `sql-workspace.json`, revise `src/workspace.rs` e `../src/workspaceStorage.ts` e preserve a leitura dos dados já salvos.
- `src/csv_export.rs` exporta todas as linhas da instrução selecionada, inclusive quando a prévia da grade é limitada. Preserve a distinção entre `NULL` e texto vazio no CSV.
- Para mudanças em Rust, confira a formatação com `cargo fmt --manifest-path src-tauri/Cargo.toml --check` e execute os testes indicados no guia da raiz.
