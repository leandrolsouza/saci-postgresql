# Saci PostgreSQL

Cliente desktop PostgreSQL com Tauri 2, React, TypeScript, Vite, CodeMirror e `tokio-postgres`. O `README.md` descreve os pré-requisitos por plataforma e os fluxos atuais do aplicativo.

## Onde trabalhar

- `src/` contém a interface, o editor SQL e os tipos usados nas chamadas ao Tauri. Consulte `src/AGENTS.md` ao editar essa área.
- `src-tauri/` contém os comandos Tauri, as sessões PostgreSQL e a persistência local. Consulte `src-tauri/AGENTS.md` ao editar essa área.
- Ao alterar um contrato entre as camadas, revise os tipos TypeScript, os argumentos de `invoke` e os tipos Rust serializados pelo Serde em conjunto.
- Edite os arquivos-fonte. `node_modules/`, `dist/`, `src-tauri/target/` e `src-tauri/gen/` são diretórios de dependências ou de arquivos gerados.

## Desenvolvimento e validação

Execute os comandos a partir da raiz do projeto.

| Comando | Uso |
| --- | --- |
| `npm ci` | Instala as dependências do `package-lock.json`. |
| `npm run dev` | Abre o frontend Vite em `http://127.0.0.1:1420` para conferir a interface no navegador. |
| `npm run tauri dev` | Abre o aplicativo desktop com os comandos nativos. |
| `npm run build` | Valida o TypeScript e compila o frontend. |
| `cargo test --manifest-path src-tauri/Cargo.toml` | Executa os testes Rust. |

Para mudanças que dependem de IPC, conexão, cofre de senhas ou diálogos nativos, valide o fluxo afetado no aplicativo desktop. Use um banco PostgreSQL de desenvolvimento ao executar SQL para validação.
